// Coinhorde server: static files, CoinGecko proxy (key stays here), wallet sign-in,
// and authoritative real-time matches over WebSocket.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import * as sim from './sim.mjs';
import * as px from './prices.mjs';
import { makeBot, BOT_REGEN } from './bot.mjs';
import * as boss from './boss.mjs';
import * as cups from './cups.mjs';
import * as stats from './stats.mjs';

px.loadEnv();
const PORT = Number(process.env.PORT || 5053);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PUB = path.join(ROOT, 'public');
const DATA_DIR = process.env.CW_DATA || path.join(ROOT, 'data');
const REPLAYS = path.join(DATA_DIR, 'replays');
fs.mkdirSync(REPLAYS, { recursive: true });
// replays are kept 30 days (a few KB each), checked hourly
const REPLAY_DAYS = 30;
function pruneReplays() {
  const cut = Date.now() - REPLAY_DAYS * 864e5;
  for (const f of fs.readdirSync(REPLAYS)) { const p = path.join(REPLAYS, f); try { if (fs.statSync(p).mtimeMs < cut) fs.unlinkSync(p); } catch { } }
}
setInterval(pruneReplays, 3600e3).unref();

const log = (...a) => console.log(new Date().toISOString(), ...a);
process.on('unhandledRejection', e => log('unhandledRejection', e?.message || e));
process.on('uncaughtException', e => log('uncaughtException', e?.stack || e));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { boss.flushSync(); } catch { } try { stats.flush(); } catch { } process.exit(0); });

export const DEFAULT_DECK = [
  { cls: 'knight', coin: 'cg:bitcoin' },
  { cls: 'archer', coin: 'cg:solana' },
  { cls: 'swarm', coin: 'cg:bonk' },
  { cls: 'fireball', coin: 'cg:dogwifcoin' },
];
const POOL_IDS = ['bitcoin', 'ethereum', 'solana', 'binancecoin', 'bonk', 'dogwifcoin', 'popcat', 'pepe', 'shiba-inu', 'dogecoin',
  'jupiter-exchange-solana', 'official-trump', 'fartcoin', 'pudgy-penguins', 'render-token', 'sp500-xstock', 'tether-gold', 'raydium'];

// ---------- small helpers ----------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  let n = 0n;
  for (const ch of s) { const i = B58.indexOf(ch); if (i < 0) throw new Error('b58'); n = n * 58n + BigInt(i); }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n % 256n)); n /= 256n; }
  for (const ch of s) { if (ch === '1') bytes.unshift(0); else break; }
  return Buffer.from(bytes);
}
function verifyEd25519(walletB58, message, sigB64) {
  const pub = b58decode(walletB58);
  if (pub.length !== 32) return false;
  const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]), format: 'der', type: 'spki' });
  const sig = Buffer.from(sigB64, 'base64');
  if (sig.length !== 64) return false;
  return crypto.verify(null, Buffer.from(message, 'utf8'), key, sig);
}
const buckets = new Map();
function allow(key, perMin) {
  const now = Date.now();
  const b = buckets.get(key) || { t: now, n: perMin };
  b.n = Math.min(perMin, b.n + (now - b.t) / 60000 * perMin); b.t = now;
  if (b.n < 1) { buckets.set(key, b); return false; }
  b.n -= 1; buckets.set(key, b); return true;
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now - b.t > 600e3) buckets.delete(k); }, 300e3).unref();
const ipOf = req => (req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '').toString();
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };

// ---------- sessions (Solana wallet sign-in) ----------
const nonces = new Map();   // nonce -> created
const NONCE_MAX = 5000;
const SESS_FILE = path.join(DATA_DIR, 'sessions.json');
const SESSION_DAYS = 30;
const sessions = new Map(); // token -> { wallet, at }
try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(SESS_FILE, 'utf8')))) if (Date.now() - v.at < SESSION_DAYS * 864e5) sessions.set(k, v); }
catch (e) {
  // keep a corrupt file for a look instead of silently overwriting it (players just sign in again)
  if (e.code !== 'ENOENT') { try { fs.renameSync(SESS_FILE, SESS_FILE + '.bad-' + Date.now()); } catch { } console.log(new Date().toISOString(), 'sessions file unreadable, kept as .bad:', e.message); }
}
function saveSessions() {
  try { fs.writeFileSync(SESS_FILE + '.tmp', JSON.stringify(Object.fromEntries(sessions)), { mode: 0o600 }); fs.renameSync(SESS_FILE + '.tmp', SESS_FILE); } catch (e) { log('session save failed', e.message); }
}
const SIGN_MSG = (wallet, nonce) => `Coinhorde sign-in\nWallet: ${wallet}\nNonce: ${nonce}\nThis only proves you own the wallet. It does not move any funds.`;
const holdCache = new Map();
async function walletHoldings(wallet) {
  const c = holdCache.get(wallet);
  if (c && Date.now() - c.at < 60e3) return c.rows;
  const rows = await px.holdings(wallet);
  holdCache.set(wallet, { at: Date.now(), rows });
  return rows;
}

