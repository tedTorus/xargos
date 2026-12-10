import {
  type Address,
  address,
  createNoopSigner,
  getAddressEncoder,
  getProgramDerivedAddress,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import idl from "../idl/guard.json";
import {
  findSnapshotStatePda,
  GUARD_ERROR__MIN_DELTA_NOT_MET,
  GUARD_ERROR__NOT_ASSOCIATED_TOKEN_ACCOUNT,
  GUARD_PROGRAM_ADDRESS,
  getAssertMinDeltaInstruction,
  getInitSnapshotInstruction,
  getSnapshotInstruction,
} from "./index";

const AGENT = address("Vote111111111111111111111111111111111111111");
const MINT = address("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const TOKEN_ACCOUNT = address("SysvarC1ock11111111111111111111111111111111");
const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
const INSTRUCTIONS_SYSVAR = address("Sysvar1nstructions1111111111111111111111111");
const agentSigner = createNoopSigner(AGENT);

const discriminatorOf = (name: string) =>
  Array.from(idl.instructions.find((ix) => ix.name === name)?.discriminator ?? []);

async function snapshotPda(): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: GUARD_PROGRAM_ADDRESS,
    seeds: ["snap2", getAddressEncoder().encode(AGENT), getAddressEncoder().encode(MINT)],
  });
  return pda;
}

describe("guard client", () => {
  it("points at the program address in the IDL", () => {
    expect(GUARD_PROGRAM_ADDRESS).toBe(idl.address);
  });

  it("derives the snapshot PDA from agent and mint like the program does", async () => {
    const [pda] = await findSnapshotStatePda({ agent: AGENT, mint: MINT });
    expect(pda).toBe(await snapshotPda());
  });

  it("builds snapshot with the IDL discriminator, the token account first and the agent signing", async () => {
    const snapshot = await snapshotPda();
    const ix = getSnapshotInstruction({
      agentTokenAccount: TOKEN_ACCOUNT,
      snapshot,
      agent: agentSigner,
    });

    expect(ix.programAddress).toBe(GUARD_PROGRAM_ADDRESS);
    expect(Array.from(ix.data)).toEqual(discriminatorOf("snapshot"));
    expect(ix.accounts.map((a) => a.address)).toEqual([TOKEN_ACCOUNT, snapshot, AGENT]);
  });

  it("builds assert_min_delta with minDelta and maxLamportsSpent as little-endian u64", async () => {
    const snapshot = await snapshotPda();
    const ix = getAssertMinDeltaInstruction({
      agentTokenAccount: TOKEN_ACCOUNT,
      snapshot,
      agent: agentSigner,
      minDelta: 9_950_000n,
      maxLamportsSpent: 2_000_000n,
    });

    const data = Array.from(ix.data);
    expect(data.slice(0, 8)).toEqual(discriminatorOf("assert_min_delta"));
    expect(data).toHaveLength(24);
    const args = new DataView(new Uint8Array(data.slice(8)).buffer);
    // minDelta stays at offset 8: the off-chain verifier reads it there.
    expect(args.getBigUint64(0, true)).toBe(9_950_000n);
    expect(args.getBigUint64(8, true)).toBe(2_000_000n);
    // The instructions sysvar is filled in by default: the guard reads it to find the snapshot.
    expect(ix.accounts.map((a) => a.address)).toEqual([
      TOKEN_ACCOUNT,
      snapshot,
      AGENT,
      INSTRUCTIONS_SYSVAR,
    ]);
  });

  it("builds init_snapshot for the backend to sign as payer", async () => {
    const snapshot = await snapshotPda();
    const ix = getInitSnapshotInstruction({
      payer: { address: TOKEN_ACCOUNT, signTransactions: async () => [] } as never,
      agent: AGENT,
      mint: MINT,
      snapshot,
    });

    expect(Array.from(ix.data)).toEqual(discriminatorOf("init_snapshot"));
    expect(ix.accounts.map((a) => a.address)).toContain(SYSTEM_PROGRAM);
  });

  it("exposes the error codes of the program, in IDL order", () => {
    const codes = idl.errors.map((e) => e.code);
    expect(codes).toEqual([6000, 6001, 6002, 6003, 6004, 6005, 6006, 6007, 6008, 6009, 6010]);
    expect(GUARD_ERROR__NOT_ASSOCIATED_TOKEN_ACCOUNT).toBe(6005);
    expect(GUARD_ERROR__MIN_DELTA_NOT_MET).toBe(6004); // the UI and the docs match on it
  });
});
