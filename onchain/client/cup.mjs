// Coin War cup program: instruction builders, PDA helpers and account decoders.
//
// ESM, Node 18+. Depends only on @solana/web3.js and @solana/spl-token: no Anchor at runtime. Discriminators,
// account order/flags and argument types all come from the IDL next to this file (coinwar_cup.json, copied from
// target/idl by `anchor build` + scripts/test.sh), so a rebuilt program only needs a fresh copy of that file.
//
// Amounts and timestamps may be given as number, bigint or decimal string; decoded u64/i64 come back as bigint.

import IDL_DATA from './coinwar_cup_idl.mjs';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
} from '@solana/spl-token';

export const IDL = IDL_DATA;
export const PROGRAM_ID = new PublicKey(IDL.address);
export const BPF_UPGRADEABLE_LOADER_ID = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
export { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID };

export const PLACES = 3;
export const BPS_TOTAL = 10_000;
export const START_GRACE_SECS = 60;
export const MAX_CUP_SECS = 30 * 86_400;
export const SETTLE_WINDOW_SECS = 7 * 86_400; // referee must settle before end + 7d, else sponsor may refund
export const CLAIM_WINDOW_SECS = 30 * 86_400; // after end + 30d the sponsor may sweep unclaimed prizes

const ZERO = PublicKey.default;
const IX = Object.fromEntries(IDL.instructions.map((i) => [i.name, i]));
const TYPES = Object.fromEntries(IDL.types.map((t) => [t.name, t.type]));
const ACCOUNT_DISC = Object.fromEntries(IDL.accounts.map((a) => [a.name, Buffer.from(a.discriminator)]));
export const ERRORS = Object.fromEntries(IDL.errors.map((e) => [e.code, e]));

// ------------------------------------------------------------------------------------------------ PDAs

const pk = (k) => (k instanceof PublicKey ? k : new PublicKey(k));
const u64le = (v) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(v));
  return b;
};

export function configPda(programId = PROGRAM_ID) {
  return PublicKey.findProgramAddressSync([Buffer.from('config')], pk(programId))[0];
}
export function cupPda(sponsor, cupId, programId = PROGRAM_ID) {
  return PublicKey.findProgramAddressSync([Buffer.from('cup'), pk(sponsor).toBuffer(), u64le(cupId)], pk(programId))[0];
}
export function vaultPda(cup, programId = PROGRAM_ID) {
  return PublicKey.findProgramAddressSync([Buffer.from('vault'), pk(cup).toBuffer()], pk(programId))[0];
}
/** The program's ProgramData account (holds the upgrade authority; needed by initConfig). */
export function programDataPda(programId = PROGRAM_ID) {
  return PublicKey.findProgramAddressSync([pk(programId).toBuffer()], BPF_UPGRADEABLE_LOADER_ID)[0];
}
export function ata(owner, mint, tokenProgram = TOKEN_PROGRAM_ID) {
  return getAssociatedTokenAddressSync(pk(mint), pk(owner), true, pk(tokenProgram));
}

// ------------------------------------------------------------------------------------------------ borsh (IDL types)

function encode(type, v, out) {
  if (typeof type === 'string') {
    switch (type) {
      case 'u8': {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0 || n > 0xff) throw new RangeError(`u8 out of range: ${v}`);
        return out.push(Buffer.from([n]));
      }
      case 'u16': {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new RangeError(`u16 out of range: ${v}`);
        const b = Buffer.alloc(2);
        b.writeUInt16LE(n);
        return out.push(b);
      }
      case 'u64': {
        const b = Buffer.alloc(8);
        b.writeBigUInt64LE(BigInt(v)); // throws on negative / > 2^64-1
        return out.push(b);
      }
      case 'i64': {
        const b = Buffer.alloc(8);
        b.writeBigInt64LE(BigInt(v));
        return out.push(b);
      }
      case 'bool':
        return out.push(Buffer.from([v ? 1 : 0]));
      case 'pubkey':
        return out.push((v == null ? ZERO : pk(v)).toBuffer());
      default:
        throw new Error(`unsupported IDL type ${type}`);
    }
  }
  if (type.array) {
    const [inner, len] = type.array;
    if (!Array.isArray(v) || v.length !== len) throw new RangeError(`expected array of ${len}`);
    return v.forEach((x) => encode(inner, x, out));
  }
  if (type.option !== undefined) {
    if (v == null) return out.push(Buffer.from([0]));
    out.push(Buffer.from([1]));
    return encode(type.option, v, out);
  }
  throw new Error(`unsupported IDL type ${JSON.stringify(type)}`);
}

