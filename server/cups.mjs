// Sponsored cups: read cups from the Solana program, check entry (hold >= $1 of the sponsor coin and field it),
// keep the cup leaderboard, settle the top 3 on chain as the referee, and run the test-token faucet.
// Hackathon build runs on devnet with test mints that stand in for real coins (priced from CoinGecko).
import fs from 'node:fs';
import path from 'node:path';
import * as px from './prices.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = process.env.CW_DATA || path.join(ROOT, 'data');
const CUPDIR = path.join(DATA, 'cups');
const KEYS = process.env.CUP_KEYS || path.join(ROOT, 'onchain', 'keys');
const COINS_FILE = path.join(DATA, 'test-coins.json');
const log = (...a) => console.log(new Date().toISOString(), '[cups]', ...a);

export const USD_PER_DEPLOY = 1, MAX_DEPLOYS = 30, MIN_ENTRY_USD = 1;
export const PTS_VS_HUMAN = 3, PTS_VS_BOT = 1;
const FAUCET_USD = 25, FAUCET_SOL = 0.06, FAUCET_SOL_BELOW = 0.06; // 0.06 SOL covers the 0.05 hosting fee + rent
const FAUCET_SOL_PER_HOUR = 20;           // new wallets topped up with SOL per hour, so a script cannot drain the faucet key
// cup scoring rules against point farming
const MIN_SCORED_TICKS = 60 * 20;         // a game shorter than 60 s (e.g. a quick forfeit) scores nobody
const PAIR_COOLDOWN_MS = 6 * 3600e3;      // a win against the same wallet scores once per 6 hours
const BOT_WINS_PER_DAY = 10;              // wins against the bot that score, per wallet per day

let K = null;                // solana kit, loaded lazily
let conn = null, referee = null, faucetKey = null;
let testCoins = [];          // [{ coin: 'cg:bonk', symbol, mint, decimals }]
let cupsCache = { at: 0, list: [] };
let config = null;
export const cupStats = { enabled: false, reason: '', lastRefresh: null, settled: 0, errors: 0, lastError: null, faucetSol: null, refereeSol: null, balancesAt: null };
let settling = false;
function noteError(where, e) { cupStats.errors++; cupStats.lastError = { at: new Date().toISOString(), where, msg: String(e?.message || e).slice(0, 160) }; log(where, cupStats.lastError.msg); }
export function health() {
  const now = Math.floor(Date.now() / 1000);
  const unsettled = cupsCache.list.filter(c => !c.raw.settled && now >= Number(c.raw.endTs));
  return { ...cupStats, unsettled: unsettled.length, oldestUnsettledH: unsettled.length ? Math.round((now - Math.min(...unsettled.map(c => Number(c.raw.endTs)))) / 360) / 10 : 0 };
}
async function refreshBalances() {
  if (!conn) return;
  if (faucetKey) cupStats.faucetSol = (await conn.getBalance(faucetKey.publicKey)) / 1e9;
  if (referee) cupStats.refereeSol = (await conn.getBalance(referee.publicKey)) / 1e9;
  cupStats.balancesAt = new Date().toISOString();
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58encode(buf) {
  let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')), s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = '1' + s; else break; }
  return s;
}
function loadKey(name) {
  const f = path.join(KEYS, name + '.json');
  if (!fs.existsSync(f)) return null;
  return K.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, 'utf8'))));
}

