//! Coin War cups.
//!
//! A coin's team (the sponsor) runs a cup: it locks a prize in its own token in a vault owned by the cup, the game
//! server lets only holders of `entry_mint` play (checked off-chain), and when the cup ends the game server (the
//! referee) records the top 3. Each winner then claims their share of the prize. The platform charges the sponsor a
//! flat SOL fee when the cup is created; players never pay anything.
//!
//! Timeline of one cup:
//!   create ── start_ts ── end_ts ── end_ts + 7d ─────────── end_ts + 30d
//!   cancel ok │            settle ok      │ unsettled: sweep    │ settled: sweep
//!   (before   │            (referee)      │ = full refund       │ whatever is left
//!    start)   │            claim ok after settle, until the cup is swept
//!
//! Every account is checked explicitly (seeds, has_one, mint, owner, token program) because callers can pass any
//! account they like.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token_2022::spl_token_2022::{
    self,
    extension::{transfer_fee::TransferFeeAmount, BaseStateWithExtensions, StateWithExtensions},
    state::Account as Token2022Account,
};
use anchor_spl::token_2022_extensions::transfer_fee::{
    harvest_withheld_tokens_to_mint, HarvestWithheldTokensToMint,
};
use anchor_spl::token_interface::{
    self, CloseAccount, Mint, TokenAccount, TokenInterface, TransferChecked,
};

declare_id!("2T7BudvNDBhV2CiZCkaPCRB6ZDB15wytXWvheTuWJjZQ");

pub const CONFIG_SEED: &[u8] = b"config";
pub const CUP_SEED: &[u8] = b"cup";
pub const VAULT_SEED: &[u8] = b"vault";

/// Number of paid places (1st, 2nd, 3rd).
pub const PLACES: usize = 3;
/// payout_bps must add up to exactly this.
pub const BPS_TOTAL: u64 = 10_000;
/// A cup may be created with a start up to this many seconds in the past (clock skew between client and chain).
pub const START_GRACE_SECS: i64 = 60;
/// Longest allowed cup (end_ts - start_ts).
pub const MAX_CUP_SECS: i64 = 30 * 86_400;
/// The referee must settle within this long after end_ts; after it the sponsor may take a full refund.
pub const SETTLE_WINDOW_SECS: i64 = 7 * 86_400;
/// After end_ts + this, the sponsor may sweep whatever winners have not claimed.
pub const CLAIM_WINDOW_SECS: i64 = 30 * 86_400;

#[program]
pub mod coinwar_cup {
    use super::*;

    /// One-time setup. Only the program's upgrade authority may call it (so nobody can front-run the deployer and
    /// make themselves admin); the caller becomes admin.
    pub fn init_config(
        ctx: Context<InitConfig>,
        treasury: Pubkey,
        referee: Pubkey,
        fee_lamports: u64,
    ) -> Result<()> {
        validate_config(&treasury, &referee)?;
        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.admin.key();
        config.treasury = treasury;
        config.referee = referee;
        config.fee_lamports = fee_lamports;
        config.bump = ctx.bumps.config;
        emit!(ConfigUpdated {
            admin: config.admin,
            treasury,
            referee,
            fee_lamports,
        });
        Ok(())
    }

    /// Admin only. Changing the referee does not affect existing cups (each cup keeps the referee it was created with).
    pub fn update_config(
        ctx: Context<UpdateConfig>,
        new_admin: Option<Pubkey>,
        treasury: Pubkey,
        referee: Pubkey,
        fee_lamports: u64,
    ) -> Result<()> {
        validate_config(&treasury, &referee)?;
        let config = &mut ctx.accounts.config;
        if let Some(admin) = new_admin {
            require_keys_neq!(admin, Pubkey::default(), CupError::InvalidConfig);
            config.admin = admin;
        }
        config.treasury = treasury;
        config.referee = referee;
        config.fee_lamports = fee_lamports;
        emit!(ConfigUpdated {
            admin: config.admin,
            treasury,
            referee,
            fee_lamports,
        });
        Ok(())
    }

