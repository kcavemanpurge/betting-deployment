import 'dotenv/config';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { WebSocketServer, WebSocket } from 'ws';
import { runAviatorLoop } from './aviatorWorker.js';
import { runFootballFeedLoop } from './footballFeedWorker.js';
import { createApiRouter } from './router.js';
import { runVirtualFootballLoop } from './vfsRounds.js';
import { runSolanaWithdrawalLoop } from './solanaWithdrawalWorker.js';
import type { PublicAviatorRound } from './aviatorWorker.js';
import { AdminPushService } from './adminPushService.js';
import { AdminRealtime } from './adminRealtime.js';
import { workerHealth } from './workerHealth.js';

async function main(): Promise<void> {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const databaseUrl = process.env.DATABASE_URL;
  if (!projectId) throw new Error('FIREBASE_PROJECT_ID must be configured.');
  if (!databaseUrl) throw new Error('DATABASE_URL must be configured.');

  const firebaseApp = getApps()[0] ?? initializeApp({
    projectId
  });
  const pool = new Pool({ connectionString: databaseUrl, max: 10 });
  await pool.query('SELECT 1');

  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const app = express();
  const server = createServer(app);
  const webSocketServer = new WebSocketServer({
    server,
    path: '/ws/aviator',
    maxPayload: 2048
  });
  const clients = new Set<WebSocket>();
  const verifyToken = (token: string) => getAuth(firebaseApp).verifyIdToken(token);
  const adminRealtime = new AdminRealtime(server, new Set(allowedOrigins), verifyToken);
  const adminPush = new AdminPushService(pool);

  const csp = helmet.contentSecurityPolicy.getDefaultDirectives();
  csp['script-src'] = ["'self'", 'https://www.gstatic.com', 'https://apis.google.com'];
  csp['connect-src'] = [
    "'self'",
    'https://identitytoolkit.googleapis.com',
    'https://securetoken.googleapis.com',
    'https://www.googleapis.com',
    'wss:'
  ];
  csp['frame-src'] = ['https://*.firebaseapp.com', 'https://accounts.google.com'];
  app.use(helmet({
    contentSecurityPolicy: { directives: csp },
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }
  }));
  app.set('trust proxy', 1);
  if (allowedOrigins.length) app.use(cors({ origin: allowedOrigins }));
  app.use(express.json({ limit: '16kb', strict: true }));
  app.use('/api', rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false
  }));
  app.use('/api/wallet/withdraw', rateLimit({
    windowMs: 60 * 60_000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false
  }));
  app.use('/api/wager/vfs', rateLimit({
    windowMs: 60_000,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false
  }));
  app.use('/api/vfs/on-demand', rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false
  }));
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/ready', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ready' });
    } catch (error) {
      console.error(
        '[HEALTH] Readiness check failed.',
        error instanceof Error ? error.name : 'UnknownError'
      );
      res.status(503).json({ status: 'unavailable' });
    }
  });

  const growthRate = Number(process.env.AVIATOR_GROWTH_RATE ?? '0.06');
  if (!Number.isFinite(growthRate) || growthRate <= 0 || growthRate > 0.5) {
    throw new Error('AVIATOR_GROWTH_RATE must be greater than 0 and no more than 0.5.');
  }
  app.use('/api', createApiRouter(
    pool,
    verifyToken,
    () => growthRate,
    adminPush,
    async (withdrawalId, createdAt) => {
      adminRealtime.publish({
        type: 'NEW_WITHDRAWAL_REQUEST',
        withdrawalId,
        createdAt
      });
      await adminPush.notifyWithdrawal(withdrawalId);
    }
  ));
  const publicDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
  app.use(express.static(publicDirectory, { index: 'index.html', fallthrough: true }));
  app.use((_req, res) => res.status(404).json({ error: 'Resource not found.' }));
  app.use(((error: unknown, _req, res, _next) => {
    console.error('[HTTP] Request failed.', error);
    if (res.headersSent) return;
    res.status(400).json({ error: 'The request could not be completed.' });
  }) as express.ErrorRequestHandler);

  webSocketServer.on('connection', (socket, request) => {
    const origin = request.headers.origin;
    if (origin && allowedOrigins.length && !allowedOrigins.includes(origin)) {
      socket.close(1008, 'Origin not allowed');
      return;
    }
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    socket.on('error', (error) => console.error('[WS] Client connection error.', error));
  });

  const port = Number(process.env.PORT ?? '3000');
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer from 1 to 65535.');
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      console.log(`Sovereign Bet API listening on :${port}`);
      resolve();
    });
  });

  const publish = (round: PublicAviatorRound): void => {
    const message = JSON.stringify({ type: 'aviator.round', round });
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) client.send(message);
    }
  };
  const workerShutdown = new AbortController();
  const worker = runAviatorLoop(pool, publish, workerShutdown.signal);
  const footballFeedWorker = runFootballFeedLoop(pool, workerShutdown.signal);
  const virtualFootballWorker = runVirtualFootballLoop(pool, workerShutdown.signal);
  const solanaWithdrawalWorker = runSolanaWithdrawalLoop(pool, workerShutdown.signal);
  void worker.catch((error: unknown) => {
    workerHealth.failure('aviator-rounds', error);
    console.error('[AVIATOR] Worker stopped unexpectedly.', error);
    process.exitCode = 1;
    server.close();
  });
  void footballFeedWorker.catch((error: unknown) => {
    workerHealth.failure('sports-feed', error);
    workerHealth.failure('sports-results', error);
    console.error('[FOOTBALL FEED] Worker stopped unexpectedly.', error);
    process.exitCode = 1;
    server.close();
  });
  void virtualFootballWorker.catch((error: unknown) => {
    workerHealth.failure('virtual-football', error);
    console.error('[VFS] Worker stopped unexpectedly.', error);
    process.exitCode = 1;
    server.close();
  });
  void solanaWithdrawalWorker.catch((error: unknown) => {
    workerHealth.failure('withdrawal-dispatch', error);
    console.error(
      '[WITHDRAWAL] Solana dispatcher stopped unexpectedly.',
      error instanceof Error ? error.name : 'UnknownError'
    );
    process.exitCode = 1;
    server.close();
  });

  const close = (): void => {
    workerShutdown.abort();
    for (const client of clients) client.close(1001, 'Server shutting down.');
    adminRealtime.close();
    webSocketServer.close();
    server.close(() => {
      void Promise.allSettled([
        worker,
        footballFeedWorker,
        virtualFootballWorker,
        solanaWithdrawalWorker
      ]).then(() => pool.end());
    });
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

void main().catch((error: unknown) => {
  console.error('[STARTUP] Sovereign Bet API failed to start.', error);
  process.exitCode = 1;
});
