# coinwar_cup: on-chain cups for Coinhorde

A coin's team (the **sponsor**) runs a cup: it locks a prize in its own token, only holders of that coin may enter
(checked off-chain by the game server), and when the cup ends the game server (the **referee**) records the top 3,
who then claim their share from the program. The platform charges the sponsor a flat SOL fee when the cup is
created. Entering a cup costs players nothing (the wallet is only read); a winner pays the usual network fee
(and token-account rent if needed) when claiming. On devnet the in-game faucet covers that with test SOL.

**Program id:** `2T7BudvNDBhV2CiZCkaPCRB6ZDB15wytXWvheTuWJjZQ`, deployed on Solana devnet and used by
https://coinhorde.xyz (the keypair is not in the repo).

Anchor 1.2, SPL Token and Token-2022 through `token_interface`.

## Accounts

| Account | Seeds | Contents |
|---|---|---|
| `Config` | `["config"]` | admin, treasury, referee, fee_lamports, bump |
| `Cup` | `["cup", sponsor, cup_id u64 LE]` | cup_id, sponsor, referee (copied from config at creation), prize_mint, prize_token_program, vault, entry_mint (informational), prize_amount, start_ts, end_ts, payout_bps [u16;3], winners [Pubkey;3] (default = not awarded), claimed [bool;3], settled, bump, vault_bump |
| vault | `["vault", cup]` | token account for prize_mint, authority = the cup PDA |

## Instructions

| Instruction | Who | What it does |
|---|---|---|
| `init_config(treasury, referee, fee_lamports)` | program upgrade authority | Creates Config; the caller becomes admin. Gated on the upgrade authority (ProgramData) so nobody can front-run the deployer. |
| `update_config(new_admin: Option, treasury, referee, fee_lamports)` | admin | Replaces the values (and optionally hands over admin). Existing cups keep the referee they were created with. |
| `create_cup(cup_id, entry_mint, start_ts, end_ts, payout_bps, prize_amount)` | sponsor | Pays `fee_lamports` to `config.treasury` (system transfer) and moves `prize_amount` from the sponsor's token account into the vault (`transfer_checked`). Checks: amount > 0, end > start, end - start <= 30 days, start >= now - 60 s, bps sum exactly 10000 (a 0 marks an unused place). The recorded `prize_amount` is what the vault actually received (Token-2022 transfer fees are taken on the way in). |
| `settle(winners: [Pubkey;3])` | `cup.referee` | Only when now >= end_ts and before end_ts + 7 days, only once. Default pubkey = place not awarded; a 0-bps place cannot be awarded; one wallet cannot hold two places. |
| `claim(place: u8)` | `winners[place]` | Cup settled, place awarded to the signer, not yet claimed. Pays `prize_amount * payout_bps[place] / 10000` (rounded down) to a token account of prize_mint **owned by the winner** (the client creates the ATA in the same transaction). |
| `cancel()` | sponsor | Only before start_ts. Whole vault back to the sponsor (fee not refunded), vault and cup closed (rent back to the sponsor). |
| `sweep()` | sponsor | Settled: once every awarded place is claimed, or from end_ts + 30 days. Not settled: from end_ts + 7 days (referee never settled) = full refund. Returns everything left in the vault (unawarded places, rounding dust, unclaimed prizes) and closes vault and cup. |

Events: `ConfigUpdated`, `CupCreated`, `CupSettled`, `PrizeClaimed`, `CupCancelled`, `CupSwept`.
Errors: `CupError` 6000-6023 (names and messages in the IDL; `cupError(err)` in the client decodes them).

```
create ── start_ts ─────── end_ts ────────── end_ts + 7d ──────────── end_ts + 30d
cancel ok (before start)   settle ok (referee)│                        │
                           claim ok after settle, until the cup is swept
                                              │ never settled: sweep = full refund
                                              │ settled: sweep once all awarded claimed ┆ or from here regardless
```

Every account is constrained explicitly: PDAs by seeds + stored bump, `has_one` for sponsor / referee / admin /
treasury / vault / prize_mint, `token::mint` + `token::authority` + `token::token_program` on every token account,
`mint::token_program` on the mint, and the cup's stored token program must equal the one passed. Math is checked
(u128 for shares). Anchor also refuses the same writable account twice.

