# Guard program: internal security review (December 2026)

Issue: #147. Reviewer: Billy. Date: 9 Dec 2026.

**Scope:** `programs/guard` at `develop` (`72cdd30`), program `97YMLtF9e6tW3e2ynHASe4qCB2e8uGnyGh5AmJNkJmCm` on devnet. The off-chain checks (verifier and account compare) are reviewed in #148: [`offchain-checks-review-2026-12.md`](offchain-checks-review-2026-12.md) (OC-1 to OC-7).

**Method:** the questions in #147 were answered with the code open and checked against the installed crates, the LiteSVM tests and devnet. Each answer says how it was checked.

## Summary

The guard does what it says when it runs as built: one `snapshot` at the start of a transaction, one `assert_min_delta` at the end, over the agent's USDC associated token account. The weak point is that **the program alone does not make sure it runs that way**. Two findings (G-01, G-02) let a transaction pass the guard while the agent loses value. Today the agent's verifier in `packages/shared` blocks both, but the xARGOS promise is that the chain enforces the guarantee, so both are fixed in the program before mainnet.

| ID   | Area                | Description                                                                         | Severity | Status                                     |
| ---- | ------------------- | ----------------------------------------------------------------------------------- | -------- | ------------------------------------------ |
| G-01 | Transaction binding | `assert_min_delta` accepts a snapshot from another transaction in the same slot      | high     | #154                                       |
| G-02 | Re-snapshot         | Any instruction between snapshot and assert can call `snapshot` again and reset the base | high | #155                                       |
| G-03 | Signer              | Neither instruction requires the agent to sign                                      | low      | fixed together with G-01 (#154)             |
| G-04 | Scope               | The guard watches USDC only; the recipe can take SOL from the agent                 | medium   | fixed in #156 (D35): on-chain and in the verifier |
| G-05 | Upgrade authority   | One key on one laptop can replace the program; build is not verifiable              | medium   | #157 (before mainnet)                      |
| G-06 | `init_snapshot`     | Anyone can create any agent's PDA; there is no close instruction                    | low      | accepted (reason below)                    |
| G-07 | Token program       | Token-2022 accounts and mints are rejected                                          | info     | accepted (reason below)                    |
| G-08 | `GUARD_FAIL` log    | The UI matches the log line anywhere in the logs, not inside the guard's call        | low      | off-chain: OC-7 in #153                    |
| G-09 | Dependencies        | 4 advisories in `Cargo.lock`; none is compiled into the program                     | low      | `serde_json` update in its own PR          |
| G-10 | Tests               | No tests for G-01, G-02, G-06, G-07 or a falling balance                            | low      | added with each fix                        |

No finding for the PDA checks (question 2) or the arithmetic (question 6).

## Answers

### 1. Account checks and Token-2022 (G-07)

`snapshot` and `assert_min_delta` both require, on `agent_token_account`:

- `owner == snapshot.agent` (`InvalidOwner`),
- `mint == snapshot.mint` (`InvalidMint`),
- `key == get_associated_token_address(snapshot.agent, snapshot.mint)` (`NotAssociatedTokenAccount`).

`Account<'info, TokenAccount>` from `anchor_spl::token` also checks that the account is owned by the classic SPL Token program: `impl Owner for TokenAccount` returns `ID`, and `ID` is `spl_token::ID` (`anchor-spl-1.2.1/src/token.rs:3` and `:460-464`). `Mint` in `init_snapshot` works the same way (`:491-495`). A Token-2022 account or mint fails with Anchor's `AccountOwnedByWrongProgram` before our code runs. `get_associated_token_address` also derives with the classic token program, so the two checks agree.

**Is that what we want?** Yes, for now. USDC on Solana mainnet is a classic SPL Token mint (assumed from public docs; not checked here, because this repo does not call mainnet RPC). Checking it on the explorer is part of the mainnet checklist (G-05 issue). If a Token-2022 stablecoin is ever needed, the change is `token_interface::TokenAccount` plus the ATA derived with the account's owner program, and new tests.

The `token_2022` feature of `anchor-spl` is enabled in `programs/guard/Cargo.toml` but not used by the program. It cannot simply be removed: the IDL build (`idl-build`) needs it for `token_interface`, and the build fails without it. Leave it; revisit in the `chore(guard)` PR that updates `serde_json` (G-09).

### 2. PDA seeds and bump

`snapshot` and `assert_min_delta` re-derive the PDA from the **stored** `agent` and `mint` and the stored `bump` (`seeds = ["snap", snapshot.agent, snapshot.mint], bump = snapshot.bump`). `Account<Snapshot>` also checks the owner (the guard) and the discriminator. A fake `Snapshot` account fails both.

**Can someone pass another agent's or another mint's snapshot?** Yes, but it only measures that other agent's ATA for that other mint: the token account must be the ATA of `(snapshot.agent, snapshot.mint)`. There is no way to mix one agent's snapshot with another account. What the program does not check is that this agent is the one who signs the transaction (G-03): the off-chain verifier does it by comparing `watchedAccount` (being hardened in #150).

### 3. `init_snapshot` without restrictions (G-06)

Anyone who pays can create `["snap", agent, mint]` for any agent and any classic mint.

- **Griefing:** none found. The account content is fixed (`agent`, `mint`, `amount = 0`, `slot = 0`, the canonical bump), so a PDA created by an attacker is the same as the one the backend would create. The backend already treats an existing PDA as done (`services/api/src/demo/steps.ts:162`).
- **Rent:** 89 bytes (8 + 32 + 32 + 8 + 8 + 1), about 1,510,320 lamports (0.0015 SOL), paid by whoever creates it.
- **No close instruction:** that rent stays locked. **Accepted** on devnet: the backend pays 0.0015 SOL per demo agent. For mainnet, a `close_snapshot` signed by the agent returns the rent to the agent; it goes into the G-05 mainnet checklist (#157).

This is also what makes OC-2 in the off-chain review possible: a backend that wants the guard to watch a worthless token can create the snapshot PDA for that mint itself. The fix for OC-2 (#150) is on the client, so G-06 stays low.

### 4. `snapshot` without a signer (G-02)

**Why it does not break the guarantee between transactions:** a transaction runs whole or not at all, and the snapshot PDA is a writable account, so no other transaction runs between two instructions of ours. A `snapshot` sent by someone else, before or after, is overwritten by ours or fails our slot check.

**The case where it does break:** inside the **same** transaction. `snapshot` needs no signature, so any instruction between the first `snapshot` and `assert_min_delta` can call it again, directly or by CPI, and reset the base. Example, with the agent signing everything the builder put in:

```
snapshot           base = 100
transfer 50 USDC from the agent to the attacker   balance = 50
snapshot           base = 50
swap               +10   balance = 60
assert_min_delta(5)  received = 10 ≥ 5 → passes, the agent lost 40
```

Today `verifyRecipeTransaction` blocks it: exactly two top-level guard calls, at `snapshotIndex` and `assertIndex` (`packages/shared/src/verify-transaction.ts:102-108`), and only allow-listed programs (`:90-96`), none of which calls arbitrary programs. That is a client-side defence: an integrator that skips the verifier is not protected.

**Fix (#155):** `snapshot` rejects a CPI call (`get_stack_height() > TRANSACTION_LEVEL_STACK_HEIGHT`), and `assert_min_delta` reads the Instructions sysvar to require exactly one guard `snapshot` in the transaction, before it, over the same account.

### 5. Same slot is not same transaction (G-01, G-03)

`assert_min_delta` only requires `snapshot.slot == Clock::slot`. Our own test proves that a snapshot from **another transaction** is accepted: `passes_when_the_delta_is_enough` sends `snapshot` and `assert_min_delta` in two separate transactions, and it passes.

So a transaction with only `assert_min_delta` (no `snapshot`) is checked against whatever snapshot anyone took earlier in the slot. If the agent's balance went up in between (another recipe, a transfer in, a bundle prepared by the builder), that rise counts as "received" in a transaction that pays the agent nothing.

The verifier requires both calls in the same transaction (point 4). The program should require it too.

**Fix (#154, same PR as #155):** `assert_min_delta` reads the Instructions sysvar and requires the guard `snapshot` over the same token account earlier in the current transaction. The slot check stays as a second line. In the same PR, both instructions take `agent: Signer` and check `agent == snapshot.agent` (G-03): the agent signs the transaction anyway, and the guarantee is then about the signer, not about any account that matches the snapshot. That changes the instruction accounts, so the IDL, Codama client, backend builder and verifier change with it, and the program is redeployed on devnet.

### 6. Arithmetic

- `received = balance.saturating_sub(snapshot.amount)`: a balance that went down gives 0 and the assert fails without a panic.
- Both values are `u64` token amounts; a subtraction cannot overflow, and there is no other operation.
- `min_delta > 0` is required (`InvalidMinDelta`), so an assert can never pass with nothing received.

No finding. Missing test: a balance that **falls** after the snapshot (G-10).

### 7. `GUARD_FAIL` log (G-08)

The program logs `GUARD_FAIL received={} min={}` only right before returning `MinDeltaNotMet` (custom error 6004).

The UI says "guard" only when the failed instruction index equals `guardAssertIndex` **and** a line matches `/GUARD_FAIL received=(\d+) min=(\d+)/` (`apps/web/lib/solana/send.ts:176-180`, `packages/shared/src/contract.ts:134-145`). The index check holds D15. The log check is weaker: the regex runs over every log line, not only `Program log:` lines inside the guard's own call. If an earlier step logged a fake `GUARD_FAIL` and the assert then failed for another reason (`StaleSnapshot`, say), the UI would show a guard revert with made-up numbers and send the transaction. The allow-listed programs make this unlikely, so: **low**. Fix on the client: also require custom error `6004` at that index, or read only the guard's log lines. Tracked as OC-7 in the off-chain review (#153).

### 8. Scope: only USDC (G-04)

The guard watches one token account, the agent's USDC ATA. The Orca exit recipe also spends SOL from the agent's wallet: after closing the wSOL account, the swap spends `solOut` SOL, and if a price shock makes the position pay back less SOL than estimated, the agent covers the difference from its own SOL (`services/api/src/recipes/exit-orca-lp/index.ts:56-58`). The guard does not see it.

What the client covers today: `checkAgentAccounts` simulates the transaction and refuses it if the agent's SOL drops by more than `MAX_SOL_DROP_LAMPORTS` = 2,000,000 lamports (`apps/web/lib/solana/check-accounts.ts:13`, `:102`). That is checked at simulation time, not when the transaction lands, and only by our UI.

**Fix (#156):** the guard also records the agent wallet's lamports in `snapshot`, and `assert_min_delta` takes a `max_sol_spent` argument. Related client work: #152.

### 9. Upgrade authority (G-05)

Checked on devnet on 9 Dec 2026 with `getAccountInfo` (public devnet RPC):

- Program `97YMLtF9…mCm`, owner `BPFLoaderUpgradeab1e11111111111111111111111`, ProgramData `Jf7V7BZH8aiikimDqXLYTz1bKJKN9pRwZWuev7zvvXi`.
- **Upgrade authority: `2LG4z3q6FxfCcBrJEnG6NwUa5U2wcRo5EwUnsRpkbZ2X`**, the `deployer` key (D32). Not the server's `facilitator` key. ✅
- The deployed bytecode is the same as `target/deploy/guard.so` (SHA-256 `51d4e4313a3d37ce…` for both, rest of the account zeros). That `.so` was built at 07:34 on 29 Oct, one minute after the last change to `programs/guard/src` (`2995a37`).

**For mainnet:** one key on one laptop can replace the guard with a version that never reverts, which removes the whole guarantee. Proposal, to decide in #157:

1. Deploy with a **Squads multisig** as upgrade authority (2 of 3: Billy, Leandro, a cold key).
2. Use a **verifiable build** (`solana-verify`) so anyone can check the bytecode against the source.
3. After the outside audit and a quiet period, make the program **immutable** (`--final`), and deploy new versions at new addresses.

The same issue holds the mainnet checklist: USDC mint owner (G-07), `close_snapshot` (G-06), and pinning `anchor-lang` and `anchor-spl` with `=` (`Cargo.toml` says `1.0.1`, `Cargo.lock` resolves `1.2.1`).

### 10. Dependencies (G-09)

`Cargo.lock`: `anchor-lang` 1.2.1, `anchor-spl` 1.2.1 (features `token`, `token_2022`, `associated_token`, `solana-v3`).

`cargo audit` (advisory database of 9 Dec 2026, 430 crates): **4 vulnerabilities, 9 warnings.**

| Advisory                      | Crate                    | Reaches the on-chain program?                                                                 | Action                                       |
| ----------------------------- | ------------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------- |
| RUSTSEC-2026-0620             | `curve25519-dalek` 4.1.3 | No. `solana-address` only uses it on non-Solana targets (`cfg(not(target_os = "solana"))`), and the bug is in the AVX-512 backend | Accepted; the fix needs 5.x upstream          |
| RUSTSEC-2026-0649, -0650, -0659 | `serde_json` 1.0.154   | No. Only in `anchor-lang-idl`, used by the proc-macro at build time                            | `cargo update -p serde_json` to ≥ 1.0.157   |

The 9 warnings are unmaintained crates (`ansi_term`, `bincode`, `derivative`, `libsecp256k1`, `paste`) and yanked versions (`pin-project-lite`, `serde`, `serde_core`, `serde_derive`), all pulled in by Anchor, Solana or LiteSVM. No action until Anchor moves.

### 11. Tests (G-10)

`cargo test -p guard` on 9 Dec 2026: **9 passed, 0 failed.**

| Test                                                         | Covers                                          |
| ------------------------------------------------------------ | ----------------------------------------------- |
| `passes_when_the_delta_is_enough`                            | happy path (and, unintentionally, G-01)         |
| `fails_with_min_delta_not_met_and_logs_guard_fail`           | `MinDeltaNotMet` and the exact log (7)          |
| `counts_only_what_was_received_since_the_snapshot`           | base taken at snapshot time (6)                 |
| `fails_when_the_snapshot_is_from_another_slot`               | `StaleSnapshot` (5)                             |
| `fails_when_the_token_account_has_another_owner`             | owner check (1)                                 |
| `fails_when_the_token_account_has_another_mint`              | mint check (1)                                  |
| `fails_when_min_delta_is_zero`                               | `InvalidMinDelta` (6)                           |
| `fails_when_assert_uses_another_token_account_of_the_agent`  | ATA check in assert (1)                         |
| `fails_when_snapshot_uses_another_token_account_of_the_agent` | ATA check in snapshot (1)                      |

Missing, each added with its fix:

- snapshot and assert in two transactions of the same slot must fail (G-01);
- a second `snapshot` in the same transaction, top-level or by CPI, must fail (G-02);
- assert without the agent's signature must fail (G-03);
- a Token-2022 account must fail with `AccountOwnedByWrongProgram` (G-07);
- `init_snapshot` a second time fails; created by a third party, the content is the same (G-06);
- a balance that falls after the snapshot gives `received = 0` and fails (6).

## Next steps

1. #154 + #155 (G-01, G-02, G-03) in one PR: tests first, then the fix, IDL and client, devnet redeploy with the transaction signature. Target: 21 Dec.
2. #156 (G-04) after it, on the same instructions.
3. `serde_json` update in a `chore(guard)` PR.
4. #157 (G-05) before any mainnet work.
