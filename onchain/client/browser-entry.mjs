// Browser bundle: what the game page needs to build and sign cup transactions with Phantom.
import { Buffer } from 'buffer';
globalThis.Buffer = globalThis.Buffer || Buffer;
export { Buffer };
export { Connection, PublicKey, Transaction, SystemProgram, LAMPORTS_PER_SOL, Keypair } from '@solana/web3.js';
export { getAssociatedTokenAddressSync } from '@solana/spl-token';
export { PROGRAM_ID, configPda, cupPda, vaultPda, createCupIx, claimIxs, fetchConfig, fetchCup, shareOf, cupError } from './cup.mjs';
