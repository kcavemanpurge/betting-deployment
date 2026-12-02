# Sovereign Bet (standalone scaffold)

This directory is independent of any previous project tree. It contains a static Firebase Hosting client and an Express/PostgreSQL API, including a server-side multisport odds ingester, scheduled Virtual Football rounds, and a withdrawal review queue.

## Money and trust boundaries

- Monetary values in PostgreSQL are `BIGINT` units where 1 unit is `0.0001` of a currency unit. API amounts are decimal strings with at most four fractional digits; the server converts them to `BigInt`.
- The first verified Google/Firebase identity receives one $1,000.0000 promo grant. Promo principal and withdrawable winnings are separate buckets.
- All wager debits and settlements lock rows and commit with ledger entries in one SQL transaction. Idempotency keys are mandatory for write endpoints.
- Aviator round state, multiplier, crash point, and wager settlement are server-owned. A round seed commitment is public before betting and the seed is revealed only after the round crashes.
- The browser never creates balances, odds, fixtures, round outcomes, or settlement results. The server ingests supported upcoming and live fixtures plus real provider markets from The Odds API when `ODDS_API_KEY` is configured; sports availability depends on the provider subscription. Completed provider scores settle supported sports markets on the server.
- Virtual Football (VFS) uses the seeded `football_leagues_2627` and `football_teams_2627` tables. Each league runs an automatic 30-second betting window followed by a 12-second server simulation; its 30 generated markets, score, standings, wager payout, and ledger updates commit transactionally. Verified Google sign-in is required to wager. Match and score-only views are presentational, and Fast View never changes server timing.
- The VFS roster is the user-provided 2026/2027 dataset. It is simulation data, not a claim that those teams are verified real-world season participants. `football_teams` and `football_team_season_stats` remain separate optional real-world directory tables.
- Football settlement is restricted to Firebase custom-claim admins (`admin: true`).
- Withdrawal requests are limited to withdrawable funds, enforce a $100.0000 minimum, and enter `PENDING_ADMIN_REVIEW`. Funds are reserved in a serializable PostgreSQL transaction with an idempotent ledger entry. This endpoint queues requests only; it does not broadcast a Solana transaction or make a pending request withdrawable again automatically.
- The payout queue pins the official Solana USDT mint. `SOLANA_RPC_URL` is reserved for a separately deployed/reviewed settlement worker; no hot-wallet secret is needed or accepted by this API.

## Local setup

1. Use Node.js 20+ and PostgreSQL 14+.
2. Copy `.env.example` to `.env`; set `DATABASE_URL`, `FIREBASE_PROJECT_ID`, and `ODDS_API_KEY`. The Firebase Web SDK values can be retrieved from the selected Firebase Web App and stored in `.env`; they are client configuration, not service credentials.
3. Configure `KYC_ENCRYPTION_KEY` as a secret containing 64 hexadecimal characters, then run `npm run migrate` on both fresh and existing installations. It bootstraps `server/db.sql` and applies the versioned feed, league-directory, VFS, event-history, KYC, and market-catalog migrations/seeds transactionally.
4. Run `npm install`, `npm run check`, then `npm run dev`.
5. Open `http://localhost:3000`. Configure Firebase Web values in `.env` for Google sign-in; the server must independently verify ID tokens. The feed worker polls configured soccer, basketball, American football, baseball, and ice hockey leagues for live/upcoming odds using `ODDS_QUEUE_POLL_INTERVAL_MS` (60 seconds in `.env.example`) and syncs recent score/results hourly by default. Set `ODDS_RESULTS_SYNC_INTERVAL_MS` between 60000 and 86400000 to change the results interval. If `ODDS_API_KEY` is absent, ingestion logs that it is disabled and the board remains empty.

### Google sign-in

