// @vitest-environment node
import { fixtureBuildResponse, fixtureGuardFailLogs, fixtureSetupReady } from "@xargos/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "@/lib/api/errors";
import {
  associatedTokenAddress,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL_MINT,
} from "@/lib/solana/ata";
import { MAX_SOL_DROP_LAMPORTS } from "@/lib/solana/check-accounts";
import { DEMO_USDC_MINT, GUARD_PROGRAM_ID } from "@/lib/solana/guard";
import type { SendRpc, WatchedAccounts } from "@/lib/solana/send";

const signAndSend = vi.fn();
vi.mock("@/lib/solana/send", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/solana/send")>()),
  signAndSend: (args: unknown) => signAndSend(args),
}));

import { createRealSigner } from "./real-signer";
import type { Run } from "./types";

/** USDC de Circle en devnet: un mint del programa Token clásico (comprobado en devnet). */
const PAYMENT_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const run: Run = {
  agent: fixtureSetupReady.agent,
  position: fixtureSetupReady.position ?? "",
  build: fixtureBuildResponse,
};
const assertIndex = fixtureBuildResponse.guard.assertIndex;
/** La tx de las fixtures es de relleno: verifyRecipeTransaction no la decodifica. */
const verify = vi.fn();
const signer = createRealSigner({ rpc: {} as SendRpc, keyPair: {} as CryptoKeyPair, verify });
const signal = new AbortController().signal;

beforeEach(() => {
  signAndSend.mockReset();
  verify.mockReset().mockReturnValue({ ok: true });
});

function watchedIn(): WatchedAccounts {
  const args = signAndSend.mock.lastCall?.[0] as { watch: WatchedAccounts } | undefined;
  if (!args) throw new Error("signAndSend was not called");
  return args.watch;
}

