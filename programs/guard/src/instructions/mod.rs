pub mod assert_min_delta;
pub mod init_snapshot;
pub mod snapshot;

pub use assert_min_delta::*;
pub use init_snapshot::*;
pub use snapshot::*;

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::get_stack_height;

use crate::error::GuardError;

/// Stack height of an instruction called by the transaction itself; a CPI runs one level higher.
/// Same value as `solana_instruction::TRANSACTION_LEVEL_STACK_HEIGHT` (not in the 3.x crate Anchor uses).
const TRANSACTION_LEVEL_STACK_HEIGHT: usize = 1;

/// A guard call made by another program would not show up in the transaction's instruction list,
/// so it could reset the base without the assert seeing it (G-02).
pub(crate) fn require_top_level() -> Result<()> {
    require!(
        get_stack_height() == TRANSACTION_LEVEL_STACK_HEIGHT,
        GuardError::CpiNotAllowed
    );
    Ok(())
}
