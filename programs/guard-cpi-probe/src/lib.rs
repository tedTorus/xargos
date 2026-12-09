//! Test-only program, never deployed: forwards one instruction to another program by CPI, with
//! the remaining accounts as they came. The guard tests use it to check that `snapshot` and
//! `assert_min_delta` refuse to run inside a CPI (G-02).

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{instruction::Instruction, program::invoke};

declare_id!("76No4s5EHHEULvF4yrGUbC6ubkMdzh6yRyPPcDy7TVBo");

#[program]
pub mod guard_cpi_probe {
    use super::*;

    pub fn forward<'info>(ctx: Context<'info, Forward<'info>>, data: Vec<u8>) -> Result<()> {
        let accounts = ctx
            .remaining_accounts
            .iter()
            .map(|account| AccountMeta {
                pubkey: account.key(),
                is_signer: account.is_signer,
                is_writable: account.is_writable,
            })
            .collect();
        let ix = Instruction {
            program_id: ctx.accounts.target.key(),
            accounts,
            data,
        };
        let mut infos = ctx.remaining_accounts.to_vec();
        infos.push(ctx.accounts.target.to_account_info());
        invoke(&ix, &infos)?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Forward<'info> {
    /// CHECK: the program to call; any program is fine for a test.
    pub target: UncheckedAccount<'info>,
}
