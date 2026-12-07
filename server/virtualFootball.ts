import { randomInt } from 'node:crypto';
import type { Pool } from 'pg';
import {
  DomainError,
  hashRequest,
  validateIdempotencyKey
} from './settlement.js';

export const virtualFootballLeagues = [
  'EPL',
  'LALIGA',
  'SERIEA',
  'BUNDESLIGA',
  'LIGUE1',
  'UCL',
  'UEL',
  'CWC',
  'UNL',
  'AFCON'
] as const;

export type VirtualFootballLeagueCode = typeof virtualFootballLeagues[number];

interface TeamPairRow {
  home_id: number;
  home_team: string;
  home_rating: number;
  away_id: number;
  away_team: string;
  away_rating: number;
}

export interface SimulatedMatch {
  id: string;
  league_code: string;
  home_team: string;
  away_team: string;
  home_goals: number;
  away_goals: number;
  odds_wallet: string;
  simulated_at: Date;
}

export interface VirtualFootballMarketQuote {
  marketKey: 'MATCH_RESULT' | 'DOUBLE_CHANCE' | 'TOTALS' | 'BOTH_TEAMS_SCORE' |
    'TEAM_TOTALS' | 'NEXT_GOAL' | 'CORRECT_SCORE';
  selectionKey: 'HOME' | 'DRAW' | 'AWAY' | 'OVER' | 'UNDER' | 'YES' | 'NO' |
    'HOME_DRAW' | 'HOME_AWAY' | 'DRAW_AWAY' | 'NONE' | 'OTHER' | `${number}_${number}`;
  lineX10000: number | null;
  teamKey: 'HOME' | 'AWAY' | null;
  oddsX10000: bigint;
}

function expectedGoals(homeRating: number, awayRating: number): { home: number; away: number } {
  const ratingDifference = homeRating - awayRating;
  return {
    home: Math.max(0.2, Math.min(4, 1.45 + ratingDifference * 0.02)),
    away: Math.max(0.2, Math.min(4, 1.1 - ratingDifference * 0.02))
  };
}

function goalDistribution(lambda: number): number[] {
  const probabilities = [Math.exp(-lambda)];
  for (let goals = 1; goals <= 12; goals += 1) {
    probabilities.push((probabilities[goals - 1] ?? 0) * lambda / goals);
  }
  const remainder = Math.max(0, 1 - probabilities.reduce((total, probability) => total + probability, 0));
  probabilities[12] = (probabilities[12] ?? 0) + remainder;
  return probabilities;
}

function quoteFromProbability(probability: number): bigint {
  if (!Number.isFinite(probability) || probability <= 0 || probability > 1) {
    throw new Error('Virtual market probability must be between zero and one.');
  }
  return BigInt(Math.max(10_000, Math.ceil(Math.min(1_000, 1.08 / probability) * 10_000)));
}

