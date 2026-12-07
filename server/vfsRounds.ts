import { randomInt, randomUUID } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { settleVirtualFootballWagers } from './settlement.js';
import {
  simulateScore,
  generateVirtualFootballMarkets,
  virtualFootballLeagues,
  type VirtualFootballLeagueCode
} from './virtualFootball.js';
import { workerHealth } from './workerHealth.js';

export const VFS_BETTING_WINDOW_MS = 60_000;
export const VFS_MATCH_DURATION_MS = 10 * 60_000;
export const VFS_ACTIVE_MATCHDAY_LIMIT = 3;
const VFS_POLL_INTERVAL_MS = 1_000;

export interface VirtualFootballTeam {
  id: number;
  team_name: string;
  sim_rating: number;
}

interface PlayedPairRow extends QueryResultRow {
  home_team_id: number;
  away_team_id: number;
}

interface ActiveRoundRow extends QueryResultRow {
  round_id: string;
  matchday_id: string;
  status: 'BETTING' | 'RUNNING';
  home_team_id: number;
  away_team_id: number;
  home_rating: number;
  away_rating: number;
  betting_closed: boolean;
  match_complete: boolean;
  started_at: Date | null;
}

function pairKey(firstId: number, secondId: number): string {
  return firstId < secondId ? `${firstId}:${secondId}` : `${secondId}:${firstId}`;
}

export function generateVirtualFootballFixtureSlate(
  teams: readonly VirtualFootballTeam[],
  previousPairs: readonly { home_team_id: number; away_team_id: number }[],
  random: () => number = () => randomInt(0, 2 ** 32) / (2 ** 32)
): Array<{ home: VirtualFootballTeam; away: VirtualFootballTeam }> {
  if (teams.length < 2 || teams.length % 2 !== 0 ||
      new Set(teams.map((team) => team.id)).size !== teams.length) {
    throw new Error('A virtual football matchday requires a unique, even-sized team roster.');
  }
  const played = new Set(previousPairs.map(({ home_team_id, away_team_id }) =>
    pairKey(home_team_id, away_team_id)
  ));
  const shuffle = <T>(values: T[]): T[] => {
    const shuffled = [...values];
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.max(0, Math.min(0.999999999, random())) * (index + 1));
      [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex]!, shuffled[index]!];
    }
    return shuffled;
  };
  const search = (
    remaining: VirtualFootballTeam[],
    fixtures: Array<{ home: VirtualFootballTeam; away: VirtualFootballTeam }>
  ): Array<{ home: VirtualFootballTeam; away: VirtualFootballTeam }> | null => {
    if (!remaining.length) return fixtures;

    let homeIndex = 0;
    let fewestOptions = Number.POSITIVE_INFINITY;
    let candidates: VirtualFootballTeam[] = [];
    for (let index = 0; index < remaining.length; index += 1) {
      const options = remaining.filter((team, candidateIndex) =>
        candidateIndex !== index && !played.has(pairKey(remaining[index]!.id, team.id))
      );
      if (options.length < fewestOptions) {
        homeIndex = index;
        fewestOptions = options.length;
        candidates = options;
      }
    }
    if (!candidates.length) return null;

    const home = remaining[homeIndex]!;
    const nextRemaining = remaining.filter((_, index) => index !== homeIndex);
    for (const away of shuffle(candidates)) {
      const result = search(
        nextRemaining.filter((team) => team.id !== away.id),
        [...fixtures, { home, away }]
      );
      if (result) return result;
    }
    return null;
  };
  const fixtureSlate = search(shuffle([...teams]), []);
  if (!fixtureSlate) {
    throw new Error('Unable to build a full virtual football matchday without repeating a fixture.');
  }
  return fixtureSlate;
}

export function calculateVirtualFootballOdds(
  homeRating: number,
  awayRating: number
): { home: bigint; draw: bigint; away: bigint } {
  if (!Number.isSafeInteger(homeRating) || !Number.isSafeInteger(awayRating)) {
    throw new Error('Team simulation ratings must be integers.');
  }
  const difference = Math.max(-40, Math.min(40, (homeRating - awayRating) / 8));
  const homeShare = 1 / (1 + Math.exp(-difference));
  const drawProbability = Math.max(0.12, 0.28 - Math.abs(difference) * 0.004);
  const decisiveProbability = 1 - drawProbability;
  const margin = 1.05;
  const toOdds = (probability: number): bigint =>
    BigInt(Math.max(10_000, Math.round((margin / probability) * 10_000)));

  return {
    home: toOdds(decisiveProbability * homeShare),
    draw: toOdds(drawProbability),
    away: toOdds(decisiveProbability * (1 - homeShare))
  };
}