export async function initCups() {
  try {
    K = await import('../onchain/client/server-kit.mjs');
  } catch (e) { cupStats.reason = 'solana kit missing'; log('disabled:', e.message); return; }
  if (fs.existsSync(COINS_FILE)) testCoins = JSON.parse(fs.readFileSync(COINS_FILE, 'utf8'));
  referee = loadKey('referee'); faucetKey = loadKey('faucet');
  conn = new K.Connection(process.env.CUP_RPC || 'https://api.devnet.solana.com', 'confirmed');
  fs.mkdirSync(CUPDIR, { recursive: true });
  try {
    config = await K.cup.fetchConfig(conn);
  } catch (e) { config = null; }
  if (!config) { cupStats.reason = 'program not set up on this cluster yet'; log(cupStats.reason); }
  if (config && !referee) cupStats.reason = 'referee key missing: cups would never be settled';
  cupStats.enabled = !!config && testCoins.length > 0 && !!referee;
  if (config && referee && !testCoins.length) cupStats.reason = 'test coin list missing (data/test-coins.json)';
  if (!cupStats.enabled) log('disabled:', cupStats.reason, '- cups need the referee key in keys/ (not in the public repo); the rest of the game works. Try cups at https://coinhorde.xyz');
  setInterval(() => refresh().catch(e => noteError('refresh', e)), 20000).unref();
  setInterval(() => settleDue().catch(e => noteError('settle', e)), 30000).unref();
  setInterval(() => refreshBalances().catch(e => noteError('balances', e)), 5 * 60e3).unref();
  refreshBalances().catch(() => {});
  if (cupStats.enabled) { await refresh().catch(() => {}); log('enabled,', testCoins.length, 'test coins'); }
}
export const cupsEnabled = () => cupStats.enabled;
export function publicRpc() { return process.env.CUP_PUBLIC_RPC || 'https://api.devnet.solana.com'; }

const coinByMint = (mint) => testCoins.find(c => c.mint === mint);
const coinByKey = (key) => testCoins.find(c => c.coin === key);

