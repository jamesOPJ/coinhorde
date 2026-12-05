//! LiteSVM tests for coinwar_cup. They load the program binary built by `anchor build`
//! (../target/deploy/coinwar_cup.so, override with COINWAR_CUP_SO) and drive the clock directly, so the 7- and
//! 30-day windows are tested exactly at their edges. Instructions are encoded by hand (discriminator = first 8
//! bytes of sha256("global:<name>")), the same way client/cup.mjs does it, so the wire format is tested too.

use {
    litesvm::{
        types::{FailedTransactionMetadata, TransactionMetadata},
        LiteSVM,
    },
    sha2::{Digest, Sha256},
    solana_account::Account,
    solana_address::Address,
    solana_clock::Clock,
    solana_instruction::{AccountMeta, Instruction},
    solana_instruction_error::InstructionError,
    solana_keypair::Keypair,
    solana_program_pack::Pack,
    solana_signer::Signer,
    solana_system_interface::instruction as sys_ix,
    solana_transaction::Transaction,
    solana_transaction_error::TransactionError,
    spl_associated_token_account_interface as ata,
    spl_token_2022_interface as t22,
    std::path::PathBuf,
};

// ------------------------------------------------------------------------------------------------ constants

const PROGRAM_ID: Address = Address::from_str_const("2T7BudvNDBhV2CiZCkaPCRB6ZDB15wytXWvheTuWJjZQ");
const BPF_UPGRADEABLE: Address = Address::from_str_const("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSTEM: Address = Address::from_str_const("11111111111111111111111111111111");
const TOKEN: Address = Address::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022: Address = Address::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

const T0: i64 = 1_800_000_000;
const DAY: i64 = 86_400;
const FEE: u64 = 50_000_000; // 0.05 SOL
const SOL: u64 = 1_000_000_000;

// program errors (6000 + index in CupError)
const ZERO_PRIZE: u32 = 6000;
const END_BEFORE_START: u32 = 6001;
const CUP_TOO_LONG: u32 = 6002;
const START_IN_PAST: u32 = 6003;
const BAD_PAYOUT_SPLIT: u32 = 6004;
const NOT_REFEREE: u32 = 6005;
const CUP_NOT_OVER: u32 = 6006;
const ALREADY_SETTLED: u32 = 6007;
const SETTLE_WINDOW_CLOSED: u32 = 6008;
const PLACE_NOT_PAID: u32 = 6009;
const DUPLICATE_WINNER: u32 = 6010;
const BAD_PLACE: u32 = 6011;
const NOT_SETTLED: u32 = 6012;
const NOT_WINNER: u32 = 6013;
const ALREADY_CLAIMED: u32 = 6014;
const NOT_SPONSOR: u32 = 6015;
const CUP_STARTED: u32 = 6016;
const SWEEP_TOO_EARLY: u32 = 6017;
const NOT_ADMIN: u32 = 6018;
const NOT_UPGRADE_AUTHORITY: u32 = 6019;
const INVALID_CONFIG: u32 = 6020;
const WRONG_TREASURY: u32 = 6021;
const WRONG_ACCOUNT: u32 = 6022;
// anchor framework errors
const CONSTRAINT_TOKEN_MINT: u32 = 2014;
const CONSTRAINT_TOKEN_OWNER: u32 = 2015;
const CONSTRAINT_DUPLICATE_MUTABLE_ACCOUNT: u32 = 2040;
const ACCOUNT_OWNED_BY_WRONG_PROGRAM: u32 = 3007;

// ------------------------------------------------------------------------------------------------ encoding

fn disc(name: &str) -> [u8; 8] {
    let h = Sha256::digest(format!("global:{name}").as_bytes());
    h[..8].try_into().unwrap()
}

fn pda(seeds: &[&[u8]]) -> Address {
    Address::find_program_address(seeds, &PROGRAM_ID).0
}
fn config_pda() -> Address {
    pda(&[b"config"])
}
fn cup_pda(sponsor: &Address, cup_id: u64) -> Address {
    pda(&[b"cup", sponsor.as_ref(), &cup_id.to_le_bytes()])
}
fn vault_pda(cup: &Address) -> Address {
    pda(&[b"vault", cup.as_ref()])
}
fn programdata_pda() -> Address {
    Address::find_program_address(&[PROGRAM_ID.as_ref()], &BPF_UPGRADEABLE).0
}
fn ata_of(owner: &Address, mint: &Address, token_program: &Address) -> Address {
    ata::address::get_associated_token_address_with_program_id(owner, mint, token_program)
}

fn w(k: Address) -> AccountMeta {
    AccountMeta::new(k, false)
}
fn r(k: Address) -> AccountMeta {
    AccountMeta::new_readonly(k, false)
}
fn ws(k: Address) -> AccountMeta {
    AccountMeta::new(k, true)
}
fn rs(k: Address) -> AccountMeta {
    AccountMeta::new_readonly(k, true)
}

fn ix_init_config(admin: Address, treasury: Address, referee: Address, fee: u64) -> Instruction {
    let mut data = disc("init_config").to_vec();
    data.extend_from_slice(treasury.as_ref());
    data.extend_from_slice(referee.as_ref());
    data.extend_from_slice(&fee.to_le_bytes());
    Instruction {
        program_id: PROGRAM_ID,
        accounts: vec![ws(admin), w(config_pda()), r(PROGRAM_ID), r(programdata_pda()), r(SYSTEM)],
        data,
    }
}

fn ix_update_config(
    admin: Address,
    new_admin: Option<Address>,
    treasury: Address,
    referee: Address,
    fee: u64,
) -> Instruction {
    let mut data = disc("update_config").to_vec();
    match new_admin {
        None => data.push(0),
        Some(a) => {
            data.push(1);
            data.extend_from_slice(a.as_ref());
        }
    }
    data.extend_from_slice(treasury.as_ref());
    data.extend_from_slice(referee.as_ref());
    data.extend_from_slice(&fee.to_le_bytes());
    Instruction { program_id: PROGRAM_ID, accounts: vec![rs(admin), w(config_pda())], data }
}

struct CreateArgs {
    cup_id: u64,
    entry_mint: Address,
    start_ts: i64,
    end_ts: i64,
    payout_bps: [u16; 3],
    prize_amount: u64,
}

#[allow(clippy::too_many_arguments)]
fn ix_create_cup(
    sponsor: Address,
    treasury: Address,
    mint: Address,
    sponsor_token: Address,
    token_program: Address,
    a: &CreateArgs,
) -> Instruction {
    let cup = cup_pda(&sponsor, a.cup_id);
    let mut data = disc("create_cup").to_vec();
    data.extend_from_slice(&a.cup_id.to_le_bytes());
    data.extend_from_slice(a.entry_mint.as_ref());
    data.extend_from_slice(&a.start_ts.to_le_bytes());
    data.extend_from_slice(&a.end_ts.to_le_bytes());
    for b in a.payout_bps {
        data.extend_from_slice(&b.to_le_bytes());
    }
    data.extend_from_slice(&a.prize_amount.to_le_bytes());
    Instruction {
        program_id: PROGRAM_ID,
        accounts: vec![
            ws(sponsor),
            r(config_pda()),
            w(treasury),
            w(cup),
            r(mint),
            w(vault_pda(&cup)),
            w(sponsor_token),
            r(token_program),
            r(SYSTEM),
        ],
        data,
    }
}

fn ix_settle(referee: Address, cup: Address, winners: [Address; 3]) -> Instruction {
    let mut data = disc("settle").to_vec();
    for k in winners {
        data.extend_from_slice(k.as_ref());
    }
    Instruction { program_id: PROGRAM_ID, accounts: vec![rs(referee), w(cup)], data }
}

fn ix_claim(
    winner: Address,
    cup: Address,
    vault: Address,
    mint: Address,
    winner_token: Address,
    token_program: Address,
    place: u8,
) -> Instruction {
    let mut data = disc("claim").to_vec();
    data.push(place);
    Instruction {
        program_id: PROGRAM_ID,
        accounts: vec![rs(winner), w(cup), w(vault), r(mint), w(winner_token), r(token_program)],
        data,
    }
}

/// cancel and sweep share the CloseCup accounts.
fn ix_close(
    name: &str,
    sponsor: Address,
    cup: Address,
    vault: Address,
    mint: Address,
    sponsor_token: Address,
    token_program: Address,
) -> Instruction {
    Instruction {
        program_id: PROGRAM_ID,
        accounts: vec![ws(sponsor), w(cup), w(vault), w(mint), w(sponsor_token), r(token_program)],
        data: disc(name).to_vec(),
    }
}

// ------------------------------------------------------------------------------------------------ decoding

#[derive(Debug, Clone)]
struct CupState {
    cup_id: u64,
    sponsor: Address,
    referee: Address,
    prize_mint: Address,
    prize_token_program: Address,
    vault: Address,
    entry_mint: Address,
    prize_amount: u64,
    start_ts: i64,
    end_ts: i64,
    payout_bps: [u16; 3],
    winners: [Address; 3],
    claimed: [bool; 3],
    settled: bool,
}

fn decode_cup(d: &[u8]) -> CupState {
    let cup_disc: [u8; 8] = Sha256::digest(b"account:Cup")[..8].try_into().unwrap();
    assert_eq!(&d[..8], &cup_disc, "not a Cup account");
    let pk = |o: usize| Address::try_from(&d[o..o + 32]).unwrap();
    let u64_at = |o: usize| u64::from_le_bytes(d[o..o + 8].try_into().unwrap());
    let i64_at = |o: usize| i64::from_le_bytes(d[o..o + 8].try_into().unwrap());
    let u16_at = |o: usize| u16::from_le_bytes(d[o..o + 2].try_into().unwrap());
    assert_eq!(d.len(), 340);
    CupState {
        cup_id: u64_at(8),
        sponsor: pk(16),
        referee: pk(48),
        prize_mint: pk(80),
        prize_token_program: pk(112),
        vault: pk(144),
        entry_mint: pk(176),
        prize_amount: u64_at(208),
        start_ts: i64_at(216),
        end_ts: i64_at(224),
        payout_bps: [u16_at(232), u16_at(234), u16_at(236)],
        winners: [pk(238), pk(270), pk(302)],
        claimed: [d[334] != 0, d[335] != 0, d[336] != 0],
        settled: d[337] != 0,
    }
}

// ------------------------------------------------------------------------------------------------ harness

type TxResult = Result<TransactionMetadata, FailedTransactionMetadata>;

/// The custom error code a failed transaction returned (panics with the logs if it succeeded or failed otherwise).
fn code(res: TxResult) -> u32 {
    match res {
        Ok(meta) => panic!("expected failure, transaction succeeded. logs:\n{}", meta.logs.join("\n")),
        Err(f) => match f.err {
            TransactionError::InstructionError(_, InstructionError::Custom(c)) => c,
            other => panic!("expected a custom program error, got {other:?}. logs:\n{}", f.meta.logs.join("\n")),
        },
    }
}

fn ok(res: TxResult) -> TransactionMetadata {
    match res {
        Ok(m) => m,
        Err(f) => panic!("transaction failed: {:?}\nlogs:\n{}", f.err, f.meta.logs.join("\n")),
    }
}

struct Cup {
    cup: Address,
    vault: Address,
    mint: Address,
    token_program: Address,
    sponsor_token: Address,
    start_ts: i64,
    end_ts: i64,
}

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    treasury: Address,
    referee: Keypair,
    sponsor: Keypair,
    players: [Keypair; 3],
    attacker: Keypair,
}

