import { randomInt } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import {
  DomainError,
  hashRequest
} from './settlement.js';
import type { VirtualFootballLeagueCode } from './virtualFootball.js';

export const ON_DEMAND_MATCH_DURATION_MS = 10 * 60_000;

export type OnDemandTeamSide = 'HOME' | 'AWAY';
export type OnDemandActionType = 'PASS' | 'DRIBBLE' | 'SHOT';
export type OnDemandActionOutcome =
  'COMPLETED' | 'INTERCEPTED' | 'BEAT_DEFENDER' | 'TACKLED' |
  'GOAL' | 'SAVED' | 'WIDE';

export interface OnDemandActionInput {
  playerNumber: number;
  actionType: OnDemandActionType;
  distanceM: number;
  requestKey: string;
}

interface OnDemandMatchRow extends QueryResultRow {
  match_id: string;
  league_code: string;
  league_name: string;
  home_team: string;
  away_team: string;
  status: 'RUNNING' | 'COMPLETED';
  home_goals: number;
  away_goals: number;
  started_at: Date;
  ends_at: Date;
  completed_at: Date | null;
  participant_side: OnDemandTeamSide | null;
  participant_count: number;
  can_join: boolean;
}

interface OnDemandActionRow extends QueryResultRow {
  action_id: string;
  match_id: string;
  team_side: OnDemandTeamSide;
  player_number: number;
  action_type: OnDemandActionType;
  distance_m: number;
  outcome: OnDemandActionOutcome;
  home_goals_after: number;
  away_goals_after: number;
  created_at: Date;
}

interface OnDemandTeamPairRow extends QueryResultRow {
  home_team_id: number;
  home_team: string;
  home_rating: number;
  away_team_id: number;
  away_team: string;
  away_rating: number;
}

export interface OnDemandFootballMatch {
  matchId: string;
  leagueCode: string;
  leagueName: string;
  homeTeam: string;
  awayTeam: string;
  status: 'RUNNING' | 'COMPLETED';
  homeGoals: number;
  awayGoals: number;
  startedAt: string;
  endsAt: string;
  completedAt: string | null;
  participantSide: OnDemandTeamSide | null;
  participantCount: number;
  canJoin: boolean;
  actions: Array<{
    actionId: string;
    side: OnDemandTeamSide;
    playerNumber: number;
    actionType: OnDemandActionType;
    distanceM: number;
    outcome: OnDemandActionOutcome;
    homeGoals: number;
    awayGoals: number;
    createdAt: string;
  }>;
}

function actionOutcome(
  actionType: OnDemandActionType,
  distanceM: number,
  sample: number
): OnDemandActionOutcome {
  if (!Number.isSafeInteger(sample) || sample < 0 || sample >= 10_000) {
    throw new Error('The on-demand simulation random source must be an integer in [0, 10000).');
  }
  const scaledDistance = (distanceM - 5) / 35;
  if (actionType === 'PASS') {
    const completionThreshold = Math.round((0.9 - scaledDistance * 0.26) * 10_000);
    return sample < completionThreshold ? 'COMPLETED' : 'INTERCEPTED';
  }
  if (actionType === 'DRIBBLE') {
    const successThreshold = Math.round((0.78 - scaledDistance * 0.2) * 10_000);
    return sample < successThreshold ? 'BEAT_DEFENDER' : 'TACKLED';
  }
  const goalThreshold = Math.round(Math.max(0.06, 0.38 - scaledDistance * 0.29) * 10_000);
  const savedThreshold = goalThreshold + 2_500;
  return sample < goalThreshold ? 'GOAL' : sample < savedThreshold ? 'SAVED' : 'WIDE';
}

async function expireCompletedMatches(client: PoolClient): Promise<void> {
  await client.query(
    `UPDATE vfs_on_demand_matches
     SET status = 'COMPLETED', completed_at = ends_at
     WHERE status = 'RUNNING' AND ends_at <= NOW()`
  );
}