### Token-2022 notes

- Transfer-fee mints work: the cup records what the vault received, winners receive their share minus the mint's
  fee, and `cancel`/`sweep` harvest the fees withheld in the vault to the mint before closing it (otherwise
  Token-2022 refuses to close the vault and the remainder would be stuck).
- Mints with a transfer hook are not supported (the program does not forward hook accounts, so `create_cup` fails
  and nothing is locked).
- The program cannot protect the vault from the prize mint's own authorities: a freeze authority, pausable
  extension or permanent delegate on the sponsor's token can block or take the prize. Players lose nothing (they
  pay nothing), but the game may want to refuse such mints off-chain.

## Layout

```
programs/coinwar-cup/src/lib.rs   the program
tests-rs/tests/cup.rs             LiteSVM tests (separate cargo root; loads target/deploy/coinwar_cup.so)
client/cup.mjs                    ESM client: builders, PDAs, decoders (reads client/coinwar_cup.json = the IDL)
client/smoke-local.mjs            client end to end on a local validator
client/init-config.mjs            init/update Config after a deploy
scripts/test.sh                   anchor build + copy IDL to client/ + LiteSVM tests
scripts/smoke-local.sh            throwaway solana-test-validator + smoke-local.mjs
scripts/mutate.py                 mutation check (results in scripts/mutation-results.json)
keys/                             program keypair + localnet wallet (600, never print them)
```

## Tests

```bash
cd onchain
bash scripts/test.sh             # anchor build, then 21 LiteSVM tests (~6 s, no validator, no network)
bash scripts/smoke-local.sh      # client/cup.mjs against a local validator on ports 28899/29900/28001-28030
python3 -I scripts/mutate.py     # remove 20 checks one at a time, rebuild, confirm a test fails for each (~8 min)
```

LiteSVM drives the clock directly, so every time rule is tested exactly at its edge (end - 1 s, end + 7 d - 1 s,
end + 30 d - 1 s, ...). The suite covers: happy path with 3 winners and exact amounts, fee to treasury, SPL Token,
Token-2022 and a Token-2022 transfer-fee mint, wrong referee, settle before end, double settle, bad winner lists,
non-winner claim, double claim, claim into someone else's / wrong-mint token account, another cup's vault, forged
cup account, bps not summing to 10000, create validation (amount, schedule edges, overflow, wrong treasury,
someone else's tokens), cancel before/after start, sweep before allowed (both branches, non-sponsor, wrong
destination), referee-absent refund after 7 days, config access control and referee rotation.

### Mutation check

Each row removes one check from `lib.rs`, rebuilds into `target/mutant/` and runs the suite; the source is restored
after every mutant. Run 2026-12-04: **20/20 killed** (the unmutated baseline passes 21/21 through the same build path).