async function insertVirtualFootballMarkets(
  client: PoolClient,
  roundId: string,
  homeRating: number,
  awayRating: number
): Promise<void> {
  const markets = generateVirtualFootballMarkets(homeRating, awayRating);
  await client.query(
    `INSERT INTO vfs_markets
      (round_id, market_key, selection_key, line_x10000, team_key, odds_x10000)
     SELECT $1, market.market_key, market.selection_key, market.line_x10000,
            market.team_key, market.odds_x10000
     FROM UNNEST(
       $2::TEXT[], $3::TEXT[], $4::BIGINT[], $5::TEXT[], $6::BIGINT[]
     ) AS market(market_key, selection_key, line_x10000, team_key, odds_x10000)`,
    [
      roundId,
      markets.map((market) => market.marketKey),
      markets.map((market) => market.selectionKey),
      markets.map((market) => market.lineX10000?.toString() ?? null),
      markets.map((market) => market.teamKey),
      markets.map((market) => market.oddsX10000.toString())
    ]
  );
}

async function updateLeagueTable(
  client: PoolClient,
  teamIds: { homeId: number; awayId: number },
  homeGoals: number,
  awayGoals: number
): Promise<void> {
  const homeWin = homeGoals > awayGoals ? 1 : 0;
  const awayWin = awayGoals > homeGoals ? 1 : 0;
  const draw = homeGoals === awayGoals ? 1 : 0;
  const homePoints = homeWin * 3 + draw;
  const awayPoints = awayWin * 3 + draw;
  const ratingDelta = homeWin - awayWin;

  await client.query(
    `UPDATE football_teams_2627
     SET sim_wins = sim_wins + $2,
         sim_draws = sim_draws + $3,
         sim_losses = sim_losses + $4,
         sim_points = sim_points + $5,
         sim_goals_for = sim_goals_for + $6,
         sim_goals_against = sim_goals_against + $7,
         sim_rating = GREATEST(40, LEAST(99, sim_rating + $8))
     WHERE id = $1`,
    [
      teamIds.homeId,
      homeWin,
      draw,
      awayWin,
      homePoints,
      homeGoals,
      awayGoals,
      ratingDelta
    ]
  );
  await client.query(
    `UPDATE football_teams_2627
     SET sim_wins = sim_wins + $2,
         sim_draws = sim_draws + $3,
         sim_losses = sim_losses + $4,
         sim_points = sim_points + $5,
         sim_goals_for = sim_goals_for + $6,
         sim_goals_against = sim_goals_against + $7,
         sim_rating = GREATEST(40, LEAST(99, sim_rating + $8))
     WHERE id = $1`,
    [
      teamIds.awayId,
      awayWin,
      draw,
      homeWin,
      awayPoints,
      awayGoals,
      homeGoals,
      -ratingDelta
    ]
  );
}