fn so_path() -> PathBuf {
    std::env::var("COINWAR_CUP_SO").map(PathBuf::from).unwrap_or_else(|_| {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../target/deploy/coinwar_cup.so")
    })
}

impl Env {
    /// Program loaded with `admin` as upgrade authority, clock at T0, config not initialised yet.
    fn bare() -> Self {
        let mut svm = LiteSVM::new();
        svm.add_program_from_file(PROGRAM_ID, so_path()).expect("load coinwar_cup.so (run anchor build first)");
        let admin = Keypair::new();
        // litesvm deploys with no upgrade authority; write the admin in (Option<Pubkey> at offset 12 of ProgramData)
        let pd = programdata_pda();
        let mut acc = svm.get_account(&pd).unwrap();
        assert_eq!(u32::from_le_bytes(acc.data[0..4].try_into().unwrap()), 3, "ProgramData tag");
        acc.data[12] = 1;
        acc.data[13..45].copy_from_slice(admin.pubkey().as_ref());
        svm.set_account(pd, acc).unwrap();

        let env = Env {
            svm,
            admin,
            treasury: Keypair::new().pubkey(),
            referee: Keypair::new(),
            sponsor: Keypair::new(),
            players: [Keypair::new(), Keypair::new(), Keypair::new()],
            attacker: Keypair::new(),
        };
        let mut env = env;
        for k in [
            env.admin.pubkey(),
            env.treasury,
            env.referee.pubkey(),
            env.sponsor.pubkey(),
            env.players[0].pubkey(),
            env.players[1].pubkey(),
            env.players[2].pubkey(),
            env.attacker.pubkey(),
        ] {
            env.svm.airdrop(&k, 100 * SOL).unwrap();
        }
        env.set_time(T0);
        env
    }

