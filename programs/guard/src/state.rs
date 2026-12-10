use anchor_lang::prelude::*;

/// `snap2` since #156: the account grew (`lamports`), so new agents get a new PDA instead of a
/// migration of the old `snap` ones (agreed in HAC-19).
pub const SNAPSHOT_SEED: &[u8] = b"snap2";

/// Balance of the agent's token account at the start of the transaction.
/// PDA: ["snap2", agent, mint]. Created once by the backend (D8).
#[account]
#[derive(InitSpace)]
pub struct Snapshot {
    pub agent: Pubkey,
    pub mint: Pubkey,
    /// Token account balance when `snapshot` last ran.
    pub amount: u64,
    /// Lamports of the agent's wallet when `snapshot` last ran (G-04).
    pub lamports: u64,
    /// Slot of that run: `assert_min_delta` only accepts the same slot (D7).
    pub slot: u64,
    pub bump: u8,
}
