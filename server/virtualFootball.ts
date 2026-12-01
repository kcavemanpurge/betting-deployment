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
  'LIGUE1'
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
): { homeGoals: number; awayGoals: number } {
  if (!Number.isSafeInteger(homeRating) || !Number.isSafeInteger(awayRating)) {
    throw new Error('Team simulation ratings must be integers.');
  }
  const ratingDifference = homeRating - awayRating;
  const homeExpectedGoals = Math.max(0.2, Math.min(4, 1.45 + ratingDifference * 0.02));
  const awayExpectedGoals = Math.max(0.2, Math.min(4, 1.1 - ratingDifference * 0.02));
  return {
    homeGoals: poisson(homeExpectedGoals, random),
    awayGoals: poisson(awayExpectedGoals, random)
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
