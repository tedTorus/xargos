# xARGOS

**Multi-step DeFi recipes for AI agents, paid per request with x402 on Solana. Kept as promised, or not executed at all.**

> Encode Solana Hackathon 2026 · Challenges: _Best Use of x402 on Solana_ and _Aurora Intents_ · Final submission

**Live demo:** https://xargos-project-d1825d.netlify.app · **Demo video:** https://youtu.be/VyuGzl1bDnY · **Presentation:** https://docs.google.com/presentation/d/12CbsCaj7Gj7zAXGYXNis1-1ukvWng-eg/edit

## The problem

AI agents that manage funds on Solana often need multi-step operations: exit an Orca LP position, collect fees, swap the other token to USDC. Building that transaction correctly is hard, and each step only checks its own minimum, so the combined result can come out much worse than expected.

## What xARGOS does

1. The agent asks for a recipe and pays a small fee per request with **x402** (USDC, no accounts or API keys).
2. It receives the full **ready-to-sign transaction**.
3. The transaction starts with `snapshot` and ends with `assert_min_delta` from our **guard program**: if the agent receives less than the promised minimum, **Solana reverts the whole transaction**.

No custody, no escrow: the guarantee is enforced by the chain.

## Status

All on **devnet**, except the Aurora funding row (mainnet). Evidence is a transaction signature or a test, never a claim.

