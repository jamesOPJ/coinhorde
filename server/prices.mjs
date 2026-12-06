// CoinGecko + Solana data layer. The CoinGecko key lives only here (server side).
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = process.env.CW_DATA || path.join(ROOT, 'data');   // same data folder as the rest of the server

export function loadEnv() {
  const f = path.join(ROOT, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}

const PLANS = {
  pro: { base: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key', gapMs: 150 },
  demo: { base: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key', gapMs: 2100 },
  none: { base: 'https://api.coingecko.com/api/v3', header: null, gapMs: 6000 },
};
let plan = 'none';
// which .env name holds the key in use: the main key (Demo or a paid plan), or COINGECKO_DEMO_KEY as a fallback
// when the main key stops working (e.g. the hackathon's Analyst access ends on 31 Dec 2026)
let keyVar = 'COINGECKO_API_KEY', lastRedetect = 0;
let lastCall = 0;
let queue = Promise.resolve();
export const stats = { calls: 0, errors: 0, plan: 'none', today: 0, day: null, cap: 0, capHits: 0 };
// Daily call budget per plan (Demo = 10,000 calls a month, about 330 a day). Over budget, callers answer
// from cache instead of calling, so the key can never be used up by traffic or abuse.
const DAILY_CAP = { pro: 15000, demo: 300, none: 2000 };
function underBudget() {
  const day = new Date().toISOString().slice(0, 10);
  if (stats.day !== day) { stats.day = day; stats.today = 0; }
  stats.cap = Number(process.env.CG_DAILY_CAP) || DAILY_CAP[plan] || 300;
  return stats.today < stats.cap;
}

async function rawGet(p, planName = plan) {
  const P = PLANS[planName];
  const headers = { accept: 'application/json', 'user-agent': 'coinhorde/1.0' };
  if (P.header) headers[P.header] = process.env[keyVar];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(P.base + p, { headers, signal: ctl.signal });
    stats.calls++; stats.today++;
    const text = await r.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* keep null */ }
    return { status: r.status, body };
  } finally { clearTimeout(timer); }
}

// Serialised + spaced calls so the free tiers never hit 429; retries on 429/5xx.
export function cg(p, { tries = 3 } = {}) {
  const run = async () => {
    for (let attempt = 0; attempt < tries; attempt++) {
      if (!underBudget()) { stats.capHits++; throw new Error('CoinGecko daily budget used up'); }
      const wait = lastCall + PLANS[plan].gapMs - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      lastCall = Date.now();
      let res;
      try { res = await rawGet(p); } catch (e) { res = { status: 0, body: null }; }
      if (res.status === 200) return res.body;
      stats.errors++;
      if ((res.status === 401 || res.status === 403) && plan !== 'none' && Date.now() - lastRedetect > 10 * 60e3) {
        lastRedetect = Date.now();
        console.log(new Date().toISOString(), 'CoinGecko key refused (HTTP ' + res.status + '): checking the keys again');
        await detectPlan();
        console.log(new Date().toISOString(), 'CoinGecko now:', stats.plan, stats.key);
        continue;
      }
      if (res.status === 429 || res.status >= 500 || res.status === 0) {
        await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      // never echo the request URL or headers (key safety); status only
      throw new Error(`CoinGecko HTTP ${res.status}`);
    }
    throw new Error('CoinGecko unavailable');
  };
  const p2 = queue.then(run, run);
  queue = p2.catch(() => {});
  return p2;
}

export async function detectPlan() {
  const want = (process.env.COINGECKO_PLAN || '').toLowerCase();
  for (const [name, cands] of [['COINGECKO_API_KEY', want ? [want] : ['pro', 'demo']], ['COINGECKO_DEMO_KEY', ['demo']]]) {
    if (!process.env[name]) continue;
    keyVar = name;
    for (const cand of cands) {
      try {
        const r = await rawGet('/ping', cand);
        if (r.status === 200) { plan = cand; stats.plan = plan; stats.key = name === 'COINGECKO_API_KEY' ? 'main' : 'demo fallback'; return plan; }
      } catch { /* try next */ }
    }
  }
  keyVar = 'COINGECKO_API_KEY';
  plan = 'none'; stats.plan = process.env.COINGECKO_API_KEY ? 'key rejected, using keyless' : 'none'; stats.key = 'none';
  return plan;
}
// a paid plan gets fresher prices
export const freshMs = () => plan === 'pro' ? 2 * 60e3 : 10 * 60e3;
export const hasOnchain = () => plan === 'pro' || plan === 'demo';

// ---------- coin market data (price + logo + name), cached ----------
const market = new Map(); // id -> { id, name, symbol, image, price, updatedAt, rank, fetchedAt }

export const hot = new Set();   // coins people actually use: kept warm in the background
// staleOkMs: if CoinGecko fails, still answer from cache when every coin was fetched within this window
// (callers show the CoinGecko price time, so an older price is never passed off as live; a missing price is never 0)
export async function markets(ids, maxAgeMs = 30000, { staleOkMs = 0 } = {}) {
  ids = [...new Set(ids)].filter(id => /^[a-z0-9-]{1,90}$/.test(id));
  for (const id of ids) hot.add(id);
  const now = Date.now();
  const need = ids.filter(id => !(market.get(id) && now - market.get(id).fetchedAt < maxAgeMs));
  for (let i = 0; i < need.length; i += 200) {
    const chunk = need.slice(i, i + 200);
    let rows;
    try {
      rows = await cg(`/coins/markets?vs_currency=usd&per_page=250&ids=${encodeURIComponent(chunk.join(','))}`);
    } catch (e) {
      const ok = chunk.every(id => market.get(id) && !market.get(id).missing && now - market.get(id).fetchedAt < staleOkMs);
      if (!ok) throw e;
      stats.staleServed = (stats.staleServed || 0) + 1;
      continue;
    }
    if (!Array.isArray(rows)) { stats.errors++; continue; }
    for (const r of rows) {
      if (!r || typeof r.id !== 'string' || !(typeof r.current_price === 'number' && r.current_price > 0)) continue;  // never overwrite a good price with null
      market.set(r.id, {
        id: r.id, name: r.name, symbol: (r.symbol || '').toUpperCase(), image: r.image,
        price: typeof r.current_price === 'number' ? r.current_price : null,
        updatedAt: r.last_updated, rank: r.market_cap_rank ?? null, fetchedAt: now,
      });
    }
    for (const id of chunk) if (!market.has(id)) market.set(id, { id, missing: true, fetchedAt: now });
  }
  const out = {};
  // never hand out a price older than the caller accepts (e.g. CoinGecko stopped returning that coin)
  const oldest = now - Math.max(maxAgeMs, staleOkMs);   // measured from the start of this call: a slow queue must not age out what it just fetched
  for (const id of ids) { const m = market.get(id); if (m && !m.missing && m.fetchedAt >= oldest) out[id] = m; }
  return out;
}

// ---------- top coins kept locally so common searches answer instantly ----------
let top = { at: 0, rows: [], loading: null };
export function refreshTop() {
  if (top.loading) return top.loading;
  top.loading = (async () => {
    const rows = [];
    for (const page of [1, 2]) {
      const r = await cg(`/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}`);
      const now = Date.now();
      for (const x of r || []) {
        const m = { id: x.id, name: x.name, symbol: (x.symbol || '').toUpperCase(), image: x.image, price: typeof x.current_price === 'number' ? x.current_price : null, updatedAt: x.last_updated, rank: x.market_cap_rank ?? null, fetchedAt: now };
        market.set(x.id, m);
        if (m.price > 0) rows.push(m);
      }
    }
    top = { at: Date.now(), rows, loading: null };
  })().catch(e => { top.loading = null; throw e; });
  return top.loading;
}
function localSearch(q) {
  const k = q.toLowerCase();
  const score = m => m.symbol.toLowerCase() === k ? 0 : m.symbol.toLowerCase().startsWith(k) ? 1 : m.name.toLowerCase().startsWith(k) ? 2 : m.name.toLowerCase().includes(k) ? 3 : 9;
  return top.rows.map(m => [score(m), m]).filter(([s]) => s < 9).sort((a, b) => a[0] - b[0] || (a[1].rank ?? 1e9) - (b[1].rank ?? 1e9)).slice(0, 12).map(([, m]) => publicCoin(m));
}
// keep the coins people use warm, and the top-500 list fresh (runs on the shared CoinGecko queue)
export function startWarm(baseIds) {
  markets(baseIds, 50e3).catch(() => {}).finally(() => refreshTop().catch(() => {}));
  // one call every 10 minutes keeps the coins people use fresh; the top-500 list changes slowly
  // Demo: one call every 10 minutes; a paid plan: every 2 minutes (the interval follows the plan in use)
  const warm = () => { markets([...new Set([...baseIds, ...hot])].slice(0, 200), freshMs() - 60e3).catch(() => {}); setTimeout(warm, freshMs()).unref(); };
  setTimeout(warm, freshMs()).unref();
  const top = () => { refreshTop().catch(() => {}); setTimeout(top, plan === 'pro' ? 3600e3 : 6 * 3600e3).unref(); };
  setTimeout(top, plan === 'pro' ? 3600e3 : 6 * 3600e3).unref();
}

// ---------- search ----------
const searchCache = new Map();
export async function search(q) {
  q = String(q || '').trim().slice(0, 60);
  if (!q) return [];
  const k = q.toLowerCase();
  const c = searchCache.get(k);
  if (c && Date.now() - c.at < 10 * 60e3) return c.rows;
  const isMint = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q);
  const local = !isMint && top.rows.length ? localSearch(q) : [];
  if (local.length) return local;            // top-500 coins answer instantly
  let rows = [];
  try {
    let ids = [];
    if (isMint) {
      const map = await mintMap();
      if (map.has(q)) ids = [map.get(q)];
      else if (hasOnchain()) {
        let d = null;
        try { d = await dexToken(q, 120e3); } catch { }   // not a token CoinGecko knows: no results
        if (d?.why === 'listed') ids = [d.coin.cgId];
        else if (d) { rows = [dexRow(d)]; searchCache.set(k, { at: Date.now(), rows }); return rows; }
      }
    } else {
      const r = await cg(`/search?query=${encodeURIComponent(q)}`, { tries: 1 });
      ids = (r?.coins || []).slice(0, 12).map(c => c.id);
    }
    const m = ids.length ? await markets(ids, 120e3, { staleOkMs: 30 * 60e3 }) : {};
    rows = ids.filter(id => m[id] && m[id].price > 0).map(id => publicCoin(m[id]));
  } catch (e) {
    if (local.length) return local;
    throw e;
  }
  searchCache.set(k, { at: Date.now(), rows });
  return rows;
}

// ---------- Solana tokens that are not on CoinGecko's main list (CoinGecko on-chain DEX data) ----------
// Someone pastes a mint; CoinGecko's on-chain endpoints give its name, logo and DEX price. Thin pools and
// link/"claim" names (usually airdropped spam) are refused. Main-list coins keep their cg: key.
export const MIN_DEX_LIQ_USD = 5000;
const SPAM = /(https?:|www\.|t\.me|\.(com|io|xyz|net|org|app|fun|gg)\b|claim|airdrop|reward|visit|voucher|free\s)/i;
const dexCache = new Map();   // mint -> { at, coin, why }
const cleanText = s => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
export const isMint = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
export async function dexToken(mint, maxAgeMs = freshMs()) {
  if (!isMint(mint)) throw new Error('Not a Solana mint address');
  if (!hasOnchain()) throw new Error('Tokens outside CoinGecko\'s main list need a CoinGecko API key on this server');
  const c = dexCache.get(mint);
  if (c && Date.now() - c.at < maxAgeMs) return c;
  const r = await cg(`/onchain/networks/solana/tokens/${mint}?include=top_pools`, { tries: 1 });
  const a = r?.data?.attributes;
  if (!a) throw new Error('CoinGecko has no DEX data for this token');
  const liq = (r.included || []).filter(x => x.type === 'pool').reduce((sum, x) => sum + (Number(x.attributes?.reserve_in_usd) || 0), 0);
  const price = Number(a.price_usd), name = cleanText(a.name).slice(0, 40), symbol = cleanText(a.symbol).replace(/^\$/, '').toUpperCase().slice(0, 12);
  let why = null;
  if (a.coingecko_coin_id) why = 'listed';
  else if (!(price > 0)) why = 'noprice';
  else if (liq < MIN_DEX_LIQ_USD) why = 'thin';
  else if (!symbol || SPAM.test(name + ' ' + symbol)) why = 'spam';
  const img = typeof a.image_url === 'string' && /^https:\/\/assets\.geckoterminal\.com\/[A-Za-z0-9._\/-]{4,200}$/.test(a.image_url) ? a.image_url : null;
  const coin = { key: 'sol:' + mint, id: mint, name: name || symbol, symbol: symbol || '?', image: img ? '/api/img?u=' + encodeURIComponent(img) : null,
    price: price > 0 ? price : 0, updatedAt: new Date().toISOString(), rank: null, dex: true, liq: Math.round(liq), cgId: a.coingecko_coin_id || null };
  const out = { at: Date.now(), coin, why };
  dexCache.set(mint, out);
  if (dexCache.size > 500) dexCache.delete(dexCache.keys().next().value);
  return out;
}
// the row the army screen shows; a refused token comes back with blocked = the reason, so the player sees why
export function dexRow({ coin, why }) {
  const { cgId, ...pub } = coin;
  return why ? { ...pub, blocked: why } : pub;
}

export function publicCoin(m) {
  return { key: 'cg:' + m.id, id: m.id, name: m.name, symbol: m.symbol, image: m.image, price: m.price, updatedAt: m.updatedAt, rank: m.rank };
}

// ---------- Solana mint -> CoinGecko id (for wallet holdings) ----------
let mintCache = null;
export async function mintMap() {
  if (mintCache && Date.now() - mintCache.at < 24 * 3600e3) return mintCache.map;
  const f = path.join(DATA, 'coinlist.json');
  let list = null;
  if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 24 * 3600e3) {
    list = JSON.parse(fs.readFileSync(f, 'utf8'));
  } else {
    try {
      list = await cg('/coins/list?include_platform=true');
      // a broken 200 (not a list, or a short one) must never replace a good cached list for 24 h
      if (!Array.isArray(list) || list.length < 5000) throw new Error('CoinGecko coin list looks wrong');
      fs.mkdirSync(DATA, { recursive: true });                 // a fresh clone has no data/ yet
      fs.writeFileSync(f + '.tmp', JSON.stringify(list));
      fs.renameSync(f + '.tmp', f);
    } catch (e) {
      if (!fs.existsSync(f)) throw e;
      list = JSON.parse(fs.readFileSync(f, 'utf8'));   // older list is better than none
    }
  }
  const map = new Map();
  for (const c of list || []) {
    const mint = c.platforms && c.platforms.solana;
    if (mint && !map.has(mint)) map.set(mint, c.id);
  }
  map.set('So11111111111111111111111111111111111111112', 'solana');
  mintCache = { at: Date.now(), map };
  return map;
}