    /// bare() + init_config(treasury, referee, FEE) by the admin.
    fn new() -> Self {
        let mut env = Env::bare();
        let ix = ix_init_config(env.admin.pubkey(), env.treasury, env.referee.pubkey(), FEE);
        let admin = env.admin.insecure_clone();
        ok(env.send(&[ix], &[&admin]));
        env
    }

    fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    fn set_time(&mut self, ts: i64) {
        let mut c = self.svm.get_sysvar::<Clock>();
        c.unix_timestamp = ts;
        c.slot += 1;
        self.svm.set_sysvar(&c);
    }

    /// First signer pays. A fresh blockhash each time so a retried instruction is a new transaction.
    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> TxResult {
        self.svm.expire_blockhash();
        let tx = Transaction::new_signed_with_payer(
            ixs,
            Some(&signers[0].pubkey()),
            signers,
            self.svm.latest_blockhash(),
        );
        self.svm.send_transaction(tx)
    }

    fn lamports(&self, k: &Address) -> u64 {
        self.svm.get_account(k).map(|a| a.lamports).unwrap_or(0)
    }

    fn exists(&self, k: &Address) -> bool {
        self.svm.get_account(k).is_some_and(|a| a.lamports > 0)
    }

    fn balance(&self, token_account: &Address) -> u64 {
        let a = self.svm.get_account(token_account).expect("token account");
        t22::state::Account::unpack_from_slice(&a.data[..t22::state::Account::LEN]).unwrap().amount
    }

    fn cup_state(&self, cup: &Address) -> CupState {
        decode_cup(&self.svm.get_account(cup).expect("cup account").data)
    }

    /// New mint (authority = sponsor, 6 decimals) under the given token program.
    fn new_mint(&mut self, token_program: Address) -> Address {
        let mint = Keypair::new();
        let space = t22::state::Mint::LEN;
        let sponsor = self.sponsor.insecure_clone();
        let ixs = [
            sys_ix::create_account(
                &sponsor.pubkey(),
                &mint.pubkey(),
                self.svm.minimum_balance_for_rent_exemption(space),
                space as u64,
                &token_program,
            ),
            t22::instruction::initialize_mint2(&token_program, &mint.pubkey(), &sponsor.pubkey(), None, 6).unwrap(),
        ];
        ok(self.send(&ixs, &[&sponsor, &mint]));
        mint.pubkey()
    }

    /// Token-2022 mint with a transfer fee (`bps`, capped at `max_fee`).
    fn new_fee_mint(&mut self, bps: u16, max_fee: u64) -> Address {
        use t22::extension::ExtensionType;
        let mint = Keypair::new();
        let space =
            ExtensionType::try_calculate_account_len::<t22::state::Mint>(&[ExtensionType::TransferFeeConfig]).unwrap();
        let sponsor = self.sponsor.insecure_clone();
        let ixs = [
            sys_ix::create_account(
                &sponsor.pubkey(),
                &mint.pubkey(),
                self.svm.minimum_balance_for_rent_exemption(space),
                space as u64,
                &TOKEN_2022,
            ),
            t22::extension::transfer_fee::instruction::initialize_transfer_fee_config(
                &TOKEN_2022,
                &mint.pubkey(),
                Some(&sponsor.pubkey()),
                Some(&sponsor.pubkey()),
                bps,
                max_fee,
            )
            .unwrap(),
            t22::instruction::initialize_mint2(&TOKEN_2022, &mint.pubkey(), &sponsor.pubkey(), None, 6).unwrap(),
        ];
        ok(self.send(&ixs, &[&sponsor, &mint]));
        mint.pubkey()
    }

    fn create_ata_ix(payer: &Address, owner: &Address, mint: &Address, token_program: &Address) -> Instruction {
        ata::instruction::create_associated_token_account_idempotent(payer, owner, mint, token_program)
    }

    /// The owner's ATA for `mint` (created by the owner if missing).
    fn ata(&mut self, owner: &Keypair, mint: &Address, token_program: &Address) -> Address {
        let ix = Env::create_ata_ix(&owner.pubkey(), &owner.pubkey(), mint, token_program);
        ok(self.send(&[ix], &[owner]));
        ata_of(&owner.pubkey(), mint, token_program)
    }

    fn mint_to(&mut self, mint: &Address, dest: &Address, token_program: &Address, amount: u64) {
        let sponsor = self.sponsor.insecure_clone();
        let ix = t22::instruction::mint_to(token_program, mint, dest, &sponsor.pubkey(), &[], amount).unwrap();
        ok(self.send(&[ix], &[&sponsor]));
    }