function decode(type, buf, off) {
  if (typeof type === 'string') {
    switch (type) {
      case 'u8':
        return [buf.readUInt8(off), off + 1];
      case 'u16':
        return [buf.readUInt16LE(off), off + 2];
      case 'u64':
        return [buf.readBigUInt64LE(off), off + 8];
      case 'i64':
        return [buf.readBigInt64LE(off), off + 8];
      case 'bool':
        return [buf[off] !== 0, off + 1];
      case 'pubkey':
        return [new PublicKey(buf.subarray(off, off + 32)), off + 32];
      default:
        throw new Error(`unsupported IDL type ${type}`);
    }
  }
  if (type.array) {
    const [inner, len] = type.array;
    const vals = [];
    for (let i = 0; i < len; i++) {
      let x;
      [x, off] = decode(inner, buf, off);
      vals.push(x);
    }
    return [vals, off];
  }
  if (type.option !== undefined) {
    if (buf[off] === 0) return [null, off + 1];
    return decode(type.option, buf, off + 1);
  }
  throw new Error(`unsupported IDL type ${JSON.stringify(type)}`);
}

const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

/**
 * Builds one program instruction from the IDL: discriminator + borsh args, accounts in IDL order with IDL flags.
 * `accounts` and `args` are keyed by IDL name in camelCase (snake_case also accepted).
 */
export function buildIx(name, accounts, args = {}, programId = PROGRAM_ID) {
  const def = IX[name];
  if (!def) throw new Error(`unknown instruction ${name}`);
  const parts = [Buffer.from(def.discriminator)];
  for (const a of def.args) {
    const v = args[camel(a.name)] ?? args[a.name];
    if (v === undefined && !(a.type && a.type.option !== undefined)) throw new Error(`${name}: missing arg ${a.name}`);
    encode(a.type, v, parts);
  }
  const keys = def.accounts.map((a) => {
    const given = accounts[camel(a.name)] ?? accounts[a.name];
    const fixed = a.address && (a.name === 'program' ? pk(programId).toBase58() : a.address);
    const key = given ?? fixed;
    if (!key) throw new Error(`${name}: missing account ${a.name}`);
    return { pubkey: pk(key), isSigner: !!a.signer, isWritable: !!a.writable };
  });
  return new TransactionInstruction({ programId: pk(programId), keys, data: Buffer.concat(parts) });
}

// ------------------------------------------------------------------------------------------------ builders

/** One-time setup; `admin` must be the program's upgrade authority and becomes config.admin. */
export function initConfigIx({ admin, treasury, referee, feeLamports, programId = PROGRAM_ID }) {
  return buildIx(
    'init_config',
    { admin, config: configPda(programId), program: programId, programData: programDataPda(programId) },
    { treasury, referee, feeLamports },
    programId,
  );
}

/** Admin only. `newAdmin` null/undefined keeps the current admin. */
export function updateConfigIx({ admin, newAdmin = null, treasury, referee, feeLamports, programId = PROGRAM_ID }) {
  return buildIx('update_config', { admin, config: configPda(programId) }, { newAdmin, treasury, referee, feeLamports }, programId);
}

/**
 * Sponsor locks `prizeAmount` (base units) of `prizeMint` and pays config.fee_lamports to `treasury`
 * (pass config.treasury, e.g. from fetchConfig). `payoutBps` = [1st, 2nd, 3rd], sum 10000, 0 = place unused.
 * `sponsorToken` defaults to the sponsor's ATA. Returns the instruction plus the cup and vault addresses.
 */
export function createCupIx({
  sponsor,
  treasury,
  prizeMint,
  tokenProgram = TOKEN_PROGRAM_ID,
  sponsorToken,
  cupId,
  entryMint,
  startTs,
  endTs,
  payoutBps,
  prizeAmount,
  programId = PROGRAM_ID,
}) {
  const cup = cupPda(sponsor, cupId, programId);
  const vault = vaultPda(cup, programId);
  const ix = buildIx(
    'create_cup',
    {
      sponsor,
      config: configPda(programId),
      treasury,
      cup,
      prizeMint,
      vault,
      sponsorToken: sponsorToken ?? ata(sponsor, prizeMint, tokenProgram),
      tokenProgram,
      systemProgram: SystemProgram.programId,
    },
    { cupId, entryMint, startTs, endTs, payoutBps, prizeAmount },
    programId,
  );
  return { ix, cup, vault };
}

/** Referee records the top 3 (`null`/missing = place not awarded). */
export function settleIx({ referee, cup, winners, programId = PROGRAM_ID }) {
  const w = [0, 1, 2].map((i) => (winners[i] == null ? ZERO : pk(winners[i])));
  return buildIx('settle', { referee, cup }, { winners: w }, programId);
}