export async function advanceVirtualFootballLeague(
  pool: Pool,
  leagueCode: VirtualFootballLeagueCode,
  random: () => number = () => randomInt(0, 2 ** 32) / (2 ** 32)
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('vfs-round:' || $1))",
      [leagueCode]
    );
    const activeResult = await client.query<ActiveRoundRow>(
      `SELECT round_id, matchday_id, status, home_team_id, away_team_id, home_rating, away_rating,
              started_at,
              betting_closes_at <= NOW() AS betting_closed,
              settles_at <= NOW() AS match_complete
       FROM vfs_rounds
       WHERE league_code = $1 AND status IN ('BETTING', 'RUNNING')
       ORDER BY betting_closes_at, round_id
       FOR UPDATE`,
      [leagueCode]
    );
    const activeRounds = activeResult.rows;
    const activeMatchdayIds = new Set(activeRounds.map((round) => round.matchday_id));
    const nextNumberResult = await client.query<{ next_matchday_number: number }>(
      `SELECT COALESCE(MAX(matchday_number), 0) + 1 AS next_matchday_number
       FROM vfs_rounds WHERE league_code = $1`,
      [leagueCode]
    );
    let nextMatchdayNumber = Number(nextNumberResult.rows[0]?.next_matchday_number ?? 1);
    const leagueOffset = virtualFootballLeagues.indexOf(leagueCode);

    while (activeMatchdayIds.size < VFS_ACTIVE_MATCHDAY_LIMIT) {
      const teamsResult = await client.query<VirtualFootballTeam & QueryResultRow>(
        `SELECT id, team_name, sim_rating
         FROM football_teams_2627
         WHERE league_code = $1
         ORDER BY id`,
        [leagueCode]
      );
      const teams = teamsResult.rows;
      if (!teams.length) throw new Error(`No virtual football teams are available for ${leagueCode}.`);
      const playedResult = await client.query<PlayedPairRow>(
        `SELECT home_team_id, away_team_id
         FROM vfs_rounds
         WHERE league_code = $1`,
        [leagueCode]
      );
      const uniquePlayedPairs = new Set(playedResult.rows.map(({ home_team_id, away_team_id }) =>
        pairKey(home_team_id, away_team_id)
      ));
      const possiblePairs = teams.length * (teams.length - 1) / 2;
      const previousSeasonPairs = uniquePlayedPairs.size === possiblePairs
        ? []
        : playedResult.rows;
      const fixtures = generateVirtualFootballFixtureSlate(teams, previousSeasonPairs, random);
      const matchdayId = randomUUID();
      const matchdayNumber = nextMatchdayNumber++;
      const scheduledStart = new Date(
        Date.now() + VFS_BETTING_WINDOW_MS + (leagueOffset + activeMatchdayIds.size) * 60_000
      );

      for (const { home, away } of fixtures) {
        const odds = calculateVirtualFootballOdds(home.sim_rating, away.sim_rating);
        const newRound = await client.query<{ round_id: string }>(
          `INSERT INTO vfs_rounds
            (matchday_id, matchday_number, league_code, home_team_id, away_team_id, home_team, away_team,
             home_rating, away_rating, home_odds_x10000, draw_odds_x10000,
             away_odds_x10000, status, betting_closes_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'BETTING', $13)
           RETURNING round_id`,
          [
            matchdayId,
            matchdayNumber,
            leagueCode,
            home.id,
            away.id,
            home.team_name,
            away.team_name,
            home.sim_rating,
            away.sim_rating,
            odds.home.toString(),
            odds.draw.toString(),
            odds.away.toString(),
            scheduledStart
          ]
        );
        const roundId = newRound.rows[0]?.round_id;
        if (!roundId) throw new Error('A virtual football matchday fixture was not created.');
        await insertVirtualFootballMarkets(
          client,
          roundId,
          home.sim_rating,
          away.sim_rating
        );
      }
      activeMatchdayIds.add(matchdayId);
    }

    for (const activeRound of activeRounds) {
      if (activeRound.status === 'BETTING' && activeRound.betting_closed) {
        await client.query(
          `UPDATE vfs_rounds
           SET status = 'RUNNING', started_at = betting_closes_at,
               settles_at = betting_closes_at + ($2 * INTERVAL '1 millisecond')
           WHERE round_id = $1`,
          [activeRound.round_id, VFS_MATCH_DURATION_MS]
        );
        continue;
      }

      if (activeRound.status === 'RUNNING' && activeRound.match_complete) {
        const score = simulateScore(activeRound.home_rating, activeRound.away_rating, random);
        const result = score.homeGoals > score.awayGoals
          ? 'HOME'
          : score.homeGoals < score.awayGoals ? 'AWAY' : 'DRAW';
        await client.query(
          `UPDATE vfs_rounds
           SET status = 'SETTLED', home_goals = $2, away_goals = $3,
               result_selection = $4, first_goal_selection = $5, settled_at = NOW()
           WHERE round_id = $1`,
          [
            activeRound.round_id,
            score.homeGoals,
            score.awayGoals,
            result,
            score.firstGoalSelection
          ]
        );
        await updateLeagueTable(
          client,
          { homeId: activeRound.home_team_id, awayId: activeRound.away_team_id },
          score.homeGoals,
          score.awayGoals
        );
        await client.query(
          `UPDATE vfs_markets SET status = 'SETTLED', updated_at = NOW()
           WHERE round_id = $1 AND status <> 'SETTLED'`,
          [activeRound.round_id]
        );
        await settleVirtualFootballWagers(
          client,
          activeRound.round_id,
          score.homeGoals,
          score.awayGoals,
          score.firstGoalSelection
        );
      }
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function waitForNextTick(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, VFS_POLL_INTERVAL_MS);
    signal?.addEventListener('abort', finish, { once: true });
    if (signal?.aborted) finish();
  });
}

export async function runVirtualFootballLoop(pool: Pool, signal?: AbortSignal): Promise<void> {
  workerHealth.start('virtual-football');
  while (!signal?.aborted) {
    let cycleError: unknown = null;
    for (const leagueCode of virtualFootballLeagues) {
      if (signal?.aborted) break;
      try {
        await advanceVirtualFootballLeague(pool, leagueCode);
      } catch (error) {
        console.error(`[VFS] Round update failed for ${leagueCode}.`, error);
        cycleError = error;
      }
    }
    if (cycleError) workerHealth.failure('virtual-football', cycleError);
    else workerHealth.success('virtual-football');
    await waitForNextTick(signal);
  }
  workerHealth.stop('virtual-football');
}