    fn create_args(&self, cup_id: u64, payout_bps: [u16; 3], prize_amount: u64) -> CreateArgs {
        CreateArgs {
            cup_id,
            entry_mint: Address::new_from_array([7u8; 32]),
            start_ts: self.now(),
            end_ts: self.now() + DAY,
            payout_bps,
            prize_amount,
        }
    }

    fn try_create(&mut self, mint: Address, token_program: Address, a: &CreateArgs) -> TxResult {
        let sponsor = self.sponsor.insecure_clone();
        let sponsor_token = ata_of(&sponsor.pubkey(), &mint, &token_program);
        let ix = ix_create_cup(sponsor.pubkey(), self.treasury, mint, sponsor_token, token_program, a);
        self.send(&[ix], &[&sponsor])
    }

    /// Mints `fund` to the sponsor under a new mint and creates a cup with `a` on it.
    fn setup_cup_with(&mut self, token_program: Address, fund: u64, a: &CreateArgs) -> Cup {
        let mint = self.new_mint(token_program);
        self.setup_cup_on_mint(mint, token_program, fund, a)
    }

    fn setup_cup_on_mint(&mut self, mint: Address, token_program: Address, fund: u64, a: &CreateArgs) -> Cup {
        let sponsor = self.sponsor.insecure_clone();
        let sponsor_token = self.ata(&sponsor, &mint, &token_program);
        self.mint_to(&mint, &sponsor_token, &token_program, fund);
        ok(self.try_create(mint, token_program, a));
        let cup = cup_pda(&sponsor.pubkey(), a.cup_id);
        Cup {
            cup,
            vault: vault_pda(&cup),
            mint,
            token_program,
            sponsor_token,
            start_ts: a.start_ts,
            end_ts: a.end_ts,
        }
    }

    /// SPL Token cup: prize 1_000_000, split 50/30/20, starts now, ends in a day.
    fn setup_cup(&mut self) -> Cup {
        let a = self.create_args(1, [5000, 3000, 2000], 1_000_000);
        self.setup_cup_with(TOKEN, 1_000_000, &a)
    }

    fn players(&self) -> [Address; 3] {
        [self.players[0].pubkey(), self.players[1].pubkey(), self.players[2].pubkey()]
    }

    fn settle(&mut self, c: &Cup, winners: [Address; 3]) -> TxResult {
        let referee = self.referee.insecure_clone();
        self.send(&[ix_settle(referee.pubkey(), c.cup, winners)], &[&referee])
    }

    /// `who` claims `place`, creating their ATA in the same transaction; pays into `dest` if given.
    fn claim(&mut self, c: &Cup, who: &Keypair, place: u8, dest: Option<Address>) -> TxResult {
        let own = ata_of(&who.pubkey(), &c.mint, &c.token_program);
        let ixs = [
            Env::create_ata_ix(&who.pubkey(), &who.pubkey(), &c.mint, &c.token_program),
            ix_claim(who.pubkey(), c.cup, c.vault, c.mint, dest.unwrap_or(own), c.token_program, place),
        ];
        self.send(&ixs, &[who])
    }

    fn close(&mut self, name: &str, c: &Cup, signer: &Keypair) -> TxResult {
        let ix = ix_close(name, signer.pubkey(), c.cup, c.vault, c.mint, c.sponsor_token, c.token_program);
        self.send(&[ix], &[signer])
    }

    fn sweep(&mut self, c: &Cup) -> TxResult {
        let sponsor = self.sponsor.insecure_clone();
        self.close("sweep", c, &sponsor)
    }
}

fn nobody() -> Address {
    Address::default()
}

// ------------------------------------------------------------------------------------------------ tests

#[test]
fn happy_path_three_winners_exact_amounts_fee_to_treasury() {
    let mut env = Env::new();
    let treasury_before = env.lamports(&env.treasury);
    let sponsor_sol_before = env.lamports(&env.sponsor.pubkey());
    let a = env.create_args(42, [5000, 3000, 2000], 1_000_001);
    let mint = env.new_mint(TOKEN);
    let c = env.setup_cup_on_mint(mint, TOKEN, 1_000_001, &a);

    // fee landed in the treasury, exactly
    assert_eq!(env.lamports(&env.treasury), treasury_before + FEE);
    assert!(env.lamports(&env.sponsor.pubkey()) < sponsor_sol_before - FEE);
    // prize moved into the vault, cup recorded as given
    assert_eq!(env.balance(&c.vault), 1_000_001);
    assert_eq!(env.balance(&c.sponsor_token), 0);
    let s = env.cup_state(&c.cup);
    assert_eq!(s.cup_id, 42);
    assert_eq!(s.sponsor, env.sponsor.pubkey());
    assert_eq!(s.referee, env.referee.pubkey());
    assert_eq!(s.prize_mint, mint);
    assert_eq!(s.prize_token_program, TOKEN);
    assert_eq!(s.vault, c.vault);
    assert_eq!(s.entry_mint, a.entry_mint);
    assert_eq!(s.prize_amount, 1_000_001);
    assert_eq!((s.start_ts, s.end_ts), (a.start_ts, a.end_ts));
    assert_eq!(s.payout_bps, [5000, 3000, 2000]);
    assert!(!s.settled);

    env.set_time(c.end_ts);
    let p = env.players();
    ok(env.settle(&c, p));
    let s = env.cup_state(&c.cup);
    assert!(s.settled);
    assert_eq!(s.winners, p);

    let expected = [500_000u64, 300_000, 200_000]; // floor(1_000_001 * bps / 10000)
    for place in 0..3u8 {
        let who = env.players[place as usize].insecure_clone();
        ok(env.claim(&c, &who, place, None));
        assert_eq!(env.balance(&ata_of(&who.pubkey(), &mint, &TOKEN)), expected[place as usize]);
    }
    assert_eq!(env.cup_state(&c.cup).claimed, [true, true, true]);
    assert_eq!(env.balance(&c.vault), 1); // rounding dust

    // every awarded place claimed -> sponsor may sweep right away; dust back, vault and cup closed
    let sponsor_sol = env.lamports(&env.sponsor.pubkey());
    ok(env.sweep(&c));
    assert_eq!(env.balance(&c.sponsor_token), 1);
    assert!(!env.exists(&c.vault));
    assert!(!env.exists(&c.cup));
    assert!(env.lamports(&env.sponsor.pubkey()) > sponsor_sol); // both rents came back
    // treasury got the fee once and nothing else
    assert_eq!(env.lamports(&env.treasury), treasury_before + FEE);
}

