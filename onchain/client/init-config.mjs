// One-time config setup after a deploy (or an update by the admin).
//   RPC_URL=https://api.devnet.solana.com WALLET=keys/devnet-deployer.json \
//   TREASURY=<pubkey> REFEREE=<game server pubkey> FEE_LAMPORTS=100000000 node client/init-config.mjs
// WALLET must be the program's upgrade authority for the first run; it becomes the admin. If the config already
// exists, the values are updated instead (WALLET must then be the admin). The keypair is read, never printed.

import { readFileSync } from 'node:fs';
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import { initConfigIx, updateConfigIx, fetchConfig, configPda, PROGRAM_ID } from './cup.mjs';

const need = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`set ${k}`);
  return v;
};

const conn = new Connection(need('RPC_URL'), 'confirmed');
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(need('WALLET'), 'utf8'))));
const treasury = new PublicKey(need('TREASURY'));
const referee = new PublicKey(need('REFEREE'));
const feeLamports = BigInt(need('FEE_LAMPORTS'));

const existing = await fetchConfig(conn);
const ix = existing
  ? updateConfigIx({ admin: admin.publicKey, treasury, referee, feeLamports })
  : initConfigIx({ admin: admin.publicKey, treasury, referee, feeLamports });
const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [admin], { commitment: 'confirmed' });
const cfg = await fetchConfig(conn);
console.log(`${existing ? 'updated' : 'initialised'} config ${configPda().toBase58()} of ${PROGRAM_ID.toBase58()} (tx ${sig})`);
console.log(`admin ${cfg.admin.toBase58()} treasury ${cfg.treasury.toBase58()} referee ${cfg.referee.toBase58()} fee ${cfg.feeLamports} lamports`);