    /// Sponsor locks `prize_amount` of the prize token and pays the platform fee in SOL.
    /// The recorded prize is what the vault actually received (Token-2022 transfer fees are taken on the way in).
    #[allow(clippy::too_many_arguments)]
    pub fn create_cup(
        ctx: Context<CreateCup>,
        cup_id: u64,
        entry_mint: Pubkey,
        start_ts: i64,
        end_ts: i64,
        payout_bps: [u16; PLACES],
        prize_amount: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(prize_amount > 0, CupError::ZeroPrize);
        require!(end_ts > start_ts, CupError::EndBeforeStart);
        let duration = end_ts.checked_sub(start_ts).ok_or(CupError::MathOverflow)?;
        require!(duration <= MAX_CUP_SECS, CupError::CupTooLong);
        let earliest_start = now.checked_sub(START_GRACE_SECS).ok_or(CupError::MathOverflow)?;
        require!(start_ts >= earliest_start, CupError::StartInPast);
        let mut bps_sum: u64 = 0;
        for bps in payout_bps.iter() {
            bps_sum = bps_sum.checked_add(u64::from(*bps)).ok_or(CupError::MathOverflow)?;
        }
        require!(bps_sum == BPS_TOTAL, CupError::BadPayoutSplit);

        // platform fee in SOL, straight to the treasury named in config (has_one on the accounts struct)
        let fee = ctx.accounts.config.fee_lamports;
        if fee > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.key(),
                    system_program::Transfer {
                        from: ctx.accounts.sponsor.to_account_info(),
                        to: ctx.accounts.treasury.to_account_info(),
                    },
                ),
                fee,
            )?;
        }

        // prize into the vault
        let before = ctx.accounts.vault.amount;
        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.sponsor_token.to_account_info(),
                    mint: ctx.accounts.prize_mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.sponsor.to_account_info(),
                },
            ),
            prize_amount,
            ctx.accounts.prize_mint.decimals,
        )?;
        ctx.accounts.vault.reload()?;
        let received = ctx
            .accounts
            .vault
            .amount
            .checked_sub(before)
            .ok_or(CupError::MathOverflow)?;
        require!(received > 0, CupError::ZeroPrize);

        let cup = &mut ctx.accounts.cup;
        cup.cup_id = cup_id;
        cup.sponsor = ctx.accounts.sponsor.key();
        cup.referee = ctx.accounts.config.referee;
        cup.prize_mint = ctx.accounts.prize_mint.key();
        cup.prize_token_program = ctx.accounts.token_program.key();
        cup.vault = ctx.accounts.vault.key();
        cup.entry_mint = entry_mint;
        cup.prize_amount = received;
        cup.start_ts = start_ts;
        cup.end_ts = end_ts;
        cup.payout_bps = payout_bps;
        cup.winners = [Pubkey::default(); PLACES];
        cup.claimed = [false; PLACES];
        cup.settled = false;
        cup.bump = ctx.bumps.cup;
        cup.vault_bump = ctx.bumps.vault;

        emit!(CupCreated {
            cup: cup.key(),
            sponsor: cup.sponsor,
            cup_id,
            referee: cup.referee,
            prize_mint: cup.prize_mint,
            entry_mint,
            prize_amount: received,
            start_ts,
            end_ts,
            payout_bps,
            fee_lamports: fee,
        });
        Ok(())
    }

    /// Referee records the top 3 once the cup has ended. `Pubkey::default()` = place not awarded (its share goes
    /// back to the sponsor on sweep). A place with 0 bps cannot be awarded and one wallet cannot hold two places.
    pub fn settle(ctx: Context<Settle>, winners: [Pubkey; PLACES]) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cup = &mut ctx.accounts.cup;
        require!(!cup.settled, CupError::AlreadySettled);
        require!(now >= cup.end_ts, CupError::CupNotOver);
        let deadline = cup
            .end_ts
            .checked_add(SETTLE_WINDOW_SECS)
            .ok_or(CupError::MathOverflow)?;
        require!(now < deadline, CupError::SettleWindowClosed);
        for i in 0..PLACES {
            if winners[i] == Pubkey::default() {
                continue;
            }
            require!(cup.payout_bps[i] > 0, CupError::PlaceNotPaid);
            for j in 0..i {
                require_keys_neq!(winners[j], winners[i], CupError::DuplicateWinner);
            }
        }
        cup.winners = winners;
        cup.settled = true;
        emit!(CupSettled {
            cup: cup.key(),
            referee: ctx.accounts.referee.key(),
            winners,
        });
        Ok(())
    }

    /// Winner of `place` (0 = 1st) takes prize_amount * payout_bps[place] / 10000 into their own token account.
    pub fn claim(ctx: Context<Claim>, place: u8) -> Result<()> {
        let p = usize::from(place);
        require!(p < PLACES, CupError::BadPlace);
        let winner = ctx.accounts.winner.key();
        let amount = {
            let cup = &mut ctx.accounts.cup;
            require!(cup.settled, CupError::NotSettled);
            require_keys_neq!(cup.winners[p], Pubkey::default(), CupError::NotWinner);
            require_keys_eq!(cup.winners[p], winner, CupError::NotWinner);
            require!(!cup.claimed[p], CupError::AlreadyClaimed);
            cup.claimed[p] = true;
            share_of(cup.prize_amount, cup.payout_bps[p])?
        };
        if amount > 0 {
            let cup = &ctx.accounts.cup;
            let id = cup.cup_id.to_le_bytes();
            let seeds: &[&[u8]] = &[CUP_SEED, cup.sponsor.as_ref(), id.as_ref(), &[cup.bump]];
            token_interface::transfer_checked(
                CpiContext::new(
                    ctx.accounts.token_program.key(),
                    TransferChecked {
                        from: ctx.accounts.vault.to_account_info(),
                        mint: ctx.accounts.prize_mint.to_account_info(),
                        to: ctx.accounts.winner_token.to_account_info(),
                        authority: ctx.accounts.cup.to_account_info(),
                    },
                )
                .with_signer(&[seeds]),
                amount,
                ctx.accounts.prize_mint.decimals,
            )?;
        }
        emit!(PrizeClaimed {
            cup: ctx.accounts.cup.key(),
            place,
            winner,
            amount,
        });
        Ok(())
    }

    /// Sponsor calls the cup off before it starts: the whole prize comes back, the fee does not.
    pub fn cancel(ctx: Context<CloseCup>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now < ctx.accounts.cup.start_ts, CupError::CupStarted);
        let refund = drain_and_close(&ctx.accounts)?;
        emit!(CupCancelled {
            cup: ctx.accounts.cup.key(),
            sponsor: ctx.accounts.sponsor.key(),
            refund,
        });
        Ok(())
    }

    /// Sponsor takes back what is left and closes the cup.
    /// Settled: once every awarded place is claimed, or from end_ts + 30 days (unclaimed prizes return).
    /// Never settled: from end_ts + 7 days, full refund.
    pub fn sweep(ctx: Context<CloseCup>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cup = &ctx.accounts.cup;
        if cup.settled {
            let all_claimed =
                (0..PLACES).all(|i| cup.winners[i] == Pubkey::default() || cup.claimed[i]);
            let claim_deadline = cup
                .end_ts
                .checked_add(CLAIM_WINDOW_SECS)
                .ok_or(CupError::MathOverflow)?;
            require!(all_claimed || now >= claim_deadline, CupError::SweepTooEarly);
        } else {
            let settle_deadline = cup
                .end_ts
                .checked_add(SETTLE_WINDOW_SECS)
                .ok_or(CupError::MathOverflow)?;
            require!(now >= settle_deadline, CupError::SweepTooEarly);
        }
        let settled = cup.settled;
        let amount = drain_and_close(&ctx.accounts)?;
        emit!(CupSwept {
            cup: ctx.accounts.cup.key(),
            sponsor: ctx.accounts.sponsor.key(),
            amount,
            settled,
        });
        Ok(())
    }
}