| # | Check removed | Verdict | Tests that failed |
|---|---|---|---|
| M01 | settle: signer must be cup.referee (has_one) | KILLED | `config_only_upgrade_authority_inits_and_only_admin_updates`, `wrong_referee_cannot_settle` |
| M02 | settle: only after end_ts | KILLED | `settle_before_end_fails` |
| M03 | settle: only once | KILLED | `double_settle_fails` |
| M04 | settle: closes 7 days after end | KILLED | `referee_absent_refund_after_7_days` |
| M05 | claim: claimed flag checked | KILLED | `double_claim_fails` |
| M06 | claim: claimed flag set | KILLED | `double_claim_fails`, `happy_path_three_winners_exact_amounts_fee_to_treasury`, `token_2022_prize_mint` |
| M07 | claim: winners[place] == signer | KILLED | `non_winner_cannot_claim` |
| M08 | claim: destination owned by winner | KILLED | `claim_into_someone_elses_token_account_fails` |
| M09 | create: payout_bps sum == 10000 | KILLED | `bps_not_summing_to_10000_fails` |
| M10 | create: start >= now - 60s | KILLED | `create_cup_validates_amount_schedule_and_accounts` |
| M11 | create: fee paid to treasury | KILLED | `cancel_before_start_refunds_prize_not_fee`, `config_only_upgrade_authority_inits_and_only_admin_updates`, `happy_path_three_winners_exact_amounts_fee_to_treasury` |
| M12 | create: treasury == config.treasury (has_one) | KILLED | `create_cup_validates_amount_schedule_and_accounts` |
| M13 | create: prize = amount the vault received | KILLED | `token_2022_transfer_fee_mint_records_received_and_still_closes` |
| M14 | cancel: only before start_ts | KILLED | `cancel_after_start_fails` |
| M15 | cancel/sweep: signer == cup.sponsor (has_one) | KILLED | `cancel_before_start_refunds_prize_not_fee`, `sweep_before_allowed_fails` |
| M16 | sweep (settled): all claimed or end + 30 days | KILLED | `sweep_before_allowed_fails` |
| M17 | sweep (unsettled): end + 7 days | KILLED | `sweep_before_allowed_fails` |
| M18 | sweep/cancel: harvest Token-2022 withheld fees before close | KILLED | `token_2022_transfer_fee_mint_records_received_and_still_closes` |
| M19 | init_config: only the upgrade authority | KILLED | `config_only_upgrade_authority_inits_and_only_admin_updates` |
| M20 | update_config: admin only (has_one) | KILLED | `config_only_upgrade_authority_inits_and_only_admin_updates` |

## Client

```js
import { Connection, Transaction } from '@solana/web3.js';
import * as C from './client/cup.mjs';

const cfg = await C.fetchConfig(conn);                       // treasury, referee, fee
const { ix, cup } = C.createCupIx({ sponsor, treasury: cfg.treasury, prizeMint, tokenProgram: C.TOKEN_PROGRAM_ID,
  cupId: 1n, entryMint, startTs, endTs, payoutBps: [5000, 3000, 2000], prizeAmount: 1_000_000n });
C.settleIx({ referee, cup, winners: [p1, p2, null] });       // null = place not awarded
C.claimIxs({ payer: server, winner, cup, prizeMint, tokenProgram, place: 0 }); // [create ATA, claim]
C.cancelIx({ sponsor, cup, prizeMint, tokenProgram });
C.sweepIx({ sponsor, cup, prizeMint, tokenProgram });
const state = await C.fetchCup(conn, cup);                   // decoded Cup (u64/i64 as bigint)
```

Node 18 note: `package.json` overrides `uuid` under `rpc-websockets` to v11, because the uuid 14 that web3.js 1.99
pulls in is ESM-only and cannot be `require`d on Node 18.

## Deploy to devnet later (not run)

The deployer becomes the upgrade authority, and only the upgrade authority can run `init_config` (it becomes admin).

```bash
cd onchain
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH"
solana-keygen new --no-bip39-passphrase -o keys/devnet-deployer.json && chmod 600 keys/devnet-deployer.json
solana airdrop 2 "$(solana-keygen pubkey keys/devnet-deployer.json)" -u devnet   # repeat / use faucet.solana.com: ~4 SOL needed (1.77 rent + a same-size write buffer that is refunded)
anchor build
solana program deploy target/deploy/coinwar_cup.so -u devnet \
  --program-id keys/coinwar_cup-keypair.json --keypair keys/devnet-deployer.json
solana program show 2T7BudvNDBhV2CiZCkaPCRB6ZDB15wytXWvheTuWJjZQ -u devnet          # Authority = deployer
# optional: publish the IDL on-chain
anchor idl init --filepath target/idl/coinwar_cup.json --provider.cluster devnet \
  --provider.wallet keys/devnet-deployer.json 2T7BudvNDBhV2CiZCkaPCRB6ZDB15wytXWvheTuWJjZQ
# config: treasury = platform wallet, referee = game server's signing key, fee in lamports (0.05 SOL, as on devnet now)
RPC_URL=https://api.devnet.solana.com WALLET=keys/devnet-deployer.json \
  TREASURY=<treasury pubkey> REFEREE=<game server pubkey> FEE_LAMPORTS=50000000 node client/init-config.mjs
```

The treasury must be an existing account (or the fee must be at least the rent-exempt minimum, 0.00089 SOL),
otherwise the fee transfer to it fails.
