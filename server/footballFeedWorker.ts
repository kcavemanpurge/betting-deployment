import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { parseUnits } from './settlement.js';

const eventSchema = z.object({
  id: z.string().min(1).max(200),
  home_team: z.string().min(1).max(200),
  away_team: z.string().min(1).max(200),
  commence_time: z.string().min(1),
  bookmakers: z.array(z.object({
    markets: z.array(z.object({
      key: z.string(),
      outcomes: z.array(z.object({
        name: z.string(),
        price: z.number().finite().positive()
      }))
    }))
  })).default([])
});

const eventListSchema = z.array(eventSchema);
const scoreEventSchema = z.object({
  id: z.string().min(1).max(200),
  home_team: z.string().min(1).max(200),
  away_team: z.string().min(1).max(200),
  commence_time: z.string().min(1),
  completed: z.boolean().default(false),
  scores: z.array(z.object({
    name: z.string(),
    score: z.string()
  })).nullable().optional()
});
const scoreEventListSchema = z.array(scoreEventSchema);
const defaultApiBaseUrl = 'https://api.the-odds-api.com/v4';
export const supportedLeagues = [
  { key: 'soccer_epl', name: 'Premier League', sport: 'Soccer', regions: 'eu,uk' },
  { key: 'soccer_spain_la_liga', name: 'La Liga', sport: 'Soccer', regions: 'eu,uk' },
  { key: 'soccer_italy_serie_a', name: 'Serie A', sport: 'Soccer', regions: 'eu,uk' },
  { key: 'soccer_germany_bundesliga', name: 'Bundesliga', sport: 'Soccer', regions: 'eu,uk' },
  { key: 'soccer_france_ligue_one', name: 'Ligue 1', sport: 'Soccer', regions: 'eu,uk' },
  { key: 'basketball_nba', name: 'NBA', sport: 'Basketball', regions: 'us' },
  { key: 'americanfootball_nfl', name: 'NFL', sport: 'American Football', regions: 'us' },
  { key: 'baseball_mlb', name: 'MLB', sport: 'Baseball', regions: 'us' },
  { key: 'icehockey_nhl', name: 'NHL', sport: 'Ice Hockey', regions: 'us' }
] as const;

export interface NormalizedFootballEvent {
  providerEventId: string;
  sport: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  status: 'SCHEDULED' | 'LIVE';
  startsAt: Date;
  odds: Partial<Record<'HOME' | 'DRAW' | 'AWAY', string>>;
}

export interface NormalizedFootballScore {
  providerEventId: string;
  sport: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  status: 'SCHEDULED' | 'LIVE' | 'COMPLETED';
  startsAt: Date;
  homeScore: number | null;
  awayScore: number | null;
  resultSelection: 'HOME' | 'DRAW' | 'AWAY' | null;
}

function oddsApiBaseUrl(): string {
  const configured = process.env.ODDS_API_BASE_URL?.trim() || defaultApiBaseUrl;
  const url = new URL(configured);
  if (url.protocol !== 'https:' || url.hostname !== 'api.the-odds-api.com' ||
      url.pathname.replace(/\/+$/, '') !== '/v4' || url.username || url.password ||
      url.search || url.hash) {
    throw new Error('ODDS_API_BASE_URL must be https://api.the-odds-api.com/v4.');
  }
  return url.toString().replace(/\/+$/, '');
}

function selectionForOutcome(
  name: string,
  homeTeam: string,
  awayTeam: string
): 'HOME' | 'DRAW' | 'AWAY' | null {
  const normalized = name.trim().toLowerCase();
  if (normalized === homeTeam.trim().toLowerCase()) return 'HOME';
  if (normalized === awayTeam.trim().toLowerCase()) return 'AWAY';
  if (normalized === 'draw') return 'DRAW';
  return null;
}