async function selectMatches(
  client: PoolClient,
  userId: string | null,
  matchId?: string
): Promise<OnDemandFootballMatch[]> {
  const result = await client.query<OnDemandMatchRow>(
    `SELECT m.match_id, m.league_code, l.league_name,
            m.home_team, m.away_team, m.status,
            m.home_goals, m.away_goals, m.started_at, m.ends_at, m.completed_at,
            (SELECT p.team_side
             FROM vfs_on_demand_players p
             WHERE p.match_id = m.match_id AND p.firebase_uid = $1) AS participant_side,
            (SELECT COUNT(*)::INTEGER
             FROM vfs_on_demand_players p
             WHERE p.match_id = m.match_id) AS participant_count,
            (m.status = 'RUNNING' AND m.ends_at > NOW() AND NOT EXISTS (
              SELECT 1 FROM vfs_on_demand_players p
              WHERE p.match_id = m.match_id AND p.team_side = 'AWAY'
            )) AS can_join
     FROM vfs_on_demand_matches m
     JOIN football_leagues_2627 l ON l.league_code = m.league_code
     WHERE ($2::UUID IS NULL OR m.match_id = $2::UUID)
       AND ($2::UUID IS NOT NULL OR m.status = 'RUNNING'
            OR m.created_at >= NOW() - INTERVAL '1 day')
     ORDER BY CASE WHEN m.status = 'RUNNING' THEN 0 ELSE 1 END,
              m.started_at DESC
     LIMIT 40`,
    [userId, matchId ?? null]
  );
  const matches = result.rows;
  if (!matches.length) return [];

  const actionResult = await client.query<OnDemandActionRow>(
    `SELECT action_id, match_id, team_side, player_number, action_type,
            distance_m, outcome, home_goals_after, away_goals_after, created_at
     FROM (
       SELECT action_id, match_id, team_side, player_number, action_type,
              distance_m, outcome, home_goals_after, away_goals_after, created_at,
              ROW_NUMBER() OVER (PARTITION BY match_id ORDER BY created_at DESC, action_id DESC) AS action_rank
       FROM vfs_on_demand_actions
       WHERE match_id = ANY($1::UUID[])
     ) recent_actions
     WHERE action_rank <= 12
     ORDER BY match_id, created_at DESC, action_id DESC`,
    [matches.map((match) => match.match_id)]
  );
  const actionsByMatch = new Map<string, OnDemandFootballMatch['actions']>();
  for (const action of actionResult.rows) {
    const actions = actionsByMatch.get(action.match_id) ?? [];
    actions.push({
      actionId: action.action_id,
      side: action.team_side,
      playerNumber: action.player_number,
      actionType: action.action_type,
      distanceM: action.distance_m,
      outcome: action.outcome,
      homeGoals: action.home_goals_after,
      awayGoals: action.away_goals_after,
      createdAt: action.created_at.toISOString()
    });
    actionsByMatch.set(action.match_id, actions);
  }

  return matches.map((match) => ({
    matchId: match.match_id,
    leagueCode: match.league_code,
    leagueName: match.league_name,
    homeTeam: match.home_team,
    awayTeam: match.away_team,
    status: match.status,
    homeGoals: match.home_goals,
    awayGoals: match.away_goals,
    startedAt: match.started_at.toISOString(),
    endsAt: match.ends_at.toISOString(),
    completedAt: match.completed_at?.toISOString() ?? null,
    participantSide: match.participant_side,
    participantCount: match.participant_count,
    canJoin: match.can_join,
    actions: actionsByMatch.get(match.match_id) ?? []
  }));
}