#[test]
fn token_2022_prize_mint() {
    let mut env = Env::new();
    let mut a = env.create_args(7, [6000, 4000, 0], 777_777);
    a.start_ts = env.now() + 10;
    a.end_ts = a.start_ts + 3 * DAY;
    let c = env.setup_cup_with(TOKEN_2022, 1_000_000, &a);
    assert_eq!(env.svm.get_account(&c.vault).unwrap().owner, TOKEN_2022);
    assert_eq!(env.cup_state(&c.cup).prize_token_program, TOKEN_2022);
    assert_eq!(env.balance(&c.vault), 777_777);
    assert_eq!(env.balance(&c.sponsor_token), 1_000_000 - 777_777);

    env.set_time(c.end_ts);
    let p = env.players();
    ok(env.settle(&c, [p[0], p[1], nobody()]));
    let (p0, p1) = (env.players[0].insecure_clone(), env.players[1].insecure_clone());
    ok(env.claim(&c, &p0, 0, None));
    ok(env.claim(&c, &p1, 1, None));
    assert_eq!(env.balance(&ata_of(&p0.pubkey(), &c.mint, &TOKEN_2022)), 466_666);
    assert_eq!(env.balance(&ata_of(&p1.pubkey(), &c.mint, &TOKEN_2022)), 311_110);
    // the unawarded third place needs no claim before the sweep
    ok(env.sweep(&c));
    assert_eq!(env.balance(&c.sponsor_token), 1_000_000 - 777_777 + 1);
    assert!(!env.exists(&c.vault));
    assert!(!env.exists(&c.cup));
}

#[test]
fn token_2022_transfer_fee_mint_records_received_and_still_closes() {
    let mut env = Env::new();
    let mint = env.new_fee_mint(100, 1_000_000_000); // 1% fee
    let a = env.create_args(9, [7000, 3000, 0], 1_000_000);
    let c = env.setup_cup_on_mint(mint, TOKEN_2022, 1_000_000, &a);
    // the vault got 1_000_000 minus the 1% fee, and the cup pays out of what it got
    assert_eq!(env.balance(&c.vault), 990_000);
    assert_eq!(env.cup_state(&c.cup).prize_amount, 990_000);

    env.set_time(c.end_ts + 60);
    let p = env.players();
    ok(env.settle(&c, [p[0], p[1], nobody()]));
    let p0 = env.players[0].insecure_clone();
    ok(env.claim(&c, &p0, 0, None));
    assert_eq!(env.balance(&c.vault), 990_000 - 693_000);
    assert_eq!(env.balance(&ata_of(&p0.pubkey(), &mint, &TOKEN_2022)), 693_000 - 6_930);

    // 2nd place never claims; after 30 days the sponsor sweeps. The vault holds withheld fees, which would block
    // CloseAccount unless the program harvests them to the mint first.
    env.set_time(c.end_ts + 30 * DAY);
    ok(env.sweep(&c));
    assert_eq!(env.balance(&c.sponsor_token), 297_000 - 2_970);
    assert!(!env.exists(&c.vault));
    assert!(!env.exists(&c.cup));
}

#[test]
fn wrong_referee_cannot_settle() {
    let mut env = Env::new();
    let c = env.setup_cup();
    env.set_time(c.end_ts);
    let p = env.players();
    let attacker = env.attacker.insecure_clone();
    assert_eq!(code(env.send(&[ix_settle(attacker.pubkey(), c.cup, p)], &[&attacker])), NOT_REFEREE);
    let sponsor = env.sponsor.insecure_clone();
    assert_eq!(code(env.send(&[ix_settle(sponsor.pubkey(), c.cup, p)], &[&sponsor])), NOT_REFEREE);
    let admin = env.admin.insecure_clone();
    assert_eq!(code(env.send(&[ix_settle(admin.pubkey(), c.cup, p)], &[&admin])), NOT_REFEREE);
    assert!(!env.cup_state(&c.cup).settled);
    ok(env.settle(&c, p));
}

#[test]
fn settle_before_end_fails() {
    let mut env = Env::new();
    let c = env.setup_cup();
    let p = env.players();
    assert_eq!(code(env.settle(&c, p)), CUP_NOT_OVER);
    env.set_time(c.end_ts - 1);
    assert_eq!(code(env.settle(&c, p)), CUP_NOT_OVER);
    env.set_time(c.end_ts);
    ok(env.settle(&c, p));
}

#[test]
fn double_settle_fails() {
    let mut env = Env::new();
    let c = env.setup_cup();
    env.set_time(c.end_ts);
    let p = env.players();
    ok(env.settle(&c, p));
    let attacker = env.attacker.pubkey();
    assert_eq!(code(env.settle(&c, [attacker, nobody(), nobody()])), ALREADY_SETTLED);
    assert_eq!(env.cup_state(&c.cup).winners, p);
}

#[test]
fn settle_rejects_bad_winner_lists() {
    let mut env = Env::new();
    let a = env.create_args(1, [10_000, 0, 0], 1_000);
    let c = env.setup_cup_with(TOKEN, 1_000, &a);
    env.set_time(c.end_ts);
    let p = env.players();
    assert_eq!(code(env.settle(&c, [p[0], p[1], nobody()])), PLACE_NOT_PAID);
    let mut env2 = Env::new();
    let c2 = env2.setup_cup();
    env2.set_time(c2.end_ts);
    let p2 = env2.players();
    assert_eq!(code(env2.settle(&c2, [p2[0], p2[0], p2[2]])), DUPLICATE_WINNER);
    assert_eq!(code(env2.settle(&c2, [p2[0], p2[1], p2[0]])), DUPLICATE_WINNER);
    ok(env2.settle(&c2, [p2[0], nobody(), nobody()])); // defaults may repeat
    ok(env.settle(&c, [p[0], nobody(), nobody()]));
}

