//! LiteSVM tests for the guard. They load `target/deploy/guard.so` and
//! `target/deploy/guard_cpi_probe.so`, so run `anchor build` and then
//! `bash scripts/build-guard.sh` first: the script builds them as sBPF v3, the binary we deploy (D34).

use anchor_lang::{
    error::ErrorCode as AnchorError,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        pubkey::Pubkey,
        system_program,
    },
    InstructionData, ToAccountMetas,
};
use guard::error::GuardError;
use litesvm::{types::FailedTransactionMetadata, LiteSVM};
use litesvm_token::{spl_token, CreateAccount, CreateAssociatedTokenAccount, CreateMint, MintTo};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

const USDC_DECIMALS: u8 = 6;
/// SOL the recipe may take from the agent's wallet between snapshot and assert, like the backend's.
const MAX_LAMPORTS_SPENT: u64 = 2_000_000;
/// What the agent starts with in every test, so a step can take SOL from it.
const AGENT_LAMPORTS: u64 = 1_000_000_000;

type SendResult = Result<litesvm::types::TransactionMetadata, FailedTransactionMetadata>;

struct Env {
    svm: LiteSVM,
    payer: Keypair,
    agent: Keypair,
    mint: Pubkey,
    token_account: Pubkey,
    snapshot: Pubkey,
}

fn snapshot_pda(agent: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"snap2", agent.as_ref(), mint.as_ref()], &guard::ID).0
}

fn new_mint(svm: &mut LiteSVM, payer: &Keypair) -> Pubkey {
    CreateMint::new(svm, payer)
        .decimals(USDC_DECIMALS)
        .authority(&payer.pubkey())
        .send()
        .unwrap()
}

fn new_token_account(svm: &mut LiteSVM, payer: &Keypair, mint: &Pubkey, owner: &Pubkey) -> Pubkey {
    CreateAssociatedTokenAccount::new(svm, payer, mint)
        .owner(owner)
        .send()
        .unwrap()
}

/// A second token account of the same owner and mint: valid for the token program, not an ATA.
fn new_non_associated_token_account(
    svm: &mut LiteSVM,
    payer: &Keypair,
    mint: &Pubkey,
    owner: &Pubkey,
) -> Pubkey {
    CreateAccount::new(svm, payer, mint)
        .owner(owner)
        .send()
        .unwrap()
}

/// One transaction with every instruction, paid by `signers[0]`.
fn send_all(svm: &mut LiteSVM, signers: &[&Keypair], ixs: &[Instruction]) -> SendResult {
    let tx = Transaction::new(
        signers,
        Message::new(ixs, Some(&signers[0].pubkey())),
        svm.latest_blockhash(),
    );
    let result = svm.send_transaction(tx);
    // Two identical transactions in a row would otherwise be rejected as already processed.
    svm.expire_blockhash();
    result
}

/// Paid by the payer and signed by the agent, like a recipe.
fn send(env: &mut Env, ixs: &[Instruction]) -> SendResult {
    let signers = [&env.payer, &env.agent];
    let tx = Transaction::new(
        &signers,
        Message::new(ixs, Some(&env.payer.pubkey())),
        env.svm.latest_blockhash(),
    );
    let result = env.svm.send_transaction(tx);
    env.svm.expire_blockhash();
    result
}

