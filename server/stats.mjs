// Real-use counter: how many different devices played each UTC day, how many battles of each kind, and how many
// came back on a later day. No IPs or wallet addresses are stored: each browser keeps a random id (cw.pid) and the
// server keeps only its hash. The author's own devices (#author on the URL), headless browsers and local
// connections are not counted.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

let FILE = null, S = { days: {}, seen: {} }, dirty = false;
const day = () => new Date().toISOString().slice(0, 10);

export function initStats(dataDir) {
  FILE = path.join(dataDir, 'stats.json');
  try { S = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { }
  S.days ||= {}; S.seen ||= {};
  setInterval(flush, 10000).unref();
}
export function flush() {
  if (!dirty || !FILE) return;
  try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(S)); fs.renameSync(FILE + '.tmp', FILE); dirty = false; } catch { }
}

const LOCAL = /^(127\.|::1$|::ffff:127\.)/;
// who: { pid, author, headless, ip } from the hello message; returns a hashed id, or null when not counted
export function playerKey(who) {
  if (!who || who.author || who.headless || (process.env.CW_STATS_LOCAL !== '1' && LOCAL.test(who.ip || ''))) return null;
  const pid = typeof who.pid === 'string' && /^[a-f0-9]{16,64}$/.test(who.pid) ? who.pid : null;
  if (!pid) return null;
  return crypto.createHash('sha256').update('cw-player:' + pid).digest('hex').slice(0, 20);
}

// a battle that got past READY (counted once per human side)
export function countBattle(key, kind, wallet) {
  if (!key) return;
  const d = day(), D = (S.days[d] ||= { players: 0, returning: 0, battles: 0, practice: 0, raids: 0, cup: 0, duel: 0, wallets: 0, ids: [], w: [] });
  D.battles++; D[kind] = (D[kind] || 0) + 1;
  if (!D.ids.includes(key)) {
    D.ids.push(key); D.players++;
    const first = S.seen[key];
    if (first && first < d) D.returning++;
    if (!first) S.seen[key] = d;
  }
  if (wallet) { const wk = crypto.createHash('sha256').update('cw-wallet:' + wallet).digest('hex').slice(0, 20); if (!D.w.includes(wk)) { D.w.push(wk); D.wallets++; } }
  dirty = true;
}

// public numbers only (no ids)
export function summary() {
  const days = Object.keys(S.days).sort().map(d => { const { ids, w, ...n } = S.days[d]; return { day: d, ...n }; });
  const devices = Object.keys(S.seen).length;
  const back = Object.keys(S.seen).filter(k => Object.values(S.days).filter(D => D.ids.includes(k)).length > 1).length;
  return { since: days[0]?.day || null, devices, cameBack: back, battles: days.reduce((a, x) => a + x.battles, 0), days,
    note: 'Different browsers that played a battle past READY. The author\'s devices, headless browsers and local runs are not counted.' };
}