// ---------- static ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.mp3': 'audio/mpeg', '.ttf': 'font/ttf', '.json': 'application/json', '.txt': 'text/plain', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
// Every restart gets a new build id; the page loads its code from /v/<build>/..., so browsers (and Cloudflare's
// 4-hour browser cache) always pick up a new deploy, while each build's files can be cached forever.
const BUILD = Date.now().toString(36);
let indexHtml = null;
function serveStatic(req, res, urlPath) {
  let file;
  const versioned = /^\/v\/[a-z0-9]+\//.test(urlPath);
  if (versioned) urlPath = urlPath.replace(/^\/v\/[a-z0-9]+/, '');
  if (urlPath === '/' || urlPath === '/index.html') {
    if (!indexHtml) indexHtml = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').replace('src="/js/main.js"', `src="/v/${BUILD}/js/main.js"`);
    res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': "frame-ancestors 'none'", 'referrer-policy': 'strict-origin-when-cross-origin' });
    return res.end(indexHtml);
  }
  if (urlPath === '/sim.mjs' || urlPath === '/bot.mjs') file = path.join(ROOT, 'server', urlPath.slice(1));
  else {
    const p = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
    file = path.normalize(path.join(PUB, p));
    if (!file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(file);
    const cache = versioned ? 'public, max-age=31536000, immutable' : urlPath.startsWith('/assets/') ? 'public, max-age=86400' : 'no-cache';
    res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': cache, 'x-content-type-options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
  });
}

