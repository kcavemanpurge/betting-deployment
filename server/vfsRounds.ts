import { randomInt } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { settleVirtualFootballWagers } from './settlement.js';
import {
  simulateScore,
  generateVirtualFootballMarkets,
  virtualFootballLeagues,
  type VirtualFootballLeagueCode
} from './virtualFootball.js';

export const VFS_BETTING_WINDOW_MS = 30_000;
export const VFS_MATCH_DURATION_MS = 12_000;
const VFS_POLL_INTERVAL_MS = 1_000;

interface TeamPairRow extends QueryResultRow {
  home_id: number;
  home_team: string;
  home_rating: number;
  away_id: number;
  away_team: string;
  away_rating: number;
}

interface ActiveRoundRow extends QueryResultRow {
  round_id: string;
  status: 'BETTING' | 'RUNNING';
  home_team_id: number;
  away_team_id: number;
  home_rating: number;
  away_rating: number;
  betting_closed: boolean;
  match_complete: boolean;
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
      `SELECT round_id, status, home_team_id, away_team_id, home_rating, away_rating,
              betting_closes_at <= NOW() AS betting_closed,
              settles_at <= NOW() AS match_complete
       FROM vfs_rounds
       WHERE league_code = $1 AND status IN ('BETTING', 'RUNNING')
       FOR UPDATE`,
      [leagueCode]
    );
    const activeRound = activeResult.rows[0];

    if (!activeRound) {
      const pairResult = await client.query<TeamPairRow>(
        `SELECT home.id AS home_id, home.team_name AS home_team,
                home.sim_rating AS home_rating, away.id AS away_id,
                away.team_name AS away_team, away.sim_rating AS away_rating
         FROM football_teams_2627 home
         JOIN football_teams_2627 away
           ON away.league_code = home.league_code AND away.id <> home.id
         WHERE home.league_code = $1
         ORDER BY random()
         LIMIT 1`,
        [leagueCode]
      );
      const pair = pairResult.rows[0];
      if (!pair) throw new Error(`No virtual football teams are available for ${leagueCode}.`);
      const odds = calculateVirtualFootballOdds(pair.home_rating, pair.away_rating);
      const newRound = await client.query<{ round_id: string }>(
        `INSERT INTO vfs_rounds
          (league_code, home_team_id, away_team_id, home_team, away_team,
           home_rating, away_rating, home_odds_x10000, draw_odds_x10000,
           away_odds_x10000, status, betting_closes_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 'BETTING', NOW() + ($11 * INTERVAL '1 millisecond'))
         RETURNING round_id`,
        [
          leagueCode,
          pair.home_id,
          pair.away_id,
          pair.home_team,
          pair.away_team,
          pair.home_rating,
          pair.away_rating,
          odds.home.toString(),
          odds.draw.toString(),
          odds.away.toString(),
          VFS_BETTING_WINDOW_MS
        ]
      );
      const roundId = newRound.rows[0]?.round_id;
      if (!roundId) throw new Error('The virtual football round was not created.');
      for (const quote of generateVirtualFootballMarkets(pair.home_rating, pair.away_rating)) {
        await client.query(
          `INSERT INTO vfs_markets
            (round_id, market_key, selection_key, line_x10000, team_key, odds_x10000)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            roundId,
            quote.marketKey,
            quote.selectionKey,
            quote.lineX10000,
            quote.teamKey,
            quote.oddsX10000.toString()
          ]
        );
      }
      await client.query('COMMIT');
      return;
    }

    if (activeRound.status === 'BETTING' && activeRound.betting_closed) {
      await client.query(
        `UPDATE vfs_rounds
         SET status = 'RUNNING', started_at = NOW(),
             settles_at = NOW() + ($2 * INTERVAL '1 millisecond')
         WHERE round_id = $1`,
        [activeRound.round_id, VFS_MATCH_DURATION_MS]
      );
      await client.query('COMMIT');
      return;
    }

    if (activeRound.status === 'RUNNING' && activeRound.match_complete) {
      const score = simulateScore(activeRound.home_rating, activeRound.away_rating, random);
      const result = score.homeGoals > score.awayGoals
        ? 'HOME'
        : score.homeGoals < score.awayGoals ? 'AWAY' : 'DRAW';
      await client.query(
        `UPDATE vfs_rounds
         SET status = 'SETTLED', home_goals = $2, away_goals = $3,
             result_selection = $4, settled_at = NOW()
         WHERE round_id = $1`,
        [activeRound.round_id, score.homeGoals, score.awayGoals, result]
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
        score.awayGoals
      );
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
  while (!signal?.aborted) {
    for (const leagueCode of virtualFootballLeagues) {
      if (signal?.aborted) break;
      try {
        await advanceVirtualFootballLeague(pool, leagueCode);
      } catch (error) {
        console.error(`[VFS] Round update failed for ${leagueCode}.`, error);
      }
    }
    await waitForNextTick(signal);
  }
}