// ------------------------------------------------------------------------------------------------------ helpers

fn validate_config(treasury: &Pubkey, referee: &Pubkey) -> Result<()> {
    require_keys_neq!(*treasury, Pubkey::default(), CupError::InvalidConfig);
    require_keys_neq!(*referee, Pubkey::default(), CupError::InvalidConfig);
    Ok(())
}

/// prize * bps / 10000, rounded down (the dust stays in the vault and goes back to the sponsor on sweep).
pub fn share_of(prize_amount: u64, bps: u16) -> Result<u64> {
    let v = u128::from(prize_amount)
        .checked_mul(u128::from(bps))
        .ok_or(CupError::MathOverflow)?
        .checked_div(u128::from(BPS_TOTAL))
        .ok_or(CupError::MathOverflow)?;
    Ok(u64::try_from(v).map_err(|_| CupError::MathOverflow)?)
}

/// Token-2022 fee withheld in the vault (it blocks closing the vault until harvested to the mint).
fn vault_withheld_fees(vault: &AccountInfo) -> Result<u64> {
    if *vault.owner != spl_token_2022::ID {
        return Ok(0);
    }
    let data = vault.try_borrow_data()?;
    let state = StateWithExtensions::<Token2022Account>::unpack(&data)?;
    Ok(match state.get_extension::<TransferFeeAmount>() {
        Ok(ext) => u64::from(ext.withheld_amount),
        Err(_) => 0,
    })
}