#[test]
fn non_winner_cannot_claim() {
    let mut env = Env::new();
    let c = env.setup_cup();
    let p = env.players();
    let attacker = env.attacker.insecure_clone();
    let p1 = env.players[1].insecure_clone();
    env.set_time(c.end_ts);
    assert_eq!(code(env.claim(&c, &env.players[0].insecure_clone(), 0, None)), NOT_SETTLED);
    ok(env.settle(&c, [p[0], p[1], nobody()]));
    assert_eq!(code(env.claim(&c, &attacker, 0, None)), NOT_WINNER);
    assert_eq!(code(env.claim(&c, &p1, 0, None)), NOT_WINNER); // 2nd place cannot take 1st
    assert_eq!(code(env.claim(&c, &attacker, 2, None)), NOT_WINNER); // unawarded place
    assert_eq!(code(env.claim(&c, &p1, 3, None)), BAD_PLACE);
    assert_eq!(env.balance(&c.vault), 1_000_000);
    ok(env.claim(&c, &p1, 1, None));
    assert_eq!(env.balance(&c.vault), 700_000);
}

#[test]
fn double_claim_fails() {
    let mut env = Env::new();
    let c = env.setup_cup();
    env.set_time(c.end_ts);
    let p = env.players();
    ok(env.settle(&c, p));
    let p0 = env.players[0].insecure_clone();
    ok(env.claim(&c, &p0, 0, None));
    assert_eq!(code(env.claim(&c, &p0, 0, None)), ALREADY_CLAIMED);
    assert_eq!(env.balance(&ata_of(&p0.pubkey(), &c.mint, &TOKEN)), 500_000);
    assert_eq!(env.balance(&c.vault), 500_000);
}

#[test]
fn claim_into_someone_elses_token_account_fails() {
    let mut env = Env::new();
    let c = env.setup_cup();
    env.set_time(c.end_ts);
    let p = env.players();
    ok(env.settle(&c, p));
    let p0 = env.players[0].insecure_clone();
    let attacker = env.attacker.insecure_clone();
    let attacker_ata = env.ata(&attacker, &c.mint, &TOKEN);
    assert_eq!(code(env.claim(&c, &p0, 0, Some(attacker_ata))), CONSTRAINT_TOKEN_OWNER);
    // the winner's own account, but for another mint
    let other_mint = env.new_mint(TOKEN);
    let p0_other = env.ata(&p0, &other_mint, &TOKEN);
    assert_eq!(code(env.claim(&c, &p0, 0, Some(p0_other))), CONSTRAINT_TOKEN_MINT);
    // the vault itself as destination (Anchor refuses the same writable account twice)
    assert_eq!(code(env.claim(&c, &p0, 0, Some(c.vault))), CONSTRAINT_DUPLICATE_MUTABLE_ACCOUNT);
    assert_eq!(env.balance(&attacker_ata), 0);
    assert_eq!(env.balance(&c.vault), 1_000_000);
    ok(env.claim(&c, &p0, 0, None));
}

#[test]
fn claim_with_another_cups_vault_or_mint_fails() {
    let mut env = Env::new();
    let c1 = env.setup_cup();
    let a2 = env.create_args(2, [5000, 3000, 2000], 1_000_000);
    let c2 = env.setup_cup_with(TOKEN, 1_000_000, &a2);
    env.set_time(c1.end_ts);
    let p = env.players();
    ok(env.settle(&c1, p));
    let p0 = env.players[0].insecure_clone();
    // cup 1 settled, try to drain cup 2's vault through it
    let dest = env.ata(&p0, &c2.mint, &TOKEN);
    let ix = ix_claim(p0.pubkey(), c1.cup, c2.vault, c2.mint, dest, TOKEN, 0);
    assert_eq!(code(env.send(&[ix], &[&p0])), WRONG_ACCOUNT);
    // right vault, wrong token program
    let dest1 = env.ata(&p0, &c1.mint, &TOKEN);
    let ix = ix_claim(p0.pubkey(), c1.cup, c1.vault, c1.mint, dest1, TOKEN_2022, 0);
    assert!(env.send(&[ix], &[&p0]).is_err());
    assert_eq!(env.balance(&c2.vault), 1_000_000);
    assert_eq!(env.balance(&c1.vault), 1_000_000);
}

#[test]
fn forged_cup_account_is_rejected() {
    let mut env = Env::new();
    let c = env.setup_cup();
    env.set_time(c.end_ts);
    // copy the real cup's bytes, name the attacker referee, and store it under an account the program does not own
    let mut data = env.svm.get_account(&c.cup).unwrap().data;
    data[48..80].copy_from_slice(env.attacker.pubkey().as_ref());
    let fake = Keypair::new().pubkey();
    env.svm
        .set_account(fake, Account { lamports: 10 * SOL, data, owner: SYSTEM, executable: false, rent_epoch: 0 })
        .unwrap();
    let attacker = env.attacker.insecure_clone();
    let ix = ix_settle(attacker.pubkey(), fake, [attacker.pubkey(), nobody(), nobody()]);
    assert_eq!(code(env.send(&[ix], &[&attacker])), ACCOUNT_OWNED_BY_WRONG_PROGRAM);
}

#[test]
fn bps_not_summing_to_10000_fails() {
    let mut env = Env::new();
    let mint = env.new_mint(TOKEN);
    let sponsor = env.sponsor.insecure_clone();
    let st = env.ata(&sponsor, &mint, &TOKEN);
    env.mint_to(&mint, &st, &TOKEN, 1_000_000);
    for bad in [[5000, 3000, 1999], [5000, 3000, 2001], [0, 0, 0], [10_000, 10_000, 0], [65_535, 65_535, 65_535]] {
        let a = env.create_args(1, bad, 1_000);
        assert_eq!(code(env.try_create(mint, TOKEN, &a)), BAD_PAYOUT_SPLIT, "{bad:?}");
    }
    assert_eq!(env.balance(&st), 1_000_000);
    let a = env.create_args(1, [10_000, 0, 0], 1_000);
    ok(env.try_create(mint, TOKEN, &a));
}

