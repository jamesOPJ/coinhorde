// Daily boss: the coin CoinGecko lists first under Trending that day becomes the raid boss.
// Its price is locked once for the whole UTC day, so every player fights the same boss.
import fs from 'node:fs';
import path from 'node:path';
import * as px from './prices.mjs';
import * as sim from './sim.mjs';

const STABLE = /^(usdt|usdc|dai|fdusd|tusd|usde|usds|pyusd|busd|usdd|frax|gusd|lusd|eurc|eurt|xaut|paxg|usd0|rlusd|usdg)$/i;
const SKIP_NAME = /wrapped|staked|bridged|\bstable|tokenized|^usd|usd$/i;   // copies of another coin make dull bosses
const REPEAT_DAYS = 7;
const SCORES_KEPT = 20000;   // every raid score of the day, for "you beat X% of today's raids"
// medals: share of the boss's HP taken down, gold = the kill
export function medalFor(dealt, killed) { return killed ? 'gold' : dealt >= sim.BOSS.hp * 0.6 ? 'silver' : dealt >= sim.BOSS.hp * 0.3 ? 'bronze' : null; }
const FALLBACK = ['solana', 'bitcoin', 'bonk', 'dogwifcoin', 'jupiter-exchange-solana'];
const TOP_N = 20;

let DIR = null;
let today = null;          // { day, coin, name, symbol, image, price, priceAt, stats, source }
let picking = null, pickFailAt = 0;
let board = null;          // { day, best: { wallet: { score, dealt, killed, at, name } }, world: { dealt, runs } }

export function initBoss(dataDir) {
  DIR = path.join(dataDir, 'boss');
  fs.mkdirSync(DIR, { recursive: true });
}
const dayKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
const file = (day, kind) => path.join(DIR, `${day}.${kind}.json`);
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function writeJson(f, v) { fs.writeFileSync(f + '.tmp', JSON.stringify(v)); fs.renameSync(f + '.tmp', f); }

// one /search/trending call per day (plus one /coins/markets for the price), cached on disk
export async function todayBoss() {
  const day = dayKey();
  if (today?.day === day) return today;
  const saved = readJson(file(day, 'boss'));
  if (saved?.price > 0) return (today = saved);
  if (picking) return picking;
  if (Date.now() - pickFailAt < 60e3) throw new Error('No boss yet, try again in a minute');
  picking = (async () => {
    let ids = [], source = 'trending', trendRank = new Map();
    for (let attempt = 0; attempt < 3 && !ids.length; attempt++) try {
      if (attempt) await new Promise(r => setTimeout(r, 15000));      // a brief CoinGecko hiccup should not cost the whole day
      const tr = await px.cg('/search/trending', { tries: 2 });
      ids = (tr?.coins || []).map(c => c.item).filter(i => i && /^[a-z0-9-]{1,90}$/.test(i.id) && !STABLE.test(i.symbol || '') && !SKIP_NAME.test(i.name || '')).map(i => i.id);
      trendRank = new Map(ids.map((id, i) => [id, i + 1]));
    } catch { /* fall back below */ }
    const recent = new Set();
    for (let i = 1; i <= REPEAT_DAYS; i++) { const b = readJson(file(dayKey(Date.now() - i * 864e5), 'boss')); if (b?.coin) recent.add(b.coin.slice(3)); }
    ids = ids.filter(id => !recent.has(id));
    if (!ids.length) { ids = FALLBACK.filter(id => !recent.has(id)); source = 'fallback'; }
    if (!ids.length) { ids = FALLBACK; source = 'fallback'; }
    const m = await px.markets(ids.slice(0, 15), 10 * 60e3, { staleOkMs: 6 * 3600e3 });
    const pickId = ids.find(id => m[id]?.price > 0);
    if (!pickId) throw new Error('No boss price today');
    const c = m[pickId];
    const boss = { day, coin: 'cg:' + c.id, name: c.name, symbol: c.symbol, image: c.image, price: c.price, priceAt: c.updatedAt, source, trendRank: trendRank.get(c.id) || null, stats: sim.bossStats(c.price), hp: sim.BOSS.hp };
    writeJson(file(day, 'boss'), boss);
    return (today = boss);
  })().catch(e => { pickFailAt = Date.now(); throw e; }).finally(() => { picking = null; });
  return picking;
}

