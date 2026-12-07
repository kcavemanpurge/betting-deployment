import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from 'express';
import express from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { isSupportedVerifiedIdentity } from './authIdentity.js';
import type { Pool, PoolClient } from 'pg';
import { z, ZodError } from 'zod';
import { AdminPushService } from './adminPushService.js';
import {
  cashoutFootballWager,
  cashoutAviatorWager,
  casinoGameCodes,
  DomainError,
  ensureCasinoGameRounds,
  ensureUser,
  formatUnits,
  parseUnits,
  placeCasinoGameWager,
  placeAviatorWager,
  placeFootballAccumulator,
  placeFootballWager,
  placeVirtualFootballAccumulator,
  placeVirtualFootballWager,
  settleFootballFixture,
  validateIdempotencyKey
} from './settlement.js';
import {
  approveWithdrawalRequest,
  rejectWithdrawalRequest,
  requestWithdrawal,
  usdtRawUnits
} from './withdrawals.js';
import type { PublicAviatorRound } from './aviatorWorker.js';
import { supportedLeagues } from './footballFeedWorker.js';
import { virtualFootballLeagues } from './virtualFootball.js';
import {
  createOnDemandFootballMatch,
  joinOnDemandFootballMatch,
  listOnDemandFootballMatches,
  submitOnDemandFootballAction
} from './onDemandFootball.js';
import {
  decryptKycDocument,
  encryptKycDocument,
  isAllowedKycMimeType
} from './accountVerification.js';
import { workerHealth } from './workerHealth.js';

declare global {
  namespace Express {
    interface Request {
      sovereignIdentity?: {
        uid: string;
        email: string;
        admin: boolean;
      };
    }
  }
}

export type TokenVerifier = (token: string) => Promise<DecodedIdToken>;

const footballWagerSchema = z.object({
  marketId: z.string().uuid(),
  stake: z.string().max(32)
}).strict();

const aviatorWagerSchema = z.object({
  roundId: z.string().uuid(),
  stake: z.string().max(32),
  autoCashout: z.string().max(32).optional()
}).strict();

const cashoutSchema = z.object({
  wagerId: z.string().uuid()
}).strict();

const withdrawalSchema = z.object({
  amount: z.string().max(32),
  destinationAddress: z.string().min(32).max(44)
}).strict();
const withdrawalRejectionSchema = z.object({
  reason: z.string().trim().min(1).max(500)
}).strict();
const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url().max(2048)
}).strict();
const accountProfileSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/)
}).strict();
const kycReviewSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  reviewNote: z.string().trim().max(500).optional()
}).strict();

const footballSettlementSchema = z.object({
  fixtureId: z.string().uuid(),
  homeGoals: z.number().int().min(0).max(999),
  awayGoals: z.number().int().min(0).max(999)
}).strict();

const virtualFootballWagerSchema = z.object({
  roundId: z.string().uuid(),
  marketId: z.string().uuid(),
  stake: z.string().max(32)
}).strict();
const virtualFootballAccumulatorSchema = z.object({
  selections: z.array(z.object({
    roundId: z.string().uuid(),
    marketId: z.string().uuid()
  }).strict()).min(2).max(50),
  stake: z.string().max(32)
}).strict();
const casinoGameWagerSchema = z.object({
  gameCode: z.enum(casinoGameCodes),
  roundId: z.string().uuid(),
  selectionKey: z.string().min(1).max(20),
  stake: z.string().max(32),
  targetMultiplier: z.string().max(16).optional()
}).strict();
const footballAccumulatorSchema = z.object({
  selections: z.array(z.object({
    fixtureId: z.string().uuid(),
    marketId: z.string().uuid()
  }).strict()).min(2).max(50),
  stake: z.string().max(32)
}).strict();
const onDemandMatchSchema = z.object({
  leagueCode: z.enum(virtualFootballLeagues)
}).strict();
const onDemandActionSchema = z.object({
  playerNumber: z.number().int().min(1).max(11),
  actionType: z.enum(['PASS', 'DRIBBLE', 'SHOT']),
  distanceM: z.number().int().refine((value) =>
    value >= 5 && value <= 40 && value % 5 === 0,
  'Play distance must be a value from 5 to 40 metres in 5 metre steps.')
}).strict();

function marketSelectionLabel(
  marketKey: string,
  selectionKey: string,
  line: string | null,
  teamKey: string | null,
  homeTeam: string,
  awayTeam: string
): string {
  const teamName = teamKey === 'HOME' ? homeTeam : teamKey === 'AWAY' ? awayTeam : '';
  const formattedLine = line === null ? '' : String(Number(line));
  if (marketKey === 'TOTALS') return `${selectionKey} ${formattedLine}`;
  if (marketKey === 'TEAM_TOTALS') return `${teamName} ${selectionKey} ${formattedLine}`;
  if (marketKey === 'SPREADS') {
    const handicap = line === null ? '' : `${Number(line) > 0 ? '+' : ''}${formattedLine}`;
    return `${teamName} ${handicap}`.trim();
  }
  if (marketKey === 'BOTH_TEAMS_SCORE') return `Both teams score · ${selectionKey}`;
  if (marketKey === 'NEXT_GOAL') {
    return ({
      HOME: `${homeTeam} score first`,
      AWAY: `${awayTeam} score first`,
      NONE: 'No goal'
    } as Record<string, string>)[selectionKey] ?? selectionKey;
  }
  if (marketKey === 'CORRECT_SCORE') {
    return selectionKey === 'OTHER' ? 'Any other score' : selectionKey.replace('_', ' — ');
  }
  if (marketKey === 'DOUBLE_CHANCE') {
    return ({
      HOME_DRAW: `${homeTeam} or Draw`,
      HOME_AWAY: `${homeTeam} or ${awayTeam}`,
      DRAW_AWAY: `Draw or ${awayTeam}`
    } as Record<string, string>)[selectionKey] ?? selectionKey;
  }
  if (marketKey === 'DRAW_NO_BET') return `${teamName || selectionKey} · Draw no bet`;
  return selectionKey === 'HOME' ? homeTeam : selectionKey === 'AWAY' ? awayTeam : selectionKey;
}

const bearerValue = (req: Request): string | null => {
  const header = req.get('authorization');
  if (!header) return null;
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  if (!match) throw new DomainError('Authorization header must use a Bearer token.', 401);
  return match[1] ?? null;
};

