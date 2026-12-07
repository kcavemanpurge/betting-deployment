import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { fetchSportmonksUpcoming } from './adapters/sportmonksAdapter.js';
import { parseUnits, settleFootballFixture } from './settlement.js';
import { workerHealth } from './workerHealth.js';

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
        price: z.number().finite().positive(),
        point: z.number().finite().optional(),
        description: z.string().optional()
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
const footballFeedLockId = '742906183615238417';
const feedLockRetryMs = 15_000;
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
  provider: 'THE_ODDS_API' | 'SPORTMONKS';
  sport: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  status: 'SCHEDULED' | 'LIVE';
  startsAt: Date;
  odds: Partial<Record<'HOME' | 'DRAW' | 'AWAY', string>>;
  markets: NormalizedMarketQuote[];
}

export interface NormalizedMarketQuote {
  marketKey: 'MATCH_RESULT' | 'DOUBLE_CHANCE' | 'DRAW_NO_BET' | 'TOTALS' |
    'SPREADS' | 'TEAM_TOTALS' | 'BOTH_TEAMS_SCORE';
  selectionKey: 'HOME' | 'DRAW' | 'AWAY' | 'OVER' | 'UNDER' | 'YES' | 'NO' |
    'HOME_DRAW' | 'HOME_AWAY' | 'DRAW_AWAY';
  lineX10000: string | null;
  teamKey: 'HOME' | 'AWAY' | null;
  odds: string;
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

function decimalUnits(value: number): bigint | null {
  const text = String(value);
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(text)) return null;
  return parseUnits(text);
}

function lineUnits(value: number | undefined): string | null {
  if (value === undefined) return null;
  const text = String(value);
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(text)) return null;
  const negative = text.startsWith('-');
  const units = decimalUnits(Math.abs(value));
  if (units === null || units > 10_000_000n) return null;
  const line = negative ? -units : units;
  if (line % 5_000n !== 0n) return null;
  return line.toString();
}

function outcomeSelection(
  marketKey: string,
  name: string,
  description: string | undefined,
  homeTeam: string,
  awayTeam: string
): { marketKey: NormalizedMarketQuote['marketKey']; selectionKey: NormalizedMarketQuote['selectionKey']; teamKey: 'HOME' | 'AWAY' | null } | null {
  const normalized = name.trim().toLowerCase();
  const team = selectionForOutcome(name, homeTeam, awayTeam);
  if (marketKey === 'h2h' || marketKey === 'h2h_3_way') {
    return team ? { marketKey: 'MATCH_RESULT', selectionKey: team, teamKey: null } : null;
  }
  if (marketKey === 'draw_no_bet') {
    return team === 'HOME' || team === 'AWAY'
      ? { marketKey: 'DRAW_NO_BET', selectionKey: team, teamKey: null }
      : null;
  }
  if (marketKey === 'double_chance') {
    const compact = normalized.replace(/\s+/g, ' ');
    const home = homeTeam.trim().toLowerCase();
    const away = awayTeam.trim().toLowerCase();
    if ((compact.includes(home) && compact.includes('draw')) ||
        compact === 'home or draw' || compact === 'draw or home') {
      return { marketKey: 'DOUBLE_CHANCE', selectionKey: 'HOME_DRAW', teamKey: null };
    }
    if ((compact.includes(home) && compact.includes(away)) ||
        compact === 'home or away' || compact === 'away or home') {
      return { marketKey: 'DOUBLE_CHANCE', selectionKey: 'HOME_AWAY', teamKey: null };
    }
    if ((compact.includes(away) && compact.includes('draw')) ||
        compact === 'draw or away' || compact === 'away or draw') {
      return { marketKey: 'DOUBLE_CHANCE', selectionKey: 'DRAW_AWAY', teamKey: null };
    }
    return null;
  }
  if (marketKey === 'btts') {
    if (normalized === 'yes') return { marketKey: 'BOTH_TEAMS_SCORE', selectionKey: 'YES', teamKey: null };
    if (normalized === 'no') return { marketKey: 'BOTH_TEAMS_SCORE', selectionKey: 'NO', teamKey: null };
    return null;
  }
  if (marketKey === 'totals' || marketKey === 'alternate_totals') {
    if (normalized !== 'over' && normalized !== 'under') return null;
    return {
      marketKey: 'TOTALS',
      selectionKey: normalized.toUpperCase() as 'OVER' | 'UNDER',
      teamKey: null
    };
  }
  if (marketKey === 'spreads' || marketKey === 'alternate_spreads') {
    return team === 'HOME' || team === 'AWAY'
      ? { marketKey: 'SPREADS', selectionKey: team, teamKey: team }
      : null;
  }
  if (marketKey === 'team_totals') {
    const teamSelection = selectionForOutcome(description ?? '', homeTeam, awayTeam);
    if ((normalized !== 'over' && normalized !== 'under') ||
        (teamSelection !== 'HOME' && teamSelection !== 'AWAY')) return null;
    return {
      marketKey: 'TEAM_TOTALS',
      selectionKey: normalized.toUpperCase() as 'OVER' | 'UNDER',
      teamKey: teamSelection
    };
  }
  return null;
}