export function normalizeFootballEvent(
  raw: unknown,
  league: string,
  sport = 'Soccer'
): NormalizedFootballEvent | null {
  const parsed = eventSchema.safeParse(raw);
  if (!parsed.success) return null;
  const event = parsed.data;
  if (event.home_team.trim().toLowerCase() === event.away_team.trim().toLowerCase()) {
    return null;
  }
  const startsAt = new Date(event.commence_time);
  if (!Number.isFinite(startsAt.getTime())) return null;

  const bestOdds: Partial<Record<'HOME' | 'DRAW' | 'AWAY', bigint>> = {};
  for (const bookmaker of event.bookmakers) {
    for (const market of bookmaker.markets) {
      if (market.key !== 'h2h') continue;
      for (const outcome of market.outcomes) {
        const selection = selectionForOutcome(outcome.name, event.home_team, event.away_team);
        if (!selection || outcome.price < 1 || outcome.price > 10_000) continue;
        const price = String(outcome.price);
        if (!/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(price)) continue;
        const units = parseUnits(price);
        if (units >= 10_000n && units <= 100_000_000n &&
            (bestOdds[selection] === undefined || units > bestOdds[selection])) {
          bestOdds[selection] = units;
        }
      }
    }
  }

  const odds: NormalizedFootballEvent['odds'] = {};
  const selections = ['HOME', 'DRAW', 'AWAY'] as const;
  const hasCompleteMarket = bestOdds.HOME !== undefined &&
    bestOdds.AWAY !== undefined &&
    (sport !== 'Soccer' || bestOdds.DRAW !== undefined);
  if (hasCompleteMarket) {
    for (const selection of selections) {
      const units = bestOdds[selection];
      if (units !== undefined) odds[selection] = (Number(units) / 10_000).toFixed(4);
    }
  }

  return {
    providerEventId: event.id,
    sport,
    league,
    homeTeam: event.home_team.trim(),
    awayTeam: event.away_team.trim(),
    status: startsAt.getTime() <= Date.now() ? 'LIVE' : 'SCHEDULED',
    startsAt,
    odds
  };
}

function scoreValue(value: string | undefined): number | null {
  if (!value || !/^\d{1,3}$/.test(value)) return null;
  const score = Number(value);
  return Number.isSafeInteger(score) ? score : null;
}

export function normalizeFootballScore(
  raw: unknown,
  league: string,
  sport = 'Soccer'
): NormalizedFootballScore | null {
  const parsed = scoreEventSchema.safeParse(raw);
  if (!parsed.success) return null;
  const event = parsed.data;
  if (event.home_team.trim().toLowerCase() === event.away_team.trim().toLowerCase()) {
    return null;
  }
  const startsAt = new Date(event.commence_time);
  if (!Number.isFinite(startsAt.getTime())) return null;

  const scores = event.scores ?? [];
  const homeScore = scoreValue(scores.find((score) =>
    score.name.trim().toLowerCase() === event.home_team.trim().toLowerCase()
  )?.score);
  const awayScore = scoreValue(scores.find((score) =>
    score.name.trim().toLowerCase() === event.away_team.trim().toLowerCase()
  )?.score);
  const hasCompleteScore = homeScore !== null && awayScore !== null;

  return {
    providerEventId: event.id,
    sport,
    league,
    homeTeam: event.home_team.trim(),
    awayTeam: event.away_team.trim(),
    status: event.completed
      ? 'COMPLETED'
      : startsAt.getTime() <= Date.now() ? 'LIVE' : 'SCHEDULED',
    startsAt,
    homeScore: hasCompleteScore ? homeScore : null,
    awayScore: hasCompleteScore ? awayScore : null,
    resultSelection: !hasCompleteScore ? null
      : homeScore > awayScore ? 'HOME'
        : homeScore < awayScore ? 'AWAY' : 'DRAW'
  };
}

