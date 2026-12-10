use anchor_lang::prelude::*;

// New codes go at the end: clients and the UI match on the existing numbers (6004 is MinDeltaNotMet).
#[error_code]
pub enum GuardError {
    #[msg("Token account owner is not the snapshot agent")]
    InvalidOwner,
    #[msg("Token account mint is not the snapshot mint")]
    InvalidMint,
    #[msg("Snapshot was taken in a different slot")]
    StaleSnapshot,
    #[msg("min_delta must be greater than zero")]
    InvalidMinDelta,
    #[msg("Received amount is below min_delta")]
    MinDeltaNotMet,
    #[msg("Token account is not the associated token account of the snapshot agent and mint")]
    NotAssociatedTokenAccount,
    #[msg("The signer is not the snapshot agent")]
    InvalidAgent,
    #[msg("The guard must be called by the transaction, not by another program")]
    CpiNotAllowed,
    #[msg("No guard snapshot of this token account earlier in this transaction")]
    MissingSnapshot,
    #[msg("The transaction calls the guard snapshot more than once")]
    RepeatedSnapshot,
    #[msg("The agent's wallet lost more lamports than max_lamports_spent")]
    MaxLamportsSpentExceeded,
}
