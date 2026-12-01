import React, { useEffect, useState } from 'react';
import { initializeApp, getApps } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup } from 'firebase/auth';

// 1. Firebase Initialization (Uses Vite Client Env Vars)
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

// 2. Helper to route API calls to Render Web Service or local proxy
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '';
const STORAGE_KEY = 'sovereignBetSession';

function api(path) {
  const cleanBase = API_BASE_URL.replace(/\/$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${cleanBase}${cleanPath}`;
}

export function AuthGate() {
  const [session, setSession] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    } catch {
      return null;
    }
  });
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Validate session on mount via Render API
  useEffect(() => {
    if (!session?.token) return;
    let active = true;

    fetch(api('/api/auth/me'), {
      headers: { Authorization: `Bearer ${session.token}` },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('Session expired');
        const data = await response.json();
        if (!active) return;
        const next = { ...session, ...data.user };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        setSession(next);
        window.dispatchEvent(new CustomEvent('sovereign-auth-changed', { detail: next }));
      })
      .catch(() => {
        if (!active) return;
        localStorage.removeItem(STORAGE_KEY);
        setSession(null);
        window.dispatchEvent(new CustomEvent('sovereign-auth-changed', { detail: null }));
      });

    return () => {
      active = false;
    };
  }, []);

  // Email / Password Form Submit
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');

    try {
      const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const response = await fetch(api(endpoint), {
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
    } finally {
      setBusy(false);
    }
  };

  // Google OAuth Sign-In Handshake
  const handleGoogleSignIn = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const idToken = await result.user.getIdToken();

      // Exchange Firebase ID Token with Render Backend Session Handler
      const response = await fetch(api('/api/auth/google'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          uid: result.user.uid,
          email: result.user.email,
          displayName: result.user.displayName,
          photoURL: result.user.photoURL,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Google Authentication failed on server.');

      const next = {
        email: result.user.email,
        displayName: result.user.displayName,
        uid: result.user.uid,
        token: idToken,
        ...data.user,
      };

      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setSession(next);
      window.dispatchEvent(new CustomEvent('sovereign-auth-changed', { detail: next }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    try {
      await fetch(api('/api/auth/logout'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${session?.token || ''}` },
      });
      await auth.signOut();
    } catch {}

    localStorage.removeItem(STORAGE_KEY);
    setSession(null);
    window.dispatchEvent(new CustomEvent('sovereign-auth-changed', { detail: null }));
  };

  // Signed In User Dock
  if (session?.token) {
    return (
      <div className="fixed bottom-3 right-3 z-40 flex items-center gap-2 rounded-full border border-slate-700 bg-slate-900/95 px-4 py-2 text-xs text-slate-200 shadow-lg backdrop-blur-md">
        <span className="max-w-40 truncate font-mono text-emerald-400">
          {session.email || session.displayName}
        </span>
        <button
          type="button"
          onClick={signOut}
          className="font-semibold text-rose-400 hover:text-rose-300"
        >
          Sign out
        </button>
      </div>
    );
  }

  // Auth Overlay Modal (Styled for Sovereign Bets Dark Terminal UI)
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-slate-950/85 p-4 backdrop-blur-md">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl text-slate-100">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            {mode === 'register' ? 'Create Account' : 'Sovereign Bets Login'}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Access the sports arena, flight engine, and instant $1,000 grant.
          </p>
        </div>

        {/* Google Sign-In Primary Action */}
        <button
          type="button"
          disabled={busy}
          onClick={handleGoogleSignIn}
          className="flex w-full items-center justify-center gap-3 rounded-lg border border-slate-700 bg-slate-800 px-4 py-3 font-semibold text-white transition hover:bg-slate-700 disabled:opacity-50"
        >
          <svg className="h-5 w-5" viewBox="0 0 24 24">
            <path
              fill="#EA4335"
              d="M12 5c1.6 0 3 .6 4.1 1.6l3.1-3.1C17.3 1.7 14.8 1 12 1 7.5 1 3.7 3.6 1.9 7.3l3.7 2.9C6.5 7.3 9 5 12 5z"
            />
            <path
              fill="#4285F4"
              d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.8-2.4 3.7l3.7 2.9c2.2-2 3.7-5 3.7-8.8z"
            />
            <path
              fill="#FBBC05"
              d="M5.6 14.8c-.2-.7-.4-1.5-.4-2.3s.2-1.6.4-2.3L1.9 7.3C.7 9.7 0 12.3 0 15s.7 5.3 1.9 7.7l3.7-2.9z"
            />
            <path
              fill="#34A853"
              d="M12 23c3.2 0 6-1.1 8-3l-3.7-2.9c-1.1.7-2.5 1.2-4.3 1.2-3 0-5.5-2.3-6.4-5.2L1.9 16C3.7 19.7 7.5 23 12 23z"
            />
          </svg>
          Sign in with Google
        </button>

        <div className="relative flex items-center justify-center">
          <div className="w-full border-t border-slate-800"></div>
          <span className="absolute bg-slate-900 px-3 text-xs uppercase tracking-wider text-slate-500">
            or continue with email
          </span>
        </div>

        <form onSubmit={submit} className="space-y-4">
          {mode === 'register' && (
            <label className="block text-sm font-medium text-slate-300">
              Display name
              <input
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-emerald-500 focus:outline-none"
                maxLength={100}
              />
            </label>
          )}

          <label className="block text-sm font-medium text-slate-300">
            Email
            <input
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <label className="block text-sm font-medium text-slate-300">
            Password
            <input
              type="password"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              required
              minLength={mode === 'register' ? 10 : 1}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-emerald-500 focus:outline-none"
            />
            {mode === 'register' && (
              <span className="mt-1 block text-xs text-slate-500">At least 10 characters.</span>
            )}
          </label>

          {error && (
            <p role="alert" className="rounded-lg bg-rose-950/50 border border-rose-800 p-3 text-sm text-rose-300">
              {error}
            </p>
          )}

          <button
            disabled={busy}
            className="w-full rounded-lg bg-emerald-600 px-4 py-3 font-semibold text-slate-950 transition hover:bg-emerald-500 disabled:opacity-60"
          >
            {busy ? 'Authenticating…' : mode === 'register' ? 'Create account' : 'Sign in'}
          </button>
        </form>

        <p className="text-center text-sm text-slate-400">
          {mode === 'register' ? 'Already have an account?' : 'New here?'}{' '}
          <button
            type="button"
            onClick={() => {
              setError('');
              setMode(mode === 'register' ? 'login' : 'register');
            }}
            className="font-semibold text-emerald-400 hover:underline"
          >
            {mode === 'register' ? 'Sign in' : 'Create account'}
          </button>
        </p>
      </div>
    </div>
  );
}