/// Sends the whole vault balance to the sponsor and closes the vault (rent to the sponsor). The cup account itself
/// is closed by `close = sponsor` on the accounts struct. Returns the amount sent.
fn drain_and_close<'info>(a: &CloseCup<'info>) -> Result<u64> {
    let cup = &a.cup;
    let id = cup.cup_id.to_le_bytes();
    let seeds: &[&[u8]] = &[CUP_SEED, cup.sponsor.as_ref(), id.as_ref(), &[cup.bump]];
    let amount = a.vault.amount;
    if amount > 0 {
        token_interface::transfer_checked(
            CpiContext::new(
                a.token_program.key(),
                TransferChecked {
                    from: a.vault.to_account_info(),
                    mint: a.prize_mint.to_account_info(),
                    to: a.sponsor_token.to_account_info(),
                    authority: cup.to_account_info(),
                },
            )
            .with_signer(&[seeds]),
            amount,
            a.prize_mint.decimals,
        )?;
    }
    if vault_withheld_fees(&a.vault.to_account_info())? > 0 {
        // permissionless: moves the withheld transfer fees from the vault to the mint so the vault can close
        harvest_withheld_tokens_to_mint(
            CpiContext::new(
                a.token_program.key(),
                HarvestWithheldTokensToMint {
                    token_program_id: a.token_program.to_account_info(),
                    mint: a.prize_mint.to_account_info(),
                },
            ),
            vec![a.vault.to_account_info()],
        )?;
    }
    token_interface::close_account(
        CpiContext::new(
            a.token_program.key(),
            CloseAccount {
                account: a.vault.to_account_info(),
                destination: a.sponsor.to_account_info(),
                authority: cup.to_account_info(),
            },
        )
        .with_signer(&[seeds]),
    )?;
    Ok(amount)
}

