import React, { useCallback, useEffect, useState } from 'react';
import { BettingCanvas } from './components/BettingCanvas.jsx';
import { AviatorEngine } from './components/AviatorEngine.jsx';
import { Top5FootballSim } from './components/Top5FootballSim.jsx';
import { LiveOddsPortal } from './components/LiveOddsPortal.jsx';
import { BetSlip } from './components/BetSlip.jsx';
import { UserProfileModal } from './components/UserProfileModal.jsx';
import { sound } from './utils/audio.js';
import { Activity, Database, DollarSign, Flame, Plane, RefreshCw, ShieldCheck, Trophy, User, Volume2, VolumeX } from 'lucide-react';

const SESSION_KEY = 'sovereignBetSession';
const WALLET = '4AB1u2f16V1Vno2fzN4GTN41MTSWjW4E3ViN4bg3qA4m';
const TABS = [
  { id: 'cockpit', label: 'Aviator & Flight', icon: Plane },
  { id: 'football', label: 'Top 5 Football', icon: Trophy },
  { id: 'odds', label: 'Sports & Live Events', icon: Flame },
  { id: 'schema', label: 'Ledger Schema', icon: Database },
];

function readSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; }
}

export default function App() {
  const [session, setSession] = useState(readSession);
  const [userId, setUserId] = useState(session?.userId || session?.id || '');
  const [balance, setBalance] = useState(Number(session?.balance) || 0);
  const [engineMode, setEngineMode] = useState('aviator');
  const [wagerAmount, setWagerAmount] = useState(10);
  const [autoCashout, setAutoCashout] = useState('2.00');
  const [useAutoCashout, setUseAutoCashout] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [settlements, setSettlements] = useState([]);
  const [ledgerSource, setLedgerSource] = useState('POSTGRES_LEDGER');
  const [loadingLedger, setLoadingLedger] = useState(false);
  const [activeTab, setActiveTab] = useState('cockpit');
  const [profileOpen, setProfileOpen] = useState(false);
  const [picks, setPicks] = useState([]);
  const [boost, setBoost] = useState(null);

  const syncUser = useCallback((next) => {
    setSession(next);
    setUserId(next?.userId || next?.id || '');
    setBalance(Number(next?.balance) || 0);
    setSettlements([]);
  }, []);

  useEffect(() => {
    const onAuth = (event) => syncUser(event.detail || null);
    window.addEventListener('sovereign-auth-changed', onAuth);
    return () => window.removeEventListener('sovereign-auth-changed', onAuth);
  }, [syncUser]);

  const fetchLedger = useCallback(async () => {
    if (!session?.token) { setSettlements([]); return; }
    setLoadingLedger(true);
    try {
      const response = await fetch('/api/settle');
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Ledger unavailable');
      setSettlements(Array.isArray(data.settlements) ? data.settlements : []);
      setLedgerSource(data.source || 'POSTGRES_LEDGER');
      if (data.availableBalance !== undefined) setBalance(Number(data.availableBalance) || 0);
    } catch (error) {
      console.error('Ledger refresh failed:', error);
    } finally { setLoadingLedger(false); }
  }, [session?.token]);

  useEffect(() => { fetchLedger(); }, [fetchLedger]);

  const handleSettlement = useCallback((record) => {
    setSettlements((previous) => [record, ...previous.filter((item) => item.session_id !== record.session_id)].slice(0, 50));
    fetchLedger();
  }, [fetchLedger]);

  const placeAccumulator = async (amount, details = {}) => {
    if (!session?.token) throw new Error('Sign in before placing a wager.');
    const selections = (details.picks || []).map((pick) => ({
      eventId: String(pick.matchId || pick.id || ''),
      match: String(pick.match || ''), league: String(pick.league || ''),
      outcome: String(pick.selectionName || pick.selection || ''), price: String(pick.price || 0),
    }));
    const idempotencyKey = `acca-${globalThis.crypto?.randomUUID?.() || Date.now()}`;
    const response = await fetch('/api/wager-place', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-idempotency-key': idempotencyKey },
      body: JSON.stringify({ userId, idempotencyKey, marketType: selections.length > 1 ? 'SPORTS_ACCUMULATOR' : 'SPORTS_SINGLE', stakeAmount: String(amount), oddsOrMultiplier: String(details.totalOdds || 1), selections }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Wager was rejected.');
    const nextBalance = Number(data.availableBalance);
    if (Number.isFinite(nextBalance)) {
      setBalance(nextBalance);
      const next = { ...session, balance: nextBalance };
      localStorage.setItem(SESSION_KEY, JSON.stringify(next));
      setSession(next);
    }
  };

  const togglePick = (pick) => setPicks((previous) => {
    const exists = previous.some((item) => item.id === pick.id);
    return exists ? previous.filter((item) => item.id !== pick.id) : [...previous.filter((item) => item.matchId !== pick.matchId), pick];
  });
  const applyBoost = (odds) => { setBoost(odds); setActiveTab('cockpit'); setEngineMode('aviator'); };
  const highestMultiplier = settlements.reduce((max, row) => Math.max(max, Number(row.multiplier) || 1), 1);

  return <div className="min-h-screen bg-slate-50 text-slate-900 antialiased">
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 shadow-sm backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3"><span className="rounded-lg bg-blue-700 p-2 text-white"><Plane className="h-5 w-5" /></span><div className="min-w-0"><h1 className="text-base font-extrabold">Match &amp; Flight Sportsbook</h1><p className="max-w-[72vw] truncate text-xs text-slate-500 sm:max-w-none">Wallet: <span className="font-mono">{WALLET}</span></p></div></div>
        <div className="flex items-center gap-2 sm:gap-3">
          <button type="button" onClick={() => { sound.muted = !isMuted; setIsMuted(!isMuted); }} aria-label={isMuted ? 'Unmute sound' : 'Mute sound'} className="rounded-lg border border-slate-200 bg-slate-100 p-2">{isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4 text-blue-700" />}</button>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5"><span className="block text-[10px] font-semibold text-emerald-800">BALANCE</span><strong className="text-sm text-emerald-700">${balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong></div>
          <button type="button" onClick={() => setProfileOpen(true)} className="flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-2 text-xs font-semibold text-white"><User className="h-4 w-4" /><span className="max-w-28 truncate">{session?.email || 'Account'}</span></button>
        </div>
      </div>
      <nav aria-label="Main sections" className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 sm:px-6">
        {TABS.map(({ id, label, icon: Icon }) => <button key={id} type="button" onClick={() => setActiveTab(id)} aria-current={activeTab === id ? 'page' : undefined} className={`flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-xs font-semibold ${activeTab === id ? 'border-blue-700 text-blue-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}><Icon className="h-4 w-4" />{label}</button>)}
      </nav>
    </header>

    <main className="mx-auto w-full max-w-7xl space-y-6 px-4 py-5 sm:px-6 sm:py-7">
      {activeTab === 'cockpit' && <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="min-w-0 space-y-4 lg:col-span-8">
          <div className="flex gap-2 rounded-xl border border-slate-200 bg-white p-3"><button type="button" onClick={() => setEngineMode('aviator')} className={`rounded-lg px-3 py-2 text-xs font-bold ${engineMode === 'aviator' ? 'bg-blue-700 text-white' : 'bg-slate-100'}`}><Plane className="mr-1 inline h-4 w-4" />Aviator</button><button type="button" onClick={() => setEngineMode('vector')} className={`rounded-lg px-3 py-2 text-xs font-bold ${engineMode === 'vector' ? 'bg-blue-700 text-white' : 'bg-slate-100'}`}><Activity className="mr-1 inline h-4 w-4" />Flight Curve</button></div>
          {engineMode === 'aviator' ? <div className="flex justify-center"><AviatorEngine userId={userId} externalBalance={balance} onBalanceChange={setBalance} onSettlementComplete={handleSettlement} onOpenProfile={() => setProfileOpen(true)} boostMultiplier={boost} /></div> : <div className="space-y-4"><BettingCanvas userId={userId} wagerAmount={wagerAmount} autoCashoutMultiplier={useAutoCashout ? autoCashout : null} onSettlementComplete={handleSettlement} /><div className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2"><label className="text-xs font-semibold">Stake amount<input type="number" min="1" value={wagerAmount} onChange={(e) => setWagerAmount(Math.max(1, Number(e.target.value) || 1))} className="mt-1 w-full rounded border border-slate-300 p-2" /></label><label className="text-xs font-semibold">Auto cashout multiplier<input type="number" min="1.01" step="0.1" value={autoCashout} disabled={!useAutoCashout} onChange={(e) => setAutoCashout(e.target.value)} className="mt-1 w-full rounded border border-slate-300 p-2 disabled:bg-slate-100" /></label><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={useAutoCashout} onChange={(e) => setUseAutoCashout(e.target.checked)} />Use auto cashout</label></div></div>}
        </section>
        <aside className="min-w-0 space-y-4 lg:col-span-4"><BetSlip picks={picks} onRemovePick={(id) => setPicks((old) => old.filter((p) => p.id !== id))} onClearPicks={() => setPicks([])} balance={balance} onDeductStake={placeAccumulator} onApplyAccaToFlight={applyBoost} /><div className="grid grid-cols-2 gap-3"><div className="rounded-xl border bg-white p-4"><p className="text-xs text-slate-500">SETTLED</p><strong className="text-2xl text-blue-700">{settlements.length}</strong></div><div className="rounded-xl border bg-white p-4"><p className="text-xs text-slate-500">TOP MULTIPLIER</p><strong className="text-2xl text-emerald-700">{highestMultiplier.toFixed(2)}x</strong></div></div><section className="overflow-hidden rounded-xl border bg-white"><div className="flex items-center justify-between border-b p-4"><h2 className="flex items-center gap-2 text-sm font-bold"><ShieldCheck className="h-4 w-4 text-emerald-700" />Settlement Ledger</h2><button type="button" onClick={fetchLedger} aria-label="Refresh ledger"><RefreshCw className={`h-4 w-4 ${loadingLedger ? 'animate-spin' : ''}`} /></button></div><div className="flex justify-between bg-slate-50 px-4 py-2 text-xs text-slate-500"><span>{ledgerSource}</span><span className="text-emerald-700">{session ? 'Active' : 'Sign in required'}</span></div>{settlements.length ? <ul className="max-h-80 divide-y overflow-y-auto">{settlements.map((item, index) => <li key={item.id || item.session_id || index} className="flex items-center justify-between gap-3 p-3 text-xs"><span className="truncate">{item.session_id || item.id}</span><span>{Number(item.multiplier || 1).toFixed(2)}x</span><strong>+${Number(item.payout_amount || 0).toFixed(2)}</strong></li>)}</ul> : <p className="p-8 text-center text-sm text-slate-500">No settlements recorded yet.</p>}</section></aside>
      </div>}
      {activeTab === 'football' && <div className="grid min-w-0 gap-5 lg:grid-cols-12"><section className="min-w-0 lg:col-span-8"><Top5FootballSim picks={picks} onTogglePick={togglePick} /></section><aside className="min-w-0 lg:col-span-4"><BetSlip picks={picks} onRemovePick={(id) => setPicks((old) => old.filter((p) => p.id !== id))} onClearPicks={() => setPicks([])} balance={balance} onDeductStake={placeAccumulator} onApplyAccaToFlight={applyBoost} /></aside></div>}
      {activeTab === 'odds' && <div className="grid min-w-0 gap-5 lg:grid-cols-12"><section className="min-w-0 lg:col-span-8"><LiveOddsPortal userId={userId} onAccumulatorOddsChange={setBoost} /></section><aside className="min-w-0 lg:col-span-4"><BetSlip picks={picks} onRemovePick={(id) => setPicks((old) => old.filter((p) => p.id !== id))} onClearPicks={() => setPicks([])} balance={balance} onDeductStake={placeAccumulator} onApplyAccaToFlight={applyBoost} /></aside></div>}
      {activeTab === 'schema' && <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-6"><h2 className="mb-4 flex items-center gap-2 border-b pb-3 text-lg font-bold"><Database className="h-5 w-5 text-blue-700" />PostgreSQL &amp; Drizzle Ledger Schema</h2><pre className="max-w-full overflow-x-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">{`CREATE TABLE bet_settlements (...);\nCREATE TABLE financial_ledger (...);\nCREATE TABLE user_balances (...);\nCREATE TABLE bet_history (...);\nCREATE TABLE withdrawal_requests (...);`}</pre></section>}
    </main>

    <footer className="mt-8 border-t bg-white px-4 py-5 text-xs text-slate-600"><div className="mx-auto flex max-w-7xl flex-wrap justify-between gap-3"><span>Sign in to sync your account and ledger.</span><span className="break-all font-mono">Wallet: {WALLET}</span></div></footer>
    <UserProfileModal isOpen={profileOpen} onClose={() => setProfileOpen(false)} userId={userId} onUserChange={setUserId} balance={balance} onBalanceChange={setBalance} onRefreshLedger={fetchLedger} />
  </div>;
}
