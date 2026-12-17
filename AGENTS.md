<!-- BEGIN rness -->
<!-- rness · scope: dapp · contract: 1 · hash: b52e34019f48 · generated: run `rness sync`, never edit inside this block -->
This directory is scope `dapp` of rness workspace `Smart-Treasury-Account-STA`. Full context lives in
`../../.rness/`: start at its `AGENTS.md`, then task-relevant `adr/`, `specs/`, `plans/`;
live: `rness context --scope dapp`. If `.rness/` is not reachable, this is a
standalone clone: the rules below are all you have.

## Rules
<!-- rness: standards/architecture.md -->
# Architecture and Repository Strategy

Choose the lightest repository structure that fits the product. Do not introduce a monorepo, separate repository, package, service, or abstraction without a clear ownership or reuse need.

## Repository choice

### Single repository

Use a single repository for a small, cohesive application or when one deployable is the clear product boundary.

### Monorepo

Use a pnpm workspace and Turborepo when multiple applications or packages are tightly coupled, share release cadence, and benefit from atomic changes. Typical candidates are a web app plus shared UI, SDK, configuration, or contract packages.

Keep the workspace intentionally small. A possible shape is:

```text
apps/
  web/
packages/
  ui/
  config/
  sdk/
```

Create a package only when it has a real consumer and a clear boundary.

### Multiple repositories

Use separate repositories in the GitHub organization when components have independent ownership, permissions, release cycles, visibility, or deployment lifecycles. Common examples include an application, public SDK, API, MCP server, documentation site, and examples.

Document the contract between repositories: versioning, release ownership, compatibility expectations, and local development workflow.

## Code organization

- Prefer feature-oriented modules as the application grows.
- Keep shared utilities narrow, generic, and well named.
- Define boundaries around domains and external systems, not around speculative layers.
- Avoid circular dependencies and hidden global state.
- Prefer explicit dependency injection through function arguments when a dependency needs to vary.
- Keep server-only code separate from client code and prevent server secrets from crossing the client boundary.

<!-- rness: standards/blockchain.md -->
# Blockchain Standards

Install blockchain tooling only when the project requires it. Keep the stack minimal and select tools based on the product's chains, wallet flows, smart-contract needs, and deployment model.

