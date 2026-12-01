import 'dotenv/config';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = {
  apiBaseUrl: process.env.PUBLIC_API_BASE_URL ?? '',
  wsUrl: process.env.PUBLIC_WS_URL ?? '',
  firebase: {
    apiKey: process.env.FIREBASE_WEB_API_KEY ?? '',
    authDomain: process.env.FIREBASE_AUTH_DOMAIN ?? '',
    projectId: process.env.FIREBASE_PROJECT_ID ?? '',
    appId: process.env.FIREBASE_APP_ID ?? ''
  }
};

const requiredSettings = [
  'PUBLIC_API_BASE_URL',
  'FIREBASE_WEB_API_KEY',
  'FIREBASE_AUTH_DOMAIN',
  'FIREBASE_PROJECT_ID',
  'FIREBASE_APP_ID'
];
const missingSettings = requiredSettings.filter((name) => !process.env[name]?.trim());
if (missingSettings.length) {
  throw new Error(`Cannot generate production client config; set: ${missingSettings.join(', ')}.`);
}

function validateOrigin(value, protocols, label) {
  if (!value) return;
  const parsed = new URL(value);
  if (!protocols.includes(parsed.protocol) || parsed.pathname !== '/' ||
      parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new Error(`${label} must be a bare ${protocols.join(' or ')} origin.`);
  }
}

validateOrigin(config.apiBaseUrl, ['https:', 'http:'], 'PUBLIC_API_BASE_URL');
if (config.wsUrl) {
  const parsed = new URL(config.wsUrl);
  if (!['wss:', 'ws:'].includes(parsed.protocol) || parsed.pathname === '/' ||
      parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new Error('PUBLIC_WS_URL must be a WebSocket endpoint URL, such as wss://api.example.com/ws/aviator.');
  }
}

const contents = `window.SOVEREIGN_CONFIG = ${JSON.stringify(config, null, 2)};\n`;
await writeFile(path.join(root, 'public', 'config.js'), contents, 'utf8');
console.log('Wrote public/config.js from public environment variables.');
