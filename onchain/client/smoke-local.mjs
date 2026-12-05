// End-to-end smoke test of client/cup.mjs against a local solana-test-validator (started by scripts/smoke-local.sh
// with the program preloaded and keys/localnet-wallet.json as mint + upgrade authority). Real wall-clock: the cup
// lasts a few seconds. The 7/30-day windows are covered by the LiteSVM suite (tests-rs), not here.
//
// The wallet plays the game server: it is the upgrade authority (init_config), and it pays the transaction fees and
// ATA rent for the players, who start with 0 SOL and end with 0 SOL.

import { readFileSync } from 'node:fs';
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import { createMint, createAssociatedTokenAccount, mintTo, getAccount } from '@solana/spl-token';
import * as C from './cup.mjs';

const RPC = process.env.RPC_URL ?? 'http://127.0.0.1:28899';
const WALLET = process.env.WALLET ?? new URL('../keys/localnet-wallet.json', import.meta.url);
const conn = new Connection(RPC, 'confirmed');
const server = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(WALLET, 'utf8')))); // never printed
const FEE = 20_000_000n; // 0.02 SOL

let checks = 0;
function check(cond, what) {
  if (!cond) throw new Error(`CHECK FAILED: ${what}`);
  checks++;
  console.log(`  ok  ${what}`);
}
const send = (ixs, signers) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: 'confirmed' });
async function expectError(promise, name) {
  try {
    await promise;
  } catch (e) {
    const got = C.cupError(e);
    check(got?.name === name, `rejected with ${name} (got ${got?.name ?? e.message.split('\n')[0]})`);
    return;
  }
  throw new Error(`CHECK FAILED: expected ${name}, transaction succeeded`);
}
async function chainNow() {
  const info = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, 'confirmed');
  return Number(info.data.readBigInt64LE(32));
}
const tokenBalance = async (addr, program) => (await getAccount(conn, addr, 'confirmed', program)).amount;
const lamports = (k) => conn.getBalance(k, 'confirmed');
async function fund(to, sol) {
  await send([SystemProgram.transfer({ fromPubkey: server.publicKey, toPubkey: to, lamports: Math.round(sol * LAMPORTS_PER_SOL) })], [server]);
}