// ---------- HTTP API ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = ipOf(req);
  try {
    if (url.pathname === '/api/health') return json(res, 200, { ok: true, coingecko: px.stats, cups: cups.health(), matches: matches.size, rooms: rooms.size, loop: { worstMs: loopStats.worstMs, over100: loopStats.over100, over250: loopStats.over250, windowS: Math.round((Date.now() - loopStats.since) / 1000) } });
    if (url.pathname === '/api/defaults') {
      const m = await px.markets(POOL_IDS, 10 * 60e3, { staleOkMs: 6 * 3600e3 });
      return json(res, 200, { deck: DEFAULT_DECK, pool: POOL_IDS.filter(id => m[id]).map(id => px.publicCoin(m[id])), classes: sim.CLASSES, usdPerDeploy: px.USD_PER_DEPLOY, maxDeploys: px.MAX_DEPLOYS_PER_COIN });
    }
    if (url.pathname === '/api/search') {
      if (!allow('s:' + ip, 30)) return json(res, 429, { error: 'Too many searches, wait a moment' });
      return json(res, 200, { coins: await px.search(url.searchParams.get('q')) });
    }
    if (url.pathname === '/api/coins') {
      if (!allow('c:' + ip, 20)) return json(res, 429, { error: 'Too many requests' });
      const keys = (url.searchParams.get('keys') || '').split(',').slice(0, 12);
      const ids = keys.filter(k => k.startsWith('cg:')).map(k => k.slice(3));
      const m = ids.length ? await px.markets(ids, 10 * 60e3, { staleOkMs: 6 * 3600e3 }) : {};
      const coins = ids.filter(id => m[id]).map(id => px.publicCoin(m[id]));
      for (const k of keys.filter(k => k.startsWith('sol:')).slice(0, 4)) {
        try { const d = await px.dexToken(k.slice(4), 10 * 60e3); coins.push(px.dexRow(d.why === 'listed' ? { ...d, why: null } : d)); } catch { }
      }
      return json(res, 200, { coins });
    }
    if (url.pathname === '/api/nonce') {
      if (!allow('n:' + ip, 20)) return json(res, 429, { error: 'Too many requests' });
      const nonce = crypto.randomBytes(12).toString('hex');
      nonces.set(nonce, Date.now());
      // oldest first (Map keeps insertion order): drop expired ones and never keep more than NONCE_MAX
      for (const [n, t] of nonces) { if (nonces.size > NONCE_MAX || Date.now() - t > 600e3) nonces.delete(n); else break; }
      return json(res, 200, { nonce });
    }
    if (url.pathname === '/api/auth' && req.method === 'POST') {
      if (!allow('a:' + ip, 10)) return json(res, 429, { error: 'Too many attempts' });
      const body = await readBody(req);
      const { wallet, nonce, signature } = body || {};
      if (typeof wallet !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet) || !nonces.has(nonce) || Date.now() - nonces.get(nonce) > 600e3 || typeof signature !== 'string')
        return json(res, 400, { error: 'Bad sign-in request' });
      nonces.delete(nonce);
      if (!verifyEd25519(wallet, SIGN_MSG(wallet, nonce), signature)) return json(res, 401, { error: 'Signature does not match this wallet' });
      const token = crypto.randomBytes(24).toString('hex');
      sessions.set(token, { wallet, at: Date.now() });
      saveSessions();
      return json(res, 200, { token, wallet });
    }
    if (url.pathname === '/api/holdings') {
      const s = sessions.get((req.headers.authorization || '').replace(/^Bearer /, ''));
      if (!s) return json(res, 401, { error: 'Connect your wallet first' });
      if (!allow('h:' + ip, 12)) return json(res, 429, { error: 'Too many requests' });
      try { return json(res, 200, { wallet: s.wallet, coins: await walletHoldings(s.wallet) }); }
      catch (e) { return json(res, 502, { error: /too many|busy/.test(e.message) ? e.message : 'Could not read your wallet right now' }); }
    }
    const rm = url.pathname.match(/^\/api\/replay\/([a-f0-9]{16})$/);
    if (rm) {
      const f = path.join(REPLAYS, rm[1] + '.json');
      if (!fs.existsSync(f)) return json(res, 404, { error: 'No such replay' });
      res.writeHead(200, { 'content-type': 'application/json' });
      return fs.createReadStream(f).pipe(res);
    }
    if (url.pathname === '/api/img') {
      // logos of DEX-only tokens: GeckoTerminal's image host sends no CORS header, and the game draws logos on a canvas
      const u = url.searchParams.get('u') || '';
      if (!/^https:\/\/assets\.geckoterminal\.com\/[A-Za-z0-9._\/-]{4,200}$/.test(u)) return json(res, 400, { error: 'Bad image' });
      let hit = imgCache.get(u);
      if (!hit) {
        if (!allow('i:' + ip, 60)) return json(res, 429, { error: 'Too many requests' });
        try {
          const r = await fetch(u, { signal: AbortSignal.timeout(6000), redirect: 'error' });
          const type = (r.headers.get('content-type') || '').split(';')[0].trim();
          if (!r.ok || !/^image\/(png|jpeg|webp|gif)$/.test(type) || Number(r.headers.get('content-length') || 0) > 400e3) throw new Error('not an image');
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 400e3) throw new Error('too big');
          hit = { type, buf }; imgCache.set(u, hit);
          if (imgCache.size > 300) imgCache.delete(imgCache.keys().next().value);
        } catch { return json(res, 404, { error: 'No image' }); }
      }
      res.writeHead(200, { 'content-type': hit.type, 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" });
      return res.end(hit.buf);
    }
    if (url.pathname === '/api/stats') {
      if (!allow('st:' + ip, 30)) return json(res, 429, { error: 'Too many requests' });
      return json(res, 200, stats.summary());
    }
    if (url.pathname === '/api/boss') {
      if (!allow('b:' + ip, 60)) return json(res, 429, { error: 'Too many requests' });
      const s = sessions.get((req.headers.authorization || '').replace(/^Bearer /, ''));
      let today = null;
      try { today = await boss.todayBoss(); } catch (e) { log('boss pick failed', e.message); }
      return json(res, 200, { boss: today, board: boss.leaderboard(s?.wallet || null) });
    }
    if (url.pathname === '/api/sign-message') return json(res, 200, { template: SIGN_MSG('{wallet}', '{nonce}') });
    if (url.pathname === '/api/cups/config') return json(res, 200, cups.cupsConfig());
    if (url.pathname === '/api/cups') {
      const s = sessions.get((req.headers.authorization || '').replace(/^Bearer /, ''));
      return json(res, 200, { cups: await cups.listCups(s?.wallet || null, url.searchParams.get('fresh') === '1' && allow('cf:' + ip, 20)) });
    }
    if (url.pathname === '/api/testcoin' && req.method === 'POST') {
      const s = sessions.get((req.headers.authorization || '').replace(/^Bearer /, ''));
      if (!s) return json(res, 401, { error: 'Connect your wallet first' });
      if (!allow('tc:' + ip, 6)) return json(res, 429, { error: 'Too many requests' });
      const body = await readBody(req);
      try { return json(res, 200, await cups.ensureTestCoin(String(body?.coin || ''), s.wallet)); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (url.pathname === '/api/faucet' && req.method === 'POST') {
      const s = sessions.get((req.headers.authorization || '').replace(/^Bearer /, ''));
      if (!s) return json(res, 401, { error: 'Connect your wallet first' });
      if (!allow('f:' + ip, 6)) return json(res, 429, { error: 'Too many requests' });
      const body = await readBody(req);
      try { return json(res, 200, await cups.faucet(s.wallet, String(body?.coin || ''))); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    log('http error', url.pathname, e.message);
    return json(res, 502, { error: 'Price data is unavailable right now. Try again in a minute.' });
  }
});
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 4096) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve(null); } });
  });
}

