import React, { useCallback, useEffect, useState } from 'react';
import { Activity, RefreshCw, ShieldCheck } from 'lucide-react';

const ODDS_ENDPOINT = '/.netlify/functions/live-odds';
const WAGER_ENDPOINT = '/.netlify/functions/wager-place';

export function LiveOddsPortal({ onAccumulatorOddsChange }) {
  const [sport, setSport] = useState('soccer_epl');
  const [events, setEvents] = useState([]);
  const [selection, setSelection] = useState(null);
  const [stake, setStake] = useState('10.00');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const fetchOdds = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${ODDS_ENDPOINT}?sport=${encodeURIComponent(sport)}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Odds request failed (${response.status})`);
      setEvents(Array.isArray(data.events) ? data.events : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load odds.');
    } finally {
      setLoading(false);
    }
  }, [sport]);

  useEffect(() => {
    fetchOdds();
  }, [fetchOdds]);

  useEffect(() => {
    if (typeof onAccumulatorOddsChange === 'function') {
      onAccumulatorOddsChange(selection ? Number(selection.price) : null);
    }
  }, [onAccumulatorOddsChange, selection]);

  const choose = (event, outcome, price) => {
    const numericPrice = Number(price);
    if (!Number.isFinite(numericPrice) || numericPrice <= 1) return;
    setSelection({
      eventId: String(event.id),
      match: `${event.home_team} vs ${event.away_team}`,
      league: String(event.sport_title || sport),
      outcome: String(outcome),
      price: numericPrice,
    });
    setMessage('');
  };

  const placeWager = async () => {
    if (!selection || submitting) return;
    setSubmitting(true);
    setMessage('');
    setError('');
    const idempotencyKey = `sports-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    try {
      const response = await fetch(WAGER_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({
          idempotencyKey,
          marketType: 'SPORTS_SINGLE',
          stakeAmount: stake,
          oddsOrMultiplier: String(selection.price),
          selections: [selection],
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Wager rejected (${response.status})`);
      setMessage(`Wager accepted: ${data.wager?.id ?? 'pending'} (${data.status || 'PENDING'}).`);
      setSelection(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to place wager.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="space-y-5 rounded-xl border border-slate-800 bg-slate-950 p-5 text-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <Activity className="h-5 w-5 text-cyan-400" />
          <h2 className="font-bold uppercase tracking-wide">Live Sports &amp; Odds</h2>
        </div>
        <div className="flex items-center gap-2 text-xs text-emerald-400">
          <ShieldCheck className="h-4 w-4" /> Server-validated wager placement
        </div>
      </header>

      <div className="flex flex-wrap gap-2">
        <label className="sr-only" htmlFor="live-odds-sport">League</label>
        <select
          id="live-odds-sport"
          value={sport}
          onChange={(event) => setSport(event.target.value)}
          className="rounded border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
        >
          <option value="soccer_epl">Premier League</option>
          <option value="soccer_spain_la_liga">La Liga</option>
          <option value="soccer_italy_serie_a">Serie A</option>
          <option value="soccer_germany_bundesliga">Bundesliga</option>
          <option value="soccer_france_ligue_one">Ligue 1</option>
          <option value="soccer_uefa_champs_league">Champions League</option>
        </select>
        <button
          type="button"
          onClick={fetchOdds}
          disabled={loading}
          className="flex items-center gap-2 rounded bg-cyan-500 px-3 py-2 text-sm font-bold text-slate-950 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'Loading…' : 'Refresh odds'}
        </button>
      </div>

      {error && <p role="alert" className="rounded border border-rose-700 bg-rose-950 p-3 text-sm text-rose-200">{error}</p>}
      {message && <p role="status" className="rounded border border-emerald-700 bg-emerald-950 p-3 text-sm text-emerald-200">{message}</p>}

      <div className="grid gap-3 md:grid-cols-2">
        {events.map((event) => {
          const market = event.bookmakers?.[0]?.markets?.find((item) => item.key === 'h2h');
          const outcomes = Array.isArray(market?.outcomes) ? market.outcomes : [];
          return (
            <article key={event.id} className="space-y-3 rounded-lg border border-slate-800 bg-slate-900 p-4">
              <div>
                <p className="text-xs text-cyan-300">{event.sport_title || sport}</p>
                <h3 className="font-semibold">{event.home_team} vs {event.away_team}</h3>
                {event.commence_time && (
                  <p className="text-xs text-slate-400">{new Date(event.commence_time).toLocaleString()}</p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {outcomes.map((item) => (
                  <button
                    key={`${event.id}-${item.name}`}
                    type="button"
                    onClick={() => choose(event, item.name, item.price)}
                    className={`rounded border px-3 py-2 text-sm ${selection?.eventId === String(event.id) && selection?.outcome === item.name ? 'border-cyan-400 bg-cyan-950 text-cyan-100' : 'border-slate-700 bg-slate-950 hover:border-cyan-500'}`}
                  >
                    {item.name}: {item.price}
                  </button>
                ))}
              </div>
            </article>
          );
        })}
        {!loading && events.length === 0 && !error && (
          <p className="text-sm text-slate-400">No events are currently available.</p>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-3 border-t border-slate-800 pt-4">
        <div>
          <label htmlFor="live-odds-stake" className="mb-1 block text-xs text-slate-400">Stake</label>
          <input
            id="live-odds-stake"
            type="number"
            min="0.0001"
            step="0.0001"
            value={stake}
            onChange={(event) => setStake(event.target.value)}
            className="rounded border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
          />
        </div>
        <button
          type="button"
          disabled={!selection || submitting || loading}
          onClick={placeWager}
          className="rounded bg-emerald-500 px-4 py-2 font-bold text-slate-950 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? 'Submitting…' : 'Place selected wager'}
        </button>
        {selection && <span className="text-xs text-slate-300">{selection.match} — {selection.outcome} @ {selection.price}</span>}
      </div>
    </section>
  );
}