The browser configuration is generated from `FIREBASE_WEB_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, and `FIREBASE_APP_ID`. In the selected Console project, Google sign-in is enabled. Add any custom site host (and `localhost` for local work) under **Authentication → Settings → Authorized domains**. The API accepts only verified Google identities; its first account initialization grants the one-time promo in PostgreSQL. The current server only verifies ID tokens using Google's public signing keys and the configured project ID; it does not need a Firebase service-account private key.

### Virtual Football

The VFS migrations seed all five provided leagues and 96 teams. The API worker continuously opens a round per league, creates 30 server-priced outcomes, closes betting at the database deadline, simulates the match on the server, and settles each outcome against the final score. The SVG pitch animation visualizes the active server round; Scores Only hides the pitch, and Fast View accelerates only the presentation. The Aviator curve can still show a local preview when the API is offline.

The server serves `public/` during local development and exposes `/api/health`. `GET /api/state` and `GET /api/vfs/state` are public; account fields are included only for a valid bearer token. Write operations require a verified Google identity.

## API

- `GET /api/state` returns current unexpired sports fixtures and up to 100 supported markets per event, the current Aviator round, server time, and (when authenticated) the user's balances. Upcoming and in-play events come from The Odds API; in-play feed data older than 15 minutes is hidden. Market odds older than 15 minutes are hidden and cannot be wagered. The Sport Events view filters to upcoming fixtures; Live Events filters to in-play fixtures.
- `GET /api/vfs/state` returns the seeded VFS leagues, SQL-calculated standings, active rounds, and recent settled rounds. VFS does not call an external sports or odds provider.
- `POST /api/wager/vfs` body: `{ "roundId": "<uuid>", "marketId": "<uuid>", "stake": "10.0000" }`; requires a verified Google identity and `Idempotency-Key`. Betting closes according to the database round deadline; client-side timing cannot reopen a round.
- `GET /api/wagers/me?type=FOOTBALL|AVIATOR|VFS` returns the selected wager category's recent history and live sports cash-out offers when a fresh in-play quote is available.
- `GET /api/wallet/ledger/me` returns the authenticated user's 50 most recent persisted ledger entries, including promo/withdrawable deltas and linked wager or withdrawal status.
- `POST /api/wallet/withdraw` body: `{ "amount": "100.0000", "destinationAddress": "<Solana public key>" }`; requires `Idempotency-Key` and a verified Google identity. A successful response means queued for admin review, not paid. There is no guaranteed review or network-settlement ETA.
- `POST /api/wager/football` body: `{ "marketId": "<uuid>", "stake": "10.0000" }`; requires `Idempotency-Key`.
- `POST /api/settle/football` body: `{ "fixtureId": "<uuid>", "homeGoals": 2, "awayGoals": 1 }`; requires an admin token and `Idempotency-Key`. Completed Odds API scores also trigger server-side settlement.
- `POST /api/cashout/football` body: `{ "wagerId": "<uuid>" }`; cash-out value is calculated from a fresh live provider quote and settled atomically with the balance and ledger.
- `POST /api/wager/aviator` body: `{ "stake": "10.0000", "autoCashout": "2.0000" }`; `autoCashout` is optional and requires `Idempotency-Key`.
- `POST /api/cashout/aviator` body: `{ "wagerId": "<uuid>" }`; cashout is computed against the locked, current server round.
- `GET /ws/aviator` streams public round updates. Configure `wsUrl` in `public/config.js` for a separately hosted API.

## Sports data providers

- Real-world soccer and configured basketball, American football, baseball, and ice hockey fixtures, in-play event status, and odds use The Odds API through the server-only `ODDS_API_KEY`. `/odds` powers upcoming/live markets; `/scores` is polled hourly for available recent scores. Soccer includes match result, totals, spreads, team totals, both-teams-score, double-chance, and draw-no-bet where provided; other configured sports use supported moneyline, totals, and spread markets. Asian quarter-line quotes are excluded because settlement uses whole-score outcomes. Each odds/result observation is appended to PostgreSQL `football_event_snapshots`; completed scores settle supported wagers server-side. Live sports cash-out offers use current server quotes only while the market is open and its quote is no more than two minutes old. VFS remains sourced only from its SQL simulation tables.

## Firebase Hosting

The deployment target is the Firebase Hosting site `gen-lang-client-0423539302.web.app` in project `Gemini Project2` (`gen-lang-client-0423539302`). `.firebaserc` and `npm run deploy:hosting` select this project; its default site ID equals the project ID. A Firebase Web App registration is a separate client configuration, not a Hosting destination. The current project's Hosting auto-configuration returns app ID `1:230943506015:web:fdb6028dba099bebb7e5ea`; if a different Web App registration is intended, register it in this same Firebase project and replace the public Firebase web values without changing the Hosting target. Install the Firebase CLI (`npm install -g firebase-tools`) and run `firebase login` with an account that has deploy permission. Set `PUBLIC_API_BASE_URL` and `PUBLIC_WS_URL` to the deployed API values in `.env`, run `npm run config:public`, then `npm run deploy:hosting`. The frontend preview can load without an API, but authenticated balances and live wagering remain unavailable until the separate API and PostgreSQL database are deployed.

### Render API

`render.yaml` defines the API web service, builds the TypeScript server, applies the SQL bootstrap and migrations at startup, and exposes `/api/health` as its health check. It deliberately does not provision PostgreSQL. Before the service can start, attach or provide a persistent PostgreSQL database and set `DATABASE_URL`, `ODDS_API_KEY`, `KYC_ENCRYPTION_KEY`, and `ALLOWED_ORIGINS` in Render; use the exact Firebase Hosting origin for `ALLOWED_ORIGINS`. Generate a unique 32-byte encryption key encoded as 64 hexadecimal characters, store it only as a Render secret, and back it up securely because it is required to decrypt submitted identity documents. `FIREBASE_PROJECT_ID` is preconfigured for the selected Firebase project. The manifest uses Render's free web-service plan to avoid creating paid resources; that plan may spin down when idle and is not an always-on production tier.

Never put database credentials, feed keys, admin credentials, or payout keys in `public/` or `.env.example`.