// ---------- matches ----------
const matches = new Map();
const cupQueues = new Map(); // cupId -> [{ p, deck, coinKey, deploys, timer }]
const CUP_QUEUE_MS = 15000;
// one cup game (or cup queue) per wallet at a time, across tabs and connections
function walletBusy(wallet, p) {
  for (const m of matches.values()) if (m.cup && !m.ended && m.players.some(q => q !== p && q.wallet === wallet)) return true;
  for (const q of cupQueues.values()) if (q.some(e => e.p !== p && e.p.wallet === wallet)) return true;
  return false;
}
function leaveCupQueues(p) {
  for (const [id, q] of cupQueues) { const keep = q.filter(e => { if (e.p === p) { clearTimeout(e.timer); return false; } return true; }); cupQueues.set(id, keep); }
}
const rooms = new Map(); // code -> { player, deck, mode, at }
let seq = 0;

function validDeck(deck) {
  if (!Array.isArray(deck) || deck.length !== 4) return null;
  const out = [];
  for (const c of deck) {
    if (!c || !sim.CLASS_IDS.includes(c.cls) || typeof c.coin !== 'string' || !/^(cg:[a-z0-9-]{1,90}|sol:[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(c.coin)) return null;
    out.push({ cls: c.cls, coin: c.coin });
  }
  return out;
}
// the same class with the same coin twice adds nothing (all 4 cards are always in hand)
function hasDuplicate(deck) { return new Set(deck.map(c => c.cls + '|' + c.coin)).size !== deck.length; }

function botDeck(rng) {
  const tanks = ['knight', 'golem'];
  const others = ['archer', 'mage', 'swarm', 'fireball', 'knight'];
  const classes = [tanks[Math.floor(rng() * 2)]];
  while (classes.length < 4) { const c = others[Math.floor(rng() * others.length)]; if (!classes.includes(c) || c === 'knight') classes.push(c); }
  const pool = [...POOL_IDS];
  return classes.map(cls => ({ cls, coin: 'cg:' + pool.splice(Math.floor(rng() * pool.length), 1)[0] }));
}

async function lockCards(decks) {
  const all = decks.flat();
  const ids = all.filter(c => c.coin.startsWith('cg:')).map(c => c.coin.slice(3));
  const m = ids.length ? await px.markets(ids, px.freshMs(), { staleOkMs: 3600e3 }) : {}; // CoinGecko's own update time is shown with every locked price
  // Solana tokens outside the main list: CoinGecko's on-chain DEX price, fetched now (its time is shown instead)
  const dex = {};
  for (const mint of new Set(all.filter(c => c.coin.startsWith('sol:')).map(c => c.coin.slice(4)))) {
    const d = await px.dexToken(mint);
    if (d.why && d.why !== 'listed') throw new Error(`No price for ${d.coin.symbol}`);
    dex[mint] = d.coin;
  }
  return decks.map(d => d.map(c => {
    const coin = c.coin.startsWith('sol:') ? dex[c.coin.slice(4)] : m[c.coin.slice(3)];
    if (!coin || !(coin.price > 0)) throw new Error(`No price for ${c.coin.slice(c.coin.indexOf(':') + 1)}`);
    const stats = sim.cardStats(c.cls, coin.price);
    return { cls: c.cls, coin: c.coin, name: coin.name, symbol: coin.symbol, image: coin.image, price: coin.price, priceAt: coin.updatedAt, stats, ...(coin.dex ? { dex: true } : {}) };
  }));
}

async function startMatch({ players, decks, mode, capture, budgets = null, cup = null, bossDay = null, botLevel = null }) {
  let cards;
  if (bossDay) {
    // the boss and its minions use the price locked for the whole day, not the live one
    const [mine] = await lockCards([decks[0]]);
    const theirs = sim.bossCards(bossDay.coin, bossDay.price).map(c => ({ ...c, name: bossDay.name, symbol: bossDay.symbol, image: bossDay.image, price: bossDay.price, priceAt: bossDay.priceAt }));
    cards = [mine, theirs];
  } else cards = await lockCards(decks);
  const budget = budgets;
  const id = crypto.randomBytes(8).toString('hex');
  const bossCfg = bossDay ? { coin: bossDay.coin, price: bossDay.price } : null;
  const regenMul = botLevel && botLevel !== 2 ? [1, BOT_REGEN[botLevel]] : null;   // only practice games have levels
  const st = sim.createMatch({ cards, mode: bossDay ? 'boss' : capture ? 'capture' : 'normal', budget, boss: bossCfg, regenMul });
  // prep: both armies and locked prices stay on screen until every human presses READY
  const humans = players.filter(p => !p.bot).length;
  const PREP_MS = humans > 1 ? 30000 : 180000;
  const m = { id, st, players, mode, cup, bossCfg, bossDay, inputs: [], evBuf: [], startedAt: Date.now(), startAt: Infinity, phase: 'prep', ready: players.map(p => !!p.bot), prepDeadline: Date.now() + PREP_MS, budget0: budget };
  players.forEach((p, side) => {
    p.side = side; p.match = m;
    if (p.bot && !p.noThink) p.think = makeBot(side, crypto.randomBytes(4).readUInt32LE(), botLevel || 2);
  });
  matches.set(id, m);
  if (players.some(q => !q.bot && (!q.ws || q.ws.readyState !== 1))) { cancelMatch(m); return m; }   // left while prices were locking
  players.forEach((p, side) => send(p, {
    t: 'start', id, side, mode, capture, tickHz: sim.TICK_HZ, matchTicks: sim.MATCH_TICKS, phase: 'prep', prepMs: PREP_MS,
    names: players.map(q => q.name), cards, budget, cup, botLevel,
    boss: bossDay ? { day: bossDay.day, coin: bossDay.coin, name: bossDay.name, symbol: bossDay.symbol, image: bossDay.image, price: bossDay.price, priceAt: bossDay.priceAt, source: bossDay.source, trendRank: bossDay.trendRank, hp: sim.BOSS.hp, stats: bossDay.stats } : null,
  }));
  log('match start', id, mode, players.map(p => p.name).join(' vs '));
  return m;
}

const COUNTDOWN_MS = 3000;
function go(m) {
  if (m.phase !== 'prep') return;
  m.phase = 'countdown';
  m.startAt = Date.now() + COUNTDOWN_MS;
  m.players.forEach(p => send(p, { t: 'go', startIn: COUNTDOWN_MS }));
}
// the public player count: a battle counts once its countdown is over
function countStart(m) {
  const humans = m.players.filter(p => !p.bot).length;
  const kind = m.bossDay ? 'raids' : m.mode === 'cup' ? 'cup' : humans > 1 ? 'duel' : 'practice';
  for (const p of m.players) if (!p.bot) stats.countBattle(stats.playerKey(p.who), kind, p.wallet);
}
function send(p, obj) { if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(obj)); }

// leaving before anyone pressed READY (e.g. to change coins) is not a loss
function cancelMatch(m) {
  if (m.ended) return;
  m.ended = true;
  matches.delete(m.id);
  m.players.forEach(p => { send(p, { t: 'cancelled' }); p.match = null; });
  log('match cancelled in prep', m.id);
}
function endMatch(m, forfeitSide = null) {
  if (m.ended) return;
  m.ended = true;
  const st = m.st;
  if (forfeitSide !== null && !st.over) {
    st.over = true;
    if (st.boss) { st.winner = null; st.reason = 'retreat'; }          // leaving a raid keeps the damage done
    else { st.winner = 1 - forfeitSide; st.reason = 'forfeit'; }
  }
  const rec = { v: 1, id: m.id, createdAt: new Date(m.startedAt).toISOString(), mode: st.mode, budget: m.budget0, boss: m.bossCfg || undefined, regenMul: st.regenMul || undefined, cards: st.cards, inputs: m.inputs, names: m.players.map(p => p.name), wallets: m.players.map(p => p.wallet || null) };
  rec.hash = crypto.createHash('sha256').update(JSON.stringify({ cards: rec.cards, budget: rec.budget, mode: rec.mode, boss: rec.boss, regenMul: rec.regenMul, inputs: rec.inputs })).digest('hex');
  rec.result = { winner: st.winner, reason: st.reason, finalTick: st.tick, bases: st.bases.map(b => Math.round(b.hp * 10) / 10), score: st.boss ? sim.bossScore(st) : undefined };
  rec.finalTick = st.tick;
  const keepReplay = st.tick >= 10 * sim.TICK_HZ;   // nothing to check in a game under 10 s
  if (keepReplay) try { fs.writeFileSync(path.join(REPLAYS, m.id + '.json'), JSON.stringify(rec)); } catch (e) { log('replay save failed', e.message); }
  const cupPts = {};
  if (m.cup) {
    const vsHuman = m.players.every(p => !p.bot);
    m.players.forEach((p, side) => {
      if (p.bot || !p.wallet) return;
      const opp = m.players[1 - side];
      try { cupPts[side] = cups.recordResult(m.cup, p.wallet, { won: st.winner === side, vsHuman, opponent: opp.bot ? null : opp.wallet, ticks: st.tick, reason: st.reason }); } catch (e) { log('cup score', e.message); }
    });
  }
  let raid = null;
  if (st.boss && m.bossDay && st.tick < 30 * sim.TICK_HZ) {
    raid = { score: sim.bossScore(st), dealt: Math.round(sim.BOSS.hp - Math.max(0, st.bases[1].hp)), killed: false, day: m.bossDay.day, short: true };
  } else if (st.boss && m.bossDay) {
    const dealt = Math.round(sim.BOSS.hp - Math.max(0, st.bases[1].hp)), score = sim.bossScore(st), killed = st.bases[1].hp <= 0;
    const byCoin = {};
    for (const [k, d] of Object.entries(st.boss.dealt)) {
      const [owner, idx] = k.split(':').map(Number), c = st.cards[owner]?.[idx];
      if (!c || owner !== 0) continue;   // captured boss minions fight for the player, not for the boss's coin army
      if (!c.coin.startsWith('cg:')) continue;   // the coin-army board lists CoinGecko main-list coins only
      const e = byCoin[c.coin] || (byCoin[c.coin] = { dealt: 0, symbol: c.symbol, image: c.image });
      e.dealt += d;
    }
    const p0 = m.players[0];
    try { raid = { score, dealt, killed, day: m.bossDay.day, ...boss.recordRaid({ day: m.bossDay.day, wallet: p0.wallet || null, name: p0.name, score, dealt, killed, byCoin }) }; }
    catch (e) { log('raid record', e.message); raid = { score, dealt, killed, day: m.bossDay.day }; }
  }
  m.players.forEach((p, side) => { send(p, { t: 'end', winner: st.winner, raid, reason: st.reason, replayId: keepReplay ? m.id : null, hash: rec.hash, bases: rec.result.bases, cup: m.cup || null, cupScore: cupPts[side] || null, cupGain: cupPts[side]?.gain || 0, cupNote: cupPts[side]?.note || null }); p.match = null; });
  matches.delete(m.id);
  log('match end', m.id, 'winner', st.winner, st.reason, 'ticks', st.tick);
}

// Fixed timestep on the wall clock: if the timer fires late, catch up, so a match
// always lasts 3 minutes of real time even when the host is busy.
const loopStats = { lastAt: Date.now(), worstMs: 0, worstAt: null, over100: 0, over250: 0, since: Date.now() };
setInterval(() => {
  const now = Date.now();
  const gap = now - loopStats.lastAt; loopStats.lastAt = now;
  if (now - loopStats.since > 60000) Object.assign(loopStats, { worstMs: 0, over100: 0, over250: 0, since: now });
  if (gap > loopStats.worstMs) { loopStats.worstMs = gap; loopStats.worstAt = now; }
  if (gap > 100) loopStats.over100++;
  if (gap > 250) loopStats.over250++;
  for (const m of matches.values()) {
    const st = m.st;
    if (m.phase === 'prep' && now > m.prepDeadline) go(m);
    if (now < m.startAt) continue;
    if (!m.counted) { m.counted = true; try { countStart(m); } catch (e) { log('stats', e.message); } }
    const due = Math.min(Math.floor((now - m.startAt) * sim.TICK_HZ / 1000) + 1, st.tick + 10);
    let sendSnap = false;
    while (st.tick < due && !st.over) {
      for (const p of m.players) {
        if (!p.think) continue;
        const inp = p.think(st);
        if (inp && !sim.queueInput(st, p.side, inp)) m.inputs.push({ tick: st.tick, side: p.side, card: inp.card, x: Math.round(inp.x * 100) / 100, y: Math.round(inp.y * 100) / 100 });
      }
      sim.step(st);
      m.evBuf.push(...st.events);
      sendSnap = true;
    }
    if (sendSnap || st.over) {
      const snap = sim.snapshot(st);
      snap.t = 's'; snap.ev = m.evBuf; m.evBuf = [];
      const msg = JSON.stringify(snap);
      for (const p of m.players) if (p.ws && p.ws.readyState === 1) p.ws.send(msg);
    }
    if (st.over) endMatch(m);
  }
}, 1000 / sim.TICK_HZ / 2);

// ---------- WebSocket ----------
// browsers on other sites may not open game sockets (non-browser clients send no Origin and are allowed;
// the session token travels inside the socket, never in a cookie)
const ORIGIN_OK = /^(https:\/\/(www\.)?coinhorde\.xyz|https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8192, verifyClient: ({ origin }) => !origin || ORIGIN_OK.test(origin) });
const imgCache = new Map();
const connsPerIp = new Map();
wss.on('connection', (ws, req) => {
  const ip = ipOf(req);
  const n = (connsPerIp.get(ip) || 0) + 1;
  if (n > 8) { ws.close(1008, 'too many connections'); return; }
  connsPerIp.set(ip, n);
  const p = { ws, ip, name: 'Player', wallet: null, match: null, id: ++seq, msgs: 0, msgT: Date.now() };
  const err = (msg) => send(p, { t: 'err', msg });
  async function play(msg) {
    leaveCupQueues(p);
    if (!allow('g:' + p.ip, 20)) return err('Too many games started, wait a minute');
    const deck = validDeck(msg.deck);
    if (!deck) return err('Pick 4 cards first');
    if (hasDuplicate(deck)) return err('Each card must be different: change the class or the coin of the repeated card');
    const mode = 'practice';
    if (msg.vs === 'cup') {
      const cupId = String(msg.cup || '');
      if (p.wallet && walletBusy(p.wallet, p)) return err('This wallet is already playing a cup game in another tab');
      const chk = await cups.checkEntry(cupId, p.wallet, deck);
      if (!chk.ok) return send(p, { t: 'err', msg: chk.err, needCoin: chk.needCoin || null });
      if (p.wallet && walletBusy(p.wallet, p)) return err('This wallet is already playing a cup game in another tab');
      leaveCupQueues(p);
      const q = cupQueues.get(cupId) || [];
      const other = q.find(e => e.p !== p && e.p.ws.readyState === 1 && e.p.wallet !== p.wallet && !e.p.match);
      if (other) {
        cupQueues.set(cupId, q.filter(e => e !== other)); clearTimeout(other.timer);
        send(p, { t: 'locking' }); send(other.p, { t: 'locking' });
        await startMatch({ players: [other.p, p], decks: [other.deck, deck], mode: 'cup', capture: true, cup: cupId, budgets: [{ [other.coinKey]: other.deploys }, { [chk.coinKey]: chk.deploys }] });
      } else {
        const entry = { p, deck, coinKey: chk.coinKey, deploys: chk.deploys };
        entry.timer = setTimeout(async () => {
          const qq = cupQueues.get(cupId) || [];
          if (!qq.includes(entry) || p.match || p.starting || p.ws.readyState !== 1) return;
          cupQueues.set(cupId, qq.filter(e => e !== entry));
          const rng = (() => { let s = crypto.randomBytes(4).readUInt32LE(); return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
          try {
            send(p, { t: 'locking' });
            await startMatch({ players: [p, { bot: true, name: 'Bot' }], decks: [deck, botDeck(rng)], mode: 'cup', capture: true, cup: cupId, budgets: [{ [chk.coinKey]: chk.deploys }, null] });
          } catch (e) { send(p, { t: 'err', msg: 'Could not start: price data unavailable. Try again.' }); }
        }, CUP_QUEUE_MS);
        q.push(entry); cupQueues.set(cupId, q);
        send(p, { t: 'cupQueue', cup: cupId, waitMs: CUP_QUEUE_MS, deploys: chk.deploys, symbol: chk.symbol });
      }
      return;
    }
    if (msg.vs === 'boss') {
      let live = 0;
      for (const m of matches.values()) if (m.bossDay && !m.ended && m.players[0].ip === p.ip) live++;
      if (live >= 2) return err('Finish your other boss fight first');
      const today = await boss.todayBoss();
      send(p, { t: 'locking' });
      await startMatch({ players: [p, { bot: true, noThink: true, name: today.symbol }], decks: [deck], mode: 'boss', capture: true, bossDay: today });
      return;
    }
    if (msg.vs === 'bot') {
      const rng = (() => { let s = crypto.randomBytes(4).readUInt32LE(); return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
      send(p, { t: 'locking' });
      const level = [1, 2, 3].includes(msg.level) ? msg.level : 2;
      await startMatch({ players: [p, { bot: true, name: 'Bot' }], decks: [deck, botDeck(rng)], mode, capture: msg.capture !== false, botLevel: level });
    } else if (msg.vs === 'create') {
      for (const [c, r] of rooms) if (r.player === p || Date.now() - r.at > 600e3) rooms.delete(c);
      let code; do { code = crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5); } while (rooms.has(code));
      rooms.set(code, { player: p, deck, mode, capture: msg.capture !== false, at: Date.now() });
      send(p, { t: 'room', code, mode });
    } else if (msg.vs === 'join') {
      const code = String(msg.code || '').toUpperCase();
      const r = rooms.get(code);
      if (!r || r.player.ws.readyState !== 1) return err('That room is gone. Ask your friend for a new link.');
      if (r.player === p) return err('Send the link to a friend');
      if (r.mode === 'wallet' && !p.wallet) return err('This is a wallet battle: connect your wallet first');
      rooms.delete(code);
      send(p, { t: 'locking' }); send(r.player, { t: 'locking' });
      await startMatch({ players: [r.player, p], decks: [r.deck, deck], mode: r.mode, capture: r.capture });
    }
  }

  ws.on('message', async (raw) => {
    const now = Date.now();
    if (now - p.msgT > 1000) { p.msgT = now; p.msgs = 0; }
    if (++p.msgs > 25) return;
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    try {
      if (msg.t === 'hello') {
        const s = sessions.get(msg.token);
        if (s) { p.wallet = s.wallet; p.name = s.wallet.slice(0, 4) + '…' + s.wallet.slice(-4); }
        p.who = { pid: msg.pid, author: !!msg.author, headless: !!msg.headless, ip: p.ip };
        send(p, { t: 'hello', name: p.name, wallet: p.wallet });
      } else if (msg.t === 'play') {
        if (p.match || p.starting) return err('Already in a match');
        p.starting = true;
        try { await play(msg); } finally { p.starting = false; }
      } else if (msg.t === 'deploy') {
        const m = p.match; if (!m) return;
        if (Date.now() < m.startAt) return send(p, { t: 'deny', msg: 'not started' });
        const card = typeof msg.card === 'number' ? msg.card | 0 : String(msg.card);
        const inp = { card, x: Number(msg.x), y: Number(msg.y) };
        const e = sim.queueInput(m.st, p.side, inp);
        if (e) return send(p, { t: 'deny', msg: e });
        m.inputs.push({ tick: m.st.tick, side: p.side, card, x: Math.round(inp.x * 100) / 100, y: Math.round(inp.y * 100) / 100 });
      } else if (msg.t === 'ready') {
        const m = p.match; if (!m || m.phase !== 'prep') return;
        m.ready[p.side] = true;
        m.players.forEach(q => send(q, { t: 'ready', side: p.side }));
        if (m.ready.every(Boolean)) go(m);
      } else if (msg.t === 'leave') {
        leaveCupQueues(p);
        if (p.match && Date.now() < p.match.startAt) cancelMatch(p.match);    // prep or the 3-second countdown: no game yet
        else if (p.match) endMatch(p.match, p.side);
        for (const [c, r] of rooms) if (r.player === p) rooms.delete(c);
      }
    } catch (e) {
      log('ws error', e.message);
      err(/No price/.test(e.message) ? e.message + ' right now. Pick another coin.' : 'Could not start: price data unavailable. Try again.');
    }
  });
  ws.on('close', () => {
    connsPerIp.set(ip, (connsPerIp.get(ip) || 1) - 1);
    leaveCupQueues(p);
    for (const [c, r] of rooms) if (r.player === p) rooms.delete(c);
    const m = p.match;
    if (m && Date.now() < m.startAt) cancelMatch(m);   // nobody has played yet: not a loss
    else if (m) {
      const others = m.players.filter(q => q !== p && !q.bot);
      if (!others.length) endMatch(m, p.side);
      else setTimeout(() => { if (!m.ended) endMatch(m, p.side); }, 15000);
    }
  });
});

await px.detectPlan();
cups.initCups().catch(e => log('cups init failed', e.message));
boss.initBoss(DATA_DIR);
stats.initStats(DATA_DIR);
// CW_LAZY (tests): no background CoinGecko warm-up, so the keyless queue only carries what a test asks for
if (!process.env.CW_LAZY) boss.todayBoss().then(b => log('boss of the day', b.symbol, b.source)).catch(e => log('boss pick failed', e.message));
if (!process.env.CW_LAZY) px.startWarm(POOL_IDS);
log('CoinGecko plan:', px.stats.plan);
const HOST = process.env.HOST || '0.0.0.0';
server.listen(PORT, HOST, () => log('coinwar listening on', HOST + ':' + PORT));
