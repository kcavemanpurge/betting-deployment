# Environment Variable Reference

This reference covers the active TypeScript API, build-time browser configuration, and legacy Netlify/JavaScript paths still present in the repository. Secret values are intentionally omitted.

## Active Render API and server

Configure runtime entries in **Render Dashboard → sovereign-bet-api → Environment**. For local development, use a private `.env` file (not `.env.example`) at the repository root. `render.yaml` declares some entries; other supported settings can be added in the same Render Environment tab.

| Key | Required / Optional | Expected format or example | Where configured | Read by |
|---|---|---|---|---|
| `NODE_VERSION` | Required by Render manifest | Node major version, currently `20` | Render service environment / `render.yaml` | Render build and runtime |
| `PORT` | Optional; Render provides it; local default is `3000` | Integer `1`–`65535`; local example `3000` | Render-managed; local `.env` if needed | `server/index.ts`, `vite.config.js` |
| `DATABASE_URL` | Required | PostgreSQL connection URI, e.g. `postgres://USER:PASSWORD@HOST:5432/DB?sslmode=require` | Render service Environment; local `.env` | `server/index.ts`, `server/migrate.ts`; legacy consumers too |
| `FIREBASE_PROJECT_ID` | Required | Firebase project ID string | Render service Environment; local `.env`; browser config build environment | `server/index.ts`, `scripts/configure-public.mjs` |
| `ALLOWED_ORIGINS` | Optional; recommended in deployment | Comma-separated exact browser origins, e.g. `https://example.web.app,https://www.example.com` | Render service Environment; local `.env` | `server/index.ts` |
| `KYC_ENCRYPTION_KEY` | Required to use KYC document encryption/decryption | Exactly 64 hexadecimal characters (32 bytes); generate a unique key and store it as a secret | Render service Environment as a secret; local private `.env` | `server/accountVerification.ts` |
| `ODDS_API_KEY` | Optional; required for live sports feed ingestion | Provider API key string; treat as secret | Render service Environment as a secret; local private `.env` | `server/footballFeedWorker.ts`; legacy JS/Netlify paths |
| `ODDS_API_BASE_URL` | Optional | HTTPS base URL ending in `/v4`, e.g. `https://api.example.test/v4` | Render service Environment or local `.env` | `server/footballFeedWorker.ts` |
| `ODDS_QUEUE_POLL_INTERVAL_MS` | Optional; defaults to `300000` ms | Integer `60000`–`3600000`; `.env.example` sets `60000` | Render service Environment or local `.env` | `server/footballFeedWorker.ts` |
| `ODDS_API_SYNC_INTERVAL_MS` | Optional legacy fallback; prefer `ODDS_QUEUE_POLL_INTERVAL_MS` | Integer `60000`–`3600000` | Render service Environment or local `.env` only for older configuration | `server/footballFeedWorker.ts` |
| `ODDS_RESULTS_SYNC_INTERVAL_MS` | Optional; defaults to `3600000` ms | Integer `60000`–`86400000` | Render service Environment or local `.env` | `server/footballFeedWorker.ts` |
| `SOLANA_RPC_URL` | Optional for general API startup; required to dispatch approved Solana withdrawals | HTTPS Mainnet RPC URL; do not use a devnet endpoint | Render service Environment as a secret/private URL; local private `.env` | `server/services/solanaRpc.ts`, `server/services/solanaReadiness.ts` |
| `SOLANA_FEE_PAYER_SECRET_KEY` | Optional until withdrawals are enabled; required to sign a withdrawal | Base64-encoded 64-byte Solana Ed25519 keypair secret; never commit or expose it | Render service Environment as a secret; local private `.env` | `server/services/solanaSigner.ts` |
| `SOLANA_FEE_PAYER_PUBLIC_KEY` | Optional to the loader; recommended and declared by the Render manifest | Base58-encoded 32-byte public key matching the secret key | Render service Environment; local `.env` | `server/services/solanaSigner.ts` |
| `SOLANA_USDT_MINT` | Optional in code because a default exists; must match the supported mint before withdrawals | Base58 mint public key for Mainnet USDT; see the mismatch warning below | Render service Environment / `render.yaml`; local `.env` | `server/withdrawals.ts`, `server/solanaWithdrawalWorker.ts` |
| `VAPID_PUBLIC_KEY` | Optional; required for Web Push notifications | URL-safe Base64-encoded 65-byte public key generated with `npx web-push generate-vapid-keys` | Render service Environment; local `.env` | `server/adminPushService.ts` |
| `VAPID_PRIVATE_KEY` | Optional; required with `VAPID_PUBLIC_KEY` for Web Push notifications | URL-safe Base64-encoded 32-byte private key; secret, never expose to frontend | Render service Environment as a secret; local private `.env` | `server/adminPushService.ts` |
| `VAPID_SUBJECT` | Optional unless VAPID keys are configured | `mailto:admin@example.com` or an HTTPS contact URL | Render service Environment; local `.env` | `server/adminPushService.ts` |
| `AVIATOR_GROWTH_RATE` | Optional; defaults to `0.06` | Finite number greater than `0` and at most `0.5`; example `0.06` | Render service Environment or local `.env` | `server/index.ts`, `server/aviatorWorker.ts` |
| `AVIATOR_BETTING_WINDOW_MS` | Optional; defaults to `10000` ms (10 seconds) | Positive integer milliseconds; example `10000` | Render service Environment or local `.env` | `server/aviatorWorker.ts` |
| `AVIATOR_TICK_INTERVAL_MS` | Optional; defaults to `250` ms | Positive integer milliseconds; example `250` | Render service Environment or local `.env` | `server/aviatorWorker.ts` |
| `AVIATOR_MAX_MULTIPLIER` | Optional; defaults to `100` in code; values are capped at `1000` | Positive number; example `100` | Render service Environment or local `.env` | `server/aviatorWorker.ts` |

