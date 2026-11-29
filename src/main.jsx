import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { AuthGate } from './components/AuthGate.jsx';
import './index.css';

// Translate leftover legacy function calls to first-party Render API routes.
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init = {}) => {
  const original = input instanceof Request ? input : null;
  const rawUrl = original ? original.url : String(input);
  const url = new URL(rawUrl, window.location.origin);
  if (url.pathname.startsWith('/.netlify/functions/')) {
    url.pathname = `/api/${url.pathname.slice('/.netlify/functions/'.length)}`;
  }
  const session = (() => { try { return JSON.parse(localStorage.getItem('sovereignBetSession') || 'null'); } catch { return null; } })();
  const headers = new Headers(init.headers || original?.headers || undefined);
  if (session?.token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${session.token}`);
  return nativeFetch(new Request(url, original || undefined), { ...init, headers });
};

createRoot(document.getElementById('root')).render(<><App /><AuthGate /></>);
