import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Pool } from 'pg';
import { z, ZodError } from 'zod';
import {
  cashoutAviatorWager,
  DomainError,
  ensureUser,
  formatUnits,
  parseUnits,
  placeAviatorWager,
  placeFootballWager,
  placeVirtualFootballWager,
  settleFootballFixture,
  validateIdempotencyKey
} from './settlement.js';
import { requestWithdrawal } from './withdrawals.js';
import type { PublicAviatorRound } from './aviatorWorker.js';
import { supportedLeagues } from './footballFeedWorker.js';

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

const footballSettlementSchema = z.object({
  fixtureId: z.string().uuid(),
  result: z.enum(['HOME', 'DRAW', 'AWAY'])
}).strict();

const virtualFootballWagerSchema = z.object({
  roundId: z.string().uuid(),
  selection: z.enum(['HOME', 'DRAW', 'AWAY']),
  stake: z.string().max(32)
}).strict();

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
      if (!claims.uid || claims.email_verified !== true ||
          claims.firebase?.sign_in_provider !== 'google.com' || !claims.email) {
        throw new DomainError('Use a verified Google account to continue.', 403);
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
  getGrowthRate: () => number
): Router {
  const router = Router();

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
                    'odds_x10000', m.odds_x10000,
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
        aviator_round: await currentPublicRound(pool)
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
          auto_cashout_x10000: string | null;
        }>(
          `SELECT wager_id, status, auto_cashout_x10000
           FROM wagers
           WHERE user_id = $1 AND wager_type = 'AVIATOR' AND status = 'OPEN'
           ORDER BY placed_at DESC`,
          [user.firebase_uid]
        );
        response.aviator_wagers = wagers.rows;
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
      }>(
        `SELECT r.round_id, r.league_code, l.league_name, r.home_team, r.away_team,
                r.status, r.home_odds_x10000, r.draw_odds_x10000, r.away_odds_x10000,
                r.betting_closes_at, r.started_at, r.settles_at, r.settled_at,
                r.home_goals, r.away_goals, r.result_selection
         FROM vfs_rounds r
         JOIN football_leagues_2627 l ON l.league_code = r.league_code
         WHERE r.status IN ('BETTING', 'RUNNING')
            OR (r.status = 'SETTLED' AND r.settled_at >= NOW() - INTERVAL '24 hours')
         ORDER BY CASE WHEN r.status IN ('BETTING', 'RUNNING') THEN 0 ELSE 1 END,
                  r.created_at DESC
         LIMIT 100`
      );
      res.json({
        server_epoch_ms: Date.now(),
        leagues: leagueResult.rows,
        rounds: roundsResult.rows.map((round) => ({
          round_id: round.round_id,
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
          result_selection: round.result_selection
        }))
      });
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

  router.get('/wagers/me', authenticate(verifyToken), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const result = await pool.query<{
        wager_id: string;
        wager_type: 'FOOTBALL' | 'AVIATOR' | 'VFS';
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
      }>(
        `SELECT w.wager_id, w.wager_type, w.status, w.selection_key,
                w.stake_units, w.payout_units, w.odds_x10000,
                w.auto_cashout_x10000, w.settled_multiplier_x10000,
                w.placed_at, w.settled_at,
                COALESCE(f.league, l.league_name) AS league,
                COALESCE(f.home_team, vr.home_team) AS home_team,
                COALESCE(f.away_team, vr.away_team) AS away_team
         FROM wagers w
         LEFT JOIN visual_football_fixtures f ON f.fixture_id = w.fixture_id
         LEFT JOIN vfs_rounds vr ON vr.round_id = w.vfs_round_id
         LEFT JOIN football_leagues_2627 l ON l.league_code = vr.league_code
         WHERE w.user_id = $1
         ORDER BY w.placed_at DESC
         LIMIT 50`,
        [identity.uid]
      );
      res.json({
        wagers: result.rows.map((wager) => ({
          wager_id: wager.wager_id,
          wager_type: wager.wager_type,
          status: wager.status,
          selection_key: wager.selection_key,
          stake: formatUnits(wager.stake_units),
          payout: formatUnits(wager.payout_units),
          odds: wager.odds_x10000 ? formatUnits(wager.odds_x10000) : null,
          auto_cashout: wager.auto_cashout_x10000
            ? formatUnits(wager.auto_cashout_x10000)
            : null,
          settled_multiplier: wager.settled_multiplier_x10000
            ? formatUnits(wager.settled_multiplier_x10000)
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
        entry_type: string;
        promo_delta: string;
        withdrawable_delta: string;
        created_at: Date;
        wager_type: string | null;
        wager_status: string | null;
        withdrawal_id: string | null;
        withdrawal_status: string | null;
        withdrawal_amount_units: string | null;
      }>(
        `SELECT le.ledger_entry_id, le.wager_id, le.entry_type,
                le.promo_delta, le.withdrawable_delta, le.created_at,
                w.wager_type, w.status AS wager_status,
                wr.withdrawal_id, wr.status AS withdrawal_status,
                wr.amount_units AS withdrawal_amount_units
         FROM ledger_entries le
         LEFT JOIN wagers w ON w.wager_id = le.wager_id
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
          entry_type: entry.entry_type,
          promo_delta: formatUnits(entry.promo_delta),
          withdrawable_delta: formatUnits(entry.withdrawable_delta),
          created_at: entry.created_at.toISOString(),
          wager_type: entry.wager_type,
          wager_status: entry.wager_status,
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
      res.status(withdrawal.created ? 201 : 200).json({ withdrawal });
    } catch (error) {
      next(error);
    }
  });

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
        stake: body.stake,
        autoCashout: body.autoCashout,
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
        selection: body.selection,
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

  router.post('/settle/football', authenticate(verifyToken, false, true), async (req, res, next) => {
    try {
      const identity = identityFrom(req);
      const body = parseBody(footballSettlementSchema, req.body);
      const result = await settleFootballFixture(pool, {
        fixtureId: body.fixtureId,
        result: body.result,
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