function authenticate(verifyToken: TokenVerifier, optional = false, adminOnly = false): RequestHandler {
  return async (req, _res, next) => {
    try {
      const token = bearerValue(req);
      if (!token && optional) return next();
      if (!token) throw new DomainError('Sign in to continue.', 401);

      let claims: DecodedIdToken;
      try {
        claims = await verifyToken(token);
      } catch {
        throw new DomainError('Sign-in could not be verified.', 401);
      }
      if (!claims.uid || !claims.email || !isSupportedVerifiedIdentity({
        uid: claims.uid,
        email: claims.email,
        emailVerified: claims.email_verified,
        signInProvider: claims.firebase?.sign_in_provider
      })) {
        throw new DomainError('Use a Google or email/password account with verified email to continue.', 403);
      }
      const identity = {
        uid: claims.uid,
        email: claims.email,
        admin: claims.admin === true
      };
      if (adminOnly && !identity.admin) throw new DomainError('Administrator access is required.', 403);
      req.sovereignIdentity = identity;
      next();
    } catch (error) {
      next(error);
    }
  };
}

function identityFrom(req: Request): { uid: string; email: string; admin: boolean } {
  if (!req.sovereignIdentity) throw new DomainError('Sign in to continue.', 401);
  return req.sovereignIdentity;
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new DomainError(result.error.issues[0]?.message ?? 'Invalid request body.', 400);
  return result.data;
}

async function currentPublicRound(pool: Pool): Promise<PublicAviatorRound | null> {
  const result = await pool.query<{
    round_id: string;
    status: 'BETTING' | 'RUNNING' | 'CRASHED';
    seed_hash: string;
    seed_reveal: string | null;
    crash_multiplier_x10000: string;
    current_multiplier_x10000: string;
    betting_closes_at: Date;
    started_at: Date | null;
  }>(
    `SELECT round_id, status, seed_hash, seed_reveal, crash_multiplier_x10000,
            current_multiplier_x10000, betting_closes_at, started_at
     FROM aviator_rounds
     ORDER BY CASE WHEN status IN ('BETTING', 'RUNNING') THEN 0 ELSE 1 END, created_at DESC
     LIMIT 1`
  );
  const row = result.rows[0];
  if (!row) return null;
  const round: PublicAviatorRound = {
    roundId: row.round_id,
    status: row.status,
    multiplier: formatUnits(row.current_multiplier_x10000),
    bettingClosesAt: row.betting_closes_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    crashCommitment: row.seed_hash
  };
  if (row.status === 'CRASHED') {
    round.crashMultiplier = formatUnits(row.crash_multiplier_x10000);
    round.seedReveal = row.seed_reveal ?? undefined;
  }
  return round;
}

const publicErrorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  if (error instanceof DomainError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  if (error && typeof error === 'object' && 'type' in error &&
      error.type === 'entity.too.large') {
    res.status(413).json({ error: 'Identity documents must be no larger than 5 MB.' });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({ error: error.issues[0]?.message ?? 'Invalid request.' });
    return;
  }
  console.error('[API] Request failed.', error);
  res.status(500).json({ error: 'The request could not be completed.' });
};

