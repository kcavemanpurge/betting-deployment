export interface MarketOutcome {
  code: string;
  label: string;
  odds: number;
}

export interface EventMarket {
  marketKey: 'H2H' | 'DOUBLE_CHANCE' | 'OVER_UNDER' | 'BTTS';
  marketLabel: string;
  lineValue: number | null;
  outcomes: MarketOutcome[];
}

export interface EventTeamsInput {
  home_team?: string | null;
  homeTeam?: string | null;
  away_team?: string | null;
  awayTeam?: string | null;
}

export interface RawBookmakerOutcome {
  name?: string | null;
  price?: number | string | null;
  point?: number | string | null;
}

export interface RawBookmakerMarket {
  key?: string | null;
  outcomes?: RawBookmakerOutcome[] | null;
}

export interface RawBookmaker {
  markets?: RawBookmakerMarket[] | null;
}

function toValidOdds(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num > 1 ? Number(num.toFixed(2)) : null;
}

export function buildEventMarkets(
  event: EventTeamsInput,
  bookmakers: RawBookmaker[] = []
): EventMarket[] {
  const home = (event.home_team || event.homeTeam || 'Home').trim() || 'Home';
  const away = (event.away_team || event.awayTeam || 'Away').trim() || 'Away';

  let h2hHome: number | null = null;
  let h2hDraw: number | null = null;
  let h2hAway: number | null = null;
  let over25: number | null = null;
  let under25: number | null = null;

  for (const bm of Array.isArray(bookmakers) ? bookmakers : []) {
    for (const mkt of Array.isArray(bm?.markets) ? bm.markets : []) {
      if (mkt?.key === 'h2h' && Array.isArray(mkt.outcomes)) {
        const h = mkt.outcomes.find((o) => o?.name === home);
        const a = mkt.outcomes.find((o) => o?.name === away);
        const d = mkt.outcomes.find((o) => String(o?.name ?? '').toLowerCase().includes('draw'));

        if (h && h2hHome === null) h2hHome = toValidOdds(h.price);
        if (a && h2hAway === null) h2hAway = toValidOdds(a.price);
        if (d && h2hDraw === null) h2hDraw = toValidOdds(d.price);
      }

      if (mkt?.key === 'totals' && Array.isArray(mkt.outcomes)) {
        const ov = mkt.outcomes.find(
          (o) => String(o?.name ?? '').toLowerCase() === 'over' && Number(o?.point) === 2.5
        );
        const un = mkt.outcomes.find(
          (o) => String(o?.name ?? '').toLowerCase() === 'under' && Number(o?.point) === 2.5
        );

        if (ov && over25 === null) over25 = toValidOdds(ov.price);
        if (un && under25 === null) under25 = toValidOdds(un.price);
      }
    }
  }

  const markets: EventMarket[] = [];

  const h2hOutcomes: MarketOutcome[] = [
    h2hHome !== null ? { code: '1', label: `1 (${home})`, odds: h2hHome } : null,
    h2hDraw !== null ? { code: 'X', label: 'Draw (X)', odds: h2hDraw } : null,
    h2hAway !== null ? { code: '2', label: `2 (${away})`, odds: h2hAway } : null,
  ].filter((item): item is MarketOutcome => item !== null);

  if (h2hOutcomes.length > 0) {
    markets.push({
      marketKey: 'H2H',
      marketLabel: 'Match Result (1X2)',
      lineValue: null,
      outcomes: h2hOutcomes,
    });
  }

  if (h2hHome !== null && h2hDraw !== null && h2hAway !== null) {
    const p1 = 1 / h2hHome;
    const px = 1 / h2hDraw;
    const p2 = 1 / h2hAway;

    const dc1X = Number(Math.max(1.05, 0.94 / (p1 + px)).toFixed(2));
    const dc12 = Number(Math.max(1.05, 0.94 / (p1 + p2)).toFixed(2));
    const dcX2 = Number(Math.max(1.05, 0.94 / (px + p2)).toFixed(2));

    markets.push({
      marketKey: 'DOUBLE_CHANCE',
      marketLabel: 'Double Chance',
      lineValue: null,
      outcomes: [
        { code: '1X', label: `1X (${home} or Draw)`, odds: dc1X },
        { code: '12', label: `12 (${home} or ${away})`, odds: dc12 },
        { code: 'X2', label: `X2 (Draw or ${away})`, odds: dcX2 },
      ],
    });
  }

  const totalOutcomes: MarketOutcome[] = [
    over25 !== null ? { code: 'OVER_2_5', label: 'Over 2.5 Goals', odds: over25 } : null,
    under25 !== null ? { code: 'UNDER_2_5', label: 'Under 2.5 Goals', odds: under25 } : null,
  ].filter((item): item is MarketOutcome => item !== null);

  if (totalOutcomes.length > 0) {
    markets.push({
      marketKey: 'OVER_UNDER',
      marketLabel: 'Total Goals (Over / Under 2.5)',
      lineValue: 2.5,
      outcomes: totalOutcomes,
    });
  }

  if (h2hHome !== null && h2hAway !== null) {
    const avgSideOdds = (h2hHome + h2hAway) / 2;
    const bttsYes = Number(Math.max(1.25, avgSideOdds * 0.88).toFixed(2));
    const bttsNo = Number(Math.max(1.25, avgSideOdds * 0.96).toFixed(2));

    markets.push({
      marketKey: 'BTTS',
      marketLabel: 'Both Teams to Score',
      lineValue: null,
      outcomes: [
        { code: 'BTTS_YES', label: 'Yes (Both Teams Score)', odds: bttsYes },
        { code: 'BTTS_NO', label: 'No (Clean Sheet)', odds: bttsNo },
      ],
    });
  }

  return markets;
}