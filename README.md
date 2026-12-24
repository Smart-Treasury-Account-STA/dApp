# Smart Treasury Account dApp

Console for Smart Treasury Account treasuries on Stellar mainnet, served at `https://smarttreasury.io/app`. The same code runs the testnet deployment at `https://testnet.smarttreasury.io/app`; only the environment differs. It covers wallet connection, treasury deployment through the published `account_factory`, status inspection, signers and context rules, policy preflight, nonce checks, payment and split simulation and submission, scheduled payments, guardians, and the relayer that executes scheduled payments.

The contract integration model follows the Smart Treasury Account contract specification and the deployment record published by the contract repository.

## Documentation

Architecture notes and the engineering standards this repository follows are maintained outside the public repository, in the workspace's `.rness/` context (it replaced `agent/` on 2026-12-17):

- `.rness/docs/dapp/technical-documentation.md`: architecture, required dApp features, services, APIs, relayer model, data model, and security boundaries.
- `.rness/docs/dapp/developer-guide.md`: setup, environment configuration, local testing, wallet validation, scheduled payment testing, relayer operation, and extension workflow.
- `.rness/standards/`: engineering, architecture, Next.js, UI, blockchain, deployment, and CI standards.

In this repository, [`docs/DEVELOPER_GUIDE.md`](docs/DEVELOPER_GUIDE.md) is the contract-call reference, and the Tranche 2 and 3 verification reports are in [`docs/`](docs/). Public documentation, the user guide included, is at [smarttreasury.io/docs](https://smarttreasury.io/docs).

## Prerequisites

- Node.js 24 (what CI runs)
- pnpm 11 (pinned in `packageManager`)
- A Stellar wallet supported by Stellar Wallets Kit (Freighter, xBull, Albedo, Lobstr, Rabet, Hana, Klever), set to the same network as the deployment you use

## Installation

```bash
pnpm install
```

## Local Development

```bash
pnpm dev
```

Open `http://localhost:3000/app`. The app is built with `basePath: "/app"` (see `next.config.ts`): in production the marketing site owns `smarttreasury.io` and proxies `/app/*` to this deployment, so every route, asset, and API handler carries that prefix on every origin, including the project's own Vercel domain (where `/` redirects to `/app`).

## Validation

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

CI runs the same gate, plus `pnpm audit --prod --audit-level=high` (since `6201fa9`, 2026-12-11): a high or critical advisory in a production dependency fails the build.

## Relayer Runner

Start the Next.js app, configure the server-only relayer variables, then run due scheduled payments from an operator shell or scheduler:

```bash
RELAYER_APP_URL=http://localhost:3000/app pnpm relayer:run
```

The runner calls `POST <RELAYER_APP_URL>/api/relayer/run` with `x-relayer-token`. It submits only jobs whose ledger window is open, checks `intent_registry.get_intent` and `intent_registry.is_child_executed` before submission, and advances the local `childSequence` only after a terminal successful transaction.

## Scheduled Trigger (QStash)

`POST /api/relayer/run` also accepts deliveries signed by [Upstash QStash](https://upstash.com/docs/qstash), so a cron schedule can run due jobs without ever holding the admin token.

1. In the QStash console, copy the current and next signing keys into `QSTASH_CURRENT_SIGNING_KEY` and `QSTASH_NEXT_SIGNING_KEY` (Vercel, Production). Set `QSTASH_RELAYER_RUN_URL` to the exact destination registered in the next step, so a signature for any other URL is refused.
2. Register the schedule against the exact URL you pinned in `QSTASH_RELAYER_RUN_URL`. The deployment's own domain (`https://sta-dapp.vercel.app/app/...`, publicly reachable) avoids the marketing proxy hop; `https://smarttreasury.io/app/...` works too, as long as the registered URL and the pinned one are the same string. The route pins from the environment rather than from `request.url` because behind the proxy the two differ.

```bash
curl -X POST "https://qstash.upstash.io/v2/schedules/https://sta-dapp.vercel.app/app/api/relayer/run" \
  -H "Authorization: Bearer $QSTASH_TOKEN" \
  -H "Upstash-Cron: * * * * *" \
  -H "Upstash-Retries: 2" \
  -H "Upstash-Failure-Callback: https://<alert webhook>"
```

3. Every run answers `{"trigger":"qstash","checked":n,"executed":n,"updated":[...]}`, visible in the QStash logs. A `401` means the signature did not verify (wrong keys or a destination other than the pinned one), a `503` a missing variable, a `500` an RPC or database failure. Each non-2xx status triggers QStash's retries and then the failure callback, which is the place to hook an alert.
4. Retries and overlapping runs are safe by construction: the executor re-reads every intent and `intent_registry.is_child_executed` on chain before submitting, and a job is claimed with a conditional write on the store's current state, so of two runs -- the schedule and a direct call to a job's execute endpoint included -- exactly one submits. A job stays with its run while `executing` is inside its five-minute lease.

A run polls each submitted transaction for up to about three minutes. Leave `Upstash-Timeout` at the plan default and keep the Vercel function's maximum duration above that window, otherwise a run cut off mid-poll leaves its job in `executing`.

### Payment indexer

`POST /api/relayer/index` runs one indexer pass, in phases that each get a share of the budget so no flood can starve the next: it reads each registered treasury's own contracts' events since its cursor and records payments, children paid, cancellations and member or security changes made outside the app; settles pending payments; extends the TTL of live intents within 7 days of expiry (`extend_intent_ttl`, paid by `RELAYER_EXECUTOR_SECRET`'s account; skipped without it); then reads the token transfers into each treasury, a separate stream anyone can flood, with the time left. It alerts `RELAYER_ALERT_WEBHOOK_URL` when a cursor lags past half the RPC's event retention. The first pass over the full retention window may need a second pass, and alerts until it catches up. The RPC keeps events for about 7 days, so the schedule must run well within that: hourly.

It is triggered like the run: the operator token, or a QStash schedule whose destination is pinned in `QSTASH_RELAYER_INDEX_URL` (same signing keys).

```bash
curl -X POST "https://qstash.upstash.io/v2/schedules/https://sta-dapp.vercel.app/app/api/relayer/index" \
  -H "Authorization: Bearer $QSTASH_TOKEN" \
  -H "Upstash-Cron: 0 * * * *" \
  -H "Upstash-Retries: 2"
```

## Environment Variables

Copy one of the two examples to `.env.local`:

- `.env.mainnet.example`: mainnet, with the published contract addresses (`docs/MAINNET_DEPLOYMENT.md` in the smart-contracts repo, and `MAINNET_CONTRACTS` in `sta-sdk`).
- `.env.example`: testnet.

The variables are the same for both networks. The browser reads only public values:

- `NEXT_PUBLIC_STELLAR_RPC_URL`
- `NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE`
- `NEXT_PUBLIC_SMART_ACCOUNT_ID`
- `NEXT_PUBLIC_POLICY_ENGINE_ID`
- `NEXT_PUBLIC_INTENT_REGISTRY_ID`
- `NEXT_PUBLIC_RECOVERY_MANAGER_ID`
- `NEXT_PUBLIC_TRANSFER_ADAPTER_ID`
- `NEXT_PUBLIC_SPLIT_ADAPTER_ID`
- `NEXT_PUBLIC_DEFAULT_ASSET_CONTRACT_ID`
- `NEXT_PUBLIC_DEFAULT_DESTINATION`
- `NEXT_PUBLIC_STELLAR_EXPLORER_URL`
- `NEXT_PUBLIC_ACCOUNT_FACTORY_ID`
- `NEXT_PUBLIC_RELAYER_EXECUTOR_ADDRESS`

The mainnet default treasury (`CDTE6DBM…`) is the factory's example treasury. Its owner key is not confidential, so it is for integration testing only and must never hold value.

Do not add relayer executor keys, wallet seeds, or RPC secrets to `NEXT_PUBLIC_*` variables.

Server-only relayer variables:

- `RELAYER_EXECUTOR_SECRET`: Stellar secret key for the plain executor account configured in `intent_registry`.
- `RELAYER_ADMIN_TOKEN`: the operator credential, sent as `x-relayer-token` by `pnpm relayer:run` and accepted on every relayer endpoint; also the server secret that signs wallet challenges and session cookies. Users never hold it: queue and execute are authorized by a wallet session instead.
- `RELAYER_APP_URL`: app base URL used by `pnpm relayer:run`, including the `/app` base path (`https://smarttreasury.io/app` in production).
- `AUTH_ALLOWED_HOSTS`: comma-separated hosts for wallet sign-in; the first one is the host printed in the message users sign (`smarttreasury.io,sta-dapp.vercel.app` on mainnet). Never taken from the request. Required in production.
- `DATABASE_URL`: the Neon branch for this environment (`mainnet` in production, `testnet` for the testnet deployment).
- `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY`: optional, QStash signing keys that let a schedule call the run endpoint (see above).
- `QSTASH_RELAYER_RUN_URL`: optional, the exact destination the QStash schedule was registered with; signatures for any other URL are refused.
- `QSTASH_RELAYER_INDEX_URL`: the same for the payment indexer schedule (`/api/relayer/index`); required in production for that schedule: unset, its QStash deliveries are refused (the operator token still works).

## Architecture

- Next.js 16 App Router with TypeScript strict mode.
- Tailwind CSS v4, shadcn-style components in `src/components/ui`, and `next-themes`.
- TanStack Query provider is installed for client async state.
- Stellar reads and simulations live in `src/lib/stellarClient.ts`.
- Wallet connection is isolated in `src/lib/wallet.ts`.
- SmartAccount custom authorization planning is isolated in `src/lib/smartAccountAuth.ts`.
- Scheduled relayer queue, durable store, authorization guard, and executor logic live in `src/lib/relayer`.
- Postgres access goes through Drizzle. `src/lib/db/schema.ts` is the single source of truth for the database shape: migrations are generated from it and the stores query through it, so a column cannot exist in one place and not the other.
- The UI lives in `src/app` (routes), `src/components/shell` and `src/features`.
- Browser calls to this app's own API routes go through `apiUrl()` in `src/lib/basePath.ts`, which prepends the base path that `next/link` and the router apply on their own.

The dApp treats `smart_account` as a Soroban custom account. Payment and scheduled-payment execution are therefore modeled as:

1. Read `policy_engine.version()` fresh.
2. Generate and check a SmartAccount nonce.
3. Simulate `policy_engine.validate_policy`.
4. Build the root invocation.
5. Assemble Entry A with the contract-specific `AuthPayload`.
6. Collect one delegated signer Entry B per required signer.
7. Prepare, submit, and track the transaction from typed contract events.

## Database

Neon Postgres through Drizzle, one branch per environment. The schema lives in
`src/lib/db/schema.ts`; migrations are generated from it into
`src/lib/db/migrations` and committed.

```bash
pnpm db:generate   # after changing the schema, writes a migration
pnpm db:migrate    # applies pending migrations to DATABASE_URL
pnpm db:baseline   # one-time, for a database whose tables predate Drizzle
```

`db:migrate` targets whatever `DATABASE_URL` points at, so each branch is
migrated separately. For a Neon branch:

```bash
DATABASE_URL="$(neon connection-string <branch> --project-id <id> \
  --database-name <db> --role-name <role>)" pnpm db:migrate
```

Store tests run against PGlite, a real Postgres in-process, migrated from
those same files. A schema change that the queries do not match therefore
fails in CI rather than in production.

## Deployment

Deploy to Vercel. `main` is mainnet (Vercel Production), `testnet` is testnet (Vercel Preview); configure each environment's variables in the Vercel project settings.

Migrations are not applied on deploy. When a release carries one, run `pnpm db:migrate` against the Neon `testnet` branch, then `mainnet`, before deploying it.

Production is reached through the marketing site (`org/marketing`), which owns `smarttreasury.io` and rewrites `/app/*` to this project's Vercel origin. That proxy needs the production deployment to be reachable without Vercel Deployment Protection, or with a protection bypass configured on the marketing side.