export async function listOnDemandFootballMatches(
  pool: Pool,
  userId: string | null
): Promise<{ serverEpochMs: number; matches: OnDemandFootballMatch[] }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await expireCompletedMatches(client);
    const matches = await selectMatches(client, userId);
    await client.query('COMMIT');
    return { serverEpochMs: Date.now(), matches };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function createOnDemandFootballMatch(
  pool: Pool,
  input: {
    userId: string;
    leagueCode: VirtualFootballLeagueCode;
    requestKey: string;
  }
): Promise<OnDemandFootballMatch> {
  const requestHash = hashRequest({ leagueCode: input.leagueCode });
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('vfs-on-demand-create:' || $1))",
      [`${input.userId}:${input.requestKey}`]
    );
    const previousResult = await client.query<{ match_id: string; create_request_hash: string }>(
      `SELECT match_id, create_request_hash
       FROM vfs_on_demand_matches
       WHERE created_by = $1 AND create_request_key = $2`,
      [input.userId, input.requestKey]
    );
    const previous = previousResult.rows[0];
    if (previous) {
      if (previous.create_request_hash !== requestHash) {
        throw new DomainError('That request key was already used to start a different league match.', 409);
      }
      await expireCompletedMatches(client);
      const matches = await selectMatches(client, input.userId, previous.match_id);
      await client.query('COMMIT');
      committed = true;
      const match = matches[0];
      if (!match) throw new Error('The on-demand match could not be loaded.');
      return match;
    }

    const pairResult = await client.query<OnDemandTeamPairRow>(
      `SELECT home.id AS home_team_id, home.team_name AS home_team,
              home.sim_rating AS home_rating,
              away.id AS away_team_id, away.team_name AS away_team,
              away.sim_rating AS away_rating
       FROM football_teams_2627 home
       JOIN football_teams_2627 away
         ON away.league_code = home.league_code AND away.id <> home.id
       WHERE home.league_code = $1
       ORDER BY random()
       LIMIT 1`,
      [input.leagueCode]
    );
    const pair = pairResult.rows[0];
    if (!pair) throw new DomainError('No teams are available for this league.', 409);

    const inserted = await client.query<{ match_id: string }>(
      `INSERT INTO vfs_on_demand_matches
        (league_code, home_team_id, away_team_id, home_team, away_team,
         home_rating, away_rating, created_by, create_request_key,
         create_request_hash, status, ends_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
               'RUNNING', NOW() + ($11 * INTERVAL '1 millisecond'))
       RETURNING match_id`,
      [
        input.leagueCode,
        pair.home_team_id,
        pair.away_team_id,
        pair.home_team,
        pair.away_team,
        pair.home_rating,
        pair.away_rating,
        input.userId,
        input.requestKey,
        requestHash,
        ON_DEMAND_MATCH_DURATION_MS
      ]
    );
    const matchId = inserted.rows[0]?.match_id;
    if (!matchId) throw new Error('The on-demand match was not created.');
    await client.query(
      `INSERT INTO vfs_on_demand_players (match_id, firebase_uid, team_side)
       VALUES ($1, $2, 'HOME')`,
      [matchId, input.userId]
    );
    await client.query('COMMIT');
    committed = true;

    const matches = await selectMatches(client, input.userId, matchId);
    const match = matches[0];
    if (!match) throw new Error('The on-demand match could not be loaded.');
    return match;
  } catch (error) {
    if (!committed) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function joinOnDemandFootballMatch(
  pool: Pool,
  input: { userId: string; matchId: string }
): Promise<OnDemandFootballMatch> {
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query('BEGIN');
    const matchResult = await client.query<{
      status: 'RUNNING' | 'COMPLETED';
      ends_at: Date;
    }>(
      `SELECT status, ends_at
       FROM vfs_on_demand_matches
       WHERE match_id = $1
       FOR UPDATE`,
      [input.matchId]
    );
    const match = matchResult.rows[0];
    if (!match) throw new DomainError('On-demand match not found.', 404);
    if (match.status !== 'RUNNING' || match.ends_at.getTime() <= Date.now()) {
      if (match.status === 'RUNNING') {
        await client.query(
          `UPDATE vfs_on_demand_matches
           SET status = 'COMPLETED', completed_at = ends_at
           WHERE match_id = $1`,
          [input.matchId]
        );
        await client.query('COMMIT');
        committed = true;
      }
      throw new DomainError('This on-demand match has finished.', 409);
    }
    const existing = await client.query<{ team_side: OnDemandTeamSide }>(
      `SELECT team_side FROM vfs_on_demand_players
       WHERE match_id = $1 AND firebase_uid = $2`,
      [input.matchId, input.userId]
    );
    if (!existing.rows[0]) {
      const awayPlayer = await client.query(
        `SELECT 1 FROM vfs_on_demand_players
         WHERE match_id = $1 AND team_side = 'AWAY'`,
        [input.matchId]
      );
      if (awayPlayer.rowCount) throw new DomainError('The opposing player has already joined this match.', 409);
      await client.query(
        `INSERT INTO vfs_on_demand_players (match_id, firebase_uid, team_side)
         VALUES ($1, $2, 'AWAY')`,
        [input.matchId, input.userId]
      );
    }
    await client.query('COMMIT');
    committed = true;
    const matches = await selectMatches(client, input.userId, input.matchId);
    const joinedMatch = matches[0];
    if (!joinedMatch) throw new Error('The joined on-demand match could not be loaded.');
    return joinedMatch;
  } catch (error) {
    if (!committed) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function submitOnDemandFootballAction(
  pool: Pool,
  input: {
    userId: string;
    matchId: string;
  } & OnDemandActionInput,
  random: () => number = () => randomInt(0, 10_000)
): Promise<OnDemandFootballMatch> {
  const requestHash = hashRequest({
    playerNumber: input.playerNumber,
    actionType: input.actionType,
    distanceM: input.distanceM
  });
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('vfs-on-demand-action:' || $1))",
      [`${input.matchId}:${input.userId}:${input.requestKey}`]
    );
    const previousResult = await client.query<{
      request_hash: string;
    }>(
      `SELECT request_hash
       FROM vfs_on_demand_actions
       WHERE match_id = $1 AND firebase_uid = $2 AND request_key = $3`,
      [input.matchId, input.userId, input.requestKey]
    );
    const previous = previousResult.rows[0];
    if (previous) {
      if (previous.request_hash !== requestHash) {
        throw new DomainError('That action request key was already used for a different play.', 409);
      }
      await expireCompletedMatches(client);
      await client.query('COMMIT');
      committed = true;
      const matches = await selectMatches(client, input.userId, input.matchId);
      const match = matches[0];
      if (!match) throw new Error('The on-demand match could not be loaded.');
      return match;
    }

    const matchResult = await client.query<{
      status: 'RUNNING' | 'COMPLETED';
      ends_at: Date;
      home_goals: number;
      away_goals: number;
    }>(
      `SELECT status, ends_at, home_goals, away_goals
       FROM vfs_on_demand_matches
       WHERE match_id = $1
       FOR UPDATE`,
      [input.matchId]
    );
    const match = matchResult.rows[0];
    if (!match) throw new DomainError('On-demand match not found.', 404);
    if (match.status !== 'RUNNING' || match.ends_at.getTime() <= Date.now()) {
      if (match.status === 'RUNNING') {
        await client.query(
          `UPDATE vfs_on_demand_matches
           SET status = 'COMPLETED', completed_at = ends_at
           WHERE match_id = $1`,
          [input.matchId]
        );
        await client.query('COMMIT');
        committed = true;
      }
      throw new DomainError('This on-demand match has finished.', 409);
    }

    const participantResult = await client.query<{ team_side: OnDemandTeamSide }>(
      `SELECT team_side FROM vfs_on_demand_players
       WHERE match_id = $1 AND firebase_uid = $2
       FOR UPDATE`,
      [input.matchId, input.userId]
    );
    const participant = participantResult.rows[0];
    if (!participant) throw new DomainError('Join this on-demand match before playing.', 403);

    const outcome = actionOutcome(input.actionType, input.distanceM, random());
    const scored = input.actionType === 'SHOT' && outcome === 'GOAL';
    const scoreResult = await client.query<{ home_goals: number; away_goals: number }>(
      `UPDATE vfs_on_demand_matches
       SET home_goals = home_goals + CASE WHEN $2 AND $3 = 'HOME' THEN 1 ELSE 0 END,
           away_goals = away_goals + CASE WHEN $2 AND $3 = 'AWAY' THEN 1 ELSE 0 END
       WHERE match_id = $1
       RETURNING home_goals, away_goals`,
      [input.matchId, scored, participant.team_side]
    );
    const score = scoreResult.rows[0];
    if (!score) throw new Error('The on-demand match score was not updated.');
    await client.query(
      `INSERT INTO vfs_on_demand_actions
        (match_id, firebase_uid, team_side, player_number, action_type,
         distance_m, outcome, home_goals_after, away_goals_after,
         request_key, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        input.matchId,
        input.userId,
        participant.team_side,
        input.playerNumber,
        input.actionType,
        input.distanceM,
        outcome,
        score.home_goals,
        score.away_goals,
        input.requestKey,
        requestHash
      ]
    );
    await client.query('COMMIT');
    committed = true;

    const matches = await selectMatches(client, input.userId, input.matchId);
    const updatedMatch = matches[0];
    if (!updatedMatch) throw new Error('The on-demand match could not be loaded.');
    return updatedMatch;
  } catch (error) {
    if (!committed) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
