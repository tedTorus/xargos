import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  type Instruction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { verifyRecipeTransaction } from "./verify-transaction";

const AGENT = address("Vote111111111111111111111111111111111111111");
const WATCHED = address("SysvarC1ock11111111111111111111111111111111");
const SNAPSHOT = address("SysvarRent111111111111111111111111111111111");
const GUARD = address("97YMLtF9e6tW3e2ynHASe4qCB2e8uGnyGh5AmJNkJmCm");
const OTHER = address("D1PzuAbRJB1io3awJX2GDoiL1ihwK9Kt9yfciLrgJFss");
const SYSTEM = address("11111111111111111111111111111111");

const u64 = (n: bigint) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
};
const accounts = [
  { address: WATCHED, role: AccountRole.READONLY },
  { address: SNAPSHOT, role: AccountRole.WRITABLE },
];
const snapshot: Instruction = {
  programAddress: GUARD,
  accounts,
  data: new Uint8Array([144, 236, 6, 133, 233, 160, 21, 94]),
};
const ASSERT = [250, 209, 147, 108, 157, 58, 206, 34];
/** `assert_min_delta(min_delta, max_lamports_spent)`; with `maxSpent = null`, the old one (before #156). */
const assertMin = (
  min: bigint,
  program: Address = GUARD,
  maxSpent: bigint | null = 2_000_000n,
): Instruction => ({
  programAddress: program,
  accounts,
  data: new Uint8Array([...ASSERT, ...u64(min), ...(maxSpent === null ? [] : u64(maxSpent))]),
});
const middle: Instruction = { programAddress: SYSTEM, accounts: [], data: new Uint8Array([2]) };

function tx(instructions: Instruction[], feePayer: Address = AGENT): string {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 1n },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

const build = (assertIndex = 2, snapshotIndex = 0) => ({
  guard: {
    programId: GUARD,
    mint: OTHER,
    watchedAccount: WATCHED,
    minDelta: "9900000",
    maxLamportsSpent: "2000000",
    snapshotIndex,
    assertIndex,
  },
});
const good = [snapshot, middle, assertMin(9_900_000n)];
/**
 * What the agent knows without asking the backend: the deployed guard, its own USDC account and the
 * most SOL it accepts losing.
 */
const EXPECTED = { guardProgramId: GUARD, watchedAccount: WATCHED, maxLamportsSpent: 2_000_000n };

