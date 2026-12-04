export interface SportmonksEventPayload {
  id: string;
  home_team: string;
  away_team: string;
  commence_time: string;
  league_name: string;
  bookmakers: Array<{
    markets: Array<{
      key: string;
      outcomes: Array<{ name: string; price: number }>;
    }>;
  }>;
}

type JsonRecord = Record<string, unknown>;

const requestTimeoutMs = 20_000;
const fixtureLimit = 20;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function dataArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : isRecord(value) && Array.isArray(value.data) ? value.data : [];
}

function parseProviderDate(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
    ? value
    : `${value.replace(' ', 'T')}Z`;
  return Number.isFinite(Date.parse(normalized)) ? normalized : null;
}

function participantNames(fixture: JsonRecord): { home: string; away: string } | null {
  const participants = Array.isArray(fixture.participants) ? fixture.participants : [];
  let home = '';
  let away = '';
  for (const participant of participants) {
    if (!isRecord(participant) || typeof participant.name !== 'string') continue;
    const meta = isRecord(participant.meta) ? participant.meta : {};
    const location = String(participant.location ?? meta.location ?? '').toLowerCase();
    if (location === 'home') home = participant.name;
    if (location === 'away') away = participant.name;
  }
  return home && away ? { home, away } : null;
}

function marketId(row: JsonRecord): string {
  const market = isRecord(row.market) ? row.market : {};
  return String(row.market_id ?? row.marketID ?? market.id ?? '');
}

function outcomeName(row: JsonRecord, home: string, away: string): string | null {
  const values = [String(row.label ?? ''), String(row.name ?? '')]
    .map((value) => value.trim().toLowerCase());
  if (values.some((value) => value === '1' || value === 'home' ||
      value === 'home win' || value === home.toLowerCase())) return home;
  if (values.some((value) => value === 'x' || value === 'draw' || value === 'tie')) return 'Draw';
  if (values.some((value) => value === '2' || value === 'away' ||
      value === 'away win' || value === away.toLowerCase())) return away;
  return null;
}

function normalizeFixture(fixture: JsonRecord): SportmonksEventPayload | null {
  const id = fixture.id;
  const startsAt = parseProviderDate(fixture.starting_at);
  const teams = participantNames(fixture);
  if ((typeof id !== 'string' && typeof id !== 'number') || !startsAt ||
      Date.parse(startsAt) <= Date.now() || !teams) return null;

  const odds = Array.isArray(fixture.odds) ? fixture.odds : [];
  const bookmakers = new Map<string, Array<{ name: string; price: number }>>();
  for (const value of odds) {
    if (!isRecord(value) || marketId(value) !== '1' ||
        value.stopped === true || value.suspended === true) continue;
    const name = outcomeName(value, teams.home, teams.away);
    const price = Number(value.value ?? value.dp3);
    if (!name || !Number.isFinite(price) || price <= 1) continue;
    const bookmaker = isRecord(value.bookmaker) ? value.bookmaker : {};
    const bookmakerId = String(value.bookmaker_id ?? bookmaker.id ?? 'default');
    const outcomes = bookmakers.get(bookmakerId) ?? [];
    outcomes.push({ name, price });
    bookmakers.set(bookmakerId, outcomes);
  }
  const league = isRecord(fixture.league) && typeof fixture.league.name === 'string'
    ? fixture.league.name
    : 'Football';

  return {
    id: `sportmonks:${id}`,
    home_team: teams.home,
    away_team: teams.away,
    commence_time: startsAt,
    league_name: league,
    bookmakers: [...bookmakers.values()].map((outcomes) => ({
      markets: [{ key: 'h2h', outcomes }]
    }))
  };
}

export async function fetchSportmonksUpcoming(
  fetcher: typeof fetch,
  token: string
): Promise<SportmonksEventPayload[]> {
  const url = new URL('https://api.sportmonks.com/v3/football/fixtures/upcoming/markets/1');
  url.searchParams.set('api_token', token);
  url.searchParams.set('include', 'odds.bookmaker;odds.market;participants;league');

  let response: Response;
  try {
    response = await fetcher(url, { signal: AbortSignal.timeout(requestTimeoutMs) });
  } catch {
    throw new Error('Sportmonks request failed.');
  }
  if (!response.ok) throw new Error(`Sportmonks returned HTTP ${response.status}.`);

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error('Sportmonks returned invalid JSON.');
  }

  return dataArray(body)
    .filter(isRecord)
    .slice(0, fixtureLimit)
    .map(normalizeFixture)
    .filter((event): event is SportmonksEventPayload => event !== null);
}