const RPC = () => process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';
const RPC_MAX_BYTES = 8 * 1024 * 1024; // a normal wallet is a few KB; program accounts can be gigabytes
async function rpc(method, params) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(RPC(), { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const reader = r.body.getReader();
    const chunks = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > RPC_MAX_BYTES) { ctl.abort(); throw new Error('This wallet holds too many token accounts to read'); }
      chunks.push(value);
    }
    let j;
    try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('Solana RPC error'); }
    if (j.error) throw new Error(j.error.code === 429 ? 'Solana RPC is busy, try again' : 'Solana RPC error');
    return j.result;
  } finally { clearTimeout(timer); }
}

export const USD_PER_DEPLOY = 1;
export const MAX_DEPLOYS_PER_COIN = 30;

// Read-only: what this wallet holds, priced by CoinGecko. Nothing is moved.
export async function holdings(wallet) {
  const programs = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
  const amounts = new Map();
  const lamports = await rpc('getBalance', [wallet, { commitment: 'confirmed' }]);
  if (lamports?.value > 0) amounts.set('So11111111111111111111111111111111111111112', lamports.value / 1e9);
  for (const programId of programs) {
    const res = await rpc('getTokenAccountsByOwner', [wallet, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    for (const acc of res?.value || []) {
      const info = acc.account?.data?.parsed?.info;
      const amt = Number(info?.tokenAmount?.uiAmount || 0);
      if (info?.mint && amt > 0) amounts.set(info.mint, (amounts.get(info.mint) || 0) + amt);
    }
  }
  // the 21,000-coin list is only needed for tokens other than SOL; if it cannot be loaded, SOL still counts
  const WSOL = 'So11111111111111111111111111111111111111112';
  let map = new Map([[WSOL, 'solana']]);
  if ([...amounts.keys()].some(m => m !== WSOL)) { try { map = await mintMap(); } catch { /* SOL only */ } }
  const byId = new Map();
  for (const [mint, amt] of amounts) {
    const id = map.get(mint);
    if (id) byId.set(id, { id, mint, amount: (byId.get(id)?.amount || 0) + amt });
  }
  const m = byId.size ? await markets([...byId.keys()], freshMs(), { staleOkMs: 3600e3 }) : {};
  const rows = [];
  for (const h of byId.values()) {
    const c = m[h.id];
    if (!c || !(c.price > 0)) continue;
    const usd = h.amount * c.price;
    rows.push({ ...publicCoin(c), amount: h.amount, usd: Math.round(usd * 100) / 100, deploys: Math.min(MAX_DEPLOYS_PER_COIN, Math.floor(usd / USD_PER_DEPLOY)) });
  }
  rows.sort((a, b) => b.usd - a.usd);
  return rows;
}
