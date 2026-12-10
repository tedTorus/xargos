use anchor_lang::prelude::*;
use anchor_lang::Discriminator;
use anchor_spl::associated_token::get_associated_token_address;
use anchor_spl::token::TokenAccount;
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

use super::require_top_level;
use crate::error::GuardError;
use crate::state::{Snapshot, SNAPSHOT_SEED};

#[derive(Accounts)]
pub struct AssertMinDelta<'info> {
    #[account(
        constraint = agent_token_account.owner == snapshot.agent @ GuardError::InvalidOwner,
        constraint = agent_token_account.mint == snapshot.mint @ GuardError::InvalidMint,
        // Snapshot and assert must read the same account: a second token account of the agent would do.
        constraint = agent_token_account.key()
            == get_associated_token_address(&snapshot.agent, &snapshot.mint)
            @ GuardError::NotAssociatedTokenAccount,
    )]
    pub agent_token_account: Account<'info, TokenAccount>,
    #[account(
        seeds = [SNAPSHOT_SEED, snapshot.agent.as_ref(), snapshot.mint.as_ref()],
        bump = snapshot.bump,
    )]
    pub snapshot: Account<'info, Snapshot>,
    /// The guarantee is about the agent that signs the transaction (G-03).
    #[account(constraint = agent.key() == snapshot.agent @ GuardError::InvalidAgent)]
    pub agent: Signer<'info>,
    /// CHECK: the instructions sysvar, checked by address; read to find the snapshot (G-01).
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
}

pub fn handle_assert_min_delta(
    ctx: Context<AssertMinDelta>,
    min_delta: u64,
    max_lamports_spent: u64,
) -> Result<()> {
    require!(min_delta > 0, GuardError::InvalidMinDelta);
    require_top_level()?;
    require_one_snapshot_before(
        &ctx.accounts.instructions,
        ctx.accounts.agent_token_account.key(),
    )?;

    // Same transaction is checked above; the slot check stays as a second line (D7).
    let snapshot = &ctx.accounts.snapshot;
    require!(
        snapshot.slot == Clock::get()?.slot,
        GuardError::StaleSnapshot
    );

    // A balance that went down counts as nothing received, so the assert fails without a panic.
    let received = ctx
        .accounts
        .agent_token_account
        .amount
        .saturating_sub(snapshot.amount);

    if received < min_delta {
        // The UI reads this exact line to tell a guard revert from any other failure (D15).
        msg!("GUARD_FAIL received={} min={}", received, min_delta);
        return err!(GuardError::MinDeltaNotMet);
    }

    // The recipe also spends the agent's SOL (G-04). Checked after the USDC minimum, so a price
    // shock still fails with MinDeltaNotMet (6004), the error the UI reads as a guard revert.
    // The fee is charged before any instruction runs, so it is not part of `spent`.
    let spent = snapshot
        .lamports
        .saturating_sub(ctx.accounts.agent.lamports());
    if spent > max_lamports_spent {
        msg!("GUARD_SOL_FAIL spent={} max={}", spent, max_lamports_spent);
        return err!(GuardError::MaxLamportsSpentExceeded);
    }
    Ok(())
}

/// The transaction must call `snapshot` exactly once, before this assert, over the same token
/// account. Without it, a snapshot from another transaction of the same slot would be accepted
/// (G-01), and a second snapshot could reset the base after a theft (G-02). CPI calls to the guard
/// are refused, so every snapshot is in this list.
fn require_one_snapshot_before(instructions: &AccountInfo, token_account: Pubkey) -> Result<()> {
    let current = usize::from(load_current_index_checked(instructions)?);
    let mut found = None;
    for index in 0.. {
        let ix = match load_instruction_at_checked(index, instructions) {
            Ok(ix) => ix,
            Err(ProgramError::InvalidArgument) => break, // past the last instruction
            Err(error) => return Err(error.into()),
        };
        let is_snapshot = ix.program_id == crate::ID
            && ix
                .data
                .starts_with(crate::instruction::Snapshot::DISCRIMINATOR);
        if !is_snapshot {
            continue;
        }
        require!(found.is_none(), GuardError::RepeatedSnapshot);
        found = Some((index, ix));
    }

    let (index, ix) = found.ok_or(error!(GuardError::MissingSnapshot))?;
    // Account 0 of `snapshot` is the token account it read.
    let same_account = ix.accounts.first().map(|meta| meta.pubkey) == Some(token_account);
    require!(index < current && same_account, GuardError::MissingSnapshot);
    Ok(())
}