function loadBoard(day) {
  if (board?.day === day) return board;
  if (board) flushSync();            // a new day: save the old board before switching
  board = readJson(file(day, 'scores')) || { day, best: {}, world: { dealt: 0, runs: 0, kills: 0 }, legions: {}, all: [] };
  board.day = day; board.legions ||= {}; board.all ||= [];
  return board;
}

// called once per finished raid (server-side sim result, never a client number)
// byCoin: { 'cg:bonk': damage } for this raid; every raid counts for the world and coin totals, guests too
let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const b = board; if (!b) return;
    fs.promises.writeFile(file(b.day, 'scores') + '.tmp', JSON.stringify(b)).then(() => fs.promises.rename(file(b.day, 'scores') + '.tmp', file(b.day, 'scores'))).catch(e => console.log('boss scores save failed', e.message));
  }, 2000);
  saveTimer.unref?.();
}
export function flushSync() {
  if (!board) return;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try { writeJson(file(board.day, 'scores'), board); } catch { }
}
export function recordRaid({ day, wallet, name, score, dealt, killed, byCoin = {} }) {
  const b = loadBoard(day);
  // share of today's earlier raids this one beat (ties count half)
  const below = b.all.filter(x => x < score).length, same = b.all.filter(x => x === score).length;
  const beat = b.all.length ? Math.round((below + same / 2) / b.all.length * 100) : 100;
  if (b.all.length < SCORES_KEPT) b.all.push(score);
  b.world.dealt += dealt; b.world.runs++; if (killed) b.world.kills++;
  for (const [coin, v] of Object.entries(byCoin)) {
    const l = b.legions[coin] || (b.legions[coin] = { dealt: 0, raids: 0 });
    l.dealt = Math.round(l.dealt + v.dealt); l.raids++; l.symbol = v.symbol; l.image = v.image;
  }
  let rank = null, best = false;
  if (wallet) {
    const prev = b.best[wallet];
    if (!prev || score > prev.score) { b.best[wallet] = { score, dealt, killed: !!killed, at: Date.now(), name }; best = true; }
    const sorted = Object.entries(b.best).sort((x, y) => y[1].score - x[1].score);
    rank = sorted.findIndex(([w]) => w === wallet) + 1;
  }
  lb = null; scheduleSave();
  return { rank, best, beat, raids: b.all.length, medal: medalFor(dealt, killed) };
}

let lb = null, yCache = null;
export function leaderboard(wallet) {
  const day = dayKey();
  const b = loadBoard(day);
  if (!lb || lb.day !== day || Date.now() - lb.at > 3000) {
    const sorted = Object.entries(b.best).sort((x, y) => y[1].score - x[1].score);
    const legions = Object.entries(b.legions).sort((x, y) => y[1].dealt - x[1].dealt).slice(0, 10).map(([coin, l]) => ({ coin, ...l }));
    if (!yCache || yCache.day !== day) {
      const yd = dayKey(Date.now() - 864e5), y = readJson(file(yd, 'scores')), yb = readJson(file(yd, 'boss'));
      const yTop = y ? Object.entries(y.best).sort((p, q) => q[1].score - p[1].score)[0] : null;
      yCache = { day, v: yb ? { symbol: yb.symbol, image: yb.image, champion: yTop ? { wallet: yTop[0], score: yTop[1].score, killed: yTop[1].killed } : null, world: y?.world || null } : null };
    }
    lb = { day, at: Date.now(), sorted, legions, top: sorted.slice(0, TOP_N).map(([w, r]) => ({ wallet: w, score: r.score, killed: r.killed })) };
  }
  const { sorted, top, legions } = lb, yesterday = yCache.v;
  const i = wallet ? sorted.findIndex(([w]) => w === wallet) : -1;
  return { day, top, players: sorted.length, world: b.world, legions, yesterday, me: i >= 0 ? { rank: i + 1, ...sorted[i][1] } : null };
}
