// One-time cup setup on a cluster (devnet for the hackathon, or a local validator for tests):
// init_config (fee + referee + treasury), test mints standing in for real coins, and demo cups.
// Usage: RPC_URL=... node scripts/setup-cups.mjs [--cups] [--short-cup-secs N] [--out ../data/test-coins.json]
import fs from 'node:fs';
import path from 'node:path';
import { Connection, Keypair, PublicKey, Transaction, SystemProgram, sendAndConfirmTransaction } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, MINT_SIZE, getMinimumBalanceForRentExemptMint, createInitializeMint2Instruction, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction } from '@solana/spl-token';
import * as cup from '../client/cup.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const KEYS = path.join(HERE, '..', 'keys');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const OUT = path.resolve(arg('--out', path.join(HERE, '..', '..', 'data', 'test-coins.json')));
const FEE_SOL = Number(arg('--fee-sol', '0.05'));
const key = n => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(KEYS, n + '.json'), 'utf8'))));
const conn = new Connection(process.env.RPC_URL || 'https://api.devnet.solana.com', 'confirmed');
const admin = key(process.env.ADMIN_KEY || 'devnet-deployer'), referee = key('referee'), treasury = key('treasury'), faucet = key('faucet');
const send = (tx, signers) => sendAndConfirmTransaction(conn, tx, signers, { commitment: 'confirmed' });

// test coins: CoinGecko id -> decimals (prices always come from the real coin on CoinGecko)
const COINS = [
  { coin: 'cg:bonk', symbol: 'BONK', decimals: 5 },
  { coin: 'cg:dogwifcoin', symbol: 'WIF', decimals: 6 },
  { coin: 'cg:popcat', symbol: 'POPCAT', decimals: 9 },
];
const PRICES = { 'cg:bonk': 0.000002, 'cg:dogwifcoin': 0.14, 'cg:popcat': 0.028 }; // only to size demo prizes

async function main() {
  console.log('admin', admin.publicKey.toBase58(), 'faucet', faucet.publicKey.toBase58());
  // 1. config
  let cfg = await cup.fetchConfig(conn);
  if (!cfg) {
    await send(new Transaction().add(cup.initConfigIx({ admin: admin.publicKey, treasury: treasury.publicKey, referee: referee.publicKey, feeLamports: Math.round(FEE_SOL * 1e9) })), [admin]);
    cfg = await cup.fetchConfig(conn);
    console.log('config created: fee', FEE_SOL, 'SOL');
  } else console.log('config exists: fee', Number(cfg.feeLamports) / 1e9, 'SOL');
  // 2. test mints (reuse the ones already written to OUT)
  let coins = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : [];
  for (const c of COINS) {
    const have = coins.find(x => x.coin === c.coin);
    if (have && await conn.getAccountInfo(new PublicKey(have.mint))) continue;
    const mint = Keypair.generate();
    const rent = await getMinimumBalanceForRentExemptMint(conn);
    await send(new Transaction()
      .add(SystemProgram.createAccount({ fromPubkey: faucet.publicKey, newAccountPubkey: mint.publicKey, space: MINT_SIZE, lamports: rent, programId: TOKEN_PROGRAM_ID }))
      .add(createInitializeMint2Instruction(mint.publicKey, c.decimals, faucet.publicKey, null)), [faucet, mint]);
    coins = coins.filter(x => x.coin !== c.coin).concat([{ ...c, mint: mint.publicKey.toBase58() }]);
    console.log('test mint', c.symbol, mint.publicKey.toBase58());
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(coins, null, 1));
  // 3. demo cups, sponsored by the faucet key acting as a demo sponsor
  if (process.argv.includes('--cups')) {
    const now = Math.floor(Date.now() / 1000);
    const shortSecs = Number(arg('--short-cup-secs', '0'));
    const plan = shortSecs ? [{ coin: 'cg:popcat', usd: 30, secs: shortSecs }]
      : [{ coin: 'cg:bonk', usd: 100, secs: 7 * 86400 }, { coin: 'cg:dogwifcoin', usd: 50, secs: 3 * 86400 }, { coin: 'cg:popcat', usd: 30, secs: 86400 }];
    for (const [i, p] of plan.entries()) {
      const c = coins.find(x => x.coin === p.coin);
      const mint = new PublicKey(c.mint);
      const units = BigInt(Math.round(p.usd / PRICES[p.coin] * 10 ** c.decimals));
      const ata = getAssociatedTokenAddressSync(mint, faucet.publicKey);
      await send(new Transaction().add(createAssociatedTokenAccountIdempotentInstruction(faucet.publicKey, ata, faucet.publicKey, mint)).add(createMintToInstruction(mint, ata, faucet.publicKey, units)), [faucet]);
      const cupId = BigInt(Date.now()) * 10n + BigInt(i);
      const { ix, cup: cupAddr } = cup.createCupIx({ sponsor: faucet.publicKey, treasury: cfg.treasury, prizeMint: mint, cupId, entryMint: mint, startTs: now, endTs: now + p.secs, payoutBps: [5000, 3000, 2000], prizeAmount: units });
      await send(new Transaction().add(ix), [faucet]);
      console.log('cup', c.symbol, cupAddr.toBase58(), 'prize $' + p.usd, 'ends in', p.secs, 's');
    }
  }
}
main().catch(e => { console.error('FAILED', e.message, (e.logs || []).slice(-4).join(' | ')); process.exit(1); });