async function main() {
  console.log(`program ${C.PROGRAM_ID.toBase58()} on ${RPC}`);
  const treasury = Keypair.generate();
  const referee = Keypair.generate();
  const sponsor = Keypair.generate();
  const players = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const attacker = Keypair.generate();
  await fund(treasury.publicKey, 0.01);
  await fund(sponsor.publicKey, 2);

  // config (fresh validator every run, so always new)
  await send([C.initConfigIx({ admin: server.publicKey, treasury: treasury.publicKey, referee: referee.publicKey, feeLamports: FEE })], [server]);
  const cfg = await C.fetchConfig(conn);
  check(cfg.admin.equals(server.publicKey) && cfg.referee.equals(referee.publicKey) && cfg.feeLamports === FEE, 'init_config by upgrade authority');

  // SPL prize mint, sponsor holds 1_000_001
  const mint = await createMint(conn, sponsor, sponsor.publicKey, null, 6, undefined, { commitment: 'confirmed' }, C.TOKEN_PROGRAM_ID);
  const sponsorAta = await createAssociatedTokenAccount(conn, sponsor, mint, sponsor.publicKey, { commitment: 'confirmed' }, C.TOKEN_PROGRAM_ID);
  await mintTo(conn, sponsor, mint, sponsorAta, sponsor, 1_000_001, [], { commitment: 'confirmed' }, C.TOKEN_PROGRAM_ID);

  // create: starts now, ends in 6 s
  const now = await chainNow();
  const treasuryBefore = await lamports(treasury.publicKey);
  const { ix, cup, vault } = C.createCupIx({
    sponsor: sponsor.publicKey,
    treasury: cfg.treasury,
    prizeMint: mint,
    cupId: 1n,
    entryMint: mint,
    startTs: now,
    endTs: now + 6,
    payoutBps: [5000, 3000, 2000],
    prizeAmount: 1_000_001n,
  });
  await send([ix], [sponsor]);
  check(BigInt(await lamports(treasury.publicKey)) - BigInt(treasuryBefore) === FEE, 'fee landed in treasury');
  check((await tokenBalance(vault, C.TOKEN_PROGRAM_ID)) === 1_000_001n, 'prize in vault');
  let st = await C.fetchCup(conn, cup);
  check(st.referee.equals(referee.publicKey) && st.prizeAmount === 1_000_001n && !st.settled && st.payoutBps.join() === '5000,3000,2000', 'decodeCup');

  // settle too early, then by the wrong signer
  // (different winner list from the real settle below, so it is not the same transaction twice)
  await expectError(send([C.settleIx({ referee: referee.publicKey, cup, winners: [players[0].publicKey] })], [server, referee]), 'CupNotOver');
  while ((await chainNow()) < now + 6) await new Promise((r) => setTimeout(r, 500));
  await expectError(send([C.settleIx({ referee: attacker.publicKey, cup, winners: [attacker.publicKey] })], [server, attacker]), 'NotReferee');
  await send([C.settleIx({ referee: referee.publicKey, cup, winners: players.map((p) => p.publicKey) })], [server, referee]);
  st = await C.fetchCup(conn, cup);
  check(st.settled && st.winners.every((w, i) => w.equals(players[i].publicKey)), 'settled with 3 winners');

  // claims: server pays fee + ATA rent, the player only signs
  await expectError(send(C.claimIxs({ payer: server.publicKey, winner: attacker.publicKey, cup, prizeMint: mint, place: 0 }), [server, attacker]), 'NotWinner');
  const expected = [500_000n, 300_000n, 200_000n];
  for (let i = 0; i < 3; i++) {
    await send(C.claimIxs({ payer: server.publicKey, winner: players[i].publicKey, cup, prizeMint: mint, place: i }), [server, players[i]]);
    check((await tokenBalance(C.ata(players[i].publicKey, mint), C.TOKEN_PROGRAM_ID)) === expected[i], `place ${i + 1} received ${expected[i]}`);
    check((await lamports(players[i].publicKey)) === 0, `player ${i + 1} spent no SOL`);
  }
  await expectError(send([C.claimIx({ winner: players[0].publicKey, cup, prizeMint: mint, place: 0 })], [server, players[0]]), 'AlreadyClaimed');

  // sweep: rounding dust back, cup and vault closed
  await send([C.sweepIx({ sponsor: sponsor.publicKey, cup, prizeMint: mint })], [sponsor]);
  check((await tokenBalance(sponsorAta, C.TOKEN_PROGRAM_ID)) === 1n, 'sweep returned dust');
  check((await conn.getAccountInfo(cup, 'confirmed')) === null && (await conn.getAccountInfo(vault, 'confirmed')) === null, 'cup and vault closed');

  // Token-2022 cup, cancelled before start
  const mint22 = await createMint(conn, sponsor, sponsor.publicKey, null, 9, undefined, { commitment: 'confirmed' }, C.TOKEN_2022_PROGRAM_ID);
  const sponsorAta22 = await createAssociatedTokenAccount(conn, sponsor, mint22, sponsor.publicKey, { commitment: 'confirmed' }, C.TOKEN_2022_PROGRAM_ID);
  await mintTo(conn, sponsor, mint22, sponsorAta22, sponsor, 5_000_000_000n, [], { commitment: 'confirmed' }, C.TOKEN_2022_PROGRAM_ID);
  const t = await chainNow();
  const c2 = C.createCupIx({
    sponsor: sponsor.publicKey,
    treasury: cfg.treasury,
    prizeMint: mint22,
    tokenProgram: C.TOKEN_2022_PROGRAM_ID,
    cupId: 2n,
    entryMint: mint22,
    startTs: t + 3600,
    endTs: t + 3600 + 86_400,
    payoutBps: [10_000, 0, 0],
    prizeAmount: 5_000_000_000n,
  });
  await send([c2.ix], [sponsor]);
  check((await tokenBalance(c2.vault, C.TOKEN_2022_PROGRAM_ID)) === 5_000_000_000n, 'Token-2022 prize in vault');
  await expectError(send([C.sweepIx({ sponsor: sponsor.publicKey, cup: c2.cup, prizeMint: mint22, tokenProgram: C.TOKEN_2022_PROGRAM_ID })], [sponsor]), 'SweepTooEarly');
  await send([C.cancelIx({ sponsor: sponsor.publicKey, cup: c2.cup, prizeMint: mint22, tokenProgram: C.TOKEN_2022_PROGRAM_ID })], [sponsor]);
  check((await tokenBalance(sponsorAta22, C.TOKEN_2022_PROGRAM_ID)) === 5_000_000_000n, 'cancel refunded the full Token-2022 prize');
  check((await conn.getAccountInfo(c2.cup, 'confirmed')) === null, 'cancelled cup closed');

  console.log(`smoke OK: ${checks} checks passed`);
}

main().catch((e) => {
  console.error(e.message);
  if (e.logs) console.error(e.logs.join('\n'));
  process.exit(1);
});