// ------------------------------------------------------------------------------------------------------ state

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// Receives the SOL fee of every cup.
    pub treasury: Pubkey,
    /// Game server key that settles cups (copied into each cup at creation).
    pub referee: Pubkey,
    pub fee_lamports: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Cup {
    pub cup_id: u64,
    pub sponsor: Pubkey,
    pub referee: Pubkey,
    pub prize_mint: Pubkey,
    /// SPL Token or Token-2022, whichever owns prize_mint.
    pub prize_token_program: Pubkey,
    pub vault: Pubkey,
    /// Informational: holders of this coin may enter (enforced by the game server, not on-chain).
    pub entry_mint: Pubkey,
    /// What the vault received at creation; shares are computed from this.
    pub prize_amount: u64,
    pub start_ts: i64,
    pub end_ts: i64,
    pub payout_bps: [u16; PLACES],
    /// Pubkey::default() = place not awarded.
    pub winners: [Pubkey; PLACES],
    pub claimed: [bool; PLACES],
    pub settled: bool,
    pub bump: u8,
    pub vault_bump: u8,
}

// ------------------------------------------------------------------------------------------------------ accounts

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ CupError::NotUpgradeAuthority)]
    pub program: Program<'info, crate::program::CoinwarCup>,
    #[account(constraint = program_data.upgrade_authority_address == Some(admin.key()) @ CupError::NotUpgradeAuthority)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ CupError::NotAdmin)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
#[instruction(cup_id: u64)]
pub struct CreateCup<'info> {
    #[account(mut)]
    pub sponsor: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = treasury @ CupError::WrongTreasury)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: only receives lamports; must be config.treasury (has_one above).
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    #[account(init, payer = sponsor, space = 8 + Cup::INIT_SPACE,
        seeds = [CUP_SEED, sponsor.key().as_ref(), cup_id.to_le_bytes().as_ref()], bump)]
    pub cup: Box<Account<'info, Cup>>,
    #[account(mint::token_program = token_program)]
    pub prize_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(init, payer = sponsor, seeds = [VAULT_SEED, cup.key().as_ref()], bump,
        token::mint = prize_mint, token::authority = cup, token::token_program = token_program)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = prize_mint, token::authority = sponsor, token::token_program = token_program)]
    pub sponsor_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    pub referee: Signer<'info>,
    #[account(mut, has_one = referee @ CupError::NotReferee,
        seeds = [CUP_SEED, cup.sponsor.as_ref(), cup.cup_id.to_le_bytes().as_ref()], bump = cup.bump)]
    pub cup: Box<Account<'info, Cup>>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    pub winner: Signer<'info>,
    #[account(mut, has_one = vault @ CupError::WrongAccount, has_one = prize_mint @ CupError::WrongAccount,
        constraint = cup.prize_token_program == token_program.key() @ CupError::WrongAccount,
        seeds = [CUP_SEED, cup.sponsor.as_ref(), cup.cup_id.to_le_bytes().as_ref()], bump = cup.bump)]
    pub cup: Box<Account<'info, Cup>>,
    #[account(mut, seeds = [VAULT_SEED, cup.key().as_ref()], bump = cup.vault_bump,
        token::mint = prize_mint, token::authority = cup, token::token_program = token_program)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mint::token_program = token_program)]
    pub prize_mint: Box<InterfaceAccount<'info, Mint>>,
    /// Must belong to the winner (the client creates their ATA in the same transaction if needed).
    #[account(mut, token::mint = prize_mint, token::authority = winner, token::token_program = token_program)]
    pub winner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// Shared by `cancel` and `sweep`: everything left goes to the sponsor, vault and cup are closed.
#[derive(Accounts)]
pub struct CloseCup<'info> {
    #[account(mut)]
    pub sponsor: Signer<'info>,
    #[account(mut, close = sponsor, has_one = sponsor @ CupError::NotSponsor,
        has_one = vault @ CupError::WrongAccount, has_one = prize_mint @ CupError::WrongAccount,
        constraint = cup.prize_token_program == token_program.key() @ CupError::WrongAccount,
        seeds = [CUP_SEED, cup.sponsor.as_ref(), cup.cup_id.to_le_bytes().as_ref()], bump = cup.bump)]
    pub cup: Box<Account<'info, Cup>>,
    #[account(mut, seeds = [VAULT_SEED, cup.key().as_ref()], bump = cup.vault_bump,
        token::mint = prize_mint, token::authority = cup, token::token_program = token_program)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Writable only so Token-2022 transfer fees withheld in the vault can be harvested before it closes.
    #[account(mut, mint::token_program = token_program)]
    pub prize_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = prize_mint, token::authority = sponsor, token::token_program = token_program)]
    pub sponsor_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

