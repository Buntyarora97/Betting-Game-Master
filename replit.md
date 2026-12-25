# 3 Batti

A complete color/number betting game platform with a React Native mobile app, React admin panel, and Express backend.

## Run & Operate

- Install dependencies from the workspace root: `pnpm install --frozen-lockfile`
- Start the managed `artifacts/api-server: API Server`, `artifacts/admin-panel: web`, and `artifacts/mobile: expo` workflows. Replit supplies each service's `PORT`; do not start duplicate servers.
- API Server: `pnpm --filter @workspace/api-server run dev` (port `8080`, routed at `/api`)
- Admin Panel: `pnpm --filter @workspace/admin-panel run dev` (port `20130`, browser preview at `/`)
- Mobile App: `pnpm --filter @workspace/mobile run dev` (Expo port `18115`, browser preview at `/mobile/`; native preview uses the Expo destination)
- The Canvas preview is an optional separate managed workflow.
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — existing PostgreSQL connection, supplied by the Replit environment; do not put credentials in source
- Required secret: `SESSION_SECRET` — JWT signing secret; the API refuses to start without it.
- Admin bootstrap secrets: `ADMIN_BOOTSTRAP_USERNAME` (3–64 characters) and `ADMIN_BOOTSTRAP_PASSWORD` (12–256 characters). Set both in Replit Secrets before restarting the API to create or rotate the initial admin account. The imported default admin is disabled when no new bootstrap credentials are configured.
- MPIN email recovery sends codes through the Resend API. Hostinger must have `RESEND_API_KEY` as a private secret and `MAIL_FROM` as a sender address on a Resend-verified domain; Replit secrets do not transfer to Hostinger. Resend's free plan still requires a domain the owner controls. New registrations require a recovery email; existing users can add one in Profile after confirming their current MPIN, while accounts without one retain admin-verified recovery. Codes expire after 10 minutes, allow five attempts, and have a 60-second resend cooldown.
- Health check: `GET /api/healthz` returns `{"status":"ok"}`.
- The imported backend initializes missing tables and seeds default game settings. Admin login is only bootstrapped from the secure environment values above; no default username/password is shipped.
- After first startup on a fresh development database, apply `scripts/setup-development.sql` in the development SQL console. This non-destructive correction adds the transaction-fee column omitted by the imported initializer; it has already been applied here. Do not run development setup scripts against production.
- Setup verification: development admin/mobile screens and authenticated API were verified before security hardening; re-enter secure admin bootstrap credentials before testing admin login again. Native device behavior has not been verified.
- UPI deposits use amount-prefilled QR intents where the payer app supports them; UTR submission remains pending for manual bank verification. Do not auto-credit based on user-entered UTR alone.
- Withdrawal fee configuration currently applies a 3% deduction. It is not represented as a legally determined GST amount; confirm tax treatment with a qualified advisor before labeling it as GST.
- Hostinger deployment requires a database reachable from the Hostinger API process, a fresh `SESSION_SECRET`, both admin bootstrap secrets, and a production API URL for the static admin build. Do not copy Replit database credentials into Hostinger without confirming that the selected database is externally reachable and appropriate.
- Android APK generation is not supported by Expo Go or this Replit shell. Use an Android build environment outside Expo Go; the Replit mobile workflow is for preview/testing.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5, port 8080
- DB: Neon PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)
- Mobile: Expo (React Native) with Expo Router, port 18115
- Admin Panel: React + Vite, port 20130

## Where things live

- `artifacts/api-server/src/routes/` — all backend routes (auth, user, game, payment, referral, admin)
- `artifacts/api-server/src/db/schema/` — all 11 DB schema files
- `lib/api-spec/openapi.yaml` — OpenAPI spec (source of truth for API contracts)
- `lib/api-client-react/src/generated/` — generated React Query hooks
- `artifacts/admin-panel/src/` — React admin panel (12 pages)
- `artifacts/mobile/app/` — Expo mobile screens
- `artifacts/mobile/contexts/AuthContext.tsx` — mobile auth with AsyncStorage
- `artifacts/mobile/constants/colors.ts` — luxury gold/dark design tokens

## Architecture decisions

- Contract-first API: OpenAPI spec → codegen → both admin panel and mobile use generated hooks
- JWT auth via SESSION_SECRET env; bcryptjs for passwords; separate admin JWT role
- Game schedule is calculated from UTC+5:30 (IST) at 9AM, 1PM, 5PM, 9PM — no cron needed, computed on-demand
- Admin panel is a pure static Vite build (no SSR) suitable for Hostinger static hosting
- Mobile auth token stored in AsyncStorage; passed to API via `setAuthTokenGetter`