### Solana withdrawal dispatch diagnostics

The withdrawal worker initializes the RPC connection and fee-payer signer only when an approved withdrawal is queued. Missing or invalid settings therefore do not prevent API startup and may not appear in worker health until dispatch is attempted. While a request remains in `APPROVED_PENDING_DISPATCH`, `SIGNED`, or `BROADCAST`, the worker retries on a 15-second interval. Each failed cycle increments the dispatch worker's consecutive-failure count.

The database/API `dispatch_error` remains intentionally generic. Render application logs emit a structured `[WITHDRAWAL] Solana dispatch failure.` entry with the withdrawal ID, queued status, operation phase, and sanitized error/cause chain. RPC URLs and configured secret values are redacted. Search those application logs for the entry matching the failure timestamp; do not put signer secrets or full RPC URLs in support messages.

`SOLANA_FEE_PAYER_SECRET_KEY` is the transfer authority and fee payer; it must derive the public key in `SOLANA_FEE_PAYER_PUBLIC_KEY` when that optional check is configured. Its Mainnet USDT associated token account must hold the withdrawal amount, and the wallet must hold enough SOL for fees and, when needed, recipient token-account rent. `SOLANA_USDT_MINT` defaults to the official Mainnet USDT mint when unset, but any configured override must exactly match it.

## Browser configuration generation

These settings are read by `scripts/configure-public.mjs` when running `npm run config:public`. Configure them in the shell or private `.env` used for the Firebase Hosting build/deploy. They are **not all declared in `render.yaml`**. Firebase Web SDK values are browser-visible configuration, not service-account credentials; they are still omitted here.

| Key | Required / Optional | Expected format or example | Where configured | Read by |
|---|---|---|---|---|
| `PUBLIC_API_BASE_URL` | Required by the config-generation script | Bare HTTP(S) origin with no path, query, credentials, or fragment, e.g. `https://api.example.com` | Firebase Hosting build/deploy environment or local `.env` | `scripts/configure-public.mjs` |
| `PUBLIC_WS_URL` | Optional | WebSocket endpoint URL, e.g. `wss://api.example.com/ws/aviator` | Firebase Hosting build/deploy environment or local `.env` | `scripts/configure-public.mjs` |
| `FIREBASE_WEB_API_KEY` | Required by the config-generation script | Firebase Web App API key string; browser-visible, not an Admin/service-account key | Firebase Hosting build/deploy environment or local `.env` | `scripts/configure-public.mjs`; Vite client alternative |
| `FIREBASE_AUTH_DOMAIN` | Required by the config-generation script | Firebase Auth domain, e.g. `project-id.firebaseapp.com` | Firebase Hosting build/deploy environment or local `.env` | `scripts/configure-public.mjs`; Vite client alternative |
| `FIREBASE_APP_ID` | Required by the config-generation script | Firebase Web App ID string | Firebase Hosting build/deploy environment or local `.env` | `scripts/configure-public.mjs`; Vite client alternative |

## Vite client configuration

These `VITE_*` names are referenced by the alternate Vite source tree. They are compile-time browser values and are **not declared in `.env.example` or `render.yaml`**. Set them in the environment used for a Vite build if that frontend path is used; do not put server secrets in any `VITE_*` variable.