export function normalizeFootballEvent(
  raw: unknown,
  league: string,
  sport = 'Soccer',
  provider: NormalizedFootballEvent['provider'] = 'THE_ODDS_API'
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
  const bestMarkets = new Map<string, NormalizedMarketQuote & { units: bigint }>();
  for (const bookmaker of event.bookmakers) {
    for (const market of bookmaker.markets) {
      for (const outcome of market.outcomes) {
        const units = decimalUnits(outcome.price);
        if (units === null || units < 10_000n || units > 100_000_000n) continue;
        const mapped = outcomeSelection(
          market.key,
          outcome.name,
          outcome.description,
          event.home_team,
          event.away_team
        );
        if (!mapped) continue;
        const needsLine = ['TOTALS', 'SPREADS', 'TEAM_TOTALS'].includes(mapped.marketKey);
        const line = needsLine ? lineUnits(outcome.point) : null;
        if (needsLine && line === null) continue;
        if ((mapped.marketKey === 'TOTALS' || mapped.marketKey === 'TEAM_TOTALS') &&
            line !== null && BigInt(line) < 0n) continue;
        const selection = mapped.marketKey === 'MATCH_RESULT'
          ? mapped.selectionKey as 'HOME' | 'DRAW' | 'AWAY'
          : null;
        if (selection && (bestOdds[selection] === undefined || units > bestOdds[selection])) {
          bestOdds[selection] = units;
        }
        const key = [
          mapped.marketKey,
          mapped.selectionKey,
          line ?? '',
          mapped.teamKey ?? ''
        ].join(':');
        const previous = bestMarkets.get(key);
        if (!previous || units > previous.units) {
          bestMarkets.set(key, {
            ...mapped,
            lineX10000: line,
            odds: (Number(units) / 10_000).toFixed(4),
            units
          });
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
  const marketPriority: Record<NormalizedMarketQuote['marketKey'], number> = {
    MATCH_RESULT: 0,
    DOUBLE_CHANCE: 1,
    DRAW_NO_BET: 2,
    TOTALS: 3,
    SPREADS: 4,
    TEAM_TOTALS: 5,
    BOTH_TEAMS_SCORE: 6
  };
  const markets = [...bestMarkets.values()]
    .sort((left, right) =>
      marketPriority[left.marketKey] - marketPriority[right.marketKey] ||
      Number(left.lineX10000 ?? 0) - Number(right.lineX10000 ?? 0) ||
      String(left.teamKey ?? '').localeCompare(String(right.teamKey ?? '')) ||
      left.selectionKey.localeCompare(right.selectionKey)
    )
    .slice(0, 100)
    .map(({ units: _units, ...market }) => market);

  return {
    providerEventId: event.id,
    provider,
    sport,
    league,
    homeTeam: event.home_team.trim(),
    awayTeam: event.away_team.trim(),
    status: startsAt.getTime() <= Date.now() ? 'LIVE' : 'SCHEDULED',
    startsAt,
    odds,
    markets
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
      const eventId = event.providerEventId;
      await client.query(
        `INSERT INTO sports_events
          (id, provider, provider_event_id, fixture_id, sport_key, home_team, away_team,
           commence_time, is_live, score_home, score_away, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, NULL, NOW())
         ON CONFLICT (id) DO UPDATE SET
           provider = EXCLUDED.provider,
           provider_event_id = EXCLUDED.provider_event_id,
           fixture_id = EXCLUDED.fixture_id,
           sport_key = EXCLUDED.sport_key,
           home_team = EXCLUDED.home_team,
           away_team = EXCLUDED.away_team,
           commence_time = EXCLUDED.commence_time,
           is_live = EXCLUDED.is_live,
           updated_at = NOW()`,
        [
          eventId,
          event.provider,
          event.providerEventId,
          fixtureId,
          event.sport.toLowerCase(),
          event.homeTeam,
          event.awayTeam,
          event.startsAt,
          event.status === 'LIVE'
        ]
      );
      if (!event.markets.length) {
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
      for (const market of event.markets) {
        const oddsUnits = parseUnits(market.odds);
        await client.query(
          `INSERT INTO football_markets
            (fixture_id, market_key, selection_key, line_x10000, team_key, odds_x10000)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (
             fixture_id, market_key, selection_key,
             (COALESCE(line_x10000, '-9223372036854775808'::BIGINT)),
             (COALESCE(team_key, ''))
           ) DO UPDATE
             SET odds_x10000 = EXCLUDED.odds_x10000, status = 'OPEN', updated_at = NOW()
             WHERE football_markets.status <> 'SETTLED'`,
          [
            fixtureId,
            market.marketKey,
            market.selectionKey,
            market.lineX10000,
            market.teamKey,
            oddsUnits.toString()
          ]
        );
        const marketKey = market.marketKey === 'MATCH_RESULT'
          ? '1x2'
          : market.marketKey === 'TOTALS'
            ? 'over_under'
            : market.marketKey === 'BOTH_TEAMS_SCORE'
              ? 'btts'
              : null;
        if (!marketKey) continue;
        const normalizedMarketId = createHash('sha256')
          .update([eventId, marketKey, market.selectionKey, market.lineX10000 ?? '', market.teamKey ?? ''].join(':'))
          .digest('hex');
        await client.query(
          `INSERT INTO sports_markets
            (id, sports_event_id, market_key, selection_key, line, team_key, odds, status, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'OPEN', NOW())
           ON CONFLICT (id) DO UPDATE SET
             odds = EXCLUDED.odds,
             status = 'OPEN',
             updated_at = NOW()`,
          [
            normalizedMarketId,
            eventId,
            marketKey,
            market.selectionKey,
            Number(market.lineX10000 ?? 0) / 10_000,
            market.teamKey ?? '',
            market.odds
          ]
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
      if (event.homeScore !== null && event.awayScore !== null) {
        await client.query(
          `UPDATE visual_football_fixtures
           SET home_score = $2, away_score = $3,
               status = CASE WHEN $4 = 'LIVE' THEN 'LIVE' ELSE status END,
               updated_at = NOW()
           WHERE provider_event_id = $1 AND status IN ('SCHEDULED', 'LIVE')`,
          [event.providerEventId, event.homeScore, event.awayScore, event.status]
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

  for (const event of events) {
    if (event.status !== 'COMPLETED' || event.homeScore === null || event.awayScore === null) {
      continue;
    }
    const fixture = await pool.query<{ fixture_id: string }>(
      `SELECT fixture_id FROM visual_football_fixtures
       WHERE provider_event_id = $1`,
      [event.providerEventId]
    );
    const fixtureId = fixture.rows[0]?.fixture_id;
    if (!fixtureId) continue;
    const settlementKey = createHash('sha256')
      .update(`${event.providerEventId}:${event.homeScore}:${event.awayScore}`)
      .digest('hex');
    await settleFootballFixture(pool, {
      fixtureId,
      homeGoals: event.homeScore,
      awayGoals: event.awayScore,
      adminUid: 'odds-api',
      idempotencyKey: `odds-score:${settlementKey}`
    });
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
  const supportedMarkets = league.sport === 'Soccer'
    ? 'h2h,totals,spreads,team_totals,btts,double_chance,draw_no_bet'
    : 'h2h,totals,spreads';
  url.searchParams.set('markets', supportedMarkets);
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
  return events.filter((event) => event.markets.length > 0).length;
}

export async function syncSportmonksUpcoming(
  pool: Pool,
  fetcher: typeof fetch = fetch
): Promise<number> {
  const token = process.env.SPORTMONKS_API_TOKEN?.trim();
  if (!token) return 0;
  const payloads = await fetchSportmonksUpcoming(fetcher, token);
  const events = payloads
    .map((event) => normalizeFootballEvent(event, event.league_name, 'Soccer', 'SPORTMONKS'))
    .filter((event): event is NormalizedFootballEvent => event !== null && event.markets.length > 0);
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

function feedErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'UNKNOWN';
  const status = error.message.match(/\bHTTP (\d{3})\b/);
  if (status) return `HTTP_${status[1]}`;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'TIMEOUT';
  if (error.name === 'TypeError') return 'NETWORK_ERROR';
  return error.name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'ERROR';
}

async function acquireFootballFeedLock(pool: Pool): Promise<PoolClient | null> {
  const client = await pool.connect();
  try {
    const result = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1::bigint) AS locked',
      [footballFeedLockId]
    );
    if (result.rows[0]?.locked !== true) {
      client.release();
      return null;
    }
    return client;
  } catch (error) {
    client.release();
    throw error;
  }
}

async function releaseFootballFeedLock(client: PoolClient): Promise<void> {
  try {
    await client.query('SELECT pg_advisory_unlock($1::bigint)', [footballFeedLockId]);
  } finally {
    client.release();
  }
}

function waitForFeed(signal: AbortSignal | undefined, milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal?.addEventListener('abort', done, { once: true });
    if (signal?.aborted) done();
  });
}

export async function runFootballFeedLoop(pool: Pool, signal?: AbortSignal): Promise<void> {
  const apiKey = process.env.ODDS_API_KEY?.trim() ?? '';
  const sportmonksToken = process.env.SPORTMONKS_API_TOKEN?.trim();
  if (!apiKey && !sportmonksToken) {
    console.error('[FOOTBALL FEED] Ingestion is disabled because no odds provider is configured.');
    workerHealth.disabled('sports-feed');
    workerHealth.disabled('sports-results');
    return;
  }
  const intervalMs = syncIntervalMs();
  const resultsIntervalMs = resultsSyncIntervalMs();
  let lastResultsSyncAt = 0;

  while (!signal?.aborted) {
    let lockClient: PoolClient | null = null;
    try {
      lockClient = await acquireFootballFeedLock(pool);
      if (!lockClient) {
        workerHealth.standby('sports-feed');
        if (apiKey) workerHealth.standby('sports-results');
        await waitForFeed(signal, feedLockRetryMs);
        continue;
      }

      workerHealth.start('sports-feed');
      if (apiKey) workerHealth.start('sports-results');
      else workerHealth.disabled('sports-results');

      while (!signal?.aborted) {
        const scoresSyncDue = Boolean(apiKey) && Date.now() - lastResultsSyncAt >= resultsIntervalMs;
        let scoresSyncComplete = true;
        let feedError: unknown = null;
        let resultsError: unknown = null;
        let soccerOddsCount = 0;
        let soccerOddsFailed = false;
        if (apiKey) {
          for (const league of supportedLeagues) {
            if (signal?.aborted) break;
            try {
              const count = await syncFootballLeague(pool, league, apiKey);
              if (league.sport === 'Soccer') soccerOddsCount += count;
              console.info(`[FOOTBALL FEED] Synced ${count} priced ${league.name} events.`);
            } catch (error) {
              if (league.sport === 'Soccer') soccerOddsFailed = true;
              feedError = error;
              console.error(
                `[FOOTBALL FEED] Odds API failed for ${league.name} (${feedErrorCode(error)}); fallback will be tried.`
              );
            }
            if (scoresSyncDue) {
              try {
                const count = await syncFootballScores(pool, league, apiKey);
                console.info(`[FOOTBALL FEED] Saved ${count} ${league.name} score snapshots.`);
              } catch (error) {
                scoresSyncComplete = false;
                resultsError = error;
                console.error(
                  `[FOOTBALL FEED] Score sync failed for ${league.name} (${feedErrorCode(error)}); it will retry.`
                );
              }
            }
          }
        }

        if (sportmonksToken && (!soccerOddsCount || soccerOddsFailed)) {
          try {
            const count = await syncSportmonksUpcoming(pool);
            console.info(`[FOOTBALL FEED] Synced ${count} upcoming soccer events from Sportmonks.`);
          } catch (error) {
            feedError = error;
            console.error(
              `[FOOTBALL FEED] Sportmonks fallback failed (${feedErrorCode(error)}); it will retry next cycle.`
            );
          }
        }

        if (feedError) workerHealth.failure('sports-feed', feedError);
        else workerHealth.success('sports-feed');
        if (apiKey) workerHealth.heartbeat('sports-results');
        if (scoresSyncDue) {
          if (resultsError || !scoresSyncComplete) {
            workerHealth.failure('sports-results', resultsError);
          } else {
            workerHealth.success('sports-results');
          }
          lastResultsSyncAt = Date.now();
        }
        await waitForFeed(signal, intervalMs);
      }
    } catch (error) {
      workerHealth.failure('sports-feed', error);
      if (apiKey) workerHealth.failure('sports-results', error);
      console.error(`[FOOTBALL FEED] Worker cycle failed (${feedErrorCode(error)}).`);
      await waitForFeed(signal, feedLockRetryMs);
    } finally {
      if (lockClient) {
        try {
          await releaseFootballFeedLock(lockClient);
        } catch (error) {
          workerHealth.failure('sports-feed', error);
          console.error(`[FOOTBALL FEED] Could not release worker lock (${feedErrorCode(error)}).`);
        }
      }
    }
  }
  workerHealth.stop('sports-feed');
  if (apiKey) workerHealth.stop('sports-results');
}

