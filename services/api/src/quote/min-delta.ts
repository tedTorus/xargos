const BPS = 10_000n;

/**
 * Slippage of the intermediate steps (close position, swap): 100%, that is, no minimum. The guard is the
 * only minimum (D10): with a price shock the position pays out less than quoted, and a step minimum
 * would make Orca fail before the guard does.
 */
export const STEP_SLIPPAGE_BPS = 10_000;
/** Slippage allowed by the guard: strict, so the guard is the one that reverts (D10). */
export const GUARD_SLIPPAGE_BPS = 100;

/**
 * Most lamports the agent's wallet may lose between the guard's snapshot and its assert (G-04, #156).
 * The swap spends the SOL the position is quoted to return; after a price shock the position returns
 * less and the agent covers the gap from its own SOL. Measured on devnet (demo A, 10 Dec, sig
 * `52mWSEdX…`): with no shock the wallet gains about 3.7M lamports, because the position's rent comes
 * back. The fee is charged before the snapshot runs, so it is not counted. Same margin as the web's
 * `MAX_SOL_DROP_LAMPORTS`, which checks the simulation; the guard checks it when the tx lands.
 * It is below the rent of a token account (2 039 280 lamports): a recipe that leaves the agent a new
 * account between snapshot and assert would fail with 6010, so it has to raise this limit.
 */
export const MAX_LAMPORTS_SPENT = 2_000_000n;

/** What the agent should end up receiving: USDC straight from the position plus the swap output. */
export function expectedOut(parts: { usdcFromPosition: bigint; usdcFromSwap: bigint }): bigint {
  return parts.usdcFromPosition + parts.usdcFromSwap;
}

/** Smallest delta the guard accepts: expectedOut minus the guard slippage, rounded down. */
export function minDelta(expected: bigint, slippageBps: number = GUARD_SLIPPAGE_BPS): bigint {
  if (slippageBps < 0 || slippageBps > 10_000) throw new RangeError("slippageBps out of range");
  const min = (expected * (BPS - BigInt(slippageBps))) / BPS;
  if (min <= 0n) throw new RangeError("minDelta must be greater than zero (the guard rejects 0)");
  return min;
}