export function generateVirtualFootballMarkets(
  homeRating: number,
  awayRating: number
): VirtualFootballMarketQuote[] {
  if (!Number.isSafeInteger(homeRating) || !Number.isSafeInteger(awayRating)) {
    throw new Error('Team simulation ratings must be integers.');
  }
  const expected = expectedGoals(homeRating, awayRating);
  const homeDistribution = goalDistribution(expected.home);
  const awayDistribution = goalDistribution(expected.away);
  const outcomes: Array<{ home: number; away: number; probability: number }> = [];
  for (let home = 0; home < homeDistribution.length; home += 1) {
    for (let away = 0; away < awayDistribution.length; away += 1) {
      outcomes.push({
        home,
        away,
        probability: (homeDistribution[home] ?? 0) * (awayDistribution[away] ?? 0)
      });
    }
  }
  const probability = (select: (score: typeof outcomes[number]) => boolean): number =>
    outcomes.reduce((total, score) => total + (select(score) ? score.probability : 0), 0);
  const market = (
    marketKey: VirtualFootballMarketQuote['marketKey'],
    selectionKey: VirtualFootballMarketQuote['selectionKey'],
    oddsProbability: number,
    lineX10000: number | null = null,
    teamKey: VirtualFootballMarketQuote['teamKey'] = null
  ): VirtualFootballMarketQuote => ({
    marketKey,
    selectionKey,
    oddsX10000: quoteFromProbability(oddsProbability),
    lineX10000,
    teamKey
  });
  const homeWin = probability((score) => score.home > score.away);
  const draw = probability((score) => score.home === score.away);
  const awayWin = probability((score) => score.home < score.away);
  const markets = [
    market('MATCH_RESULT', 'HOME', homeWin),
    market('MATCH_RESULT', 'DRAW', draw),
    market('MATCH_RESULT', 'AWAY', awayWin),
    market('DOUBLE_CHANCE', 'HOME_DRAW', homeWin + draw),
    market('DOUBLE_CHANCE', 'HOME_AWAY', homeWin + awayWin),
    market('DOUBLE_CHANCE', 'DRAW_AWAY', draw + awayWin)
  ];

  for (const line of [0.5, 1.5, 2.5, 3.5, 4.5]) {
    const lineX10000 = Math.round(line * 10_000);
    const over = probability((score) => score.home + score.away > line);
    markets.push(
      market('TOTALS', 'OVER', over, lineX10000),
      market('TOTALS', 'UNDER', 1 - over, lineX10000)
    );
  }

  const bothTeamsScore = probability((score) => score.home > 0 && score.away > 0);
  markets.push(
    market('BOTH_TEAMS_SCORE', 'YES', bothTeamsScore),
    market('BOTH_TEAMS_SCORE', 'NO', 1 - bothTeamsScore)
  );

  for (const teamKey of ['HOME', 'AWAY'] as const) {
    for (const line of [0.5, 1.5, 2.5]) {
      const lineX10000 = Math.round(line * 10_000);
      const over = probability((score) =>
        (teamKey === 'HOME' ? score.home : score.away) > line
      );
      markets.push(
        market('TEAM_TOTALS', 'OVER', over, lineX10000, teamKey),
        market('TEAM_TOTALS', 'UNDER', 1 - over, lineX10000, teamKey)
      );
    }
  }

  const totalExpectedGoals = expected.home + expected.away;
  const noGoalProbability = Math.exp(-totalExpectedGoals);
  const goalProbability = 1 - noGoalProbability;
  markets.push(
    market('NEXT_GOAL', 'HOME', goalProbability * expected.home / totalExpectedGoals),
    market('NEXT_GOAL', 'AWAY', goalProbability * expected.away / totalExpectedGoals),
    market('NEXT_GOAL', 'NONE', noGoalProbability)
  );
  for (let home = 0; home <= 4; home += 1) {
    for (let away = 0; away <= 4; away += 1) {
      markets.push(market(
        'CORRECT_SCORE',
        `${home}_${away}`,
        probability((score) => score.home === home && score.away === away)
      ));
    }
  }
  markets.push(market(
    'CORRECT_SCORE',
    'OTHER',
    probability((score) => score.home > 4 || score.away > 4)
  ));
  if (markets.length !== 59) throw new Error('The virtual football market catalog must contain 59 selections.');
  return markets;
}

function poisson(lambda: number, random: () => number): number {
  const threshold = Math.exp(-lambda);
  let product = 1;
  let goals = 0;
  do {
    const sample = random();
    if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
      throw new Error('The simulation random source must return values in [0, 1).');
    }
    product *= Math.max(sample, Number.MIN_VALUE);
    goals += 1;
  } while (product > threshold && goals < 10);
  return goals - 1;
}

export function simulateScore(
  homeRating: number,
  awayRating: number,
  random: () => number = () => randomInt(0, 2 ** 32) / (2 ** 32)
): { homeGoals: number; awayGoals: number; firstGoalSelection: 'HOME' | 'AWAY' | 'NONE' } {
  if (!Number.isSafeInteger(homeRating) || !Number.isSafeInteger(awayRating)) {
    throw new Error('Team simulation ratings must be integers.');
  }
  const expected = expectedGoals(homeRating, awayRating);
  const homeGoals = poisson(expected.home, random);
  const awayGoals = poisson(expected.away, random);
  const firstGoal = (count: number): number =>
    count ? Math.min(...Array.from({ length: count }, () =>
      Math.max(0, Math.min(0.999999999, random()))
    )) : Number.POSITIVE_INFINITY;
  const homeFirstGoal = firstGoal(homeGoals);
  const awayFirstGoal = firstGoal(awayGoals);
  return {
    homeGoals,
    awayGoals,
    firstGoalSelection: homeFirstGoal === Number.POSITIVE_INFINITY &&
      awayFirstGoal === Number.POSITIVE_INFINITY
      ? 'NONE'
      : homeFirstGoal <= awayFirstGoal ? 'HOME' : 'AWAY'
  };
}