## Product

**Game**: Players bet on a color (Red/Yellow/Green, 2x payout) or number (0-9, 9x payout) before each round. 4 rounds per day at 9AM, 1PM, 5PM, 9PM IST. Admin declares results manually.

**Mobile App Screens**:
- Login/Register: Animated pulsing traffic lights, gold luxury theme, animated banner with stats
- Home: Linear gradient hero banner, gold countdown timer, luxury color buttons, gold number grid
- Bets: Luxury bet cards with gradient color indicators, win/loss badges
- Wallet: Gold balance card, QR code display from admin-uploaded QR, deposit/withdraw forms
- Profile: Gold avatar, luxury referral card, bank details form

**Design System** (Luxury Gold + Dark):
- Background: `#0A0C10`
- Primary Gold: `#D4AF37` (gradient to `#A07820`)
- Cards: `#12151E`
- Border: `#242840`
- Red: `#E53935`, Yellow: `#FBC02D`, Green: `#43A047`

**Admin Panel Pages** (12 total):
- Dashboard, Users, User Detail, Deposits, Withdrawals, Games, Live Bets, UPI Settings, Referrals, Analytics, Game Settings, Audit Logs
- UPI Settings: QR upload from gallery (select image file → auto-converts to base64 → stores in DB → displays in mobile app deposit screen)

## Game Schedule (IST)

- 9:00 AM, 1:00 PM, 5:00 PM, 9:00 PM

## Hostinger Deployment

1. Use a PostgreSQL database that the Hostinger Node.js app can reach. Replit's development database is not automatically copied to Hostinger.
2. Configure `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_BOOTSTRAP_USERNAME`, `ADMIN_BOOTSTRAP_PASSWORD`, `RESEND_API_KEY`, and `MAIL_FROM` in Hostinger's private environment settings. `MAIL_FROM` must use a domain verified with Resend. Use a new, strong session secret and a 12+ character admin password.
3. Deploy the full workspace root as a Hostinger Node.js app (the API depends on workspace packages). Select Node.js 24 and pnpm; for the first build against a fresh Hostinger database, use `hostinger:api-initial-build`. After that succeeds, change the build script to `hostinger:api-build` for later deployments. Set the entry file to `artifacts/api-server/dist/index.mjs`; Hostinger provides `PORT`.
4. `hostinger:api-initial-build` applies the Drizzle schema and builds the API. Run it only against a new, empty Hostinger database. Inspect and back up existing databases before any schema changes.
5. Build the admin bundle with `VITE_API_URL=https://YOUR-API-DOMAIN BASE_PATH=/ bash scripts/package-admin-hostinger.sh`. Do not add `/api` to `VITE_API_URL`.
6. Upload the contents of `generated-artifacts/hostinger-admin/` to the website root. If the static admin and API use different domains, configure the API's allowed browser origin before using the site.
7. Set `EXPO_PUBLIC_API_URL` to the deployed API origin when building the mobile app for a separate preview environment.

The admin bundle is static; it does not include the API server or database. Actual Hostinger publishing requires access to the user's Hostinger account and confirmation.

## Android App Preview and APK

The Replit Expo workflow provides a development preview and QR code for Expo Go. Expo Go itself does not produce an installable APK. This workspace's Replit shell cannot create the requested Android APK; a separate Android build environment and release process are required.

## User preferences

- Luxury gold/dark theme: Gold (#D4AF37), Red (#E53935), Yellow (#FBC02D), Green (#43A047)
- Dark background (#0A0C10 mobile), gold accents throughout
- Admin panel to be deployed to Hostinger as a static folder

## Gotchas

- Always run codegen after changing openapi.yaml: `pnpm --filter @workspace/api-spec run codegen`
- lib/api-zod/src/index.ts must only contain `export * from "./generated/api";` — nothing else
- Do NOT run `pnpm dev` at workspace root — use workflow restart instead
- Expo uses absolute URLs (EXPO_PUBLIC_DOMAIN) since it runs outside the web proxy
- setBaseUrl is called at module level in _layout.tsx (not inside a component)
- QR codes are stored as base64 data URLs in the database qrImageUrl column (no file storage needed)

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