#[test]
fn create_cup_validates_amount_schedule_and_accounts() {
    let mut env = Env::new();
    let mint = env.new_mint(TOKEN);
    let sponsor = env.sponsor.insecure_clone();
    let st = env.ata(&sponsor, &mint, &TOKEN);
    env.mint_to(&mint, &st, &TOKEN, 1_000_000);
    let now = env.now();
    let base = |id: u64| CreateArgs {
        cup_id: id,
        entry_mint: mint,
        start_ts: now,
        end_ts: now + DAY,
        payout_bps: [5000, 3000, 2000],
        prize_amount: 1_000,
    };
    let mut a = base(1);
    a.prize_amount = 0;
    assert_eq!(code(env.try_create(mint, TOKEN, &a)), ZERO_PRIZE);
    let mut a = base(1);
    a.end_ts = a.start_ts;
    assert_eq!(code(env.try_create(mint, TOKEN, &a)), END_BEFORE_START);
    let mut a = base(1);
    a.end_ts = a.start_ts - 1;
    assert_eq!(code(env.try_create(mint, TOKEN, &a)), END_BEFORE_START);
    let mut a = base(1);
    a.end_ts = a.start_ts + 30 * DAY + 1;
    assert_eq!(code(env.try_create(mint, TOKEN, &a)), CUP_TOO_LONG);
    let mut a = base(1);
    a.start_ts = now - 61;
    a.end_ts = now + DAY;
    assert_eq!(code(env.try_create(mint, TOKEN, &a)), START_IN_PAST);
    let mut a = base(1);
    a.start_ts = i64::MIN;
    a.end_ts = i64::MAX;
    assert!(env.try_create(mint, TOKEN, &a).is_err()); // overflow is an error, not a wrap
    // more than the sponsor holds: the token program refuses, nothing is created
    let mut a = base(1);
    a.prize_amount = 1_000_001;
    assert!(env.try_create(mint, TOKEN, &a).is_err());
    assert!(!env.exists(&cup_pda(&sponsor.pubkey(), 1)));

    // wrong treasury
    let ix = ix_create_cup(sponsor.pubkey(), env.attacker.pubkey(), mint, st, TOKEN, &base(1));
    assert_eq!(code(env.send(&[ix], &[&sponsor])), WRONG_TREASURY);
    // paying the prize from someone else's token account
    let attacker = env.attacker.insecure_clone();
    let at = env.ata(&attacker, &mint, &TOKEN);
    env.mint_to(&mint, &at, &TOKEN, 5_000);
    let ix = ix_create_cup(sponsor.pubkey(), env.treasury, mint, at, TOKEN, &base(1));
    assert_eq!(code(env.send(&[ix], &[&sponsor])), CONSTRAINT_TOKEN_OWNER);
    assert_eq!(env.balance(&at), 5_000);

    // edges that are allowed: exactly 30 days, start exactly 60 s ago
    let mut a = base(1);
    a.end_ts = a.start_ts + 30 * DAY;
    ok(env.try_create(mint, TOKEN, &a));
    let mut a = base(2);
    a.start_ts = now - 60;
    ok(env.try_create(mint, TOKEN, &a));
    // same id again is taken
    assert!(env.try_create(mint, TOKEN, &base(2)).is_err());
}

#[test]
fn cancel_before_start_refunds_prize_not_fee() {
    let mut env = Env::new();
    let mut a = env.create_args(5, [5000, 3000, 2000], 400_000);
    a.start_ts = env.now() + 3_600;
    a.end_ts = a.start_ts + DAY;
    let treasury_before = env.lamports(&env.treasury);
    let c = env.setup_cup_with(TOKEN, 1_000_000, &a);
    assert_eq!(env.lamports(&env.treasury), treasury_before + FEE);
    let attacker = env.attacker.insecure_clone();
    let at = env.ata(&attacker, &c.mint, &TOKEN);
    // attacker as "sponsor", paying out to their own account: the seeds still resolve (they use cup.sponsor) but
    // has_one stops it
    let ix = ix_close("cancel", attacker.pubkey(), c.cup, c.vault, c.mint, at, TOKEN);
    assert_eq!(code(env.send(&[ix], &[&attacker])), NOT_SPONSOR);
    assert_eq!(env.balance(&at), 0);
    env.set_time(c.start_ts - 1);
    let sponsor = env.sponsor.insecure_clone();
    ok(env.close("cancel", &c, &sponsor));
    assert_eq!(env.balance(&c.sponsor_token), 1_000_000);
    assert!(!env.exists(&c.vault));
    assert!(!env.exists(&c.cup));
    assert_eq!(env.lamports(&env.treasury), treasury_before + FEE); // fee kept
}

#[test]
fn cancel_after_start_fails() {
    let mut env = Env::new();
    let mut a = env.create_args(5, [5000, 3000, 2000], 400_000);
    a.start_ts = env.now() + 3_600;
    a.end_ts = a.start_ts + DAY;
    let c = env.setup_cup_with(TOKEN, 400_000, &a);
    let sponsor = env.sponsor.insecure_clone();
    env.set_time(c.start_ts);
    assert_eq!(code(env.close("cancel", &c, &sponsor)), CUP_STARTED);
    env.set_time(c.end_ts + 40 * DAY);
    assert_eq!(code(env.close("cancel", &c, &sponsor)), CUP_STARTED);
    assert_eq!(env.balance(&c.vault), 400_000);
}