| Piece | State | Evidence |
| ----- | ----- | -------- |
| Guard program (`snapshot`, `assert_min_delta`) | Deployed | `97YMLtF9e6tW3e2ynHASe4qCB2e8uGnyGh5AmJNkJmCm`; LiteSVM tests in `programs/guard/tests` |
| Own Orca pool (wSOL / demo USDC) | Live | Pool `3qTZVVZbPmCGE3h3GpGxNw6B3F6Z2NdYJeWiv4Kw38pS`; creation, position and swap transactions in [ADR 0003](docs/adr/0003-own-demo-usdc-pool.md) |
| x402 payment verified and settled | Done in the spike | [`3q2HbKhx…cSQRq`](https://explorer.solana.com/tx/3q2HbKhxgbRDW86HkNo3F1wPFUfSwcNHzmxaNY4SAZxFApWzz9Nh2K2nrfrL7uDKWkHMW4qRC1aU2tvZQFcfSQRq?cluster=devnet), see [ADR 0001](docs/adr/0001-x402-self-facilitation.md) |
| Paid `POST /recipes/:id/build` (verify → build → simulate → settle) | Implemented; real x402 payment settled on devnet | `pnpm --filter @xargos/api demo:full`; `services/api/src/routes/recipes.test.ts` |
| Price shock (demo B) and free rebuild | Implemented, tested | `services/api/src/routes/shock.test.ts` |
| Demo A end to end through the paid route | Delivered on the live site and by script against a local API | live site: [`3Cwe7VX2…NrHhS`](https://explorer.solana.com/tx/3Cwe7VX2XnYy38XfdMjMawXRJ7MSZwQ3WiRsz5FUwvKpo3zPFPGzmgkPkXMqH1wcPjfYPBZ7kDNWc5M9AK2NrHhS?cluster=devnet); script: [`4Vn4sfLQ…xi67xcw`](https://explorer.solana.com/tx/4Vn4sfLQosq1RNw8McGbRM2vdhknrCnAn9f7wQ56agb3nSNKw9EoUyq22j7Xjo1o4nAQ1NtsVaoCZMucxxi67xcw?cluster=devnet) |
| Demo B revert on devnet | Reverted by the guard on the live site, and in five runs in a row, all with `GUARD_FAIL` | live site: [`3D7RJ4Uo…5Lpc5`](https://explorer.solana.com/tx/3D7RJ4UokDV32f1NLZJUN3EW5YNk4wXfK2S5TMCXTgLXHRnksqP8LxtEJczhir8DQfrd1LaYKQKeSiF3JFs5Lpc5?cluster=devnet); runs: [1](https://explorer.solana.com/tx/iEjy2ksysir2sYv14cBRqakA3bwgLCUd52nbQkScEYeUYqKMckujw3Fokj8JcyVnq8bTjudXB49jk9DwVoKk1Zm?cluster=devnet), [2](https://explorer.solana.com/tx/TZyfcaBsV56aB4Jjfy3no8vih5EKCTR7cdojC7pqW4aNmVMRJWN8Gf2PGcphgrusjnuRFMeMg4S6YRSd1NjwPk5?cluster=devnet), [3](https://explorer.solana.com/tx/5PQRDmr1wACX3idxL7EjqB7av9LpDESJRKdM2QNwSrXgDsFvTyMZpH4NtYBxwENMRNr6RHajXKgk5mLDQYQY1eYy?cluster=devnet), [4](https://explorer.solana.com/tx/4mJW4FpEgGRnwAw6oy5U1XDnL6Nb4LC2gcUFSWktcW4T5QBZTsRR8j65bZbupkL7D7koxyydmew3jPwmVwMAsUkP?cluster=devnet), [5](https://explorer.solana.com/tx/5a5EBtWzDmYeXNwtaktgAj1Bi1DwoDFXp52PbqSzFuUumMm1SCxY166i1EsdLrr3viYNz7Z5t2gAduyQBYy9CJMc?cluster=devnet) |
| Live demo (web + API) | Deployed | [xargos-project-d1825d.netlify.app](https://xargos-project-d1825d.netlify.app): web on Netlify, API on Render |
| Fund from another chain (Aurora, mainnet) | Real swap done: 5 USDC on Base, 4.76 USDC delivered on Solana | [Base](https://basescan.org/tx/0xfe7a61a53b04c387e22deea20f1306393750e10978fb5c1715fd9b300be5fd21) → [Solana](https://solscan.io/tx/54PbRZCLkDQT7PcRbXSuR3A5Lvu9Hz5cRnhLMXsBGymXLmT46B74guA3aHgXAP25R5DcLPhD76HqShRPJc9M3f4z) |

## How Solana makes it possible

- **Atomic transactions:** every step succeeds together or none does.
- **x402 on Solana:** fast, cheap USDC payments over HTTP, verified and settled on-chain.
- **On-chain guard:** a tiny Anchor program that measures what the agent actually received inside the same transaction.

## Guard program

`programs/guard` (Anchor) has no custody and only reads token balances:

- `snapshot` stores the agent's USDC balance, its wallet's lamports and the slot in a PDA.
- `assert_min_delta(min_delta)` requires the same slot, computes `received = balance − snapshot` and, below `min_delta`, logs `GUARD_FAIL received=… min=…` and fails with `MinDeltaNotMet`. It also takes `max_lamports_spent`: if the agent's wallet lost more SOL than that since the snapshot, it logs `GUARD_SOL_FAIL spent=… max=…` and fails with `MaxLamportsSpentExceeded`.
- Both check the owner, the mint and that the account is the agent's associated token account.

Why it is built this way: [docs/decisions.md](docs/decisions.md) (D5–D8).

The program's upgrade authority is a key that lives on no server (D32). Whoever gets into our backend still cannot replace the guard with one that never reverts.

## Don't trust, verify

The agent does not have to trust our backend. Before signing, the agent in the browser:

1. **Checks the transaction** (`verifyRecipeTransaction` in `packages/shared`):
   - the agent is the only signer;
   - only known programs run;
   - the guard runs exactly twice, at `snapshot` first and `assert_min_delta` last, with the promised `minDelta`;
   - nothing touches the watched account before the snapshot;
   - no instruction hands over control of the agent's accounts (System `Assign`, Token `Approve` or `SetAuthority`).
2. **Simulates it and compares the agent's accounts** before and after: its wallet, its demo USDC, wSOL, the position NFT and the USDC it pays x402 with. It refuses to sign if the transaction would take SOL beyond the network fee, take or close the USDC it pays with, give another wallet control of an account, or deliver less than `minDelta`.

If either check fails, nothing is signed or sent, and the demo says why.

## API

Full contract and error table: [docs/api-contract.md](docs/api-contract.md).

| Method | Route | x402 | Answer |
| ------ | ----- | ---- | ------ |
| GET | `/recipes` | no | Recipe list with price |
| POST | `/recipes/:id/build` | **yes** | `BuildResponse`: the v0 transaction ready to sign, with `buildId` and `rebuildUntil` |
| POST | `/recipes/:id/build` with `{ buildId }` | no, until `rebuildUntil` | Rebuilt with the same promised minimum, no new payment |
| POST / GET | `/demo/setup`, `/demo/setup/:agent` | no (access code) | Funds a demo agent and opens its position, by phases |
| POST / GET | `/demo/price-shock`, `/demo/price-shock/:shockId` | no (access code) | Moves the demo pool price, then restores it after a cooldown |
| GET | `/health` | no | `{ ok, payer, poolPrice }`: payer balances and the demo pool price. |

## Failed payments

| Case                                   | What happens                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Invalid or insufficient payment        | 402 with the reason; nothing is built                                                          |
| We can't build or simulate the recipe  | The payment is **not settled**: the agent pays nothing                                         |
| The transaction expires before sending | Free rebuild for 120 s with the same `buildId`                                                 |
| The outcome misses the minimum         | The whole transaction reverts on-chain; the agent only pays the recipe fee and the network fee |

The first three rows are covered by tests in `services/api/src/routes/recipes.test.ts` and `services/api/src/routes/payments-failed.test.ts`. The last one is enforced by the guard: see the demo B transactions in the status table above.

## Fund your agent from any chain (Aurora Intents, mainnet)

To pay recipes with x402, an agent needs USDC on Solana. Its operator's funds often live on another chain. With [Aurora Intents](https://docs.intents.aurora.dev) (Swap API), xARGOS quotes a swap from USDC or ETH on Base, Arbitrum or Ethereum. The user gets a one-time deposit address, sends the funds **from their own wallet**, and receives USDC on Solana at the address they choose.

**The boundary:** funding runs on **mainnet with real funds**. xARGOS only quotes and reads the status: it never holds or signs anything. Recipes, the guard and x402 stay on devnet. The backend has no mainnet RPC, mint or key ([D31](docs/decisions.md)).

| Situation | What the user sees |
| --- | --- |
| Waiting | The deposit address and a countdown to `deadline`, the last moment to send |
| Less than quoted arrives (`INCOMPLETE_DEPOSIT`) | How much is missing; a deposit that is not completed is refunded |
| Sent after `deadline` | Refunded automatically while Aurora still watches the address (until `timeWhenInactive`). In our tests Aurora set both to 72 h after the quote. |
| Done (`SUCCESS`) | The USDC received and the destination transaction |
| Refunded (`REFUNDED`) | The amount, the reason and the refund transaction |

- **Fees are shown before the deposit.** Aurora's fee is about 0.01 USDC to an address that already holds USDC; the first deposit to a new address also pays for its USDC account: our real 5 USDC swap delivered 4.76 USDC.
- **API:** `GET /fund/assets`, `POST /fund/quote`, `GET /fund/status/:depositAddress` and `POST /fund/deposit` ([contract](docs/api-contract.md)). Without an Aurora key they answer `FUND_UNAVAILABLE` and the rest of the backend works as usual.
- **Safety:**
  - Aurora's API key travels in the request path, so it is never logged: log lines are redacted.
  - The limit per IP only trusts the client IP that our Netlify proxy forwards with a shared secret.

## Repository

```
apps/web/          Frontend (Next.js) — demo without wallet or faucet
services/api/      Backend (Hono) — x402 payments and recipe builder
programs/guard/    On-chain guard (Anchor)
packages/shared/   API contract shared by web and api (Zod)
scripts/           Devnet setup (Orca pool, lookup table, funding)
docs/              Design decisions and contract
```

## Getting started

Requirements: Node 22.23.4+ (security floor, see CLAUDE.md rule 12), pnpm (via `corepack enable`), [gitleaks](https://github.com/gitleaks/gitleaks). Backend only: Rust, Solana CLI (Anza), Anchor 1.0.x.

```bash
git clone <repo-url> && cd xargos
bash scripts/prepare-env.sh
cp .env.example .env    # not needed for the frontend mock mode
pnpm check
```

### Run the backend locally

```bash
pnpm --filter @xargos/api test     # unit tests, no network
pnpm --filter @xargos/api start    # needs RPC_URL, a payer key and the addresses in .env.example
```

The payer key comes from `PAYER_KEYPAIR_PATH`, a file outside the repo. Never commit it.

All on **Solana devnet**. Contribution flow: [CONTRIBUTING.md](CONTRIBUTING.md).

## Prior work & third-party code

Allowed by the organizers as long as it is disclosed (confirmed by Encode, Oct 20, 2026).
- Tooling and libraries: pnpm, TypeScript, Biome, Vitest, Zod, lefthook (see `package.json` files).
  Frontend (`apps/web`): Next.js, React, Tailwind CSS, next-themes, Base UI, lucide-react, class-variance-authority, cn, tw-animate-css, `@solana/kit`, `@solana-program/system`, the official x402 client packages `@x402/core`, `@x402/svm`, `@x402/fetch` (the agent pays the recipe from the browser), Testing Library, jsdom, MSW. Fonts: Geist, Geist Mono and Antonio (Google Fonts, SIL Open Font License 1.1), self-hosted with `next/font`.
  Backend (`services/api`): Hono, `@hono/node-server`, tsx, `@solana/kit`, `@solana-program/token`, and the official x402 packages `@x402/core`, `@x402/svm`, `@x402/hono`, `@x402/fetch`, and the Orca SDK `@orca-so/whirlpools` and `@orca-so/whirlpools-client` (devnet pool scripts in `services/api/src/scripts/orca`).
  Guard program (`programs/guard`): Rust, Anchor (`anchor-lang`, `anchor-spl`), `solana-instructions-sysvar` (the instructions sysvar, read by `assert_min_delta`), tests with LiteSVM (`litesvm`, `litesvm-token`) and a test-only CPI probe program (`programs/guard-cpi-probe`, never deployed); `anchor build` generates the IDL and the programs are compiled as sBPF v3 with `cargo-build-sbf --arch v3` (`scripts/build-guard.sh`; `cargo-build-sbf` ships with the Solana CLI, no new dependency); the layout follows the `anchor init` template (Anchor CLI 1.0.1), with all program code written during the hackathon. Guard client (`packages/guard-client`): generated with [Codama](https://github.com/codama-idl/codama) (`codama`, `@codama/nodes-from-anchor`, `@codama/renderers-js`); `src/generated` is Codama output (MIT), regenerated with `pnpm --filter @xargos/guard-client generate`.
- Scaffolds:
  - `apps/web` started from the `nextjs` template of [`create-solana-dapp`](https://github.com/solana-foundation/create-solana-dapp) v4.8.5 ([solana-foundation/templates](https://github.com/solana-foundation/templates), MIT), trimmed: we kept the layout, theme provider/toggle, explorer helper and Next/PostCSS config, and dropped the wallet connection, demo actions, cluster selector and Surfpool tests.
  - `apps/web/components/ui/*`, `apps/web/components.json` and the theme token names in `apps/web/app/globals.css` come from [shadcn/ui](https://ui.shadcn.com) (CLI v4.22.1, `base-nova` preset, MIT). The color values are our own identity palette.
  - `apps/web/public/mockServiceWorker.js` is generated by [MSW](https://mswjs.io) v3.0.3 (`msw init`, MIT) and kept unmodified.
- Earlier logo (`apps/web/public/logo.png`): generated with Google Gemini (Nano Banana image model) and provided by a collaborator who prefers to remain anonymous. The prompt is not available.
- Brand kit (`apps/web/public/brand/*`, `apps/web/app/icon.png`, `apps/web/app/apple-icon.png`): generated by the team with ChatGPT, then cut into separate pieces. The only edit: a near-invisible background haze removed from the sculpture.
- Third-party service: [Aurora Intents](https://docs.intents.aurora.dev) Swap API (module `fund`, mainnet), called over HTTP with our API key. Our integrator fee is 0.
- Pre-existing utilities: none.

All other code was written during the hackathon (from Oct 12, 2026).

## Team

- **Billy** — backend, guard program
- **Leandro** — frontend