// ------------------------------------------------------------------------------------------------------ events

#[event]
pub struct ConfigUpdated {
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub referee: Pubkey,
    pub fee_lamports: u64,
}

#[event]
pub struct CupCreated {
    pub cup: Pubkey,
    pub sponsor: Pubkey,
    pub cup_id: u64,
    pub referee: Pubkey,
    pub prize_mint: Pubkey,
    pub entry_mint: Pubkey,
    pub prize_amount: u64,
    pub start_ts: i64,
    pub end_ts: i64,
    pub payout_bps: [u16; PLACES],
    pub fee_lamports: u64,
}

#[event]
pub struct CupSettled {
    pub cup: Pubkey,
    pub referee: Pubkey,
    pub winners: [Pubkey; PLACES],
}

#[event]
pub struct PrizeClaimed {
    pub cup: Pubkey,
    pub place: u8,
    pub winner: Pubkey,
    pub amount: u64,
}

#[event]
pub struct CupCancelled {
    pub cup: Pubkey,
    pub sponsor: Pubkey,
    pub refund: u64,
}

#[event]
pub struct CupSwept {
    pub cup: Pubkey,
    pub sponsor: Pubkey,
    pub amount: u64,
    pub settled: bool,
}

// ------------------------------------------------------------------------------------------------------ errors

#[error_code]
pub enum CupError {
    #[msg("Prize amount must be greater than zero")]
    ZeroPrize, // 6000
    #[msg("end_ts must be after start_ts")]
    EndBeforeStart, // 6001
    #[msg("A cup may last at most 30 days")]
    CupTooLong, // 6002
    #[msg("start_ts is more than 60 seconds in the past")]
    StartInPast, // 6003
    #[msg("payout_bps must add up to 10000")]
    BadPayoutSplit, // 6004
    #[msg("Signer is not this cup's referee")]
    NotReferee, // 6005
    #[msg("The cup has not ended yet")]
    CupNotOver, // 6006
    #[msg("The cup is already settled")]
    AlreadySettled, // 6007
    #[msg("Settling closed 7 days after the cup ended")]
    SettleWindowClosed, // 6008
    #[msg("A place with 0 bps cannot be awarded")]
    PlaceNotPaid, // 6009
    #[msg("The same wallet cannot hold two places")]
    DuplicateWinner, // 6010
    #[msg("Place must be 0, 1 or 2")]
    BadPlace, // 6011
    #[msg("The cup is not settled")]
    NotSettled, // 6012
    #[msg("Signer is not the winner of this place")]
    NotWinner, // 6013
    #[msg("This place has already been claimed")]
    AlreadyClaimed, // 6014
    #[msg("Signer is not the sponsor")]
    NotSponsor, // 6015
    #[msg("The cup has already started")]
    CupStarted, // 6016
    #[msg("Too early to sweep this cup")]
    SweepTooEarly, // 6017
    #[msg("Signer is not the admin")]
    NotAdmin, // 6018
    #[msg("Signer is not the program's upgrade authority")]
    NotUpgradeAuthority, // 6019
    #[msg("Treasury, referee and admin must be real keys")]
    InvalidConfig, // 6020
    #[msg("Treasury does not match config")]
    WrongTreasury, // 6021
    #[msg("Account does not belong to this cup")]
    WrongAccount, // 6022
    #[msg("Arithmetic overflow")]
    MathOverflow, // 6023
}