#[test]
fn sweep_before_allowed_fails() {
    // never settled: blocked until end + 7 days
    let mut env = Env::new();
    let c = env.setup_cup();
    assert_eq!(code(env.sweep(&c)), SWEEP_TOO_EARLY);
    env.set_time(c.end_ts);
    assert_eq!(code(env.sweep(&c)), SWEEP_TOO_EARLY);
    env.set_time(c.end_ts + 7 * DAY - 1);
    assert_eq!(code(env.sweep(&c)), SWEEP_TOO_EARLY);

    // settled with an unclaimed winner: blocked until end + 30 days
    let mut env = Env::new();
    let c = env.setup_cup();
    env.set_time(c.end_ts);
    let p = env.players();
    ok(env.settle(&c, p));
    let (p0, p1) = (env.players[0].insecure_clone(), env.players[1].insecure_clone());
    ok(env.claim(&c, &p0, 0, None));
    ok(env.claim(&c, &p1, 1, None));
    assert_eq!(code(env.sweep(&c)), SWEEP_TOO_EARLY);
    env.set_time(c.end_ts + 30 * DAY - 1);
    assert_eq!(code(env.sweep(&c)), SWEEP_TOO_EARLY);
    // not the sponsor (paying out to their own account)
    let attacker = env.attacker.insecure_clone();
    env.set_time(c.end_ts + 30 * DAY);
    let at = env.ata(&attacker, &c.mint, &TOKEN);
    let ix = ix_close("sweep", attacker.pubkey(), c.cup, c.vault, c.mint, at, TOKEN);
    assert_eq!(code(env.send(&[ix], &[&attacker])), NOT_SPONSOR);
    // sweeping into a token account the sponsor does not own
    let sponsor = env.sponsor.insecure_clone();
    let ix = ix_close("sweep", sponsor.pubkey(), c.cup, c.vault, c.mint, at, TOKEN);
    assert_eq!(code(env.send(&[ix], &[&sponsor])), CONSTRAINT_TOKEN_OWNER);
    // at end + 30 days the unclaimed 3rd place goes back to the sponsor
    ok(env.sweep(&c));
    assert_eq!(env.balance(&c.sponsor_token), 200_000);
    assert!(!env.exists(&c.cup));
    // the cup is gone: the late winner cannot claim any more
    let p2 = env.players[2].insecure_clone();
    assert!(env.claim(&c, &p2, 2, None).is_err());
}

#[test]
fn referee_absent_refund_after_7_days() {
    let mut env = Env::new();
    let c = env.setup_cup();
    env.set_time(c.end_ts + 7 * DAY);
    // the referee is now too late to settle ...
    let p = env.players();
    assert_eq!(code(env.settle(&c, p)), SETTLE_WINDOW_CLOSED);
    // ... and the sponsor gets everything back
    ok(env.sweep(&c));
    assert_eq!(env.balance(&c.sponsor_token), 1_000_000);
    assert!(!env.exists(&c.vault));
    assert!(!env.exists(&c.cup));
}

#[test]
fn settle_with_no_winners_lets_sponsor_sweep_at_once() {
    let mut env = Env::new();
    let c = env.setup_cup();
    env.set_time(c.end_ts + 1);
    ok(env.settle(&c, [nobody(), nobody(), nobody()]));
    ok(env.sweep(&c));
    assert_eq!(env.balance(&c.sponsor_token), 1_000_000);
}

#[test]
fn config_only_upgrade_authority_inits_and_only_admin_updates() {
    let mut env = Env::bare();
    let attacker = env.attacker.insecure_clone();
    let ix = ix_init_config(attacker.pubkey(), attacker.pubkey(), attacker.pubkey(), 0);
    assert_eq!(code(env.send(&[ix], &[&attacker])), NOT_UPGRADE_AUTHORITY);
    let admin = env.admin.insecure_clone();
    let ix = ix_init_config(admin.pubkey(), nobody(), env.referee.pubkey(), FEE);
    assert_eq!(code(env.send(&[ix], &[&admin])), INVALID_CONFIG);
    let ix = ix_init_config(admin.pubkey(), env.treasury, env.referee.pubkey(), FEE);
    ok(env.send(&[ix.clone()], &[&admin]));
    assert!(env.send(&[ix], &[&admin]).is_err()); // only once

    // old cup keeps the referee it was created with
    let c_old = env.setup_cup();
    let new_referee = Keypair::new();
    env.svm.airdrop(&new_referee.pubkey(), SOL).unwrap();
    let ix = ix_update_config(attacker.pubkey(), Some(attacker.pubkey()), attacker.pubkey(), new_referee.pubkey(), 0);
    assert_eq!(code(env.send(&[ix], &[&attacker])), NOT_ADMIN);
    let ix = ix_update_config(admin.pubkey(), None, env.treasury, new_referee.pubkey(), 2 * FEE);
    ok(env.send(&[ix], &[&admin]));
    let a = env.create_args(2, [5000, 3000, 2000], 1_000);
    let treasury_before = env.lamports(&env.treasury);
    let c_new = env.setup_cup_with(TOKEN, 1_000, &a);
    assert_eq!(env.lamports(&env.treasury), treasury_before + 2 * FEE);
    assert_eq!(env.cup_state(&c_old.cup).referee, env.referee.pubkey());
    assert_eq!(env.cup_state(&c_new.cup).referee, new_referee.pubkey());
    env.set_time(c_new.end_ts);
    let p = env.players();
    assert_eq!(code(env.settle(&c_new, p)), NOT_REFEREE); // old referee, new cup
    ok(env.send(&[ix_settle(new_referee.pubkey(), c_new.cup, p)], &[&new_referee]));
    ok(env.settle(&c_old, p));

    // admin handover
    let ix = ix_update_config(admin.pubkey(), Some(attacker.pubkey()), env.treasury, new_referee.pubkey(), 0);
    ok(env.send(&[ix], &[&admin]));
    let ix = ix_update_config(admin.pubkey(), None, env.treasury, new_referee.pubkey(), 0);
    assert_eq!(code(env.send(&[ix], &[&admin])), NOT_ADMIN);
}

#[test]
fn zero_fee_config_moves_no_sol() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let ix = ix_update_config(admin.pubkey(), None, env.treasury, env.referee.pubkey(), 0);
    ok(env.send(&[ix], &[&admin]));
    let before = env.lamports(&env.treasury);
    let _ = env.setup_cup();
    assert_eq!(env.lamports(&env.treasury), before);
}