| Key | Required / Optional | Expected format or example | Where configured | Read by |
|---|---|---|---|---|
| `VITE_API_BASE_URL` | Optional; empty string means same-origin API | Bare API origin, e.g. `https://api.example.com` | Vite build environment / local `.env` | `src/utils/api.js`, `public/sovereign-bet-api.js` |
| `VITE_FIREBASE_API_KEY` | Optional for this source path; needed for Firebase client auth | Firebase Web App API key string (public client config) | Vite build environment / local `.env` | `src/components/AuthGate.jsx` |
| `VITE_FIREBASE_AUTH_DOMAIN` | Optional for this source path; needed for Firebase client auth | Firebase Auth domain | Vite build environment / local `.env` | `src/components/AuthGate.jsx` |
| `VITE_FIREBASE_PROJECT_ID` | Optional for this source path; needed for Firebase client auth | Firebase project ID | Vite build environment / local `.env` | `src/components/AuthGate.jsx` |
| `VITE_FIREBASE_APP_ID` | Optional for this source path; needed for Firebase client auth | Firebase Web App ID string | Vite build environment / local `.env` | `src/components/AuthGate.jsx` |

## Legacy Netlify and JavaScript API settings

The current Render start command runs `dist/index.js`, not `server/index.js` or the Netlify Functions. These keys are only relevant if those legacy endpoints are separately deployed or invoked; do not add them to the Render service unless that legacy service is intentionally being operated.

| Key | Required / Optional | Expected format or example | Where configured | Read by |
|---|---|---|---|---|
| `NETLIFY_DATABASE_URL` | Optional fallback; legacy only | PostgreSQL connection URI | Netlify site environment | `netlify/functions/{account-sync,wager-place,system,settle}.js` |
| `POSTGRES_URL` | Optional fallback; legacy only | PostgreSQL connection URI | Legacy Render/Netlify service environment | `server/index.js`, legacy Netlify database functions |
| `ACCOUNT_SERVICE_KEY` | Optional fallback; legacy account sync only | High-entropy shared secret | Netlify site environment as a secret | `netlify/functions/account-sync.js` |
| `SETTLEMENT_SERVICE_KEY` | Required only when authenticating the legacy settlement endpoint; fallback for legacy account sync | High-entropy shared secret | Netlify site environment as a secret | `netlify/functions/settle.js`, `netlify/functions/account-sync.js` |
| `NETLIFY_ODDS_WALLET_ADDRESS` | Optional; legacy only | Base58 wallet address | Netlify site environment | `netlify/functions/round.js`, `netlify/functions/account-sync.js`, `netlify/functions/system.js` |
| `HOT_WALLET_ADDRESS` | Optional fallback; legacy only | Base58 wallet address | Legacy service/Netlify environment | `server/index.js`, legacy Netlify functions |
| `RENDER_ODDS_WALLET_ADDRESS` | Optional; legacy `server/index.js` only | Base58 wallet address | Legacy Render service Environment | `server/index.js` |
| `FRONTEND_ORIGIN` | Optional; legacy `server/index.js` only | Browser origin, e.g. `https://example.web.app` | Legacy Render service Environment | `server/index.js` |

## Name and value mismatches to resolve

1. **`SOLANA_USDT_MINT`:** `render.yaml`, `.env.example`, and `OFFICIAL_SOLANA_USDT_MINT` in `server/withdrawals.ts` now use `Es9vMFrzaCERmJfrF4H2FYD4KConKY11MccE8BenwNYB`. `configuredUsdtMint()` rejects any other value. No local `.env` file is present in this workspace; set the same value there if you create one.
2. **Odds polling alias:** `ODDS_QUEUE_POLL_INTERVAL_MS` is the current preferred key, but `ODDS_API_SYNC_INTERVAL_MS` remains a fallback. The validation error mentions the fallback name even when the preferred key is being read. Use `ODDS_QUEUE_POLL_INTERVAL_MS` for new deployments.
3. **Runtime vs build-time Firebase settings:** `FIREBASE_PROJECT_ID` is shared by the API and browser config generator. `FIREBASE_WEB_API_KEY`, `FIREBASE_AUTH_DOMAIN`, and `FIREBASE_APP_ID` are build-time browser settings; they are not currently declared in `render.yaml`, since the Render service does not run `npm run config:public`.
4. **Legacy database aliases:** `DATABASE_URL` is canonical for the active TypeScript Render API. `POSTGRES_URL` and `NETLIFY_DATABASE_URL` are compatibility fallbacks in the older JS/Netlify code, not substitutes to configure for the active service.
5. **No fee-payer authority alias:** the active Solana transfer derives the source token account and transfer authority from `SOLANA_FEE_PAYER_SECRET_KEY`; no separate source-token authority environment variable is read.

`NODE_ENV` is not explicitly read by application code. `process.env` values in test files are test fixtures and are not deployment settings.