function ratingDelta(homeGoals: number, awayGoals: number): number {
  return homeGoals === awayGoals ? 0 : homeGoals > awayGoals ? 1 : -1;
}

export async function simulateVirtualFootballMatch(
  pool: Pool,
  input: { leagueCode: VirtualFootballLeagueCode; idempotencyKey: string },
  random: () => number = () => randomInt(0, 2 ** 32) / (2 ** 32)
): Promise<SimulatedMatch> {
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
  const requestHash = hashRequest({ leagueCode: input.leagueCode });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('vfs-request:' || $1))",
      [idempotencyKey]
    );
    const previousResult = await client.query<SimulatedMatch & { request_hash: string }>(
      `SELECT id, league_code, home_team, away_team, home_goals, away_goals,
              odds_wallet, simulated_at, request_hash
       FROM football_sim_matches_2627
       WHERE idempotency_key = $1`,
      [idempotencyKey]
    );
    const previous = previousResult.rows[0];
    if (previous) {
      if (previous.request_hash !== requestHash) {
        throw new DomainError('That simulation request key was already used for a different league.', 409);
      }
      await client.query('COMMIT');
      return previous;
    }

    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('vfs-league:' || $1))",
      [input.leagueCode]
    );
    const pairResult = await client.query<TeamPairRow>(
      `SELECT home.id AS home_id, home.team_name AS home_team, home.sim_rating AS home_rating,
              away.id AS away_id, away.team_name AS away_team, away.sim_rating AS away_rating
       FROM football_teams_2627 home
       JOIN football_teams_2627 away
         ON away.league_code = home.league_code AND away.id <> home.id
       WHERE home.league_code = $1
         AND NOT EXISTS (
           SELECT 1
           FROM football_sim_matches_2627 played
           WHERE played.league_code = home.league_code
             AND (
               (played.home_team = home.team_name AND played.away_team = away.team_name)
               OR (played.home_team = away.team_name AND played.away_team = home.team_name)
             )
         )
       ORDER BY random()
       LIMIT 1`,
      [input.leagueCode]
    );
    const pair = pairResult.rows[0];
    if (!pair) {
      throw new DomainError('No unplayed team pairings remain for this VFS league.', 409);
    }

    const score = simulateScore(pair.home_rating, pair.away_rating, random);
    const matchResult = await client.query<SimulatedMatch>(
      `INSERT INTO football_sim_matches_2627
         (league_code, home_team, away_team, home_goals, away_goals, idempotency_key, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, league_code, home_team, away_team, home_goals, away_goals, odds_wallet, simulated_at`,
      [
        input.leagueCode,
        pair.home_team,
        pair.away_team,
        score.homeGoals,
        score.awayGoals,
        idempotencyKey,
        requestHash
      ]
    );
    const match = matchResult.rows[0];
    if (!match) throw new Error('The virtual football match was not recorded.');

    const homeWin = score.homeGoals > score.awayGoals ? 1 : 0;
    const awayWin = score.awayGoals > score.homeGoals ? 1 : 0;
    const draw = score.homeGoals === score.awayGoals ? 1 : 0;
    const homePoints = homeWin * 3 + draw;
    const awayPoints = awayWin * 3 + draw;
    const homeRatingDelta = ratingDelta(score.homeGoals, score.awayGoals);
    const awayRatingDelta = homeRatingDelta === 0 ? 0 : -homeRatingDelta;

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
        pair.home_id,
        homeWin,
        draw,
        awayWin,
        homePoints,
        score.homeGoals,
        score.awayGoals,
        homeRatingDelta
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
        pair.away_id,
        awayWin,
        draw,
        homeWin,
        awayPoints,
        score.awayGoals,
        score.homeGoals,
        awayRatingDelta
      ]
    );

    await client.query('COMMIT');
    return match;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
