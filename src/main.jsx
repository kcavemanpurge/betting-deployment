import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { AuthGate } from './components/AuthGate.jsx';
import './index.css';

// Keep legacy function URLs working during the frontend cutover, but send them to Render.
// Attach the signed-in session token without exposing credentials to individual components.
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init = {}) => {
  let target = input;
  if (typeof input === 'string' && input.startsWith('/.netlify/functions/')) {
    target = input.replace('/.netlify/functions/', '/api/');
  }
  const session = (() => { try { return JSON.parse(localStorage.getItem('sovereignBetSession') || 'null'); } catch { return null; } })();
  const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
  if (session?.token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${session.token}`);
  return nativeFetch(target, { ...init, headers });
};

createRoot(document.getElementById('root')).render(<><App /><AuthGate /></>);