export function createApiRouter(
  pool: Pool,
  verifyToken: TokenVerifier,
  getGrowthRate: () => number,
  pushService: AdminPushService,
  notifyWithdrawalCreated: (withdrawalId: string, createdAt: string) => Promise<void>
): Router {
  const router = Router();

  router.get('/admin/operations/health', authenticate(verifyToken, false, true), async (_req, res) => {
    let database: { status: 'healthy' | 'unavailable'; latencyMs: number | null } = {
      status: 'healthy',
      latencyMs: null
    };
    try {
      const startedAt = Date.now();
      await pool.query('SELECT 1');
      database.latencyMs = Date.now() - startedAt;
    } catch (error) {
      database = { status: 'unavailable', latencyMs: null };
      console.error(
        '[ADMIN OPERATIONS] Database health check failed.',
        error instanceof Error ? error.name : 'UnknownError'
      );
    }

    const workers = workerHealth.snapshot();
    const degraded = database.status !== 'healthy' ||
      workers.some((worker) => worker.state === 'DEGRADED' || worker.state === 'DISABLED');
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: degraded ? 'degraded' : 'healthy',
      checkedAt: new Date().toISOString(),
      database,
      workers
    });
  });

  router.get('/state', authenticate(verifyToken, true), async (req, res, next) => {
    try {
      const fixtureResult = await pool.query<{
        fixture_id: string;
        league: string;
        sport: string;
        home_team: string;
        away_team: string;
        status: string;
        starts_at: Date | null;
        match_clock: string | null;
        home_score: number | null;
        away_score: number | null;
        markets: Array<{
          market_id: string;
          market_key: string;
          selection_key: string;
          line_x10000: string | null;
          team_key: string | null;
          odds_x10000: string;
          status: string;
        }>;
      }>(
        `SELECT f.fixture_id, f.league, f.sport, f.home_team, f.away_team, f.status,
                f.starts_at, f.match_clock, f.home_score, f.away_score,
                COALESCE(
                  json_agg(json_build_object(
                    'market_id', m.market_id,
                    'market_key', m.market_key,
                    'selection_key', m.selection_key,
                    'line_x10000', m.line_x10000::TEXT,
                    'team_key', m.team_key,
                    'odds_x10000', m.odds_x10000::TEXT,
                    'status', m.status
                  ) ORDER BY m.selection_key) FILTER (WHERE m.market_id IS NOT NULL),
                  '[]'::json
                ) AS markets
         FROM visual_football_fixtures f
         LEFT JOIN football_markets m
           ON m.fixture_id = f.fixture_id AND m.status = 'OPEN'
              AND m.updated_at >= NOW() - INTERVAL '15 minutes'
         WHERE f.status IN ('SCHEDULED', 'LIVE')
           AND NOT EXISTS (
             SELECT 1 FROM football_event_snapshots completed
             WHERE completed.provider_event_id = f.provider_event_id
               AND completed.snapshot_source = 'SCORES'
               AND completed.status = 'COMPLETED'
           )
           AND (
             (f.status = 'LIVE' AND f.starts_at >= NOW() - INTERVAL '6 hours'
               AND f.updated_at >= NOW() - INTERVAL '15 minutes')
             OR (f.status = 'SCHEDULED' AND (f.starts_at IS NULL OR f.starts_at >= NOW()))
           )
         GROUP BY f.fixture_id
         ORDER BY f.starts_at NULLS LAST, f.created_at`
      );
      const events = fixtureResult.rows.map((fixture) => {
        const marketOdds = fixture.markets.map((market) => ({
          market_id: market.market_id,
          market_key: market.market_key,
          selection_key: market.selection_key,
          line: market.line_x10000 === null ? null : formatUnits(market.line_x10000),
          team_key: market.team_key,
          label: marketSelectionLabel(
            market.market_key,
            market.selection_key,
            market.line_x10000 === null ? null : formatUnits(market.line_x10000),
            market.team_key,
            fixture.home_team,
            fixture.away_team
          ),
          odds: formatUnits(market.odds_x10000),
          status: market.status
        }));
        return {
          event_id: fixture.fixture_id,
          fixture_id: fixture.fixture_id,
          league: fixture.league,
          sport: fixture.sport,
          home_team: fixture.home_team,
          away_team: fixture.away_team,
          status: fixture.status,
          starts_at: fixture.starts_at?.toISOString() ?? null,
          match_clock: fixture.match_clock,
          score: fixture.home_score === null || fixture.away_score === null
            ? null
            : { home: fixture.home_score, away: fixture.away_score },
          market_odds: marketOdds
        };
      });
      const crashHistoryResult = await pool.query<{
        crash_multiplier_x10000: string;
        crashed_at: Date;
      }>(
        `SELECT crash_multiplier_x10000, crashed_at
         FROM aviator_rounds
         WHERE status = 'CRASHED' AND crashed_at IS NOT NULL
         ORDER BY crashed_at DESC
         LIMIT 10`
      );

      const response: Record<string, unknown> = {
        server_epoch_ms: Date.now(),
        feed_status: events.length ? 'LIVE' : 'EMPTY',
        sql_synced: true,
        sport_catalog: supportedLeagues.map(({ key, name, sport }) => ({
          league_key: key,
          league: name,
          sport
        })),
        events,
        aviator_round: await currentPublicRound(pool),
        aviator_crash_history: crashHistoryResult.rows.map((round) => ({
          multiplier: formatUnits(round.crash_multiplier_x10000),
          crashed_at: round.crashed_at.toISOString()
        }))
      };
      if (req.sovereignIdentity) {
        const user = await ensureUser(pool, req.sovereignIdentity);
        response.account = {
          promo_balance: formatUnits(user.promo_balance),
          withdrawable_balance: formatUnits(user.withdrawable_balance)
        };
        const wagers = await pool.query<{
          wager_id: string;
          status: string;
          round_id: string | null;
          queued_after_round_id: string | null;
          stake_units: string;
          auto_cashout_x10000: string | null;
        }>(
          `SELECT wager_id, status, round_id, queued_after_round_id,
                  stake_units, auto_cashout_x10000
           FROM wagers
           WHERE user_id = $1 AND wager_type = 'AVIATOR' AND status IN ('OPEN', 'QUEUED')
           ORDER BY placed_at DESC`,
          [user.firebase_uid]
        );
        response.aviator_wagers = wagers.rows.map((wager) => ({
          wager_id: wager.wager_id,
          status: wager.status,
          round_id: wager.round_id,
          queued_after_round_id: wager.queued_after_round_id,
          stake: formatUnits(wager.stake_units),
          auto_cashout_x10000: wager.auto_cashout_x10000
        }));
      }
      res.json(response);
    } catch (error) {
      next(error);
    }
  });

  router.get('/vfs/state', async (_req, res, next) => {
    try {
      const leagueResult = await pool.query<{
        league_code: string;
        league_name: string;
        country: string;
        season: string;
        team_count: number;
        teams: Array<{
          id: number;
          team_name: string;
          table_position: number;
          sim_rating: number;
          sim_wins: number;
          sim_draws: number;
          sim_losses: number;
          sim_points: number;
          sim_goals_for: number;
          sim_goals_against: number;
        }>;
      }>(
        `WITH ranked_teams AS (
           SELECT id, league_code, team_name, sim_rating, sim_wins, sim_draws,
                  sim_losses, sim_points, sim_goals_for, sim_goals_against,
                  ROW_NUMBER() OVER (
                    PARTITION BY league_code
                    ORDER BY sim_points DESC,
                             sim_goals_for - sim_goals_against DESC,
                             sim_goals_for DESC,
                             team_name
                  ) AS table_position
           FROM football_teams_2627
         )
         SELECT l.league_code, l.league_name, l.country, l.season,
                COUNT(t.id)::INTEGER AS team_count,
                COALESCE(
                  json_agg(json_build_object(
                    'id', t.id,
                    'team_name', t.team_name,
                    'table_position', t.table_position,
                    'sim_rating', t.sim_rating,
                    'sim_wins', t.sim_wins,
                    'sim_draws', t.sim_draws,
                    'sim_losses', t.sim_losses,
                    'sim_points', t.sim_points,
                    'sim_goals_for', t.sim_goals_for,
                    'sim_goals_against', t.sim_goals_against
                  ) ORDER BY t.table_position) FILTER (WHERE t.id IS NOT NULL),
                  '[]'::json
                ) AS teams
         FROM football_leagues_2627 l
         LEFT JOIN ranked_teams t ON t.league_code = l.league_code
         GROUP BY l.league_code
         ORDER BY l.league_name`
      );
      const roundsResult = await pool.query<{
        round_id: string;
        matchday_id: string;
        matchday_number: number;
        league_code: string;
        league_name: string;
        home_team: string;
        away_team: string;
        status: 'BETTING' | 'RUNNING' | 'SETTLED';
        home_odds_x10000: string;
        draw_odds_x10000: string;
        away_odds_x10000: string;
        betting_closes_at: Date;
        started_at: Date | null;
        settles_at: Date | null;
        settled_at: Date | null;
        home_goals: number | null;
        away_goals: number | null;
        result_selection: 'HOME' | 'DRAW' | 'AWAY' | null;
        markets: Array<{
          vfs_market_id: string;
          market_key: string;
          selection_key: string;
          line_x10000: string | null;
          team_key: string | null;
          odds_x10000: string;
          status: string;
        }>;
      }>(
        `WITH recent_settled AS (
           SELECT recent.round_id
           FROM football_leagues_2627 league
           CROSS JOIN LATERAL (
             SELECT round_id
             FROM vfs_rounds
             WHERE league_code = league.league_code
               AND status = 'SETTLED'
               AND settled_at >= NOW() - INTERVAL '1 day'
             ORDER BY settled_at DESC, round_id
             LIMIT 20
           ) recent
         )
         SELECT r.round_id, r.matchday_id, r.matchday_number,
                r.league_code, l.league_name, r.home_team, r.away_team,
                r.status, r.home_odds_x10000, r.draw_odds_x10000, r.away_odds_x10000,
                r.betting_closes_at, r.started_at, r.settles_at, r.settled_at,
                r.home_goals, r.away_goals, r.result_selection,
                COALESCE(vm.markets, '[]'::json) AS markets
         FROM vfs_rounds r
         JOIN football_leagues_2627 l ON l.league_code = r.league_code
         LEFT JOIN LATERAL (
           SELECT json_agg(json_build_object(
             'vfs_market_id', m.vfs_market_id,
             'market_key', m.market_key,
             'selection_key', m.selection_key,
             'line_x10000', m.line_x10000::TEXT,
             'team_key', m.team_key,
             'odds_x10000', m.odds_x10000::TEXT,
             'status', m.status
           ) ORDER BY m.market_key, m.line_x10000 NULLS FIRST, m.team_key, m.selection_key) AS markets
           FROM vfs_markets m
           WHERE m.round_id = r.round_id AND r.status IN ('BETTING', 'RUNNING')
         ) vm ON TRUE
         LEFT JOIN recent_settled recent ON recent.round_id = r.round_id
         WHERE r.status IN ('BETTING', 'RUNNING')
            OR (r.status = 'SETTLED' AND recent.round_id IS NOT NULL)
         ORDER BY CASE WHEN r.status IN ('BETTING', 'RUNNING') THEN 0 ELSE 1 END,
                  r.league_code, r.matchday_number, r.betting_closes_at, r.home_team
         LIMIT 700`
      );
      res.json({
        server_epoch_ms: Date.now(),
        leagues: leagueResult.rows,
        rounds: roundsResult.rows.map((round) => ({
          round_id: round.round_id,
          matchday_id: round.matchday_id,
          matchday_number: round.matchday_number,
          league_code: round.league_code,
          league_name: round.league_name,
          home_team: round.home_team,
          away_team: round.away_team,
          status: round.status,
          home_odds: formatUnits(round.home_odds_x10000),
          draw_odds: formatUnits(round.draw_odds_x10000),
          away_odds: formatUnits(round.away_odds_x10000),
          betting_closes_at: round.betting_closes_at.toISOString(),
          started_at: round.started_at?.toISOString() ?? null,
          settles_at: round.settles_at?.toISOString() ?? null,
          settled_at: round.settled_at?.toISOString() ?? null,
          home_goals: round.home_goals,
          away_goals: round.away_goals,
          result_selection: round.result_selection,
          markets: round.markets.map((market) => ({
            market_id: market.vfs_market_id,
            market_key: market.market_key,
            selection_key: market.selection_key,
            line: market.line_x10000 === null ? null : formatUnits(market.line_x10000),
            team_key: market.team_key,
            odds: formatUnits(market.odds_x10000),
            status: market.status
          }))
        }))
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/vfs/on-demand', authenticate(verifyToken, true), async (req, res, next) => {
    try {
      res.json(await listOnDemandFootballMatches(
        pool,
        req.sovereignIdentity?.uid ?? null
      ));
    } catch (error) {
      next(error);
    }
  });

  router.post('/vfs/on-demand', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(onDemandMatchSchema, req.body);
      await ensureUser(pool, identity);
      const match = await createOnDemandFootballMatch(pool, {
        userId: identity.uid,
        leagueCode: body.leagueCode,
        requestKey: validateIdempotencyKey(req.get('Idempotency-Key'))
      });
      res.status(201).json({ match });
    } catch (error) {
      next(error);
    }
  });

  router.post('/vfs/on-demand/:matchId/join', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const matchId = z.string().uuid().parse(req.params.matchId);
      await ensureUser(pool, identity);
      const match = await joinOnDemandFootballMatch(pool, {
        userId: identity.uid,
        matchId
      });
      res.json({ match });
    } catch (error) {
      next(error);
    }
  });

  router.post('/vfs/on-demand/:matchId/actions', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const matchId = z.string().uuid().parse(req.params.matchId);
      const body = parseBody(onDemandActionSchema, req.body);
      await ensureUser(pool, identity);
      const match = await submitOnDemandFootballAction(pool, {
        userId: identity.uid,
        matchId,
        playerNumber: body.playerNumber,
        actionType: body.actionType,
        distanceM: body.distanceM,
        requestKey: validateIdempotencyKey(req.get('Idempotency-Key'))
      });
      res.json({ match });
    } catch (error) {
      next(error);
    }
  });

  router.get('/wallet/me', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const user = await ensureUser(pool, identity);
      res.json({
        firebase_uid: user.firebase_uid,
        email: user.email,
        promo_balance: formatUnits(user.promo_balance),
        withdrawable_balance: formatUnits(user.withdrawable_balance)
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/account/me', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const user = await ensureUser(pool, identity);
      const [profileResult, verificationResult] = await Promise.all([
        pool.query<{
          first_name: string;
          last_name: string;
          country_code: string;
        }>(
          `SELECT first_name, last_name, country_code
           FROM account_profiles WHERE firebase_uid = $1`,
          [identity.uid]
        ),
        pool.query<{
          submission_id: string;
          country_code: string;
          document_type: string;
          status: string;
          review_note: string | null;
          updated_at: Date;
        }>(
          `SELECT submission_id, country_code, document_type, status, review_note, updated_at
           FROM kyc_submissions
           WHERE firebase_uid = $1
           ORDER BY created_at DESC
           LIMIT 1`,
          [identity.uid]
        )
      ]);
      const profile = profileResult.rows[0];
      const verification = verificationResult.rows[0];
      res.json({
        profile: profile
          ? {
              firstName: profile.first_name,
              lastName: profile.last_name,
              email: user.email,
              countryCode: profile.country_code
            }
          : null,
        kycStatus: verification?.status ?? 'NOT_SUBMITTED',
        kycCountryCode: verification?.country_code ?? null,
        kycDocumentType: verification?.document_type ?? null,
        kycReviewNote: verification?.status === 'REJECTED' ? verification.review_note : null,
        kycUpdatedAt: verification?.updated_at.toISOString() ?? null,
        isAdmin: identity.admin
      });
    } catch (error) {
      next(error);
    }
  });

  router.put('/account/profile', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(accountProfileSchema, req.body);
      await ensureUser(pool, identity);
      const result = await pool.query(
        `INSERT INTO account_profiles
          (firebase_uid, first_name, last_name, country_code)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (firebase_uid) DO UPDATE
           SET first_name = EXCLUDED.first_name,
               last_name = EXCLUDED.last_name,
               country_code = EXCLUDED.country_code,
               updated_at = NOW()`,
        [identity.uid, body.firstName, body.lastName, body.countryCode]
      );
      res.json({ saved: result.rowCount === 1 });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/account/kyc/document',
    authenticate(verifyToken),
    express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '5mb' }),
    async (req, res, next) => {
      let client: PoolClient | undefined;
      let transactionStarted = false;
      try {
        const identity = identityFrom(req);
        const mimeType = (req.get('content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
        const countryCode = (req.get('x-kyc-country') ?? '').trim().toUpperCase();
        const documentType = req.get('x-kyc-document-type') ?? '';
        if (!isAllowedKycMimeType(mimeType)) {
          throw new DomainError('Upload a JPEG, PNG, or PDF government-issued ID.', 400);
        }
        if (!/^[A-Z]{2}$/.test(countryCode) ||
            !['PASSPORT', 'NATIONAL_ID', 'DRIVERS_LICENSE'].includes(documentType)) {
          throw new DomainError('Choose a valid issuing country and document type.', 400);
        }
        if (!Buffer.isBuffer(req.body) || req.body.length < 1 || req.body.length > 5 * 1024 * 1024) {
          throw new DomainError('The identity document must be between 1 byte and 5 MB.', 400);
        }
        const document = encryptKycDocument(req.body);

        client = await pool.connect();
        await client.query('BEGIN');
        transactionStarted = true;
        await client.query("SELECT pg_advisory_xact_lock(hashtext('kyc:' || $1))", [identity.uid]);
        const profile = await client.query(
          `SELECT 1 FROM account_profiles WHERE firebase_uid = $1 FOR UPDATE`,
          [identity.uid]
        );
        if (!profile.rowCount) {
          throw new DomainError('Save your account profile before submitting identity verification.', 409);
        }
        const latest = await client.query<{ status: string }>(
          `SELECT status FROM kyc_submissions
           WHERE firebase_uid = $1
           ORDER BY created_at DESC
           LIMIT 1
           FOR UPDATE`,
          [identity.uid]
        );
        if (latest.rows[0]?.status === 'PENDING') {
          throw new DomainError('Your identity document is already awaiting manual review.', 409);
        }
        if (latest.rows[0]?.status === 'APPROVED') {
          throw new DomainError('Your identity verification is already approved.', 409);
        }
        const submission = await client.query<{ submission_id: string; status: string }>(
          `INSERT INTO kyc_submissions
            (firebase_uid, country_code, document_type, document_mime,
             encrypted_document, encryption_iv, encryption_tag, document_sha256)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING submission_id, status`,
          [
            identity.uid,
            countryCode,
            documentType,
            mimeType,
            document.ciphertext,
            document.iv,
            document.authTag,
            document.sha256
          ]
        );
        await client.query('COMMIT');
        transactionStarted = false;
        res.status(201).json({
          submissionId: submission.rows[0]?.submission_id,
          status: submission.rows[0]?.status
        });
      } catch (error) {
        if (client && transactionStarted) {
          try {
            await client.query('ROLLBACK');
          } catch (rollbackError) {
            console.error('[KYC] Submission rollback failed.', rollbackError);
          }
        }
        next(error);
      } finally {
        client?.release();
      }
    }
  );

  router.get('/admin/kyc/pending', authenticate(verifyToken, false, true), async (_req, res, next) => {
    try {
      const result = await pool.query<{
        submission_id: string;
        firebase_uid: string;
        email: string | null;
        first_name: string | null;
        last_name: string | null;
        country_code: string;
        document_type: string;
        document_mime: string;
        document_sha256: string;
        created_at: Date;
      }>(
        `SELECT k.submission_id, k.firebase_uid, u.email, p.first_name, p.last_name,
                k.country_code, k.document_type, k.document_mime, k.document_sha256, k.created_at
         FROM kyc_submissions k
         JOIN users u ON u.firebase_uid = k.firebase_uid
         LEFT JOIN account_profiles p ON p.firebase_uid = k.firebase_uid
         WHERE k.status = 'PENDING'
         ORDER BY k.created_at
         LIMIT 100`
      );
      res.json({
        submissions: result.rows.map((row) => ({
          submissionId: row.submission_id,
          userId: row.firebase_uid,
          email: row.email,
          firstName: row.first_name,
          lastName: row.last_name,
          countryCode: row.country_code,
          documentType: row.document_type,
          documentMime: row.document_mime,
          documentSha256: row.document_sha256,
          submittedAt: row.created_at.toISOString()
        }))
      });
    } catch (error) {
      next(error);
    }
  });

  router.get(
    '/admin/kyc/:submissionId/document',
    authenticate(verifyToken, false, true),
    async (req, res, next) => {
      try {
        const result = await pool.query<{
          document_mime: string;
          encrypted_document: Buffer;
          encryption_iv: Buffer;
          encryption_tag: Buffer;
        }>(
          `SELECT document_mime, encrypted_document, encryption_iv, encryption_tag
           FROM kyc_submissions WHERE submission_id = $1`,
          [req.params.submissionId]
        );
        const document = result.rows[0];
        if (!document) throw new DomainError('Identity document not found.', 404);
        await pool.query(
          `INSERT INTO kyc_document_access_log (submission_id, reviewer_uid)
           VALUES ($1, $2)`,
          [req.params.submissionId, identityFrom(req).uid]
        );
        const plaintext = decryptKycDocument(
          document.encrypted_document,
          document.encryption_iv,
          document.encryption_tag
        );
        res.set({
          'Cache-Control': 'no-store',
          'Content-Disposition': 'attachment; filename="identity-document"',
          'X-Content-Type-Options': 'nosniff'
        });
        res.type(document.document_mime).send(plaintext);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/admin/kyc/:submissionId/review',
    authenticate(verifyToken, false, true),
    async (req, res, next) => {
      const client = await pool.connect();
      try {
        const identity = identityFrom(req);
        const body = parseBody(kycReviewSchema, req.body);
        await client.query('BEGIN');
        const submission = await client.query<{ status: string }>(
          `SELECT status FROM kyc_submissions WHERE submission_id = $1 FOR UPDATE`,
          [req.params.submissionId]
        );
        if (!submission.rows[0]) throw new DomainError('Identity submission not found.', 404);
        if (submission.rows[0].status !== 'PENDING') {
          throw new DomainError('This identity submission has already been reviewed.', 409);
        }
        await client.query(
          `UPDATE kyc_submissions
           SET status = $2, reviewer_uid = $3, review_note = $4,
               reviewed_at = NOW(), updated_at = NOW()
           WHERE submission_id = $1`,
          [
            req.params.submissionId,
            body.status,
            identity.uid,
            body.reviewNote ?? null
          ]
        );
        await client.query('COMMIT');
        res.json({ submissionId: req.params.submissionId, status: body.status });
      } catch (error) {
        await client.query('ROLLBACK');
        next(error);
      } finally {
        client.release();
      }
    }
  );

  router.get('/wagers/me', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const requestedType = req.query.type;
      if (requestedType !== undefined && typeof requestedType !== 'string') {
        throw new DomainError('Choose a valid wager history type.', 400);
      }
      const typeResult = z.enum(['FOOTBALL', 'AVIATOR', 'VFS']).optional().safeParse(requestedType);
      if (!typeResult.success) throw new DomainError('Choose a valid wager history type.', 400);
      const result = await pool.query<{
        wager_id: string;
        wager_type: 'FOOTBALL' | 'AVIATOR' | 'VFS' | 'ACCUMULATOR' | 'SPORTS_ACCUMULATOR';
        status: string;
        selection_key: string | null;
        stake_units: string;
        payout_units: string;
        odds_x10000: string | null;
        auto_cashout_x10000: string | null;
        settled_multiplier_x10000: string | null;
        placed_at: Date;
        settled_at: Date | null;
        league: string | null;
        home_team: string | null;
        away_team: string | null;
        market_key: string | null;
        line_x10000: string | null;
        team_key: string | null;
        cashout_offer_units: string | null;
        accumulator_summary: string | null;
      }>(
        `SELECT w.wager_id, w.wager_type, w.status, w.selection_key,
                w.stake_units, w.payout_units, w.odds_x10000,
                w.auto_cashout_x10000, w.settled_multiplier_x10000,
                w.placed_at, w.settled_at,
                COALESCE(f.league, l.league_name) AS league,
                COALESCE(f.home_team, vr.home_team) AS home_team,
                COALESCE(f.away_team, vr.away_team) AS away_team,
                COALESCE(fm.market_key, vm.market_key) AS market_key,
                COALESCE(fm.line_x10000, vm.line_x10000) AS line_x10000,
                COALESCE(fm.team_key, vm.team_key) AS team_key,
                accumulator.leg_summary AS accumulator_summary,
                CASE WHEN w.wager_type = 'FOOTBALL' AND w.status = 'OPEN'
                          AND f.status = 'LIVE' AND fm.status = 'OPEN'
                          AND fm.updated_at >= NOW() - INTERVAL '2 minutes'
                     THEN GREATEST(0, TRUNC(
                       TRUNC(
                         w.stake_units::numeric * w.odds_x10000::numeric /
                         fm.odds_x10000::numeric
                       ) * 98 / 100
                     ))::bigint::text
                     ELSE NULL
                END AS cashout_offer_units
         FROM wagers w
         LEFT JOIN visual_football_fixtures f ON f.fixture_id = w.fixture_id
         LEFT JOIN football_markets fm ON fm.market_id = w.market_id
         LEFT JOIN vfs_rounds vr ON vr.round_id = w.vfs_round_id
         LEFT JOIN vfs_markets vm ON vm.vfs_market_id = w.vfs_market_id
         LEFT JOIN football_leagues_2627 l ON l.league_code = vr.league_code
         LEFT JOIN LATERAL (
           SELECT STRING_AGG(leg_summary.home_team || ' vs ' || leg_summary.away_team, ', '
                             ORDER BY leg_summary.event_time) AS leg_summary
           FROM (
             SELECT vr_leg.home_team, vr_leg.away_team,
                    vr_leg.betting_closes_at AS event_time
             FROM vfs_accumulator_legs leg
             JOIN vfs_rounds vr_leg ON vr_leg.round_id = leg.vfs_round_id
             WHERE leg.wager_id = w.wager_id
             UNION ALL
             SELECT fixture.home_team, fixture.away_team, fixture.starts_at AS event_time
             FROM sports_accumulator_legs leg
             JOIN visual_football_fixtures fixture ON fixture.fixture_id = leg.fixture_id
             WHERE leg.wager_id = w.wager_id
           ) leg_summary
         ) accumulator ON w.wager_type IN ('ACCUMULATOR', 'SPORTS_ACCUMULATOR')
         WHERE w.user_id = $1
           AND ($2::TEXT IS NULL OR w.wager_type = $2
                OR ($2 = 'VFS' AND w.wager_type = 'ACCUMULATOR')
                OR ($2 = 'FOOTBALL' AND w.wager_type = 'SPORTS_ACCUMULATOR'))
         ORDER BY w.placed_at DESC
         LIMIT 50`,
        [identity.uid, typeResult.data ?? null]
      );
      res.json({
        wagers: result.rows.map((wager) => ({
          wager_id: wager.wager_id,
          wager_type: wager.wager_type,
          status: wager.status,
          selection_key: wager.selection_key,
          selection_label: ['ACCUMULATOR', 'SPORTS_ACCUMULATOR'].includes(wager.wager_type)
            ? wager.accumulator_summary ??
              (wager.wager_type === 'SPORTS_ACCUMULATOR'
                ? 'Sports accumulator'
                : 'Virtual football accumulator')
            : wager.market_key && wager.selection_key
            ? marketSelectionLabel(
                wager.market_key,
                wager.selection_key,
                wager.line_x10000 === null ? null : formatUnits(wager.line_x10000),
                wager.team_key,
                wager.home_team ?? 'Home',
                wager.away_team ?? 'Away'
              )
            : wager.selection_key,
          stake: formatUnits(wager.stake_units),
          payout: formatUnits(wager.payout_units),
          odds: wager.odds_x10000 ? formatUnits(wager.odds_x10000) : null,
          auto_cashout: wager.auto_cashout_x10000
            ? formatUnits(wager.auto_cashout_x10000)
            : null,
          settled_multiplier: wager.settled_multiplier_x10000
            ? formatUnits(wager.settled_multiplier_x10000)
            : null,
          cashout_offer: wager.cashout_offer_units
            ? formatUnits(wager.cashout_offer_units)
            : null,
          placed_at: wager.placed_at.toISOString(),
          settled_at: wager.settled_at?.toISOString() ?? null,
          league: wager.league,
          home_team: wager.home_team,
          away_team: wager.away_team
        }))
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/wallet/ledger/me', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const user = await ensureUser(pool, identity);
      const result = await pool.query<{
        ledger_entry_id: string;
        wager_id: string | null;
        casino_wager_id: string | null;
        entry_type: string;
        promo_delta: string;
        withdrawable_delta: string;
        created_at: Date;
        wager_type: string | null;
        wager_status: string | null;
        withdrawal_id: string | null;
        withdrawal_status: string | null;
        withdrawal_amount_units: string | null;
        casino_game_code: string | null;
      }>(
        `SELECT le.ledger_entry_id, le.wager_id, le.casino_wager_id, le.entry_type,
                le.promo_delta, le.withdrawable_delta, le.created_at,
                w.wager_type, w.status AS wager_status,
                cgw.game_code AS casino_game_code,
                wr.withdrawal_id, wr.status AS withdrawal_status,
                wr.amount_units AS withdrawal_amount_units
         FROM ledger_entries le
         LEFT JOIN wagers w ON w.wager_id = le.wager_id
         LEFT JOIN casino_game_wagers cgw ON cgw.wager_id = le.casino_wager_id
         LEFT JOIN withdrawal_requests wr
           ON le.idempotency_key = 'withdrawal:' || wr.withdrawal_id::TEXT
          AND wr.user_id = le.user_id
         WHERE le.user_id = $1
         ORDER BY le.created_at DESC, le.ledger_entry_id DESC
         LIMIT 50`,
        [user.firebase_uid]
      );
      res.json({
        entries: result.rows.map((entry) => ({
          ledger_entry_id: entry.ledger_entry_id,
          wager_id: entry.wager_id,
          casino_wager_id: entry.casino_wager_id,
          entry_type: entry.entry_type,
          promo_delta: formatUnits(entry.promo_delta),
          withdrawable_delta: formatUnits(entry.withdrawable_delta),
          created_at: entry.created_at.toISOString(),
          wager_type: entry.wager_type,
          wager_status: entry.wager_status,
          casino_game_code: entry.casino_game_code,
          withdrawal_id: entry.withdrawal_id,
          withdrawal_status: entry.withdrawal_status,
          withdrawal_amount: entry.withdrawal_amount_units
            ? formatUnits(entry.withdrawal_amount_units)
            : null
        }))
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/wallet/withdraw', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(withdrawalSchema, req.body);
      const withdrawal = await requestWithdrawal(pool, {
        identity,
        amount: body.amount,
        destinationAddress: body.destinationAddress,
        idempotencyKey: validateIdempotencyKey(req.get('Idempotency-Key'))
      });
      if (withdrawal.created) {
        void notifyWithdrawalCreated(withdrawal.withdrawalId, withdrawal.createdAt)
          .catch((error: unknown) => {
            console.error('[WITHDRAWAL] Admin notification could not be delivered.', error);
          });
      }
      res.status(withdrawal.created ? 201 : 200).json({ withdrawal });
    } catch (error) {
      next(error);
    }
  });

  router.get('/admin/withdrawals/activity', authenticate(verifyToken, false, true), async (_req, res, next) => {
    try {
      const result = await pool.query<{
        withdrawal_id: string;
        user_id: string;
        amount_units: string;
        destination_address: string;
        status: string;
        created_at: Date;
        approved_by: string | null;
        approved_at: Date | null;
        rejected_by: string | null;
        rejected_at: Date | null;
        rejection_reason: string | null;
        dispatch_signature: string | null;
        broadcast_at: Date | null;
        confirmed_at: Date | null;
        dispatch_error: string | null;
        email: string | null;
        first_name: string | null;
        last_name: string | null;
      }>(
        `SELECT w.withdrawal_id, w.user_id, w.amount_units, w.destination_address,
                w.status, w.created_at, w.approved_by, w.approved_at,
                w.rejected_by, w.rejected_at, w.rejection_reason,
                w.dispatch_signature, w.broadcast_at, w.confirmed_at, w.dispatch_error,
                u.email, p.first_name, p.last_name
         FROM withdrawal_requests w
         JOIN users u ON u.firebase_uid = w.user_id
         LEFT JOIN account_profiles p ON p.firebase_uid = w.user_id
         WHERE w.status <> 'PENDING_ADMIN_REVIEW'
         ORDER BY w.created_at DESC
         LIMIT 100`
      );
      res.set('Cache-Control', 'no-store').json({
        withdrawals: result.rows.map((row) => ({
          withdrawalId: row.withdrawal_id,
          userId: row.user_id,
          email: row.email,
          displayName: [row.first_name, row.last_name].filter(Boolean).join(' ') || null,
          amount: formatUnits(row.amount_units),
          destinationAddress: row.destination_address,
          status: row.status,
          createdAt: row.created_at.toISOString(),
          approvedBy: row.approved_by,
          approvedAt: row.approved_at?.toISOString() ?? null,
          rejectedBy: row.rejected_by,
          rejectedAt: row.rejected_at?.toISOString() ?? null,
          rejectionReason: row.rejection_reason,
          dispatchSignature: row.dispatch_signature,
          broadcastAt: row.broadcast_at?.toISOString() ?? null,
          confirmedAt: row.confirmed_at?.toISOString() ?? null,
          dispatchError: row.dispatch_error
        }))
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/admin/withdrawals/pending', authenticate(verifyToken, false, true), async (_req, res, next) => {
    try {
      const result = await pool.query<{
        withdrawal_id: string;
        user_id: string;
        amount_units: string;
        destination_address: string;
        token_mint: string;
        created_at: Date;
        email: string | null;
        first_name: string | null;
        last_name: string | null;
        withdrawable_balance: string;
        kyc_status: string | null;
      }>(
        `SELECT w.withdrawal_id, w.user_id, w.amount_units, w.destination_address,
                w.token_mint, w.created_at, u.email, p.first_name, p.last_name,
                u.withdrawable_balance, k.status AS kyc_status
         FROM withdrawal_requests w
         JOIN users u ON u.firebase_uid = w.user_id
         LEFT JOIN account_profiles p ON p.firebase_uid = w.user_id
         LEFT JOIN LATERAL (
           SELECT status
           FROM kyc_submissions
           WHERE firebase_uid = w.user_id
           ORDER BY created_at DESC
           LIMIT 1
         ) k ON TRUE
         WHERE w.status = 'PENDING_ADMIN_REVIEW'
         ORDER BY w.created_at
         LIMIT 100`
      );
      res.json({
        withdrawals: result.rows.map((row) => ({
          withdrawalId: row.withdrawal_id,
          userId: row.user_id,
          email: row.email,
          displayName: [row.first_name, row.last_name].filter(Boolean).join(' ') || null,
          amount: formatUnits(row.amount_units),
          rawUnits: usdtRawUnits(row.amount_units),
          destinationAddress: row.destination_address,
          tokenMint: row.token_mint,
          createdAt: row.created_at.toISOString(),
          remainingWithdrawableBalance: formatUnits(row.withdrawable_balance),
          kycStatus: row.kyc_status ?? 'NOT_SUBMITTED',
          riskScoringAvailable: false,
          riskFlags: []
        }))
      });
    } catch (error) {
      next(error);
    }
  });

  router.get(
    '/admin/push/vapid-public-key',
    authenticate(verifyToken, false, true),
    (_req, res, next) => {
      try {
        res.json({ publicKey: pushService.getPublicKey() });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/admin/push/subscriptions',
    authenticate(verifyToken, false, true),
    async (req, res, next) => {
      try {
        await pushService.saveSubscription(identityFrom(req).uid, req.body);
        res.status(201).json({ registered: true });
      } catch (error) {
        next(error);
      }
    }
  );

  router.delete(
    '/admin/push/subscriptions',
    authenticate(verifyToken, false, true),
    async (req, res, next) => {
      try {
        const body = parseBody(pushUnsubscribeSchema, req.body);
        await pushService.removeSubscription(identityFrom(req).uid, body.endpoint);
        res.status(204).end();
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/admin/withdrawals/:withdrawalId/approve',
    authenticate(verifyToken, false, true),
    async (req, res, next) => {
      try {
        const withdrawalId = z.string().uuid().safeParse(req.params.withdrawalId);
        if (!withdrawalId.success) throw new DomainError('A valid withdrawal ID is required.', 400);
        const result = await approveWithdrawalRequest(
          pool,
          withdrawalId.data,
          identityFrom(req).uid
        );
        res.status(202).json({ withdrawal: result });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/admin/withdrawals/:withdrawalId/reject',
    authenticate(verifyToken, false, true),
    async (req, res, next) => {
      try {
        const withdrawalId = z.string().uuid().safeParse(req.params.withdrawalId);
        if (!withdrawalId.success) throw new DomainError('A valid withdrawal ID is required.', 400);
        const body = parseBody(withdrawalRejectionSchema, req.body);
        const result = await rejectWithdrawalRequest(
          pool,
          withdrawalId.data,
          identityFrom(req).uid,
          body.reason
        );
        res.json({ withdrawal: result });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post('/wager/football', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(footballWagerSchema, req.body);
      parseUnits(body.stake);
      const wager = await placeFootballWager(pool, {
        userId: identity.uid,
        marketId: body.marketId,
        stake: body.stake,
        idempotencyKey: validateIdempotencyKey(req.get('Idempotency-Key'))
      });

      router.post('/wager/football/accumulator', authenticate(verifyToken), async (req, res, next) => {
        try {
          const identity = identityFrom(req);
          const body = parseBody(footballAccumulatorSchema, req.body);
          parseUnits(body.stake);
          const wager = await placeFootballAccumulator(pool, {
            userId: identity.uid,
            selections: body.selections,
            stake: body.stake,
            idempotencyKey: validateIdempotencyKey(req.get('Idempotency-Key'))
          });
          res.status(201).json({ wager });
        } catch (error) {
          next(error);
        }
      });
      res.status(201).json({ wager });
    } catch (error) {
      next(error);
    }
  });

  router.post('/wager/aviator', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(aviatorWagerSchema, req.body);
      parseUnits(body.stake);
      if (body.autoCashout !== undefined) parseUnits(body.autoCashout);
      const wager = await placeAviatorWager(pool, {
        userId: identity.uid,
        roundId: body.roundId,
        stake: body.stake,
        autoCashout: body.autoCashout,
        idempotencyKey: validateIdempotencyKey(req.get('Idempotency-Key'))
      });
      res.status(201).json({ wager });
    } catch (error) {
      next(error);
    }
  });

  router.get('/casino/rounds', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      await ensureUser(pool, identity);
      res.json({ rounds: await ensureCasinoGameRounds(pool, identity.uid) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/casino/play', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(casinoGameWagerSchema, req.body);
      parseUnits(body.stake);
      if (body.targetMultiplier !== undefined) parseUnits(body.targetMultiplier);
      await ensureUser(pool, identity);
      const wager = await placeCasinoGameWager(pool, {
        userId: identity.uid,
        gameCode: body.gameCode,
        roundId: body.roundId,
        selectionKey: body.selectionKey,
        stake: body.stake,
        targetMultiplier: body.targetMultiplier,
        idempotencyKey: validateIdempotencyKey(req.get('Idempotency-Key'))
      });
      res.status(201).json({ wager });
    } catch (error) {
      next(error);
    }
  });

  router.post('/wager/vfs', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(virtualFootballWagerSchema, req.body);
      parseUnits(body.stake);
      const wager = await placeVirtualFootballWager(pool, {
        userId: identity.uid,
        roundId: body.roundId,
        marketId: body.marketId,
        stake: body.stake,
        idempotencyKey: validateIdempotencyKey(req.get('Idempotency-Key'))
      });
      res.status(201).json({ wager });
    } catch (error) {
      next(error);
    }
  });

  router.post('/wager/vfs/accumulator', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(virtualFootballAccumulatorSchema, req.body);
      parseUnits(body.stake);
      const wager = await placeVirtualFootballAccumulator(pool, {
        userId: identity.uid,
        selections: body.selections,
        stake: body.stake,
        idempotencyKey: validateIdempotencyKey(req.get('Idempotency-Key'))
      });
      res.status(201).json({ wager });
    } catch (error) {
      next(error);
    }
  });

  router.post('/cashout/aviator', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(cashoutSchema, req.body);
      const outcome = await cashoutAviatorWager(pool, {
        userId: identity.uid,
        wagerId: body.wagerId,
        growthRate: getGrowthRate()
      });
      if (outcome.crashed) {
        res.status(409).json({ error: 'The flight has crashed; this wager was not paid.' });
        return;
      }
      res.json({ wager: outcome.wager, multiplier: outcome.multiplier });
    } catch (error) {
      next(error);
    }
  });

  router.post('/cashout/football', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(cashoutSchema, req.body);
      res.json(await cashoutFootballWager(pool, {
        userId: identity.uid,
        wagerId: body.wagerId
      }));
    } catch (error) {
      next(error);
    }
  });

  router.post('/settle/football', authenticate(verifyToken, false, true), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(footballSettlementSchema, req.body);
      const result = await settleFootballFixture(pool, {
        fixtureId: body.fixtureId,
        homeGoals: body.homeGoals,
        awayGoals: body.awayGoals,
        adminUid: identity.uid,
        idempotencyKey: validateIdempotencyKey(req.get('Idempotency-Key'))
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.use(publicErrorHandler);
  return router;
}