describe("verifyRecipeTransaction", () => {
  it("accepts the transaction the response describes", () => {
    expect(verifyRecipeTransaction(tx(good), build(), AGENT, EXPECTED)).toEqual({ ok: true });
  });

  it("rejects a guard that is not the deployed one, even if the transaction calls it (OC-1)", () => {
    // A backend's own program with the guard's discriminators and no checks.
    const FAKE_GUARD = address("D1PzuAbRJB1io3awJX2GDoiL1ihwK9Kt9yfciLrgJFss");
    const fake = { ...build(), guard: { ...build().guard, programId: FAKE_GUARD } };
    const result = verifyRecipeTransaction(
      tx([{ ...snapshot, programAddress: FAKE_GUARD }, middle, assertMin(9_900_000n, FAKE_GUARD)]),
      fake,
      AGENT,
      EXPECTED,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/guard program/) });
  });

  it("rejects a watched account that is not the agent's demo USDC account (OC-2)", () => {
    // Say, the agent's account for a worthless token the backend can pump.
    const WORTHLESS = address("SysvarS1otHashes111111111111111111111111111");
    const onWorthless = [
      { address: WORTHLESS, role: AccountRole.READONLY },
      { address: SNAPSHOT, role: AccountRole.WRITABLE },
    ];
    const fake = { ...build(), guard: { ...build().guard, watchedAccount: WORTHLESS } };
    const result = verifyRecipeTransaction(
      tx([
        { ...snapshot, accounts: onWorthless },
        middle,
        { ...assertMin(9_900_000n), accounts: onWorthless },
      ]),
      fake,
      AGENT,
      EXPECTED,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/watched account/) });
  });

  // G-04, #156: the guard also caps the SOL the agent's wallet loses. The cap must be the promised
  // one, and the promise must not exceed what the agent itself accepts.
  describe("the SOL limit of the assert", () => {
    const withLimit = (limit: string) => ({
      ...build(),
      guard: { ...build().guard, maxLamportsSpent: limit },
    });

    it("accepts a limit below the agent's maximum", () => {
      const result = verifyRecipeTransaction(
        tx([snapshot, middle, assertMin(9_900_000n, GUARD, 1_000_000n)]),
        withLimit("1000000"),
        AGENT,
        EXPECTED,
      );
      expect(result).toEqual({ ok: true });
    });

    it("rejects a limit on-chain that differs from the response", () => {
      const result = verifyRecipeTransaction(
        tx([snapshot, middle, assertMin(9_900_000n, GUARD, 5_000_000n)]),
        build(),
        AGENT,
        EXPECTED,
      );
      expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/SOL limit/) });
    });

    it("rejects a promised limit above the agent's maximum, even if the transaction matches", () => {
      const result = verifyRecipeTransaction(
        tx([snapshot, middle, assertMin(9_900_000n, GUARD, 50_000_000n)]),
        withLimit("50000000"),
        AGENT,
        EXPECTED,
      );
      expect(result).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/more SOL than the agent accepts/),
      });
    });

    it("rejects an assert without a limit, as the guard had before #156", () => {
      const result = verifyRecipeTransaction(
        tx([snapshot, middle, assertMin(9_900_000n, GUARD, null)]),
        build(),
        AGENT,
        EXPECTED,
      );
      expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/SOL limit/) });
    });
  });

  it("rejects a program outside the list (say, one that drains the agent)", () => {
    const evil: Instruction = { programAddress: OTHER, accounts: [] };
    const result = verifyRecipeTransaction(
      tx([snapshot, evil, assertMin(9_900_000n)]),
      build(),
      AGENT,
      EXPECTED,
    );
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/Unexpected program/),
    });
  });

  it("rejects a lower minimum on-chain than the promised one", () => {
    const result = verifyRecipeTransaction(
      tx([snapshot, middle, assertMin(1n)]),
      build(),
      AGENT,
      EXPECTED,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/minimum/) });
  });

  it("rejects a transaction with no snapshot first", () => {
    const result = verifyRecipeTransaction(
      tx([middle, assertMin(9_900_000n)], AGENT),
      build(1),
      AGENT,
      EXPECTED,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/snapshot/) });
  });

  it("rejects an instruction that moves the watched account before the snapshot", () => {
    const early: Instruction = { programAddress: SYSTEM, accounts, data: new Uint8Array([2]) };
    const result = verifyRecipeTransaction(
      tx([early, snapshot, assertMin(9_900_000n)]),
      build(2, 1),
      AGENT,
      EXPECTED,
    );
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/before the snapshot/),
    });
  });

  it("rejects an instruction after the assert", () => {
    const result = verifyRecipeTransaction(
      tx([snapshot, assertMin(9_900_000n), middle]),
      build(1),
      AGENT,
      EXPECTED,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/last instruction/) });
  });

  it("rejects a transaction that someone else pays or co-signs", () => {
    expect(verifyRecipeTransaction(tx(good, OTHER), build(), AGENT, EXPECTED).ok).toBe(false);
    const cosigned: Instruction = {
      ...middle,
      accounts: [
        {
          address: OTHER,
          role: AccountRole.READONLY_SIGNER,
          signer: createNoopSigner(OTHER),
        } as never,
      ],
    };
    const result = verifyRecipeTransaction(
      tx([snapshot, cosigned, assertMin(9_900_000n)]),
      build(),
      AGENT,
      EXPECTED,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/only signer/) });
  });

  it("rejects garbage", () => {
    expect(verifyRecipeTransaction("AAAA", build(), AGENT, EXPECTED).ok).toBe(false);
  });

  it("rejects a second snapshot, which would reset the base after a theft", () => {
    const steal: Instruction = {
      programAddress: address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
      accounts,
      data: new Uint8Array([3]),
    };
    const result = verifyRecipeTransaction(
      tx([snapshot, steal, snapshot, assertMin(9_900_000n)]),
      build(3),
      AGENT,
      EXPECTED,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/guard must run/) });
  });

  const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  const TOKEN_2022 = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
  it.each([
    ["System Assign", SYSTEM, [1, 0, 0, 0]],
    ["System AssignWithSeed", SYSTEM, [10, 0, 0, 0]],
    // OC-3: a wallet with data can no longer pay fees or send SOL, so its SOL is locked.
    ["System Allocate", SYSTEM, [8, 0, 0, 0]],
    ["System AllocateWithSeed", SYSTEM, [9, 0, 0, 0]],
    ["Token Approve", TOKEN, [4]],
    ["Token SetAuthority", TOKEN, [6]],
    ["Token ApproveChecked", TOKEN, [13]],
    ["Token-2022 Approve", TOKEN_2022, [4]],
    ["Token-2022 SetAuthority", TOKEN_2022, [6]],
    ["Token-2022 ApproveChecked", TOKEN_2022, [13]],
  ] as const)(
    "rejects %s, which takes an account from the agent without moving a balance",
    (_n, program, data) => {
      const evil: Instruction = {
        programAddress: program,
        accounts: [],
        data: new Uint8Array(data),
      };
      const result = verifyRecipeTransaction(
        tx([snapshot, evil, assertMin(9_900_000n)]),
        build(),
        AGENT,
        EXPECTED,
      );
      expect(result).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/Forbidden instruction/),
      });
    },
  );

  it("still lets through what the recipe needs: a SOL transfer, wrapping and closing", () => {
    const close: Instruction = { programAddress: TOKEN, accounts: [], data: new Uint8Array([9]) };
    const result = verifyRecipeTransaction(
      tx([snapshot, middle, close, assertMin(9_900_000n)]),
      build(3),
      AGENT,
      EXPECTED,
    );
    expect(result).toEqual({ ok: true });
  });
});