async function saveOddsSnapshots(
  client: PoolClient,
  event: NormalizedFootballEvent
): Promise<void> {
  await client.query(
    `INSERT INTO football_event_snapshots
      (provider_event_id, league, sport, event_day_utc, snapshot_source, status, starts_at,
       home_team, away_team, odds)
     VALUES ($1, $2, $3, $4, 'ODDS', $5, $6, $7, $8, $9::jsonb)`,
    [
      event.providerEventId,
      event.league,
      event.sport,
      event.startsAt.toISOString().slice(0, 10),
      event.status,
      event.startsAt,
      event.homeTeam,
      event.awayTeam,
      JSON.stringify(event.odds)
    ]
  );
}

async function saveEvents(pool: Pool, events: NormalizedFootballEvent[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const event of events) {
      await saveOddsSnapshots(client, event);
      const fixtureResult = await client.query<{ fixture_id: string }>(
        `INSERT INTO visual_football_fixtures
          (provider_event_id, league, sport, home_team, away_team, status, starts_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (provider_event_id) WHERE provider_event_id IS NOT NULL DO UPDATE
           SET league = EXCLUDED.league, sport = EXCLUDED.sport, home_team = EXCLUDED.home_team,
               away_team = EXCLUDED.away_team, starts_at = EXCLUDED.starts_at,
                status = EXCLUDED.status,
               updated_at = NOW()
           WHERE visual_football_fixtures.status IN ('SCHEDULED', 'LIVE')
         RETURNING fixture_id`,
        [
          event.providerEventId,
          event.league,
          event.sport,
          event.homeTeam,
          event.awayTeam,
          event.status,
          event.startsAt
        ]
      );
      const fixtureId = fixtureResult.rows[0]?.fixture_id;
      if (!fixtureId) continue;
      const selections = ['HOME', 'DRAW', 'AWAY'] as const;
      if (event.odds.HOME === undefined || event.odds.AWAY === undefined) {
        await client.query(
          `UPDATE football_markets SET status = 'SUSPENDED', updated_at = NOW()
           WHERE fixture_id = $1 AND status = 'OPEN'`,
          [fixtureId]
        );
        continue;
      }
      await client.query(
        `UPDATE football_markets SET status = 'SUSPENDED', updated_at = NOW()
         WHERE fixture_id = $1 AND status = 'OPEN'`,
        [fixtureId]
      );
      for (const selection of selections) {
        const odds = event.odds[selection];
        if (odds === undefined) continue;
        const oddsUnits = parseUnits(odds);
        await client.query(
          `INSERT INTO football_markets (fixture_id, selection_key, odds_x10000)
           VALUES ($1, $2, $3)
           ON CONFLICT (fixture_id, market_key, selection_key) DO UPDATE
             SET odds_x10000 = EXCLUDED.odds_x10000, status = 'OPEN', updated_at = NOW()
             WHERE football_markets.status <> 'SETTLED'`,
          [fixtureId, selection, oddsUnits.toString()]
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

async function saveScoreSnapshots(
  pool: Pool,
  events: NormalizedFootballScore[]
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const event of events) {
      await client.query(
        `INSERT INTO football_event_snapshots
          (provider_event_id, league, sport, event_day_utc, snapshot_source, status, starts_at,
           home_team, away_team, home_score, away_score, result_selection)
         VALUES ($1, $2, $3, $4, 'SCORES', $5, $6, $7, $8, $9, $10, $11)`,
        [
          event.providerEventId,
          event.league,
          event.sport,
          event.startsAt.toISOString().slice(0, 10),
          event.status,
          event.startsAt,
          event.homeTeam,
          event.awayTeam,
          event.homeScore,
          event.awayScore,
          event.resultSelection
        ]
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

export async function syncFootballLeague(
  pool: Pool,
  league: typeof supportedLeagues[number],
  apiKey: string,
  fetcher: typeof fetch = fetch
): Promise<number> {
  const url = new URL(`${oddsApiBaseUrl()}/sports/${league.key}/odds/`);
  url.searchParams.set('apiKey', apiKey);
  url.searchParams.set('regions', league.regions);
  url.searchParams.set('markets', 'h2h');
  url.searchParams.set('oddsFormat', 'decimal');

  const response = await fetcher(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`The Odds API returned HTTP ${response.status}.`);
  const body: unknown = await response.json();
  const result = eventListSchema.safeParse(body);
  if (!result.success) throw new Error('The Odds API returned an invalid event response.');

  const events = result.data
    .map((event) => normalizeFootballEvent(event, league.name, league.sport))
    .filter((event): event is NormalizedFootballEvent => event !== null);
  await saveEvents(pool, events);
  return events.length;
}

export async function syncFootballScores(
  pool: Pool,
  league: typeof supportedLeagues[number],
  apiKey: string,
  fetcher: typeof fetch = fetch
): Promise<number> {
  const url = new URL(`${oddsApiBaseUrl()}/sports/${league.key}/scores/`);
  url.searchParams.set('apiKey', apiKey);
  url.searchParams.set('daysFrom', '3');

  const response = await fetcher(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`The Odds API scores endpoint returned HTTP ${response.status}.`);
  const body: unknown = await response.json();
  const result = scoreEventListSchema.safeParse(body);
  if (!result.success) throw new Error('The Odds API returned an invalid scores response.');

  const events = result.data
    .map((event) => normalizeFootballScore(event, league.name, league.sport))
    .filter((event): event is NormalizedFootballScore => event !== null);
  await saveScoreSnapshots(pool, events);
  return events.length;
}

function syncIntervalMs(): number {
  const value = Number(
    process.env.ODDS_QUEUE_POLL_INTERVAL_MS ??
    process.env.ODDS_API_SYNC_INTERVAL_MS ??
    '300000'
  );
  if (!Number.isSafeInteger(value) || value < 60_000 || value > 3_600_000) {
    throw new Error('ODDS_API_SYNC_INTERVAL_MS must be between 60000 and 3600000.');
  }
  return value;
}

function resultsSyncIntervalMs(): number {
  const value = Number(process.env.ODDS_RESULTS_SYNC_INTERVAL_MS ?? '3600000');
  if (!Number.isSafeInteger(value) || value < 60_000 || value > 86_400_000) {
    throw new Error('ODDS_RESULTS_SYNC_INTERVAL_MS must be between 60000 and 86400000.');
  }
  return value;
}

export async function runFootballFeedLoop(pool: Pool, signal?: AbortSignal): Promise<void> {
  const apiKey = process.env.ODDS_API_KEY?.trim();
  if (!apiKey) {
    console.error('[FOOTBALL FEED] Ingestion is disabled because ODDS_API_KEY is not configured.');
    return;
  }
  const intervalMs = syncIntervalMs();
  const resultsIntervalMs = resultsSyncIntervalMs();
  let lastResultsSyncAt = 0;

  while (!signal?.aborted) {
    const scoresSyncDue = Date.now() - lastResultsSyncAt >= resultsIntervalMs;
    let scoresSyncComplete = true;
    for (const league of supportedLeagues) {
      if (signal?.aborted) break;
      try {
        const count = await syncFootballLeague(pool, league, apiKey);
        console.info(`[FOOTBALL FEED] Synced ${count} ${league.name} events.`);
      } catch {
        console.error(`[FOOTBALL FEED] Sync failed for ${league.name}; it will retry.`);
      }
      if (scoresSyncDue) {
        try {
          const count = await syncFootballScores(pool, league, apiKey);
          console.info(`[FOOTBALL FEED] Saved ${count} ${league.name} score snapshots.`);
        } catch {
          scoresSyncComplete = false;
          console.error(`[FOOTBALL FEED] Score sync failed for ${league.name}; it will retry.`);
        }
      }
    }
    if (scoresSyncDue && scoresSyncComplete) lastResultsSyncAt = Date.now();
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, intervalMs);
      signal?.addEventListener('abort', done, { once: true });
      if (signal?.aborted) done();
    });
  }
}