fn init_snapshot_ix(payer: &Pubkey, agent: &Pubkey, mint: &Pubkey) -> Instruction {
    Instruction {
        program_id: guard::ID,
        accounts: guard::accounts::InitSnapshot {
            payer: *payer,
            agent: *agent,
            mint: *mint,
            snapshot: snapshot_pda(agent, mint),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: guard::instruction::InitSnapshot {}.data(),
    }
}

fn snapshot_ix(token_account: &Pubkey, snapshot: &Pubkey, agent: &Pubkey) -> Instruction {
    Instruction {
        program_id: guard::ID,
        accounts: guard::accounts::TakeSnapshot {
            agent_token_account: *token_account,
            snapshot: *snapshot,
            agent: *agent,
        }
        .to_account_metas(None),
        data: guard::instruction::Snapshot {}.data(),
    }
}

fn assert_ix(
    token_account: &Pubkey,
    snapshot: &Pubkey,
    agent: &Pubkey,
    min_delta: u64,
    max_lamports_spent: u64,
) -> Instruction {
    Instruction {
        program_id: guard::ID,
        accounts: guard::accounts::AssertMinDelta {
            agent_token_account: *token_account,
            snapshot: *snapshot,
            agent: *agent,
            instructions: solana_instructions_sysvar::ID,
        }
        .to_account_metas(None),
        data: guard::instruction::AssertMinDelta {
            min_delta,
            max_lamports_spent,
        }
        .data(),
    }
}

impl Env {
    fn snapshot_ix(&self) -> Instruction {
        snapshot_ix(&self.token_account, &self.snapshot, &self.agent.pubkey())
    }

    fn assert_ix(&self, min_delta: u64) -> Instruction {
        self.assert_with_sol_ix(min_delta, MAX_LAMPORTS_SPENT)
    }

    fn assert_with_sol_ix(&self, min_delta: u64, max_lamports_spent: u64) -> Instruction {
        assert_ix(
            &self.token_account,
            &self.snapshot,
            &self.agent.pubkey(),
            min_delta,
            max_lamports_spent,
        )
    }

    /// A step that moves SOL out of the agent's wallet (System `Transfer`, signed by the agent).
    fn take_sol_ix(&self, lamports: u64) -> Instruction {
        system_transfer_ix(&self.agent.pubkey(), &self.payer.pubkey(), lamports)
    }

    /// A step that pays SOL into the agent's wallet.
    fn give_sol_ix(&self, lamports: u64) -> Instruction {
        system_transfer_ix(&self.payer.pubkey(), &self.agent.pubkey(), lamports)
    }

    /// What a swap pays the agent, inside the recipe transaction.
    fn pay_agent_ix(&self, amount: u64) -> Instruction {
        spl_token::instruction::mint_to(
            &spl_token::ID,
            &self.mint,
            &self.token_account,
            &self.payer.pubkey(),
            &[],
            amount,
        )
        .unwrap()
    }
}

/// System program `Transfer`: instruction 2, then the amount, both little endian.
fn system_transfer_ix(from: &Pubkey, to: &Pubkey, lamports: u64) -> Instruction {
    let mut data = 2u32.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    Instruction {
        program_id: system_program::ID,
        accounts: vec![AccountMeta::new(*from, true), AccountMeta::new(*to, false)],
        data,
    }
}

/// The CPI probe calling `ix` with its accounts as they are (see `programs/guard-cpi-probe`).
fn by_cpi(ix: Instruction) -> Instruction {
    let mut accounts = guard_cpi_probe::accounts::Forward {
        target: ix.program_id,
    }
    .to_account_metas(None);
    accounts.extend(ix.accounts);
    Instruction {
        program_id: guard_cpi_probe::ID,
        accounts,
        data: guard_cpi_probe::instruction::Forward { data: ix.data }.data(),
    }
}

/// A mint, the agent's token account and its initialized snapshot PDA.
fn setup() -> Env {
    let mut svm = LiteSVM::new();
    let deploy = concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy");
    svm.add_program_from_file(guard::ID, format!("{deploy}/guard.so"))
        .expect("run `anchor build` and `bash scripts/build-guard.sh` before `cargo test`");
    svm.add_program_from_file(guard_cpi_probe::ID, format!("{deploy}/guard_cpi_probe.so"))
        .expect("run `anchor build` and `bash scripts/build-guard.sh` before `cargo test`");

    let payer = Keypair::new();
    svm.airdrop(&payer.pubkey(), 10_000_000_000).unwrap();

    let agent = Keypair::new();
    svm.airdrop(&agent.pubkey(), AGENT_LAMPORTS).unwrap();
    let mint = new_mint(&mut svm, &payer);
    let token_account = new_token_account(&mut svm, &payer, &mint, &agent.pubkey());
    let snapshot = snapshot_pda(&agent.pubkey(), &mint);

    let ix = init_snapshot_ix(&payer.pubkey(), &agent.pubkey(), &mint);
    send_all(&mut svm, &[&payer], &[ix]).unwrap();
    Env {
        svm,
        payer,
        agent,
        mint,
        token_account,
        snapshot,
    }
}

fn mint_to(env: &mut Env, account: &Pubkey, amount: u64) {
    MintTo::new(&mut env.svm, &env.payer, &env.mint, account, amount)
        .send()
        .unwrap();
}

fn assert_fails_with_code(result: SendResult, code: u32) -> FailedTransactionMetadata {
    let failed = result.expect_err("the transaction should have failed");
    assert!(
        format!("{:?}", failed.err).contains(&format!("Custom({code})")),
        "expected custom error {code}, got {:?}",
        failed.err
    );
    failed
}

fn assert_fails_with(result: SendResult, error: GuardError) -> FailedTransactionMetadata {
    assert_fails_with_code(result, u32::from(error))
}

// ---------- The recipe shape: snapshot, steps, assert in one transaction ----------

#[test]
fn passes_when_the_delta_is_enough() {
    let mut env = setup();
    let ixs = [
        env.snapshot_ix(),
        env.pay_agent_ix(10_000_000),
        env.assert_ix(10_000_000),
    ];
    send(&mut env, &ixs).unwrap();
}

#[test]
fn fails_with_min_delta_not_met_and_logs_guard_fail() {
    let mut env = setup();
    let ixs = [
        env.snapshot_ix(),
        env.pay_agent_ix(5_000_000),
        env.assert_ix(10_000_000),
    ];
    let failed = assert_fails_with(send(&mut env, &ixs), GuardError::MinDeltaNotMet);
    assert!(
        failed
            .meta
            .logs
            .iter()
            .any(|line| line.contains("GUARD_FAIL received=5000000 min=10000000")),
        "GUARD_FAIL log not found in {:?}",
        failed.meta.logs
    );
}

#[test]
fn keeps_min_delta_not_met_as_error_6004() {
    // The UI and the docs match on this number; new errors go at the end of the enum.
    assert_eq!(u32::from(GuardError::MinDeltaNotMet), 6004);
}

#[test]
fn counts_only_what_was_received_since_the_snapshot() {
    let mut env = setup();
    let account = env.token_account;
    mint_to(&mut env, &account, 20_000_000); // balance the agent already had

    let ixs = [env.snapshot_ix(), env.assert_ix(1)];
    assert_fails_with(send(&mut env, &ixs), GuardError::MinDeltaNotMet);
}

#[test]
fn counts_a_falling_balance_as_nothing_received() {
    let mut env = setup();
    let account = env.token_account;
    mint_to(&mut env, &account, 20_000_000);
    let elsewhere = new_token_account(&mut env.svm, &env.payer, &env.mint, &Pubkey::new_unique());
    let take = spl_token::instruction::transfer(
        &spl_token::ID,
        &env.token_account,
        &elsewhere,
        &env.agent.pubkey(),
        &[],
        5_000_000,
    )
    .unwrap();

    let ixs = [env.snapshot_ix(), take, env.assert_ix(1)];
    let failed = assert_fails_with(send(&mut env, &ixs), GuardError::MinDeltaNotMet);
    assert!(failed
        .meta
        .logs
        .iter()
        .any(|line| line.contains("GUARD_FAIL received=0 min=1")));
}

#[test]
fn fails_when_min_delta_is_zero() {
    let mut env = setup();
    let ixs = [env.snapshot_ix(), env.assert_ix(0)];
    assert_fails_with(send(&mut env, &ixs), GuardError::InvalidMinDelta);
}

// ---------- Accounts ----------

#[test]
fn fails_when_the_token_account_has_another_owner() {
    let mut env = setup();
    let foreign = new_token_account(&mut env.svm, &env.payer, &env.mint, &Pubkey::new_unique());
    let ixs = [
        env.snapshot_ix(),
        assert_ix(
            &foreign,
            &env.snapshot,
            &env.agent.pubkey(),
            1,
            MAX_LAMPORTS_SPENT,
        ),
    ];
    assert_fails_with(send(&mut env, &ixs), GuardError::InvalidOwner);
}

#[test]
fn fails_when_the_token_account_has_another_mint() {
    let mut env = setup();
    let other_mint = new_mint(&mut env.svm, &env.payer);
    let wrong_mint_account =
        new_token_account(&mut env.svm, &env.payer, &other_mint, &env.agent.pubkey());
    let ixs = [
        env.snapshot_ix(),
        assert_ix(
            &wrong_mint_account,
            &env.snapshot,
            &env.agent.pubkey(),
            1,
            MAX_LAMPORTS_SPENT,
        ),
    ];
    assert_fails_with(send(&mut env, &ixs), GuardError::InvalidMint);
}

#[test]
fn fails_when_assert_uses_another_token_account_of_the_agent() {
    let mut env = setup();
    let other =
        new_non_associated_token_account(&mut env.svm, &env.payer, &env.mint, &env.agent.pubkey());
    mint_to(&mut env, &other, 50_000_000);

    let ixs = [
        env.snapshot_ix(), // on the associated account, balance 0
        assert_ix(
            &other,
            &env.snapshot,
            &env.agent.pubkey(),
            10_000_000,
            MAX_LAMPORTS_SPENT,
        ),
    ];
    assert_fails_with(send(&mut env, &ixs), GuardError::NotAssociatedTokenAccount);
}

#[test]
fn fails_when_snapshot_uses_another_token_account_of_the_agent() {
    let mut env = setup();
    let other =
        new_non_associated_token_account(&mut env.svm, &env.payer, &env.mint, &env.agent.pubkey());
    let ixs = [snapshot_ix(&other, &env.snapshot, &env.agent.pubkey())];
    assert_fails_with(send(&mut env, &ixs), GuardError::NotAssociatedTokenAccount);
}

// ---------- G-03: the agent signs ----------
// A signature covers the whole transaction, so the snapshot, which must be in it (G-01), is where a
// missing one shows.

#[test]
fn fails_when_the_agent_does_not_sign_the_snapshot() {
    let mut env = setup();
    let mut ix = env.snapshot_ix();
    ix.accounts[2] = AccountMeta::new_readonly(env.agent.pubkey(), false);
    let payer = env.payer.insecure_clone();
    assert_fails_with_code(
        send_all(&mut env.svm, &[&payer], &[ix]),
        AnchorError::AccountNotSigner.into(),
    );
}

#[test]
fn fails_when_another_wallet_signs_as_the_agent() {
    let mut env = setup();
    let intruder = Keypair::new();
    let ix = snapshot_ix(&env.token_account, &env.snapshot, &intruder.pubkey());
    let payer = env.payer.insecure_clone();
    assert_fails_with(
        send_all(&mut env.svm, &[&payer, &intruder], &[ix]),
        GuardError::InvalidAgent,
    );
}

// ---------- G-01: snapshot and assert in the same transaction ----------

#[test]
fn fails_when_the_snapshot_is_in_another_transaction_of_the_same_slot() {
    let mut env = setup();
    let slot = env.svm.get_sysvar::<solana_clock::Clock>().slot;
    let snapshot = [env.snapshot_ix()];
    send(&mut env, &snapshot).unwrap();

    let ixs = [env.pay_agent_ix(10_000_000), env.assert_ix(10_000_000)];
    assert_eq!(env.svm.get_sysvar::<solana_clock::Clock>().slot, slot);
    assert_fails_with(send(&mut env, &ixs), GuardError::MissingSnapshot);
}

#[test]
fn fails_when_the_snapshot_is_from_another_slot() {
    let mut env = setup();
    let snapshot = [env.snapshot_ix()];
    send(&mut env, &snapshot).unwrap();
    env.svm
        .warp_to_slot(env.svm.get_sysvar::<solana_clock::Clock>().slot + 1);

    let ixs = [env.pay_agent_ix(10_000_000), env.assert_ix(10_000_000)];
    assert_fails_with(send(&mut env, &ixs), GuardError::MissingSnapshot);
}

#[test]
fn fails_when_the_snapshot_comes_after_the_assert() {
    let mut env = setup();
    let ixs = [
        env.pay_agent_ix(10_000_000),
        env.assert_ix(10_000_000),
        env.snapshot_ix(),
    ];
    assert_fails_with(send(&mut env, &ixs), GuardError::MissingSnapshot);
}

#[test]
fn fails_when_the_snapshot_in_the_transaction_is_of_another_account() {
    let mut env = setup();
    // A second agent, with its own account and snapshot, signs too.
    let other = Keypair::new();
    let other_account = new_token_account(&mut env.svm, &env.payer, &env.mint, &other.pubkey());
    let other_snapshot = snapshot_pda(&other.pubkey(), &env.mint);
    let init = init_snapshot_ix(&env.payer.pubkey(), &other.pubkey(), &env.mint);
    let payer = env.payer.insecure_clone();
    send_all(&mut env.svm, &[&payer], &[init]).unwrap();

    let ixs = [
        snapshot_ix(&other_account, &other_snapshot, &other.pubkey()),
        env.pay_agent_ix(10_000_000),
        env.assert_ix(10_000_000),
    ];
    let agent = env.agent.insecure_clone();
    assert_fails_with(
        send_all(&mut env.svm, &[&payer, &agent, &other], &ixs),
        GuardError::MissingSnapshot,
    );
}

// ---------- G-02: one snapshot, never by CPI ----------

#[test]
fn fails_when_a_second_snapshot_resets_the_base() {
    let mut env = setup();
    let account = env.token_account;
    mint_to(&mut env, &account, 20_000_000);
    let attacker = new_token_account(&mut env.svm, &env.payer, &env.mint, &Pubkey::new_unique());
    let theft = spl_token::instruction::transfer(
        &spl_token::ID,
        &env.token_account,
        &attacker,
        &env.agent.pubkey(),
        &[],
        15_000_000,
    )
    .unwrap();

    let ixs = [
        env.snapshot_ix(),
        theft,
        env.snapshot_ix(),
        env.pay_agent_ix(1_000_000),
        env.assert_ix(1_000_000),
    ];
    assert_fails_with(send(&mut env, &ixs), GuardError::RepeatedSnapshot);
}

#[test]
fn fails_when_snapshot_is_called_by_another_program() {
    let mut env = setup();
    let ixs = [by_cpi(env.snapshot_ix())];
    assert_fails_with(send(&mut env, &ixs), GuardError::CpiNotAllowed);
}

#[test]
fn fails_when_assert_is_called_by_another_program() {
    let mut env = setup();
    let ixs = [
        env.snapshot_ix(),
        env.pay_agent_ix(10_000_000),
        by_cpi(env.assert_ix(10_000_000)),
    ];
    assert_fails_with(send(&mut env, &ixs), GuardError::CpiNotAllowed);
}

// ---------- SOL taken from the agent's wallet (G-04, #156) ----------

#[test]
fn passes_when_the_agent_spends_no_more_sol_than_allowed() {
    let mut env = setup();
    let ixs = [
        env.snapshot_ix(),
        env.take_sol_ix(MAX_LAMPORTS_SPENT),
        env.pay_agent_ix(10_000_000),
        env.assert_ix(10_000_000),
    ];
    send(&mut env, &ixs).unwrap();
}

#[test]
fn fails_when_the_agent_spends_more_sol_than_allowed_and_logs_it() {
    let mut env = setup();
    let ixs = [
        env.snapshot_ix(),
        env.take_sol_ix(MAX_LAMPORTS_SPENT + 1),
        env.pay_agent_ix(10_000_000),
        env.assert_ix(10_000_000),
    ];
    let failed = assert_fails_with(send(&mut env, &ixs), GuardError::MaxLamportsSpentExceeded);
    assert!(
        failed
            .meta
            .logs
            .iter()
            .any(|line| line.contains("GUARD_SOL_FAIL spent=2000001 max=2000000")),
        "GUARD_SOL_FAIL log not found in {:?}",
        failed.meta.logs
    );
}

#[test]
fn counts_sol_paid_into_the_wallet_as_nothing_spent() {
    let mut env = setup();
    let ixs = [
        env.snapshot_ix(),
        env.give_sol_ix(5_000_000),
        env.pay_agent_ix(10_000_000),
        env.assert_with_sol_ix(10_000_000, 0),
    ];
    send(&mut env, &ixs).unwrap();
}

#[test]
fn checks_the_usdc_minimum_first_so_a_guard_revert_stays_6004() {
    let mut env = setup();
    let ixs = [
        env.snapshot_ix(),
        env.take_sol_ix(MAX_LAMPORTS_SPENT + 1),
        env.pay_agent_ix(5_000_000),
        env.assert_ix(10_000_000),
    ];
    assert_fails_with(send(&mut env, &ixs), GuardError::MinDeltaNotMet);
}

#[test]
fn keeps_max_lamports_spent_exceeded_as_error_6010() {
    assert_eq!(u32::from(GuardError::MaxLamportsSpentExceeded), 6010);
}
