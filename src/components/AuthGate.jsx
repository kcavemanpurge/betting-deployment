import React, { useEffect, useState } from 'react';

const STORAGE_KEY = 'sovereignBetSession';

export function AuthGate() {
  const [session, setSession] = useState(() => {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch { return null; }
  });
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!session?.token) return;
    fetch('/api/auth/me', { headers: { Authorization: `Bearer ${session.token}` } })
      .then(async (res) => {
        if (!res.ok) throw new Error('Your session expired. Please sign in again.');
        const data = await res.json();
        const next = { ...session, ...data.user };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        setSession(next);
        window.dispatchEvent(new CustomEvent('sovereign-auth-changed', { detail: next }));
      })
      .catch(() => { localStorage.removeItem(STORAGE_KEY); setSession(null); });
  // Validate once when the app loads; subsequent auth changes are handled in this component.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, displayName }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to authenticate.');
      const next = { ...data.user, token: data.token };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setSession(next);
      window.dispatchEvent(new CustomEvent('sovereign-auth-changed', { detail: next }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to authenticate.');
    } finally { setBusy(false); }
  };

  const signOut = async () => {
    try { await fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${session?.token || ''}` } }); } catch {}
    localStorage.removeItem(STORAGE_KEY);
    setSession(null);
    window.dispatchEvent(new CustomEvent('sovereign-auth-changed', { detail: null }));
  };

  if (session?.token) {
    return <div className="fixed bottom-3 right-3 z-40 flex items-center gap-2 rounded-full border border-slate-200 bg-white/95 px-3 py-2 text-xs shadow-lg"><span className="max-w-40 truncate text-slate-700">Signed in: {session.email}</span><button type="button" onClick={signOut} className="font-semibold text-blue-700 hover:text-blue-900">Sign out</button></div>;
  }

  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
    <form onSubmit={submit} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-2xl">
      <div><h1 className="text-2xl font-bold text-slate-900">{mode === 'register' ? 'Create your account' : 'Sign in'}</h1><p className="mt-1 text-sm text-slate-600">Use your email and password to access your Sovereign Bet account.</p></div>
      {mode === 'register' && <label className="block text-sm font-medium text-slate-700">Display name<input autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" maxLength={100} /></label>}
      <label className="block text-sm font-medium text-slate-700">Email<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" /></label>
      <label className="block text-sm font-medium text-slate-700">Password<input type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} required minLength={mode === 'register' ? 10 : 1} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" />{mode === 'register' && <span className="mt-1 block text-xs text-slate-500">Use at least 10 characters.</span>}</label>
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      <button disabled={busy} className="w-full rounded-lg bg-blue-700 px-4 py-3 font-semibold text-white hover:bg-blue-800 disabled:opacity-60">{busy ? 'Please wait…' : mode === 'register' ? 'Create account' : 'Sign in'}</button>
      <p className="text-center text-sm text-slate-600">{mode === 'register' ? 'Already have an account?' : 'New here?'} <button type="button" onClick={() => { setError(''); setMode(mode === 'register' ? 'login' : 'register'); }} className="font-semibold text-blue-700">{mode === 'register' ? 'Sign in' : 'Create account'}</button></p>
    </form>
  </div>;
}