This document covers two ecosystems. Use the section that matches the chain you are working on; the [implementation rules](#implementation-rules) apply to both.

## Stellar and Soroban

The current products target Stellar. See [ADR 0003](../adr/0003-openzeppelin-stellar-and-soroban-sdk-pin.md) for why these versions are what they are.

### Contracts (Rust)

- **`soroban-sdk`, pinned to the 26.x line** — currently `26.1.1`. Do **not** bump to 27.x: OpenZeppelin Stellar 0.7.2 requires `^26.1.0`, and 27.x would forfeit the audited primitives below. This pin is deliberate and is the subject of ADR 0003.
- **OpenZeppelin Stellar 0.7.2** for every primitive it provides:
  - `stellar-access` — admin and role-based access control. Never hand-roll an admin check.
  - `stellar-contract-utils` — the audited `Pausable` primitive. Never hand-roll a pause state machine.
  - `stellar-accounts` — the `SmartAccount` trait (context rules, signers, `AuthPayload`, `do_check_auth`), the `Policy` trait, and `verifiers` for signature verification including WebAuthn and passkeys.
  - `stellar-macros` — the access-control and pause attribute macros.
- **Stellar CLI** for building, deploying, and generating bindings. Build with `stellar contract build --optimize`, targeting `wasm32v1-none`.
- **The native `cargo test` harness** with `soroban_sdk::Env` and the `testutils` feature. See [`testing.md`](testing.md).

### Client (TypeScript)

- **`@stellar/stellar-sdk`** for RPC, transaction building, simulation, submission, and polling.
- **`@creit.tech/stellar-wallets-kit`** for wallet connectivity — Freighter, xBull, and others. Do not implement a custom wallet protocol.
- **`stellar contract bindings typescript`** to generate typed contract clients. Never hand-maintain duplicated contract signatures.

### Contract implementation rules

- `#![no_std]` in every contract crate.
- Return `Result<_, ContractError>` with an explicit error variant from every fallible entrypoint. Do not `panic!` on an expected rejection path.
- Emit events with the `#[contractevent]` macro on a typed event struct. `Events::publish` is deprecated in soroban-sdk 26 and fails the `-D warnings` gate.
- Fail closed. An unknown asset, unknown recipient, missing rule, or unrecognized operation is a rejection, never a default-allow. Absence of a record is a denial, not permission.
- Keep read-only validation genuinely read-only, so a client can simulate the call it is about to submit and get the same answer.
- Consume replay protection — a nonce, a sequence number — **before** transferring value, never after.
- Extend TTLs on persistent entries when reading and writing them, so long-lived state does not expire.
- Choose storage durability deliberately: `instance` for small always-read state, `persistent` for per-key records, `temporary` only for state that is genuinely disposable.

### Verification gate

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
stellar contract build --optimize --out-dir wasm
```

All four must pass. Pin the Rust toolchain in CI so builds are reproducible, and publish WASM hashes with any deployment record so a third party can rebuild and compare.

## EVM

Use this stack when a product targets Ethereum or another EVM chain.

- Viem for Ethereum interactions, encoding, decoding, and transport clients.
- Wagmi for React wallet and account integrations.
- MetaMask SDK when the product needs MetaMask-specific connectivity or features.
- WalletConnect for multi-wallet connectivity.
- Foundry for Solidity development, testing, scripting, and local workflows.
- Hardhat when its ecosystem, plugin support, or the existing repository requires it.
- OpenZeppelin Contracts for standard, audited contract primitives.
- OpenZeppelin Defender when managed operational automation is relevant.

Prefer Viem over ethers. Add ethers only for an unavoidable dependency or a documented compatibility reason.

## Implementation rules

- Separate chain configuration, contract interfaces, addresses, read operations, write operations, and UI concerns.
- Type contract interactions from the generated interface — an ABI on EVM, `stellar contract bindings typescript` on Soroban — and avoid manually duplicated signatures.
- Treat all wallet, network, transaction, and RPC data as untrusted external input.
- Make unsupported network, rejected signature, pending transaction, and reverted transaction states explicit in the UI.
- Never embed private keys, seed phrases, RPC secrets, or deployment credentials in source code or client bundles.
- Use environment variables for public RPC endpoints where appropriate and server-side secrets for privileged operations.
- Validate addresses, network identity, units, and user-entered amounts before submitting a transaction. Guard against acting on the wrong network — a mainnet action attempted from a testnet wallet must fail before any signature is requested.
- Use integer-safe unit helpers such as Viem's `parseUnits` and `formatUnits`, or `bigint` on Soroban; never use JavaScript floating point for token values.

## Smart contracts

- Use established OpenZeppelin implementations before writing custom token, access-control, or upgrade logic.
- Write tests for authorization, expected failure paths, events, accounting, and meaningful edge cases.
- Include deployment and verification steps when contracts are part of the deliverable.
- Do not claim that a contract is audited unless an independent audit has actually occurred.

<!-- rness: standards/coding-style.md -->
# TypeScript and Coding Style

## Functional programming

Use functions, not classes. Do not introduce classes, inheritance, decorators, or object-oriented frameworks unless the user explicitly requests an exception.

Prefer:

- Pure functions where practical
- Composition over inheritance
- Immutable updates
- Small, focused modules
- Explicit inputs and outputs
- Discriminated unions for state and error variants

## TypeScript

- Enable and preserve strict TypeScript settings.
- Prefer `type` declarations; use `interface` only when declaration merging or extension is genuinely needed.
- Do not use `any`. Use `unknown`, type guards, generics, or precise types instead.
- Use `satisfies` and `as const` when they preserve useful inference.
- Model nullable, loading, error, and success states explicitly.
- Avoid unsafe type assertions; narrow values at their boundaries.

## Imports and naming

- Prefer configured absolute imports such as `@/components`, `@/features`, `@/lib`, and `@/types`.
- Keep imports consistently ordered: external modules, internal aliases, then relative modules; keep type-only imports explicit.
- Choose names that explain purpose. Avoid vague names such as `data`, `utils`, `helpers`, or `manager` when a domain-specific name is possible.
- Export only the public API a module needs to expose.

## Formatting and linting

- Use the official Next.js-recommended ESLint configuration plus Prettier.
- Let Prettier own formatting and ESLint own code-quality rules; resolve conflicts through the standard integration.
- Format code automatically through the project's editor or scripts.
- Do not disable lint or type rules globally to avoid fixing an issue. Use a narrow, documented exception only when justified.

<!-- rness: standards/deployment.md -->
# Deployment and Operations

## Default platform

Deploy Next.js applications to Vercel unless the user specifies a different target.

## Delivery requirements

Before handoff, ensure the project can complete:

```bash
pnpm lint
pnpm typecheck
pnpm build
```

Do not leave build warnings or known lint/type errors unresolved. If a command is intentionally unavailable, document why and provide the closest relevant verification command.

## Vercel conventions

- Keep the application compatible with Vercel's build and runtime model.
- Configure environment variables in Vercel rather than committing secrets.
- Document required variables and whether each is needed for development, preview, or production.
- Use preview deployments for pull requests and production deployments for the primary production branch.
- Add platform-specific configuration only when it solves a demonstrated requirement.

## Reliability and security

- Fail clearly when required configuration is missing.
- Keep server-only secrets out of client bundles and logs.
- Handle expected external-service failures with useful user-facing messages and actionable server logs.
- Favor built-in Vercel and Next.js capabilities before adding operational services.

<!-- rness: standards/documentation.md -->
# Documentation Standards

## Where documentation belongs

Decide by audience before choosing a tool.

| Audience | Location | Examples |
|---|---|---|
| Agents and maintainers | `agent/` | Specs, plans, ADRs, repo current-state notes, these standards |
| An outside reader | A public documentation site | API references, security models, integration guides, operator runbooks |
| Someone reading the repository | The repository's own `README.md` | What it is, prerequisites, install, run, validate, deploy |
| A reviewer of a funded deliverable | Wherever the deliverable specifies | Milestone artifacts, review guides, deployment records |

Do not duplicate a document across two of these. A page that exists in two
places diverges, and the reader has no way to tell which copy is current.

## Public documentation sites

Use **VitePress** for public documentation sites. It is the exception to the
Next.js default in [`engineering.md`](engineering.md): documentation is content,
not an application, and VitePress gives search, navigation, dark mode, and
static output without building them.

Do not introduce Docusaurus, MkDocs, Nextra, GitBook, or a hand-rolled docs
theme unless the user asks for it or the repository already depends on it.

### Required setup

- VitePress on its latest **stable** release. `2.0.0-alpha` and similar are not
  stable — see the version rule in [`engineering.md`](engineering.md).
- pnpm for installs, scripts, and lockfiles.
- Prettier, with `pnpm format:check` in CI.
- Content in `docs/`, configuration in `docs/.vitepress/config.ts`, written in
  TypeScript via `defineConfig`.
- Scripts named `dev`, `build`, and `preview`.
- Deploy to Vercel: build command `pnpm build`, output directory
  `docs/.vitepress/dist`.

### Structure

```text
docs/
  index.md                 Home
  status.md                What is implemented today, when the project ships in stages
  <domain>/index.md        Section landing page
  <domain>/<topic>.md      Topic pages
  .vitepress/config.ts     Site config, nav, sidebar
```

Give every section an `index.md` so a nav entry never lands on a 404. Keep the
sidebar explicit rather than auto-generated: ordering is editorial, and
alphabetical ordering is almost never the order a reader needs.

### Capability limits

VitePress renders Markdown, its own container syntax (`::: tip`, `::: warning`,
`::: danger`), and Vue components. It does **not** render Mermaid diagrams
without a plugin — a ` ```mermaid ` fence ships to the reader as raw diagram
source.

Prefer a table or an ordered list over adding a diagram plugin for one figure.
If diagrams are genuinely load-bearing, add `vitepress-plugin-mermaid`
deliberately and verify the rendered output, not the source.

Verify rendered HTML before claiming a page works. `pnpm build` succeeding only
means the site compiled.

## Writing rules

These apply to any public documentation, whatever the tool.

1. **Never document unimplemented code as though it shipped.** Mark status
   inline with a `::: danger` or `::: warning` container naming what is missing,
   and link to a status page. A reader who integrates against a page that
   describes code that does not exist has been actively misled.
2. **Claim a guarantee only where evidence backs it.** Map security and
   correctness claims to the test that proves them. Mark the rest pending
   rather than asserting them.
3. **Never claim an audit that did not happen.** Using audited libraries does
   not make the code that uses them audited. State both facts separately.
4. **Date verifiable claims.** Test counts, contract addresses, and version
   pins rot. A dated claim tells a reader how much to trust it.
5. **Write the consequence, not just the mechanism.** An operator needs to know
   that an action is irreversible before taking it, not after.

## Repository README

Every repository keeps a `README.md` covering what it is, prerequisites,
installation with pnpm, local development, validation commands, environment
variables without values, deployment, and a short architecture overview. See
[`github.md`](github.md).

The README is not the documentation site. It orients someone who has just
cloned the repository; it links to the site rather than reproducing it.

<!-- rness: standards/engineering.md -->
# Engineering Standards

These instructions apply to every project unless the user explicitly overrides them. Follow them as requirements, not suggestions.

## Priorities

Build production-ready software with the following priorities, in order:

1. Simplicity
2. Readability
3. Type safety
4. Maintainability
5. Performance
6. Developer experience

Prefer straightforward, well-named code over clever abstractions. Do not over-engineer, duplicate logic, leave generated TODOs, or add unused files and dependencies.

## Baseline stack

For frontend applications, use the latest stable versions compatible with the project:

- Next.js 16
- React and TypeScript
- Next.js App Router
- Node.js LTS
- pnpm
- Tailwind CSS v4
- shadcn/ui
- next-themes
- TanStack Query
- ESLint and Prettier

Deploy to Vercel by default.

## Working rules for agents

- Start from the smallest viable architecture and dependency set.
- Check the existing project before introducing a new pattern or library.
- Keep the application runnable at every meaningful stage.
- Use stable package versions; do not select canary, beta, or release-candidate versions unless requested.
- Remove irrelevant starter boilerplate.
- Explain material trade-offs before making an ambiguous architectural choice.
- Confirm the project passes linting, type checking, and a production build before handoff.

## Quality bar

Generated code must be typed, modular, readable, easy to extend, and appropriate for production. Prefer established framework conventions to custom conventions.

<!-- rness: standards/github.md -->
# GitHub, Documentation, and CI

## Repository documentation

Every repository must contain a `README.md`. Add `LICENSE` and `CONTRIBUTING.md` when they are relevant to how the repository is shared or maintained.

The README must cover:

- What the project is and its main purpose
- Prerequisites
- Installation with pnpm
- Local development
- Available validation commands
- Environment variables, without secret values
- Deployment to Vercel
- A concise architecture overview

Keep documentation accurate as the project evolves. Do not generate placeholder documentation that does not match the codebase.

## Commit conventions

Use Conventional Commits:

```text
feat:
fix:
docs:
refactor:
perf:
test:
build:
ci:
chore:
```

Write focused commits with an imperative, descriptive subject. Do not combine unrelated changes in one commit.

## Continuous integration

Use GitHub Actions by default. The minimum workflow on pull requests and the primary branch must:

1. Install dependencies with pnpm.
2. Run linting.
3. Run type checking.
4. Run the test suite.
5. Run the production build.

Tests run between type checking and the build. A project with no test suite yet is a gap to close, not a step to omit—see [`testing.md`](testing.md).

Cache pnpm dependencies when it is straightforward, pin action versions appropriately, and do not expose secrets in workflow output.

<!-- rness: standards/nextjs.md -->
# Next.js Conventions

## Required setup

- Use Next.js 16 with TypeScript and the App Router.
- Use pnpm for installs, scripts, and lockfiles.
- Enable TypeScript strict mode.
- Configure the official Next.js ESLint recommendation and Prettier.
- Make `pnpm lint`, `pnpm typecheck`, and `pnpm build` available where applicable.

## Rendering and data flow

- Prefer React Server Components by default.
- Add `'use client'` only at the smallest boundary that needs browser APIs, interactivity, client state, or client-side data fetching.
- Prefer async Server Components for server-rendered data.
- Use Server Actions for mutations that naturally belong to the application.
- Use Route Handlers for explicit HTTP endpoints, webhooks, or external consumers.
- Avoid `useEffect` for work that can happen during rendering, on the server, or in an event handler.
- Use `Suspense` and loading/error boundaries when they improve the user experience.

## Client data fetching

- Use TanStack Query for client-side asynchronous state, caching, invalidation, and mutations.
- Do not create a global fetch abstraction unless it removes real, repeated complexity.
- Keep query keys stable and colocate query logic with the feature that owns it.

## Project structure

Use `src/` by default:

```text
src/
  app/
  components/
    ui/
  features/
  hooks/
  providers/
  lib/
  services/
  actions/
  types/
  utils/
  styles/
```

Introduce `features/` once a domain has related components, hooks, actions, types, or utilities. Keep feature-specific code close together; do not turn the shared folders into dumping grounds.

## Environment variables

- Use `.env.local` for local secrets and environment-specific values.
- Never expose secrets through `NEXT_PUBLIC_` variables.
- Validate required environment variables at startup or at the boundary where they are used.
- Never hardcode credentials, API keys, or production URLs.

<!-- rness: standards/testing.md -->
# Testing Standards

## Framework by language

| Stack | Framework | Command |
|---|---|---|
| TypeScript, JavaScript | **Vitest** | `pnpm test` |
| Rust, Soroban contracts | The **native `cargo test` harness** | `cargo test --workspace` |

Do not add Jest, Mocha, AVA, or Jasmine to a TypeScript project. Do not add a
third-party test harness to a Rust crate when `#[test]` and the SDK's
`testutils` cover the case.

Browser end-to-end tests are a separate concern from unit tests; use Playwright
when a project genuinely needs them, and do not let e2e coverage substitute for
unit coverage of logic.

## Vitest setup

- Latest stable Vitest. Install as a dev dependency with pnpm.
- Configure in `vitest.config.ts` with `defineConfig` from `vitest/config`.
- Mirror the project's path aliases in `resolve.alias`, so tests import the same
  specifiers the application does.
- Default to `environment: "node"`. Add `jsdom` only when a test actually needs
  DOM APIs — it is slower and hides server/client mistakes.
- Colocate tests with the code they cover: `foo.ts` next to `foo.test.ts`.

```ts
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
```

## Required scripts

Every project with tests exposes:

```json
"test": "vitest run",
"test:watch": "vitest"
```

`pnpm test` must be non-interactive and exit non-zero on failure. A watch-mode
default in CI hangs the pipeline.

## Continuous integration

`pnpm test` runs in CI between type checking and the production build. See
[`github.md`](github.md). The full gate is:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

For Rust workspaces:

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

`-D warnings` is not decoration. It is what converts a slowly accumulating pile
of warnings into a decision someone has to make.

## What to test

Test the behaviour the project owns. Do not re-test a dependency's internals —
its own suite covers those, and duplicating them adds maintenance cost while
proving nothing. Test that your code **calls** the dependency correctly, which
is the part that can actually be wrong.

Priorities, in order:

1. Security and correctness guarantees the project makes to its users
2. Rejection paths, including the exact error
3. Boundary values — at the limit, one below, one above
4. Success paths
5. Ergonomics and formatting

## Writing rules

**Assert the specific failure, not that something failed.** A test that accepts
any error passes when the code fails for an unrelated reason, and quietly stops
testing anything.

```ts
// Weak — passes if the call throws for any reason at all
expect(() => validate(input)).toThrow();

// Strong — pins the actual contract
expect(() => validate(input)).toThrow("Amount must be a positive integer.");
```

**Assert that nothing happened on a rejection path.** A rejection that still
moved money, wrote state, or sent a request is the failure mode that matters,
and only an explicit assertion catches it.

**Cover the boundary, not just the middle.** A test at exactly the limit is what
distinguishes `>` from `>=`. Without it, an off-by-one passes every other test
in the file.

**Keep tests deterministic.** No real network, no real clock, no random values
without a fixed seed, no dependence on test execution order.

**One reason to fail per test.** A test asserting five unrelated things reports
one failure and hides four.

## Test-driven development

Write the failing test first, run it, and confirm it fails **for the reason you
expect** — a test that fails because of a typo in an import proves nothing about
the behaviour you are specifying. Then write the minimal implementation, run it
again, and commit.

## Coverage

Coverage percentage is a diagnostic, not a target. A project can reach a high
percentage without testing a single guarantee it makes.

Where a project makes explicit correctness or security claims, maintain a
mapping from each claim to the test that proves it, and mark unproven claims as
pending rather than asserting them. See [`documentation.md`](documentation.md).

<!-- rness: standards/ui.md -->
# UI and Styling Standards

## Required UI stack

- Use Tailwind CSS v4 for styling.
- Use shadcn/ui as the component foundation.
- Use next-themes for light, dark, and system theme support.

Do not introduce another CSS framework, component library, CSS-in-JS solution, or theming system unless the user explicitly asks for it or the existing project already depends on it.

## Implementation rules

- Reuse and compose shadcn/ui primitives before creating a bespoke component.
- Keep application components in `src/components/` or the owning feature; retain shadcn components in `src/components/ui/`.
- Use Tailwind utility classes and the project's `cn` utility for conditional class composition.
- Extend design tokens through Tailwind and CSS variables instead of scattering arbitrary values.
- Preserve accessible semantics, keyboard navigation, visible focus states, labels, and sufficient color contrast.
- Make responsive behavior intentional; test small and large layouts rather than assuming a desktop design scales down.
- Support system theme by default and prevent theme flashes during initial render.

## Component quality

- Keep components focused and composable.
- Prefer props and composition over deeply nested configuration objects.
- Avoid premature design-system abstractions.
- Provide clear loading, empty, error, disabled, and success states when relevant.

<!-- rness: standards/workflow.md -->
# Agent workflow

How an agent works in this workspace. These rules come from the root
`CLAUDE.md` of the workspace that preceded this one (`agent/`, retired on
2026-12-17, plan 0012).

## Before implementing

1. Read the relevant specification in `.rness/specs/`.
2. Read the decisions in `.rness/adr/` before proposing an architectural
   change.
3. Check `.rness/docs/<repo>/` for documented current behaviour.
4. Update the plan in `.rness/plans/` when the work departs from it.
5. Implement the code inside `org/<repo>/`.

Documentation for agents and maintainers lives in `.rness`. Never create
documentation inside a source repository unless the user asks for it: a
deliverable for an outside reader (an SCF reviewer, an operator, an SDK
consumer) is the exception, and the user names it.

## Committing

- **No agent attribution in the source repositories.** Whatever the agent,
  a commit or pull request in `org/<repo>` shows no agent trailer or banner:
  no `Co-Authored-By:` naming an agent, no session link, no "Generated
  with ..." line (user decision, 2026-12-17; the policy `no-agent-trailers`
  refuses Claude's forms).
- **`.rness` keeps the agent's usual conventions.** Whatever the agent, it
  commits there as it normally does, attribution trailers and banner
  included, so the history shows which agent wrote or changed each document
  (user decision, 2026-12-17).
- **Plan work** happens in an isolated worktree,
  `org/<repo>/.worktrees/<branch>`. The agent commits there normally. The
  user integrates the branch with `git merge --squash`.
- **A clone's main checkout**: never commit automatically on its checked-out
  branch (`main`, `testnet`). The user reviews and commits source changes
  there.
- **`.rness`**: no pull request. It holds only the agent's context, the
  markdown documents kept through development. The agent commits on `main`
  (or merges a local branch into `main`) and pushes `origin main` without
  asking (user decision, 2026-12-17). Never force-push it.
- Check where you are before committing under `org/`:
  `git rev-parse --show-toplevel` or `git worktree list`.
- Under `org/`, never merge or push without asking. A force-push needs the
  user's explicit confirmation, and the policy `no-force-push` refuses it.

## Databases

Migrations are generated and committed with the code. Applying one to a Neon
branch (testnet or mainnet) is the user's step: the agent prepares the
command and stops.

## Policies
<!-- rness: policy/no-agent-trailers.md -->
# No agent trailers
- Refused at commit (the message): Remove the Co-Authored-By line that names Claude; commits in the source repositories carry no Claude attribution.
- Refused at commit (the message): Remove the Claude-Session line; commits in the source repositories carry no Claude attribution.
- Refused at commit (the message): Remove the "Generated with Claude Code" line; commits in the source repositories carry no Claude attribution.
- Standard: `standards/workflow.md`

Commits and pull requests in the source repositories (`org/<repo>`) carry no
agent attribution, whatever the agent (user decision, 2026-12-17). The rules
below catch Claude's forms; add another agent's when it is used. The rness
hooks that run this policy are installed in those clones only.

`.rness` is the exception, on purpose: each agent keeps its usual commit
conventions there, attribution included, so the history shows which agent
wrote or changed each document (see `standards/workflow.md`).

The patterns allow leading whitespace because a
`git merge --squash` message indents every copied line by four spaces, and
that is how such trailers once reached `testnet`. `Co-authored-by:` naming a
person still passes.

One pushed `dapp` commit, `311b95d` (2026-09-07), carries the trailers. It
stays: removing them would rewrite `main` and `testnet` (user decision,
2026-12-17).

<!-- rness: policy/no-force-push.md -->
# No force push
- Refused at push (non-fast-forward): Rebase on the remote branch and push again, or push a new branch.

Rewriting a shared branch breaks the clones of everyone who pulled it.
This policy stops the push before it leaves the machine; the host's branch
protection is the only guarantee on the server.

Enabled on 2026-12-17 (user decision), once the user chose to keep the
pushed `dapp` commit `311b95d` rather than rewrite `main` and `testnet`.
<!-- END rness -->