/** Winner of `place` (0 = 1st) claims into `winnerToken` (default: the winner's ATA, which must exist). */
export function claimIx({ winner, cup, prizeMint, tokenProgram = TOKEN_PROGRAM_ID, place, winnerToken, programId = PROGRAM_ID }) {
  return buildIx(
    'claim',
    {
      winner,
      cup,
      vault: vaultPda(cup, programId),
      prizeMint,
      winnerToken: winnerToken ?? ata(winner, prizeMint, tokenProgram),
      tokenProgram,
    },
    { place },
    programId,
  );
}

/**
 * [create winner ATA if missing, claim]. `payer` (default: the winner) funds the ATA rent; make it the transaction
 * fee payer too and the winner spends nothing: they only sign.
 */
export function claimIxs({ payer, winner, cup, prizeMint, tokenProgram = TOKEN_PROGRAM_ID, place, programId = PROGRAM_ID }) {
  const winnerToken = ata(winner, prizeMint, tokenProgram);
  return [
    createAssociatedTokenAccountIdempotentInstruction(pk(payer ?? winner), winnerToken, pk(winner), pk(prizeMint), pk(tokenProgram)),
    claimIx({ winner, cup, prizeMint, tokenProgram, place, winnerToken, programId }),
  ];
}

function closeIx(name, { sponsor, cup, prizeMint, tokenProgram = TOKEN_PROGRAM_ID, sponsorToken, programId = PROGRAM_ID }) {
  return buildIx(
    name,
    {
      sponsor,
      cup,
      vault: vaultPda(cup, programId),
      prizeMint,
      sponsorToken: sponsorToken ?? ata(sponsor, prizeMint, tokenProgram),
      tokenProgram,
    },
    {},
    programId,
  );
}

/** Sponsor, before start_ts: whole prize back (fee kept), cup and vault closed. */
export const cancelIx = (o) => closeIx('cancel', o);
/** Sponsor: remainder back and cup closed (settled: all claimed or end + 30d; unsettled: end + 7d). */
export const sweepIx = (o) => closeIx('sweep', o);

// ------------------------------------------------------------------------------------------------ accounts

function decodeAccount(name, data) {
  const buf = Buffer.from(data);
  const disc = ACCOUNT_DISC[name];
  if (buf.length < 8 || !buf.subarray(0, 8).equals(disc)) throw new Error(`not a ${name} account`);
  let off = 8;
  const out = {};
  for (const f of TYPES[name].fields) {
    let v;
    [v, off] = decode(f.type, buf, off);
    out[camel(f.name)] = v;
  }
  return out;
}

/** Cup account data -> { cupId, sponsor, referee, prizeMint, prizeTokenProgram, vault, entryMint, prizeAmount,
 *  startTs, endTs, payoutBps, winners (PublicKey.default = not awarded), claimed, settled, bump, vaultBump } */
export const decodeCup = (data) => decodeAccount('Cup', data);
/** Config account data -> { admin, treasury, referee, feeLamports, bump } */
export const decodeConfig = (data) => decodeAccount('Config', data);

export async function fetchCup(connection, cup, programId = PROGRAM_ID) {
  const info = await connection.getAccountInfo(pk(cup));
  if (!info) return null;
  if (!info.owner.equals(pk(programId))) throw new Error('cup account not owned by the program');
  return decodeCup(info.data);
}

export async function fetchConfig(connection, programId = PROGRAM_ID) {
  const info = await connection.getAccountInfo(configPda(programId));
  if (!info) return null;
  if (!info.owner.equals(pk(programId))) throw new Error('config account not owned by the program');
  return decodeConfig(info.data);
}

/** Share of `place` in base units, exactly as the program computes it (floor). */
export function shareOf(prizeAmount, bps) {
  return (BigInt(prizeAmount) * BigInt(bps)) / BigInt(BPS_TOTAL);
}

/** Custom error {code, name, msg} from a failed send/simulate (web3.js error or logs), else null. */
export function cupError(err) {
  const text = [err?.message, ...(err?.logs ?? err?.transactionLogs ?? [])].join('\n');
  const m = text.match(/custom program error: 0x([0-9a-f]+)/i) || text.match(/Error Number: (\d+)/);
  if (!m) return null;
  const code = m[0].startsWith('custom') ? parseInt(m[1], 16) : Number(m[1]);
  return ERRORS[code] ?? { code, name: `Anchor${code}`, msg: '' };
}