// ---------------------------------------------------------------- scores
function scoreFile(id) { return path.join(CUPDIR, id.replace(/[^1-9A-HJ-NP-Za-km-z]/g, '') + '.json'); }
function loadScores(id) {
  let text;
  try { text = fs.readFileSync(scoreFile(id), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { scores: {}, pairs: {} }; throw e; }
  const s = JSON.parse(text);           // a corrupt file throws: no scoring and no settling until someone looks
  s.pairs ||= {};
  return s;
}
function saveScores(id, s) { const f = scoreFile(id); fs.writeFileSync(f + '.tmp', JSON.stringify(s)); fs.renameSync(f + '.tmp', f); }
export function leaderboard(id) {
  let s;
  try { s = loadScores(id); } catch { return []; }
  return Object.entries(s.scores).map(([wallet, v]) => ({ wallet, ...v }))
    .sort((a, b) => b.pts - a.pts || a.reachedAt - b.reachedAt);
}
// Returns the wallet's cup row plus { gain, note }. note says why a win did not score.
export function recordResult(cupId, wallet, { won, vsHuman, opponent = null, ticks = Infinity, reason = null }) {
  const c = cupsCache.list.find(x => x.id === cupId);
  const now = Date.now();
  if (c && (now / 1000 >= Number(c.raw.endTs) || c.raw.settled)) return { ...(leaderboard(cupId).find(r => r.wallet === wallet) || { pts: 0 }), gain: 0, note: 'ended' };
  const s = loadScores(cupId);
  const r = s.scores[wallet] || { pts: 0, wins: 0, played: 0, reachedAt: now };
  const day = new Date(now).toISOString().slice(0, 10);
  if (r.botDay !== day) { r.botDay = day; r.botWins = 0; }
  let gain = 0, note = null;
  if (ticks < MIN_SCORED_TICKS) note = 'short';
  else {
    r.played++;
    if (won && vsHuman) {
      const pair = [wallet, opponent || '?'].join('>');
      if (opponent && now - (s.pairs[pair] || 0) < PAIR_COOLDOWN_MS) note = 'same-opponent';
      else { gain = PTS_VS_HUMAN; s.pairs[pair] = now; }
    } else if (won) {
      if (r.botWins >= BOT_WINS_PER_DAY) note = 'bot-cap';
      else { gain = PTS_VS_BOT; r.botWins++; }
    }
    if (gain) { r.wins++; r.pts += gain; r.reachedAt = now; }
  }
  s.scores[wallet] = r;
  for (const [k, t] of Object.entries(s.pairs)) if (now - t > PAIR_COOLDOWN_MS) delete s.pairs[k];
  saveScores(cupId, s);
  return { ...r, gain, note };
}

// ---------------------------------------------------------------- reading cups
async function refresh() {
  if (!conn || !config) return cupsCache.list;
  const disc = K.cup.IDL.accounts.find(a => a.name === 'Cup').discriminator;
  const accts = await conn.getProgramAccounts(K.cup.PROGRAM_ID, { filters: [{ memcmp: { offset: 0, bytes: b58encode(Buffer.from(disc)) } }] });
  const list = [];
  for (const a of accts) {
    let c; try { c = K.cup.decodeCup(a.account.data); } catch { continue; }
    list.push({ id: a.pubkey.toBase58(), raw: c });
  }
  cupsCache = { at: Date.now(), list };
  cupStats.lastRefresh = new Date().toISOString();
  return list;
}
export async function listCups(wallet, fresh = false) {
  if (!cupStats.enabled) return [];
  if (Date.now() - cupsCache.at > (fresh ? 2000 : 15000)) await refresh().catch(() => {});
  const ids = [...new Set(cupsCache.list.map(c => coinByMint(c.raw.entryMint.toBase58())?.coin.slice(3)).filter(Boolean))];
  const m = ids.length ? await px.markets(ids, 10 * 60e3, { staleOkMs: 6 * 3600e3 }).catch(() => ({})) : {};
  const now = Math.floor(Date.now() / 1000);
  return cupsCache.list.map(({ id, raw }) => {
    const tc = coinByMint(raw.entryMint.toBase58()), prizeCoin = coinByMint(raw.prizeMint.toBase58());
    const meta = tc && m[tc.coin.slice(3)], pmeta = prizeCoin && m[prizeCoin.coin.slice(3)];
    const prizeUi = prizeCoin ? Number(raw.prizeAmount) / 10 ** prizeCoin.decimals : null;
    const start = Number(raw.startTs), end = Number(raw.endTs);
    const lb = leaderboard(id);
    const winners = raw.winners.map(w => w.toBase58()).map(w => w === '11111111111111111111111111111111' ? null : w);
    const myPlace = wallet ? winners.indexOf(wallet) : -1;
    return {
      id, coin: tc?.coin || null, symbol: tc?.symbol || '?', name: meta?.name || tc?.symbol, image: meta?.image || null, price: meta?.price || null,
      sponsor: raw.sponsor.toBase58(), prizeMint: raw.prizeMint.toBase58(), prizeSymbol: prizeCoin?.symbol || '?', prizeUi, prizeUsd: prizeUi && pmeta?.price ? Math.round(prizeUi * pmeta.price * 100) / 100 : null,
      startTs: start, endTs: end, status: raw.settled ? 'settled' : now < start ? 'upcoming' : now < end ? 'live' : 'ended',
      payoutBps: raw.payoutBps, winners, claimed: raw.claimed,
      entrants: lb.length, top: lb.slice(0, 10).map(r => ({ wallet: r.wallet, pts: r.pts, wins: r.wins, played: r.played })),
      me: wallet ? (lb.find(r => r.wallet === wallet) || null) : null, myRank: wallet ? lb.findIndex(r => r.wallet === wallet) + 1 : 0,
      myPlace: myPlace >= 0 ? myPlace : null, myClaimed: myPlace >= 0 ? raw.claimed[myPlace] : null,
    };
  }).sort((a, b) => (a.status === 'live' ? 0 : 1) - (b.status === 'live' ? 0 : 1) || b.endTs - a.endTs);
}

// ---------------------------------------------------------------- entry
export async function heldUsd(wallet, coinKey) {
  const tc = coinByKey(coinKey);
  if (!tc) return 0;
  const res = await conn.getParsedTokenAccountsByOwner(new K.PublicKey(wallet), { mint: new K.PublicKey(tc.mint) });
  const ui = res.value.reduce((a, v) => a + Number(v.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
  const m = await px.markets([coinKey.slice(3)], 10 * 60e3, { staleOkMs: 3600e3 });
  const price = m[coinKey.slice(3)]?.price;
  if (!(price > 0)) throw new Error('No price for ' + coinKey.slice(3));
  return ui * price;
}
// returns { ok, err, coinKey, deploys }
export async function checkEntry(cupId, wallet, deck) {
  if (!cupStats.enabled) return { ok: false, err: 'Cups are not available right now' };
  if (!wallet) return { ok: false, err: 'Connect your wallet to join a cup' };
  if (Date.now() - cupsCache.at > 15000) await refresh().catch(() => {});
  const c = cupsCache.list.find(x => x.id === cupId);
  if (!c) return { ok: false, err: 'That cup does not exist' };
  const now = Math.floor(Date.now() / 1000);
  if (now < Number(c.raw.startTs)) return { ok: false, err: 'This cup has not started yet' };
  if (now >= Number(c.raw.endTs) || c.raw.settled) return { ok: false, err: 'This cup has ended' };
  const tc = coinByMint(c.raw.entryMint.toBase58());
  if (!tc) return { ok: false, err: 'Unknown cup coin' };
  if (!deck.some(d => d.coin === tc.coin)) return { ok: false, err: `Put at least one ${tc.symbol} card in your army`, needCoin: tc.coin };
  const usd = await heldUsd(wallet, tc.coin);
  if (usd < MIN_ENTRY_USD) return { ok: false, err: `Hold at least $1 of ${tc.symbol} to join`, needCoin: tc.coin };
  return { ok: true, coinKey: tc.coin, deploys: Math.min(MAX_DEPLOYS, Math.floor(usd / USD_PER_DEPLOY)), symbol: tc.symbol };
}

// ---------------------------------------------------------------- referee: put the top 3 on chain when a cup ends
async function settleDue() {
  if (!cupStats.enabled || !referee || settling) return;
  settling = true;
  try {
    const now = Math.floor(Date.now() / 1000);
    for (const { id, raw } of cupsCache.list) {
      if (raw.settled || now < Number(raw.endTs) || now > Number(raw.endTs) + 7 * 86400) continue;
      if (!raw.referee.equals(referee.publicKey)) continue;
      try {
        loadScores(id);                                   // unreadable scores: do not settle with an empty board
        const ranked = leaderboard(id).filter(r => r.pts > 0).map(r => r.wallet);
        // rank i takes place i; a place the sponsor pays 0% for stays empty (the program requires that)
        const winners = [0, 1, 2].map(i => (raw.payoutBps[i] > 0 && ranked[i]) || null);
        const tx = new K.Transaction().add(K.cup.settleIx({ referee: referee.publicKey, cup: new K.PublicKey(id), winners }));
        const sig = await K.sendAndConfirmTransaction(conn, tx, [referee], { commitment: 'confirmed' });
        cupStats.settled++;
        log('settled', id, 'winners', winners.filter(Boolean).length, 'tx', sig);
        raw.settled = true;
      } catch (e) { noteError('settle ' + id.slice(0, 8), e); }
    }
  } finally { settling = false; }
}

// ---------------------------------------------------------------- faucet (devnet test coins + a little SOL for fees)
const faucetSeen = new Map();
export async function faucet(wallet, coinKey) {
  if (!cupStats.enabled || !faucetKey) throw new Error('Faucet is not available');
  const tc = coinByKey(coinKey);
  if (!tc) throw new Error('No test version of that coin');
  const k = wallet + '|' + coinKey;
  if (Date.now() - (faucetSeen.get(k) || 0) < 10 * 60e3) throw new Error('You already got some recently, try again in 10 minutes');
  faucetSeen.set(k, Date.now());          // taken before any await, so parallel requests cannot all pass
  try { return await faucetSend(wallet, coinKey, tc); }
  catch (e) { faucetSeen.delete(k); throw e; }
}
const solGrants = [];
async function faucetSend(wallet, coinKey, tc) {
  const m = await px.markets([coinKey.slice(3)], 10 * 60e3, { staleOkMs: 6 * 3600e3 });
  const price = m[coinKey.slice(3)]?.price;
  if (!(price > 0)) throw new Error('No price for that coin right now');
  const owner = new K.PublicKey(wallet), mint = new K.PublicKey(tc.mint);
  const ata = K.getAssociatedTokenAddressSync(mint, owner, true);
  const units = BigInt(Math.round(FAUCET_USD / price * 10 ** tc.decimals));
  const tx = new K.Transaction()
    .add(K.createAssociatedTokenAccountIdempotentInstruction(faucetKey.publicKey, ata, owner, mint))
    .add(K.createMintToInstruction(mint, ata, faucetKey.publicKey, units));
  const sol = await conn.getBalance(owner);
  while (solGrants.length && Date.now() - solGrants[0] > 3600e3) solGrants.shift();
  const giveSol = sol < FAUCET_SOL_BELOW * 1e9 && solGrants.length < FAUCET_SOL_PER_HOUR;
  if (giveSol) { solGrants.push(Date.now()); tx.add(K.SystemProgram.transfer({ fromPubkey: faucetKey.publicKey, toPubkey: owner, lamports: Math.round(FAUCET_SOL * 1e9) })); }
  const sig = await K.sendAndConfirmTransaction(conn, tx, [faucetKey], { commitment: 'confirmed' });
  return { sig, amount: Number(units) / 10 ** tc.decimals, symbol: tc.symbol, usd: FAUCET_USD, sol: giveSol ? FAUCET_SOL : 0 };
}

// Hackathon build: any CoinGecko coin can get a devnet test version on demand, so any coin's team can host a cup.
const testCoinBy = new Map(); // wallet -> [timestamps]
const creating = new Map();   // coinKey -> promise (two hosts picking the same coin share one mint)
const createdAt = [];         // all wallets, last hour
export async function ensureTestCoin(coinKey, wallet) {
  if (!cupStats.enabled || !faucetKey) throw new Error('Cups are not available right now');
  if (!/^cg:[a-z0-9-]{1,90}$/.test(coinKey)) throw new Error('Unknown coin');
  const have = coinByKey(coinKey);
  if (have) return have;
  if (creating.has(coinKey)) return creating.get(coinKey);
  if (testCoins.length >= 80) throw new Error('Too many test coins already');
  while (createdAt.length && Date.now() - createdAt[0] > 3600e3) createdAt.shift();
  if (createdAt.length >= 10) throw new Error('Too many new test coins this hour, try again later');
  const recent = (testCoinBy.get(wallet) || []).filter(t => Date.now() - t < 3600e3);
  if (recent.length >= 3) throw new Error('Try again in an hour');
  testCoinBy.set(wallet, [...recent, Date.now()]); createdAt.push(Date.now());
  const pr = createTestCoin(coinKey).finally(() => creating.delete(coinKey));
  creating.set(coinKey, pr);
  return pr;
}
async function createTestCoin(coinKey) {
  const m = await px.markets([coinKey.slice(3)], 10 * 60e3, { staleOkMs: 6 * 3600e3 });
  const meta = m[coinKey.slice(3)];
  if (!meta || !(meta.price > 0)) throw new Error('No price for that coin right now');
  const mint = K.Keypair.generate();
  const rent = await K.getMinimumBalanceForRentExemptMint(conn);
  const tx = new K.Transaction()
    .add(K.SystemProgram.createAccount({ fromPubkey: faucetKey.publicKey, newAccountPubkey: mint.publicKey, space: K.MINT_SIZE, lamports: rent, programId: K.TOKEN_PROGRAM_ID }))
    .add(K.createInitializeMint2Instruction(mint.publicKey, 6, faucetKey.publicKey, null));
  await K.sendAndConfirmTransaction(conn, tx, [faucetKey, mint], { commitment: 'confirmed' });
  const entry = { coin: coinKey, symbol: meta.symbol, decimals: 6, mint: mint.publicKey.toBase58() };
  testCoins.push(entry);
  fs.writeFileSync(COINS_FILE + '.tmp', JSON.stringify(testCoins, null, 1)); fs.renameSync(COINS_FILE + '.tmp', COINS_FILE);
  log('test coin created', meta.symbol, entry.mint);
  return entry;
}

export function cupsConfig() {
  return {
    enabled: cupStats.enabled, rpc: publicRpc(), programId: K ? K.cup.PROGRAM_ID.toBase58() : null,
    treasury: config ? config.treasury.toBase58() : null, feeSol: config ? Number(config.feeLamports) / 1e9 : null,
    testCoins: testCoins.map(c => ({ coin: c.coin, symbol: c.symbol, mint: c.mint, decimals: c.decimals })),
    rules: { minEntryUsd: MIN_ENTRY_USD, usdPerDeploy: USD_PER_DEPLOY, maxDeploys: MAX_DEPLOYS, ptsVsHuman: PTS_VS_HUMAN, ptsVsBot: PTS_VS_BOT },
  };
}