describe("createRealSigner", () => {
  it("signs the build transaction with its guard index", async () => {
    signAndSend.mockResolvedValue({ signature: "sig", err: null, logs: [] });
    await expect(signer(run, signal)).resolves.toEqual({ outcome: "confirmed", signature: "sig" });
    expect(signAndSend).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionBase64: fixtureBuildResponse.transaction,
        guardAssertIndex: assertIndex,
        signal,
      }),
    );
  });

  // OC-1, OC-2 y G-04: el guard, la cuenta vigilada y el máximo de SOL no salen de la respuesta.
  it("checks the transaction against the deployed guard, the agent's own demo USDC account and its SOL margin", async () => {
    signAndSend.mockResolvedValue({ signature: "sig", err: null, logs: [] });
    await signer(run, signal);
    expect(verify).toHaveBeenCalledWith(fixtureBuildResponse.transaction, run.build, run.agent, {
      guardProgramId: GUARD_PROGRAM_ID,
      watchedAccount: await associatedTokenAddress(run.agent, DEMO_USDC_MINT, TOKEN_PROGRAM),
      maxLamportsSpent: MAX_SOL_DROP_LAMPORTS,
    });
  });

  it("refuses to sign a transaction that is not what the recipe promised", async () => {
    verify.mockReturnValue({ ok: false, reason: "Forbidden instruction: Approve" });
    const error = await signer(run, signal).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiClientError);
    expect((error as Error).message).toBe(
      "The transaction is not what the recipe promised (Forbidden instruction: Approve); nothing was sent",
    );
    expect(signAndSend).not.toHaveBeenCalled();
  });

  // No se fía solo de watchAccounts del backend: añade las cuentas del agente que deriva él.
  it("watches the agent wallet, the guard account, its wSOL, its position and its USDC", async () => {
    signAndSend.mockResolvedValue({ signature: "sig", err: null, logs: [] });
    const build = { ...fixtureBuildResponse, watchAccounts: [] };
    await signer({ ...run, build }, signal, { paymentMint: PAYMENT_MINT });
    const watch = watchedIn();
    const payment = await associatedTokenAddress(run.agent, PAYMENT_MINT, TOKEN_PROGRAM);
    const demoUsdc = await associatedTokenAddress(run.agent, DEMO_USDC_MINT, TOKEN_PROGRAM);
    expect(watch.agent).toBe(run.agent);
    expect(watch.watched).toBe(demoUsdc);
    expect(watch.minDelta).toBe(BigInt(fixtureBuildResponse.guard.minDelta));
    expect(watch.payment).toBe(payment);
    expect([...watch.addresses].sort()).toEqual(
      [
        run.agent,
        demoUsdc,
        await associatedTokenAddress(run.agent, WSOL_MINT, TOKEN_PROGRAM),
        await associatedTokenAddress(run.agent, run.position, TOKEN_2022_PROGRAM),
        payment,
      ].sort(),
    );
  });

  it("watches no payment account when it does not know the mint", async () => {
    signAndSend.mockResolvedValue({ signature: "sig", err: null, logs: [] });
    await signer({ ...run, build: { ...fixtureBuildResponse, watchAccounts: [] } }, signal);
    expect(watchedIn().payment).toBeUndefined();
    expect(watchedIn().addresses).toHaveLength(4);
  });

  it("adds what the backend lists, once", async () => {
    signAndSend.mockResolvedValue({ signature: "sig", err: null, logs: [] });
    const extra = "D1PzuAbRJB1io3awJX2GDoiL1ihwK9Kt9yfciLrgJFss";
    await signer(
      { ...run, build: { ...fixtureBuildResponse, watchAccounts: [run.agent, extra] } },
      signal,
    );
    const watch = watchedIn();
    expect(watch.addresses).toContain(extra);
    expect(new Set(watch.addresses).size).toBe(watch.addresses.length);
  });

  it("reports guard only when the assert failed and GUARD_FAIL parses", async () => {
    signAndSend.mockResolvedValue({
      signature: "sig",
      err: { InstructionError: [assertIndex, { Custom: 6004 }] },
      logs: fixtureGuardFailLogs,
    });
    const outcome = await signer(run, signal);
    expect(outcome).toMatchObject({ outcome: "reverted", signature: "sig" });
    if (outcome.outcome !== "reverted") throw new Error("expected a revert");
    expect(outcome.failure.instructionIndex).toBe(assertIndex);
    expect(outcome.failure.guard).not.toBeNull();
  });

  // OC-7: el log GUARD_FAIL solo cuenta si el assert falló con MinDeltaNotMet (6004).
  it("reports no guard figures when the assert failed with another error", async () => {
    signAndSend.mockResolvedValue({
      signature: "sig",
      err: { InstructionError: [assertIndex, { Custom: 6002 }] },
      logs: fixtureGuardFailLogs,
    });
    const outcome = await signer(run, signal);
    if (outcome.outcome !== "reverted") throw new Error("expected a revert");
    expect(outcome.failure).toEqual({ instructionIndex: assertIndex, guard: null });
  });

  it("reports another step without guard figures", async () => {
    signAndSend.mockResolvedValue({
      signature: "sig",
      err: { InstructionError: [assertIndex - 2, { Custom: 1 }] },
      logs: fixtureGuardFailLogs,
    });
    const outcome = await signer(run, signal);
    if (outcome.outcome !== "reverted") throw new Error("expected a revert");
    expect(outcome.failure).toEqual({ instructionIndex: assertIndex - 2, guard: null });
  });

  it("carries the network fee of a revert to the card (D16)", async () => {
    signAndSend.mockResolvedValue({
      signature: "sig",
      err: { InstructionError: [assertIndex, { Custom: 6004 }] },
      logs: fixtureGuardFailLogs,
      fee: 5000n,
    });
    const outcome = await signer(run, signal);
    if (outcome.outcome !== "reverted") throw new Error("expected a revert");
    expect(outcome.failure.networkFeeLamports).toBe(5000n);
  });

  it("leaves the fee out when the chain did not give it", async () => {
    signAndSend.mockResolvedValue({
      signature: "sig",
      err: { InstructionError: [assertIndex - 2, { Custom: 1 }] },
      logs: [],
      fee: null,
    });
    const outcome = await signer(run, signal);
    if (outcome.outcome !== "reverted") throw new Error("expected a revert");
    expect("networkFeeLamports" in outcome.failure).toBe(false);
  });
});
