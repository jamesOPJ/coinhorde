import * as sim from '../sim.mjs';
import { makeBot } from '../bot.mjs';
import { TS, STAGE_W, TOP_H, ARENA_H, HUD_H, STAGE_H, C, FONT, view, setLayout, setupCanvas, stageTransform, toStage, stageToCss, layer, rr, panel, text, measure, fitText, loadFonts, drawToken, drawGear, fireIcon, fx, burst, floatNum, stepFx, drawFx, imgReady } from './gfx.js';
import { loadSounds, unlock, play, setMuted, audio } from './audio.js';
import { t, tServer, lang, setLang } from './i18n.js';
import { panelsMyMvp, panelsReset, panelsEnd, panelsUnits, panelsEvents, panelsFrame } from './panels.js';

// ---------------------------------------------------------------- state
const S = {
  screen: 'boot', boot: { done: 0, total: 1 },
  defaults: null, pool: [], coinMeta: new Map(),
  deck: loadDeck(), slot: 0, tab: 'popular', search: { q: '', rows: [], busy: false, err: '' }, listScroll: 0,
  boss: { data: null, loading: false, at: 0 },
  wallet: { token: localStorage.getItem('cw.token') || null, address: localStorage.getItem('cw.wallet') || null, coins: null, busy: false },
  ws: null, wsReady: false, room: null, pendingJoin: new URLSearchParams(location.search).get('room'),
  match: null, result: null, toast: null, modal: null, capture: true,
};
const ui = { buttons: [], focus: 0, pressed: null, hoverId: null };
const CLASS_SKIN = { knight: 'steel', archer: 'green', mage: 'purple', golem: 'wood', swarm: 'teal', fireball: 'orange' };
const BASE_R = { knight: 12, archer: 10, mage: 11, golem: 19, swarm: 7.5 };

function loadDeck() { try { const d = JSON.parse(localStorage.getItem('cw.deck')); if (Array.isArray(d) && d.length === 4) return d; } catch { } return null; }
function saveDeck() { localStorage.setItem('cw.deck', JSON.stringify(S.deck)); }
function toast(msg, ms = 2600) { S.toast = { msg, until: performance.now() + ms }; }

const cv = document.getElementById('game');
setupCanvas(cv);
(function pageBackground() {
  const c = document.createElement('canvas'); c.width = 240; c.height = 240;
  const x = c.getContext('2d'); x.fillStyle = '#2f6b37'; x.fillRect(0, 0, 240, 240);
  const r = rand(5);
  for (let i = 0; i < 26; i++) { const px = r() * 240, py = r() * 240, rr2 = 10 + r() * 8; for (const ox of [-240, 0, 240]) for (const oy of [-240, 0, 240]) tree(x, px + ox, py + oy, rr2); }
  x.fillStyle = 'rgba(10,8,30,0.35)'; x.fillRect(0, 0, 240, 240);
  document.body.style.background = `#2f6b37 url(${c.toDataURL('image/png')}) repeat`;
})();
let ctx = view.ctx;

// ---------------------------------------------------------------- boot
async function boot() {
  const jobs = [
    () => loadFonts(),
    () => fetch('/api/defaults').then(r => r.json()).then(d => {
      S.defaults = d; S.pool = d.pool || [];
      for (const c of S.pool) S.coinMeta.set(c.key, c);
      if (!S.deck) S.deck = d.deck.map(c => ({ ...c }));
    }),
  ];
  S.boot.total = jobs.length + 16;
  const tick = () => { S.boot.done++; };
  await Promise.all([...jobs.map(j => j().then(tick, e => { tick(); console.warn(e); })), loadSounds(tick)]);
  if (!S.defaults) { S.screen = 'offline'; return; }
  loadBoss();
  await refreshDeckMeta();
  startAttract();
  connect();
  S.screen = 'title';
  if (S.wallet.token) loadHoldings(true);
}
async function refreshDeckMeta() {
  const missing = S.deck.map(c => c.coin).filter(k => !S.coinMeta.has(k));
  if (!missing.length) return;
  try { const r = await (await fetch('/api/coins?keys=' + encodeURIComponent(missing.join(',')))).json(); for (const c of r.coins || []) S.coinMeta.set(c.key, c); } catch { }
}

// ---------------------------------------------------------------- network
// a random id per browser for the public player count (/api/stats); the author's own devices opt out with #author
function playerTag() {
  let pid = null, author = false;
  try {
    if (location.hash === '#author') { localStorage.setItem('cw.author', '1'); history.replaceState(null, '', location.pathname + location.search); setTimeout(() => toast('This device is not counted in player stats', 4000), 1500); }
    author = localStorage.getItem('cw.author') === '1';
    pid = localStorage.getItem('cw.pid');
    if (!pid) { pid = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('cw.pid', pid); }
  } catch { }
  return { pid, author, headless: !!navigator.webdriver };
}
function connect() {
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  S.ws = ws;
  ws.onopen = () => {
    S.wsReady = true;
    ws.send(JSON.stringify({ t: 'hello', token: S.wallet.token, ...playerTag() }));
    if (S.pendingJoin) { const code = S.pendingJoin; S.pendingJoin = null; joinRoom(code); }
  };
  ws.onclose = () => {
    S.wsReady = false;
    if (S.match && !S.result) { S.result = { winner: null, reason: 'disconnected' }; S.screen = 'result'; }
    setTimeout(connect, 2000);
  };
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
}
function wsSend(o) { if (o.t === 'play') S.lockCancelled = false; if (S.ws && S.wsReady) { S.ws.send(JSON.stringify(o)); return true; } toast(t('toast.connecting')); return false; }
const DENY = { 'outside your half': 'deny.half', 'not enough energy': 'deny.energy', 'no coins left': 'deny.coins', 'not started': 'deny.start' };
function onMsg(m) {
  if (m.t === 'hello') { if (S.wallet.token && !m.wallet) { S.wallet.token = null; localStorage.removeItem('cw.token'); } }
  else if (m.t === 'err') {
    toast(tServer(m.msg), 3500); play('deny');
    if (m.needCoin) { if (S.cupLast) S.armyFor = S.cupLast; S.armyFrom = null; S.screen = 'army'; return; }
    if (S.screen === 'locking' || S.screen === 'cupQueue') { S.screen = S.cupLast && S.screen === 'cupQueue' ? 'cups' : S.room ? 'lobby' : 'army'; if (S.screen === 'army') S.armyFrom = S.lastPlay === 'boss' ? 'boss' : null; }
  }
  else if (m.t === 'cupQueue') { S.cupQ = { cup: m.cup, until: performance.now() + m.waitMs, deploys: m.deploys, symbol: m.symbol, coin: S.cupLast?.coin }; S.screen = 'cupQueue'; }
  else if (m.t === 'room') { S.room = { code: m.code, mode: m.mode }; S.screen = 'lobby'; }
  else if (m.t === 'locking') { S.screen = 'locking'; }
  else if (m.t === 'start') { if (S.lockCancelled) { S.lockCancelled = false; wsSend({ t: 'leave' }); return; } startBattle(m); }
  else if (m.t === 'ready') { if (S.match) S.match.readyFlags[m.side] = true; }
  else if (m.t === 'go') { if (S.match) { S.match.phase = 'countdown'; S.match.goAt = performance.now(); S.match.startIn = m.startIn; play('start'); } }
  else if (m.t === 's') onSnap(m);
  else if (m.t === 'deny') { play('deny'); toast(DENY[m.msg] ? t(DENY[m.msg]) : m.msg, 1400); }
  else if (m.t === 'end') endBattle(m);
  else if (m.t === 'cancelled') { if (S.match) { S.match = null; S.screen = 'title'; toast(t('toast.oppCancelled')); } }
}
// the computer's level follows the player: 2 wins in a row -> one level up, 2 losses -> one down
const botLv = () => Math.min(3, Math.max(1, Number(localStorage.getItem('cw.botLevel')) || 1));
function noteBotResult(won, lost) {
  let lv = botLv(), st = Number(localStorage.getItem('cw.botStreak')) || 0, change = 0;
  if (won) st = Math.max(0, st) + 1; else if (lost) st = Math.min(0, st) - 1; else return 0;
  if (st >= 2 && lv < 3) { lv++; st = 0; change = 1; } else if (st <= -2 && lv > 1) { lv--; st = 0; change = -1; }
  localStorage.setItem('cw.botLevel', lv); localStorage.setItem('cw.botStreak', st);
  return change;
}
function playVsBot() { unlock(); play('click'); if (deckHasRepeat()) { S.screen = 'army'; toast(tServer('Each card must be different: change the class or the coin of the repeated card'), 3000); return; } if (wsSend({ t: 'play', vs: 'bot', mode: 'practice', deck: S.deck, capture: S.capture, level: botLv() })) { S.room = null; S.lastPlay = 'bot'; S.screen = 'locking'; } }
function createRoom(mode) {
  if (mode === 'wallet' && !S.wallet.token) { toast(t('toast.walletFirst')); return; }
  wsSend({ t: 'play', vs: 'create', mode, deck: S.deck, capture: S.capture });
}
function joinRoom(code) { S.room = { code, joining: true }; S.screen = 'lobby'; wsSend({ t: 'play', vs: 'join', code, deck: S.deck, mode: 'practice' }); }

// ---------------------------------------------------------------- wallet (Solana)
function phantom() { return window.phantom?.solana || (window.solana?.isPhantom ? window.solana : null); }
async function connectWallet() {
  unlock(); play('click');
  const p = phantom();
  if (!p) {
    if (/iPhone|iPad|Android/i.test(navigator.userAgent)) { location.href = 'https://phantom.app/ul/browse/' + encodeURIComponent(location.href) + '?ref=' + encodeURIComponent(location.origin); return; }
    toast(t('toast.phantom'), 3500); return;
  }
  try {
    S.wallet.busy = true;
    const res = await p.connect();
    const wallet = res.publicKey.toString();
    const { nonce } = await (await fetch('/api/nonce')).json();
    const tpl = (await (await fetch('/api/sign-message')).json()).template;
    const msg = tpl.replace('{wallet}', wallet).replace('{nonce}', nonce);
    const signed = await p.signMessage(new TextEncoder().encode(msg), 'utf8');
    const sig = btoa(String.fromCharCode(...signed.signature));
    const r = await (await fetch('/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet, nonce, signature: sig }) })).json();
    if (!r.token) throw new Error(r.error || 'Sign-in failed');
    S.wallet.token = r.token; S.wallet.address = wallet;
    localStorage.setItem('cw.token', r.token); localStorage.setItem('cw.wallet', wallet);
    if (S.ws) S.ws.close();
    await loadHoldings();
    S.tab = 'wallet';
  } catch (e) { toast(e.message?.includes('User rejected') ? t('toast.cancelled') : (e.message || 'Wallet error'), 3000); }
  finally { S.wallet.busy = false; }
}
async function loadHoldings(quiet) {
  try {
    const r = await fetch('/api/holdings', { headers: { authorization: 'Bearer ' + S.wallet.token } });
    if (r.status === 401) { S.wallet.token = null; localStorage.removeItem('cw.token'); return; }
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    S.wallet.coins = j.coins || [];
    for (const c of S.wallet.coins) S.coinMeta.set(c.key, c);
  } catch { if (!quiet) toast(t('toast.walletRead')); }
}

// ---------------------------------------------------------------- scenery (prerendered at device resolution)
let arenaLayer = null, arenaLandLayer = null, backLayer = null, sceneGen = -1;
function rand(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let q = a; q = Math.imul(q ^ (q >>> 15), q | 1); q ^= q + Math.imul(q ^ (q >>> 7), q | 61); return ((q ^ (q >>> 14)) >>> 0) / 4294967296; }; }
function bush(x, px, py, r, c1 = '#3f9a45', c2 = '#2c7a35') {
  for (const [dx, dy, s] of [[-0.6, 0.1, 0.75], [0.6, 0.1, 0.75], [0, -0.35, 0.9], [0, 0.2, 0.85]]) {
    x.beginPath(); x.arc(px + dx * r, py + dy * r, r * s, 0, Math.PI * 2); x.fillStyle = C.ink; x.fill();
  }
  for (const [dx, dy, s] of [[-0.6, 0.1, 0.65], [0.6, 0.1, 0.65], [0, -0.35, 0.8], [0, 0.2, 0.75]]) {
    const g = x.createLinearGradient(0, py - r, 0, py + r); g.addColorStop(0, c1); g.addColorStop(1, c2);
    x.beginPath(); x.arc(px + dx * r, py + dy * r, r * s, 0, Math.PI * 2); x.fillStyle = g; x.fill();
  }
  x.beginPath(); x.arc(px - r * 0.2, py - r * 0.5, r * 0.25, 0, Math.PI * 2); x.fillStyle = 'rgba(255,255,255,0.25)'; x.fill();
}
function tree(x, px, py, r) {
  x.beginPath(); x.ellipse(px + r * 0.3, py + r * 0.9, r * 0.9, r * 0.35, 0, 0, Math.PI * 2); x.fillStyle = 'rgba(0,0,0,0.22)'; x.fill();
  x.fillStyle = '#6b4424'; x.fillRect(px - r * 0.15, py, r * 0.3, r * 0.8);
  bush(x, px, py - r * 0.2, r, '#4fb055', '#2a7a34');
}
function buildScenery() {
  sceneGen = view.gen;
  const [a, x] = layer(STAGE_W, ARENA_H);
  const r = rand(7);
  const g = x.createLinearGradient(0, 0, 0, ARENA_H); g.addColorStop(0, '#74cc6d'); g.addColorStop(0.5, '#66bf63'); g.addColorStop(1, '#74cc6d');
  x.fillStyle = g; x.fillRect(0, 0, STAGE_W, ARENA_H);
  for (let ty = 0; ty < 32; ty++) for (let tx = 0; tx < 18; tx++) if ((tx + ty) % 2 === 0) { x.fillStyle = 'rgba(255,255,255,0.045)'; x.fillRect(tx * TS, ty * TS, TS, TS); }
  for (let i = 0; i < 380; i++) {
    const px = r() * STAGE_W, py = r() * ARENA_H;
    x.strokeStyle = r() < 0.5 ? 'rgba(40,110,45,0.45)' : 'rgba(170,230,140,0.5)'; x.lineWidth = 1;
    x.beginPath(); x.moveTo(px - 2, py); x.lineTo(px, py - 3); x.lineTo(px + 2, py); x.stroke();
  }
  const lx = 6.7 * TS, lw = 4.6 * TS, ly = 3.9 * TS, lh = 24.2 * TS;
  rr(x, lx - 2, ly - 2, lw + 4, lh + 4, 18); x.fillStyle = 'rgba(90,70,40,0.35)'; x.fill();
  rr(x, lx, ly, lw, lh, 16);
  const pg = x.createLinearGradient(lx, 0, lx + lw, 0); pg.addColorStop(0, '#d9b57a'); pg.addColorStop(0.5, '#ecd29e'); pg.addColorStop(1, '#d9b57a');
  x.fillStyle = pg; x.fill();
  for (let i = 0; i < 70; i++) { x.beginPath(); x.ellipse(lx + 6 + r() * (lw - 12), ly + 6 + r() * (lh - 12), 1.5 + r() * 2, 1 + r() * 1.5, 0, 0, Math.PI * 2); x.fillStyle = r() < 0.5 ? 'rgba(150,115,70,0.45)' : 'rgba(255,245,220,0.5)'; x.fill(); }
  x.setLineDash([8, 6]); x.lineWidth = 2; x.strokeStyle = 'rgba(255,255,255,0.55)';
  x.beginPath(); x.moveTo(0, 16 * TS); x.lineTo(STAGE_W, 16 * TS); x.stroke(); x.setLineDash([]);
  for (let i = 0; i < 46; i++) {
    const px = r() * STAGE_W, py = 3 * TS + r() * 26 * TS;
    if (px > lx - 10 && px < lx + lw + 10) continue;
    if (Math.abs(py - 16 * TS) < 10) continue;
    const col = ['#ffffff', '#ffe066', '#ff8fb1', '#b9a6ff'][Math.floor(r() * 4)];
    for (let k = 0; k < 5; k++) { const an = k / 5 * Math.PI * 2; x.beginPath(); x.arc(px + Math.cos(an) * 2.2, py + Math.sin(an) * 2.2, 1.6, 0, Math.PI * 2); x.fillStyle = col; x.fill(); }
    x.beginPath(); x.arc(px, py, 1.3, 0, Math.PI * 2); x.fillStyle = '#ffb300'; x.fill();
  }
  for (const [px, py, rr2] of [[14, 80, 11], [346, 120, 12], [16, 300, 10], [344, 360, 11], [12, 520, 12], [348, 560, 10], [40, 240, 8], [322, 430, 8]]) bush(x, px, py, rr2);
  arenaLayer = a;
  const [al, xl] = layer(640, 360);
  xl.transform(0, 1, -1, 0, 640, 0); xl.drawImage(a, 0, 0, STAGE_W, ARENA_H);
  arenaLandLayer = al;
  // Around the field: the same meadow continues to the screen edges (phones fill the whole screen),
  // with a row of bushes marking where the battlefield ends.
  const bw = (view.R - view.L), bh = (view.B - view.T);
  const [b, y] = layer(bw, bh);
  y.save(); y.translate(-view.L, -view.T);           // draw in stage units
  const mg = y.createLinearGradient(0, TOP_H, 0, TOP_H + ARENA_H); mg.addColorStop(0, '#74cc6d'); mg.addColorStop(0.5, '#66bf63'); mg.addColorStop(1, '#74cc6d');
  y.fillStyle = mg; y.fillRect(view.L, view.T, bw, bh);
  for (let ty = Math.floor((view.T - TOP_H) / TS); ty * TS + TOP_H < view.B; ty++) for (let tx = Math.floor(view.L / TS); tx * TS < view.R; tx++) {
    if (((tx + ty) % 2 + 2) % 2 === 0) { y.fillStyle = 'rgba(255,255,255,0.045)'; y.fillRect(tx * TS, TOP_H + ty * TS, TS, TS); }
  }
  const r2 = rand(11);
  for (let i = 0; i < bw * bh / 330; i++) {
    const px = view.L + r2() * bw, py = view.T + r2() * bh;
    y.strokeStyle = r2() < 0.5 ? 'rgba(40,110,45,0.45)' : 'rgba(170,230,140,0.5)'; y.lineWidth = 1;
    y.beginPath(); y.moveTo(px - 2, py); y.lineTo(px, py - 3); y.lineTo(px + 2, py); y.stroke();
  }
  for (let i = 0; i < bw * bh / 1400; i++) {
    const px = view.L + r2() * bw, py = view.T + r2() * bh;
    if (px > -22 && px < STAGE_W + 22) continue;
    if (r2() < 0.55) tree(y, px, py, 8 + r2() * 6); else bush(y, px, py, 6 + r2() * 4);
  }
  if (view.L < -4 || view.R > STAGE_W + 4) {
    for (let py = TOP_H + 6; py < TOP_H + ARENA_H; py += 13) { bush(y, -7, py, 6.5, '#4fa84f', '#2d7b36'); bush(y, STAGE_W + 7, py + 6, 6.5, '#4fa84f', '#2d7b36'); }
  }
  y.restore();
  backLayer = b;
}

// ---------------------------------------------------------------- world rendering
const vis = new Map();
const AY = TOP_H;
// Battle geometry. Portrait (phones, menus): own castle at the bottom. Landscape (wide screens): own castle on the left.
const GEOM = {
  port: { land: false, W: STAGE_W, H: STAGE_H, AW: STAGE_W, AH: ARENA_H },
  land: { land: true, W: 640, H: 560, AW: 640, AH: 360 },
};
let G = GEOM.port;
function W2S(x, y, flip) {
  if (G.land) return flip ? [y * TS, AY + (18 - x) * TS] : [(32 - y) * TS, AY + x * TS];
  return flip ? [(18 - x) * TS, AY + (32 - y) * TS] : [x * TS, AY + y * TS];
}
function cardOf(cards, owner, idx) { return cards?.[owner]?.[idx]; }
function unitRadius(cls, level) { return BASE_R[cls] * (0.82 + 0.4 * (level ?? 0.5)); }

function drawCastle(side, w, now) {
  const bp = sim.BASE_POS[side];
  const [bx, by] = W2S(bp.x, bp.y, w.flip);
  const mine = w.mySide === undefined ? side === 0 : side === w.mySide;
  const hp = w.bases[side], frac = Math.max(0, hp / sim.BASE.hp);
  const col = mine ? [C.blue, C.blue2] : [C.red, C.red2];
  const ck = `${mine ? 1 : 0}|${hp <= 0 ? 1 : 0}|${view.gen}`;
  let body = castleCache.get(ck);
  if (!body) {
    const [c, x2] = layer(84, 110);
    const saved = ctx; ctx = x2;
    castleBody(42, 72, col, hp <= 0);
    ctx = saved;
    body = c; castleCache.set(ck, body);
  }
  ctx.drawImage(body, bx - 42, by - 72, 84, 110);
  ctx.save();
  const wv = Math.sin(now / 180 + side) * 2;
  ctx.beginPath(); ctx.moveTo(bx + 1, by - 62); ctx.quadraticCurveTo(bx + 8, by - 64 + wv, bx + 15, by - 60 + wv); ctx.lineTo(bx + 1, by - 54); ctx.closePath(); ctx.fillStyle = col[0]; ctx.fill(); ctx.lineWidth = 1.3; ctx.strokeStyle = C.ink; ctx.stroke();
  const bw = 66, yy = mine || G.land ? by + 36 : by - 78;
  rr(ctx, bx - bw / 2 - 2, yy - 2, bw + 4, 14, 7); ctx.fillStyle = C.ink; ctx.fill();
  rr(ctx, bx - bw / 2, yy, bw, 10, 5); ctx.fillStyle = '#3b3160'; ctx.fill();
  if (frac > 0) { rr(ctx, bx - bw / 2, yy, Math.max(10, bw * frac), 10, 5); ctx.fillStyle = mine ? '#6fb1ff' : '#ff6b77'; ctx.fill(); }
  text(ctx, String(Math.max(0, Math.round(hp))), bx, yy + 5, { size: 10, align: 'center', strokeW: 2.5 });
  ctx.restore();
}
const castleCache = new Map();
function castleBody(bx, by, col, dead) {
  ctx.save();
  ctx.beginPath(); ctx.ellipse(bx + 4, by + 30, 38, 10, 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fill();
  rr(ctx, bx - 34, by - 18, 68, 48, 9); ctx.fillStyle = C.ink; ctx.fill();
  const sg = ctx.createLinearGradient(0, by - 18, 0, by + 30); sg.addColorStop(0, '#d9d4ea'); sg.addColorStop(1, '#8e88aa');
  rr(ctx, bx - 32, by - 16, 64, 44, 7); ctx.fillStyle = sg; ctx.fill();
  ctx.strokeStyle = 'rgba(60,50,90,0.35)'; ctx.lineWidth = 1;
  for (let row = 0; row < 4; row++) for (let c = 0; c < 5; c++) { const ox = (row % 2) * 6; ctx.strokeRect(bx - 30 + c * 12 + ox, by - 12 + row * 10, 12, 10); }
  for (let c = 0; c < 6; c++) { rr(ctx, bx - 33 + c * 12, by - 24, 9, 9, 2); ctx.fillStyle = C.ink; ctx.fill(); rr(ctx, bx - 32 + c * 12, by - 23, 7, 7, 2); ctx.fillStyle = '#e8e4f4'; ctx.fill(); }
  ctx.beginPath(); ctx.arc(bx, by - 18, 16, 0, Math.PI * 2); ctx.fillStyle = C.ink; ctx.fill();
  ctx.beginPath(); ctx.arc(bx, by - 18, 14, 0, Math.PI * 2); ctx.fillStyle = '#bdb6d6'; ctx.fill();
  ctx.beginPath(); ctx.moveTo(bx - 17, by - 20); ctx.lineTo(bx, by - 46); ctx.lineTo(bx + 17, by - 20); ctx.closePath();
  const rg = ctx.createLinearGradient(bx - 17, 0, bx + 17, 0); rg.addColorStop(0, col[0]); rg.addColorStop(1, col[1]);
  ctx.fillStyle = rg; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = C.ink; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(bx, by - 46); ctx.lineTo(bx, by - 62); ctx.lineWidth = 2; ctx.strokeStyle = C.ink; ctx.stroke();
  if (dead) { ctx.fillStyle = 'rgba(30,20,40,0.55)'; rr(ctx, bx - 36, by - 64, 72, 96, 10); ctx.fill(); }
  ctx.restore();
}

function drawWorld(now, w) {
  if (sceneGen !== view.gen) buildScenery();
  const sh = fx.shake > 0 ? (Math.random() - 0.5) * fx.shake : 0;
  ctx.save(); ctx.translate(sh, sh * 0.6);
  ctx.drawImage(G.land ? arenaLandLayer : arenaLayer, 0, AY, G.AW, G.AH);
  drawCastle(0, w, now); if (w.boss) drawBossBody(w, now); else drawCastle(1, w, now);
  if (w.bossLive?.slam) drawSlamWarning(w, now);
  for (const sp of w.spells || []) {
    const [x, y] = W2S(sp[1], sp[2], w.flip);
    const mine = w.mySide === undefined ? sp[0] === 0 : sp[0] === w.mySide;
    ctx.beginPath(); ctx.arc(x, y, sp[3] * TS, 0, Math.PI * 2);
    ctx.fillStyle = mine ? 'rgba(255,213,74,0.15)' : 'rgba(255,77,90,0.15)'; ctx.fill();
    ctx.setLineDash([6, 4]); ctx.lineWidth = 2; ctx.strokeStyle = mine ? C.gold : C.red; ctx.stroke(); ctx.setLineDash([]);
    const left = Math.max(0, sp[4]) / sim.SPELL_DELAY;
    fireIcon(ctx, x + left * 60, y - left * 140, 9, now);
  }
  const us = w.units.map(u => [u, W2S(u.x, u.y, w.flip)[1]]).sort((a, b) => a[1] - b[1]).map(a => a[0]);
  for (const u of us) {
    const card = cardOf(w.cards, u.owner, u.idx);
    let [x, y] = W2S(u.x, u.y, w.flip);
    const v = vis.get(u.id) || {};
    const r = unitRadius(u.cls, card?.stats?.level);
    const moving = v.moving && now - v.movedAt < 200;
    const mine = w.mySide === undefined ? u.side === 0 : u.side === w.mySide;
    const fly = u.cls === 'swarm';
    if (v.lungeUntil > now && v.lx !== undefined) { const k = (v.lungeUntil - now) / 140; x += v.lx * 4 * k; y += v.ly * 4 * k; }
    const bob = moving ? Math.abs(Math.sin(now / 110 + u.id)) * 2.5 : fly ? Math.sin(now / 160 + u.id) * 2 : 0;
    const drop = u.deploying ? 10 : 0;
    const lift = (fly ? 8 : 0) + bob + drop;
    ctx.beginPath(); ctx.ellipse(x, y + r * 0.75, r * 0.95, r * 0.35, 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fill();
    ctx.beginPath(); ctx.ellipse(x, y + r * 0.75, r * 1.05, r * 0.42, 0, 0, Math.PI * 2); ctx.lineWidth = 2; ctx.strokeStyle = mine ? 'rgba(61,139,255,0.9)' : 'rgba(255,77,90,0.9)'; ctx.stroke();
    ctx.globalAlpha = u.deploying ? 0.6 : 1;
    const cy = y - lift;
    const dir = v.dir || (mine ? 1 : -1);
    const swing = v.swingAt ? Math.max(0, 1 - (now - v.swingAt) / (v.swingDur || 200)) : 0;
    drawToken(ctx, card?.image, card?.symbol, x, cy, r, mine ? 'blue' : 'red');
    drawGear(ctx, u.cls, x, cy, r, dir, swing, now, swing);
    if (v.flashUntil > now) { ctx.globalAlpha = 0.55; ctx.beginPath(); ctx.arc(x, cy, r, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill(); }
    ctx.globalAlpha = 1;
    if (u.hp < u.maxHp) {
      const bw = Math.max(18, r * 2.2), by = cy - r - (u.cls === 'mage' ? 26 : u.cls === 'knight' ? 18 : 10);
      rr(ctx, x - bw / 2 - 1.5, by - 1.5, bw + 3, 6, 3); ctx.fillStyle = C.ink; ctx.fill();
      rr(ctx, x - bw / 2, by, Math.max(3, bw * u.hp / u.maxHp), 3, 1.5); ctx.fillStyle = mine ? '#6fb1ff' : '#ff6b77'; ctx.fill();
    }
  }
  fx.shots = fx.shots.filter(s => now < s.t1);
  for (const s of fx.shots) {
    if (now < s.t0) continue;
    const k = (now - s.t0) / (s.t1 - s.t0);
    const x = s.x0 + (s.x1 - s.x0) * k, y = s.y0 + (s.y1 - s.y0) * k - Math.sin(k * Math.PI) * s.arc;
    if (s.kind === 'arrow') {
      const dx = s.x1 - s.x0, dy = s.y1 - s.y0, d = Math.hypot(dx, dy) || 1;
      ctx.lineCap = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = C.ink;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - dx / d * 9, y - dy / d * 9); ctx.stroke();
      ctx.lineWidth = 1.6; ctx.strokeStyle = '#fff1d6'; ctx.stroke();
    } else if (s.kind === 'orb') {
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(x, y, 0, x, y, 8); g.addColorStop(0, '#ffffff'); g.addColorStop(0.4, '#e3a4ff'); g.addColorStop(1, 'rgba(196,92,255,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    } else {
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fillStyle = '#2a2440'; ctx.fill(); ctx.beginPath(); ctx.arc(x - 1.2, y - 1.2, 1.5, 0, Math.PI * 2); ctx.fillStyle = '#8a84a8'; ctx.fill();
    }
  }
  for (const r of fx.rings) {
    const k = (now - r.t0) / r.dur; if (k < 0 || k > 1) continue;
    ctx.globalAlpha = 1 - k; ctx.lineWidth = r.w || 3; ctx.strokeStyle = r.color;
    ctx.beginPath(); ctx.arc(r.x, r.y, r.r * (0.3 + 0.7 * k), 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1;
  }
  fx.rings = fx.rings.filter(r => now - r.t0 < r.dur);
  for (const sl of fx.slashes || []) {
    const k = (now - sl.t0) / 160; if (k < 0 || k > 1) continue;
    ctx.globalAlpha = 1 - k; ctx.lineWidth = sl.w; ctx.strokeStyle = '#ffffff'; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(sl.x, sl.y, sl.r, sl.a - 0.9, sl.a + 0.9); ctx.stroke(); ctx.globalAlpha = 1;
  }
  fx.slashes = (fx.slashes || []).filter(s => now - s.t0 < 160);
  drawFx(ctx, now);
  ctx.restore();
}

function onEvents(evs, w, now, loud) {
  const pos = (id) => {
    if (id === null || id === undefined) return null;
    if (id === -2 && w.boss) return { x: sim.BOSS.x, y: sim.BOSS.y + 1, base: true };
    if (id < 0) { const b = sim.BASE_POS[-1 - id]; return { x: b.x, y: b.y, base: true }; }
    return w.units.find(u => u.id === id) || null;
  };
  for (const e of evs) {
    if (e.k === 'spawn') {
      if (loud && S.match && e.side !== S.match.side && e.cls === 'golem' && !localStorage.getItem('cw.tip.golem')) { localStorage.setItem('cw.tip.golem', '1'); toast(t('hint.golem'), 4500); }
      if (S.match && e.side === S.match.side && S.match.pending?.length) S.match.pending.shift();
      const [x, y] = W2S(e.x, e.y, w.flip);
      burst(x, y + 6, '#f3e2b8', 10, 70, 420, 60, 2.2);
      fx.rings.push({ x, y: y + 4, r: 22, t0: now, dur: 300, color: 'rgba(255,255,255,0.8)', w: 2 });
      if (loud && !(S.match && e.side === S.match.side)) play('drop', 0.5);
    } else if (e.k === 'hit') {
      const a = pos(e.a);
      const [tx, ty] = W2S(e.x, e.y, w.flip);
      let delay = 0;
      const cls = a && !a.base ? a.cls : a?.base ? 'base' : 'spell';
      const heavy = e.d >= 60;
      if (a && (cls === 'archer' || cls === 'mage' || cls === 'base')) {
        const [ax, ay] = W2S(a.x, a.y, w.flip);
        delay = cls === 'archer' ? 170 : 230;
        fx.shots.push({ kind: cls === 'archer' ? 'arrow' : cls === 'mage' ? 'orb' : 'ball', x0: ax, y0: ay - 10, x1: tx, y1: ty - 8, t0: now, t1: now + delay, arc: cls === 'archer' ? 10 : 16 });
        if (!a.base) { const v = vis.get(a.id) || {}; v.swingAt = now; v.swingDur = 220; v.dir = tx >= ax ? 1 : -1; vis.set(a.id, v); }
        if (cls === 'mage') setTimeout(() => fx.rings.push({ x: tx, y: ty - 6, r: 1.4 * TS, t0: performance.now(), dur: 280, color: C.purple, w: 3 }), delay);
        if (loud && cls === 'archer') play('arrow', 0.3, 1.2, 60);
      } else if (a && !a.base) {
        const [ax, ay] = W2S(a.x, a.y, w.flip);
        const v = vis.get(a.id) || {}; const dx = tx - ax, dy = ty - ay, d = Math.hypot(dx, dy) || 1;
        v.lx = dx / d; v.ly = dy / d; v.lungeUntil = now + 140; v.swingAt = now; v.swingDur = heavy ? 320 : 160; v.dir = dx >= 0 ? 1 : -1; vis.set(a.id, v);
        (fx.slashes = fx.slashes || []).push({ x: tx, y: ty - 8, r: heavy ? 16 : 9, a: Math.atan2(dy, dx), w: heavy ? 4 : 2, t0: now });
      }
      setTimeout(() => {
        const n = performance.now();
        floatNum(e.t, tx, ty - 20, e.d, n, e.r && e.d < e.r * 0.85);
        const tv = vis.get(e.t) || {}; tv.flashUntil = n + 80; vis.set(e.t, tv);
        if (heavy) { burst(tx, ty - 8, C.gold, 9, 110, 420, 120, 2.6, true); fx.rings.push({ x: tx, y: ty - 6, r: 26, t0: n, dur: 260, color: 'rgba(255,230,150,0.9)', w: 3 }); fx.shake = Math.max(fx.shake, e.t < 0 ? 6 : 3); }
        else burst(tx, ty - 8, '#ffffff', 3, 50, 260, 40, 1.6);
        if (e.t < 0) fx.shake = Math.max(fx.shake, heavy ? 7 : 2);
        if (loud) {
          if (cls === 'golem') play('golem', 0.6);
          else if (heavy) play('heavy', 0.5, 0.85 + Math.random() * 0.2, 70);
          else if (e.d < 15) play('light', 0.18, 1.1 + Math.random() * 0.3, 55);
          else play('melee', 0.35, 0.9 + Math.random() * 0.2, 50);
        }
      }, delay);
    } else if (e.k === 'knock') {
      const v = vis.get(e.t) || {}; v.knockAt = now; vis.set(e.t, v);
    } else if (e.k === 'die') {
      const [x, y] = W2S(e.x, e.y, w.flip);
      burst(x, y - 6, '#efe9ff', 14, 90, 520, 60, 2.6); burst(x, y - 6, C.gold, 6, 70, 600, 140, 2.2, true);
      if (loud) play('die', 0.4, 0.9 + Math.random() * 0.3, 60);
    } else if (e.k === 'cast') {
      if (loud) play('draw', 0.4);
    } else if (e.k === 'boom') {
      const [x, y] = W2S(e.x, e.y, w.flip);
      fx.flashes.push({ x, y, r: e.r * TS * 1.3, t0: now, dur: 420 });
      burst(x, y, '#ffb347', 34, 160, 650, 60, 3, true); burst(x, y, '#ffe680', 18, 110, 450, 40, 2.4, true); burst(x, y, '#5a4a40', 12, 80, 800, 30, 3);
      fx.rings.push({ x, y, r: e.r * TS, t0: now, dur: 340, color: C.gold, w: 4 });
      fx.shake = 9;
      if (loud) play('boom', 0.7);
    } else if (e.k === 'warn') {
      if (loud) play('draw', 0.55, 0.7);
    } else if (e.k === 'slam') {
      const [x, y] = W2S(e.x, e.y, w.flip);
      fx.flashes.push({ x, y, r: e.r * TS * 1.2, t0: now, dur: 380 });
      fx.rings.push({ x, y, r: e.r * TS, t0: now, dur: 420, color: '#ff4d5a', w: 6 });
      burst(x, y, '#c9b28a', 16, 140, 520, 120, 3, true);
      fx.shake = Math.max(fx.shake, 12);
      if (loud) play('golem', 0.9, 0.8);
    } else if (e.k === 'phase') {
      if (loud) { toast(t('boss.phase'), 2200); play('boom', 0.6, 0.7); fx.shake = Math.max(fx.shake, 10); }
    } else if (e.k === 'loot') {
      if (loud && S.match && e.side === S.match.side) noteMission('capture');
      if (loud) play('coins', 0.8);
      const card = cardOf(w.cards, e.from, e.idx);
      if (w.mySide !== undefined && card) S.lootBanner = { mine: e.side === w.mySide, card, until: now + 2200 };
    }
  }
}

// ---------------------------------------------------------------- attract mode: a real bot battle behind the title
let attract = null;
function startAttract() {
  const pool = S.pool.filter(c => c.price > 0);
  if (pool.length < 8) return;
  const r = rand(Date.now() & 0xffff);
  const pick = () => pool[Math.floor(r() * pool.length)];
  const mk = () => ['knight', 'archer', 'golem', 'swarm', 'mage', 'fireball'].sort(() => r() - 0.5).slice(0, 4).map(cls => { const c = pick(); return { cls, coin: c.key, name: c.name, symbol: c.symbol, image: c.image, price: c.price, stats: sim.cardStats(cls, c.price) }; });
  const cards = [mk(), mk()];
  const st = sim.createMatch({ cards, mode: 'capture' });
  st.energy = [900, 900];
  attract = { st, bots: [makeBot(0, 1 + (Date.now() & 0xfff)), makeBot(1, 9)], acc: 0, cards };
}
function stepAttract(dt, now) {
  if (!attract) return;
  attract.acc += Math.min(dt, 0.1);
  while (attract.acc >= 1 / sim.TICK_HZ) {
    attract.acc -= 1 / sim.TICK_HZ;
    const st = attract.st;
    for (const s of [0, 1]) { const i = attract.bots[s](st); if (i) sim.queueInput(st, s, i); }
    sim.step(st);
    noteMotion(st.units.map(u => ({ id: u.id, x: u.x, y: u.y })), now, false);
    onEvents(st.events, attractWorld(), now, false);
    if (st.over || st.tick > 2400) { startAttract(); break; }
  }
}
function attractWorld() {
  if (!attract) return { flip: false, cards: [[], []], bases: [sim.BASE.hp, sim.BASE.hp], units: [], spells: [] };
  const st = attract.st;
  return { flip: false, mySide: undefined, cards: attract.cards, bases: st.bases.map(b => b.hp), spells: st.spells.map(s => [s.side, s.x, s.y, s.radius, s.land - st.tick]), units: st.units.map(u => ({ id: u.id, side: u.side, cls: u.cls, owner: u.owner, idx: u.idx, x: u.x, y: u.y, hp: u.hp, maxHp: u.maxHp, deploying: u.deploy > 0 })) };
}
function noteMotion(list, now, flip) {
  for (const u of list) {
    const v = vis.get(u.id) || {};
    if (v.px !== undefined) {
      const dx = u.x - v.px, dy = u.y - v.py;
      if (Math.abs(dx) > 0.005 || Math.abs(dy) > 0.005) { v.moving = true; v.movedAt = now; if (Math.abs(dx) > 0.01 && !(v.swingAt && now - v.swingAt < 400)) v.dir = (flip ? -dx : dx) > 0 ? 1 : -1; }
    }
    v.px = u.x; v.py = u.y; vis.set(u.id, v);
  }
}

// ---------------------------------------------------------------- battle (server-authoritative)
function startBattle(m) {
  vis.clear(); fx.parts = []; fx.nums = []; fx.shots = []; fx.rings = []; fx.flashes = []; fx.slashes = [];
  if (m.botLevel) m.names = m.names.map((n, i) => i === m.side ? n : t('bot.name', { l: t('bot.lv' + m.botLevel) }));
  S.match = { ...m, snaps: [], phase: m.phase || 'prep', prepEnds: performance.now() + (m.prepMs || 0), readyFlags: [false, false], sel: null, ghost: null };
  S.result = null; S.lootBanner = null;
  S.screen = 'battle';
  panelsReset(S.match);
  play('start');
  setTimeout(() => { try { prewarm(m.cards); } catch (e) { console.warn(e); } }, 50);
}
// draw every soldier bitmap this battle can need while the players are still on the prep screen
function prewarm(cards) {
  const [, dummy] = layer(4, 4);
  for (const side of [0, 1]) for (const c of cards[side]) {
    if (c.cls === 'fireball') continue;
    const r = unitRadius(c.cls, c.stats?.level);
    for (const team of ['blue', 'red']) drawToken(dummy, c.image, c.symbol, 0, 0, r, team);
    for (const dir of [-1, 1]) for (let k = 0; k <= 5; k++) drawGear(dummy, c.cls, 0, 0, r, dir, k / 5, 0, k / 5);
  }
}
function sendReady() { const M = S.match; if (!M || M.readyFlags[M.side]) return; M.readyFlags[M.side] = true; play('click'); wsSend({ t: 'ready' }); }
function onSnap(s) {
  const M = S.match; if (!M) return;
  const now = performance.now();
  if (M.phase !== 'running') M.phase = 'running';
  const units = s.units.map(a => ({ id: a[0], side: a[1], cls: a[2], owner: a[3], idx: a[4], x: a[5] / 100, y: a[6] / 100, hp: a[7], maxHp: a[8], deploying: !!a[9] }));
  // estimate the server's tick clock from the least-delayed snapshots, and how late the others are
  const msT = 1000 / sim.TICK_HZ, est = now - s.tick * msT;
  if (M.tickBase === undefined || est < M.tickBase) M.tickBase = est; else M.tickBase += (est - M.tickBase) * 0.01;
  (M.late = M.late || []).push(now - (M.tickBase + s.tick * msT)); if (M.late.length > 60) M.late.shift();
  M.snaps.push({ at: now, tick: s.tick, units, energy: s.energy, bases: s.bases, spells: s.spells, loot: s.loot, budget: s.budget, boss: s.boss });
  if (M.snaps.length > 12) M.snaps.shift();
  noteMotion(units, now, M.side === 1);
  panelsUnits(units); panelsEvents(s.ev || []);
  onEvents(s.ev || [], battleWorld(now), now, true);
}
function battleWorld(now) {
  const M = S.match, snaps = M.snaps, last = snaps[snaps.length - 1];
  if (!last) return { flip: M.side === 1, mySide: M.side, cards: M.cards, bases: [sim.BASE.hp, M.boss ? sim.BOSS.hp : sim.BASE.hp], units: [], spells: [], boss: M.boss || null, bossLive: null };
  // jitter buffer: render far enough in the past that 90% of snapshots have already arrived
  const msPerTick = 1000 / sim.TICK_HZ;
  let target = 90;
  if (M.late && M.late.length > 5) { const g = [...M.late].sort((x, y) => x - y); target = Math.min(300, Math.max(60, g[Math.floor(g.length * 0.9)] + 40)); }
  M.delay = M.delay ? M.delay * 0.97 + target * 0.03 : target;
  const rtTick = (now - M.delay - M.tickBase) / msPerTick;
  let a = snaps[0], b = last;
  for (let i = 0; i < snaps.length - 1; i++) if (snaps[i].tick <= rtTick && snaps[i + 1].tick >= rtTick) { a = snaps[i]; b = snaps[i + 1]; }
  if (rtTick > last.tick && snaps.length > 1) { a = snaps[snaps.length - 2]; b = last; }
  let k = b.tick === a.tick ? 1 : (rtTick - a.tick) / (b.tick - a.tick);
  k = Math.max(0, Math.min(k, 1 + 3 / Math.max(1, b.tick - a.tick)));   // extrapolate at most ~3 ticks
  const prev = new Map(a.units.map(u => [u.id, u]));
  const units = b.units.map(u => { const p = prev.get(u.id); return p ? { ...u, x: p.x + (u.x - p.x) * k, y: p.y + (u.y - p.y) * k } : u; });
  return { flip: M.side === 1, mySide: M.side, cards: M.cards, bases: last.bases, units, spells: last.spells, boss: M.boss || null, bossLive: last.boss || null };
}
function endBattle(m) {
  const M = S.match; if (!M) return;
  S.result = { ...m, won: m.winner === M.side, draw: m.winner === null, verify: null, mvp: panelsMyMvp() };
  if (M.botLevel && !M.cup && !M.boss && m.reason !== 'forfeit') S.result.levelChange = noteBotResult(m.winner === M.side, m.winner === 1 - M.side);
  if (!M.boss && m.winner === M.side) {
    const prices = (M.cards[M.side] || []).map(c => c.price);
    noteMission('win');
    if (prices.some(p => p < 0.01)) noteMission('winCheap');
    if (prices.some(p => p > 1000)) noteMission('winPricey');
    if ((M.botLevel || 0) >= 2 || !M.botLevel) noteMission('beatVet');
  }
  if (m.raid && !m.raid.short) { noteMission('raids'); noteMission('bossDmg', m.raid.dealt, true); if (m.raid.medal) noteMission('bossMedal'); }
  if (m.raid) {
    // personal bests live on this device, so guests have them too
    const key = 'cw.raidBest.' + m.raid.day, prev = Number(localStorage.getItem(key)) || 0;
    S.result.prevBest = prev; S.result.newBest = m.raid.score > prev;
    if (S.result.newBest) localStorage.setItem(key, m.raid.score);
    const mk = 'cw.raidMedal.' + m.raid.day, rank = { bronze: 1, silver: 2, gold: 3 };
    if ((rank[m.raid.medal] || 0) > (rank[localStorage.getItem(mk)] || 0)) localStorage.setItem(mk, m.raid.medal);
    loadBoss(true);
  }
  panelsEnd();
  setTimeout(() => { if (!S.result) return; S.screen = 'result'; play(S.result.won ? 'win' : S.result.draw ? 'click' : 'lose', 0.9); }, 900);
}
async function verifyReplay() {
  const R = S.result; if (!R?.replayId) return;
  R.verify = 'running';
  try {
    const rec = await (await fetch('/api/replay/' + R.replayId)).json();
    const out = sim.replay(rec);
    R.verify = out.winner === rec.result.winner && out.finalTick === rec.result.finalTick && (rec.result.score === undefined || out.score === rec.result.score) ? 'ok' : 'bad';
    play(R.verify === 'ok' ? 'win' : 'deny', 0.6);
  } catch { R.verify = 'bad'; }
}
function myEnergy(now) {
  const M = S.match, last = M.snaps[M.snaps.length - 1];
  if (!last) return 5;
  const ticks = (now - last.at) / 1000 * sim.TICK_HZ;
  const regen = last.tick >= sim.DOUBLE_ENERGY_TICK ? sim.ENERGY.regen * 2 : sim.ENERGY.regen;
  return Math.min(10, (last.energy[M.side] + ticks * regen) / 100);
}
function myCards() {
  const M = S.match, last = M.snaps[M.snaps.length - 1];
  const list = M.cards[M.side].map((c, i) => ({ ref: i, card: c }));
  (last?.loot?.[M.side] || []).forEach((l, i) => list.push({ ref: 'L' + i, card: M.cards[l[0]][l[1]], loot: true }));
  return list;
}
function budgetLeft(card) {
  const M = S.match, last = M.snaps[M.snaps.length - 1];
  const b = last?.budget || M.budget;
  return b && b[M.side] && card.coin in b[M.side] ? b[M.side][card.coin] : null;
}

// ---------------------------------------------------------------- UI kit
function button(id, x, y, w, h, label, onClick, o = {}) {
  const pressed = ui.pressed?.id === id && ui.pressed.inside;
  const focusIdx = ui.buttons.filter(b => b.focusable && !b.disabled).length;
  const focusable = o.focusable !== false && !o.disabled;
  ui.buttons.push({ id, x, y, w, h, onClick, disabled: o.disabled, focusable });
  const dy = pressed ? 3 : 0;
  panel(ctx, x, y + dy, w, h - 3, o.disabled ? 'grey' : o.skin || 'blue', o.r ?? Math.min(14, h / 2.6), pressed ? 1 : 4);
  if (focusable && S.keyboardUsed && focusIdx === ui.focus) { ctx.lineWidth = 3; ctx.strokeStyle = '#ffffff'; rr(ctx, x - 3, y - 3, w + 6, h + 4, 14); ctx.stroke(); }
  if (o.draw) o.draw(x, y + dy);
  if (label) {
    const size = fitText(ctx, label, w - 16, o.size || 20);
    text(ctx, label, x + w / 2, y + dy + (h - 3) / 2 + 1, { size, align: 'center', color: o.disabled ? '#d0cce6' : o.color || C.text });
  }
}
function hit(b, p) { return p.x >= b.x && p.x < b.x + b.w && p.y >= b.y && p.y < b.y + b.h; }
function costDrop(x, y, n, dim, s = 1) {
  ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
  ctx.beginPath(); ctx.moveTo(0, -11); ctx.bezierCurveTo(7, -3, 10, 2, 10, 5); ctx.arc(0, 5, 10, 0, Math.PI); ctx.bezierCurveTo(-10, 2, -7, -3, 0, -11); ctx.closePath();
  ctx.lineWidth = 3; ctx.strokeStyle = C.ink; ctx.stroke();
  const g = ctx.createLinearGradient(0, -11, 0, 15); g.addColorStop(0, dim ? '#9b8fb8' : '#f3a6ff'); g.addColorStop(1, dim ? '#5c5278' : '#a020d8');
  ctx.fillStyle = g; ctx.fill();
  text(ctx, String(n), 0, 4, { size: 13, align: 'center', strokeW: 2.6 });
  ctx.restore();
}
function shield(x, y, n, s = 1) {
  ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
  ctx.beginPath(); ctx.moveTo(0, -11); ctx.lineTo(10, -7); ctx.quadraticCurveTo(10, 6, 0, 12); ctx.quadraticCurveTo(-10, 6, -10, -7); ctx.closePath();
  ctx.lineWidth = 3; ctx.strokeStyle = C.ink; ctx.stroke();
  const g = ctx.createLinearGradient(0, -11, 0, 12); g.addColorStop(0, '#e6eeff'); g.addColorStop(1, '#7d8fb8'); ctx.fillStyle = g; ctx.fill();
  if (n !== null && n !== undefined) text(ctx, String(n), 0, 1, { size: 12, align: 'center', strokeW: 2.6 });
  ctx.restore();
}
function weightKey(level) { return level >= 0.62 ? 'weight.heavy' : level <= 0.4 ? 'weight.rapid' : 'weight.mid'; }
function fmtPrice(p) {
  if (!(p > 0)) return '?';
  if (p >= 1000) return '$' + Math.round(p).toLocaleString('en-US');
  if (p >= 1) return '$' + p.toFixed(2);
  if (p >= 0.01) return '$' + p.toFixed(4);
  const e = Math.floor(Math.log10(p));
  return '$' + p.toFixed(Math.min(12, 2 - e));
}
function unitIcon(cls, x, y, r, image, symbol, team = 'none', now = 0) {
  if (cls === 'fireball') { fireIcon(ctx, x, y, r * 0.85, now); if (image) drawToken(ctx, image, symbol, x + r * 0.75, y + r * 0.6, r * 0.5, team); return; }
  drawToken(ctx, image, symbol, x, y, r, team);
  drawGear(ctx, cls, x, y, r, 1, 0, now, 0.3);
}
const cardCache = new Map();
function drawCard(x, y, w, h, card, o = {}) {
  const key = `${card ? card.cls + card.coin + card.price + card.image : 'none'}|${w}|${h}|${o.selected ? 1 : 0}|${o.loot ? 1 : 0}|${o.dim ? 1 : 0}|${o.budget ?? ''}|${lang}|${view.gen}`;
  let e = cardCache.get(key);
  if (!e || (!e.ready && performance.now() - e.at > 400)) {
    const pad = 6, [c, x2] = layer(w + pad * 2, h + pad * 2);
    const saved = ctx; ctx = x2;
    drawCardRaw(pad, pad, w, h, card, { ...o, fill: undefined });
    ctx = saved;
    e = { c, pad, w: w + pad * 2, h: h + pad * 2, ready: !card || !card.image || imgReady(card.image), at: performance.now() };
    if (cardCache.size > 400) cardCache.clear();
    cardCache.set(key, e);
  }
  ctx.drawImage(e.c, x - e.pad, y - e.pad, e.w, e.h);
  if (o.dim && o.fill !== undefined && o.fill > 0) {
    const fh = (h - 3) * Math.min(1, o.fill);
    ctx.fillStyle = 'rgba(196,92,255,0.28)'; ctx.fillRect(x + 2, y + h - 3 - fh, w - 4, fh);
  }
}
function drawCardRaw(x, y, w, h, card, o = {}) {
  const now = 0;
  if (o.selected) { rr(ctx, x - 4, y - 4, w + 8, h + 6, 15); ctx.fillStyle = 'rgba(255,213,74,0.35)'; ctx.fill(); rr(ctx, x - 2, y - 2, w + 4, h + 3, 14); ctx.fillStyle = C.gold; ctx.fill(); }
  panel(ctx, x, y, w, h, o.loot ? 'gold' : CLASS_SKIN[card?.cls] || 'dark', 12, 3);
  if (!card) return;
  const s = card.stats || sim.cardStats(card.cls, card.price);
  const big = h >= 100;
  unitIcon(card.cls, x + w / 2, y + (big ? 34 : 28), big ? 19 : 15, card.image, card.symbol, 'none', now);
  costDrop(x + 13, y + 15, sim.CLASSES[card.cls].cost, o.dim, big ? 0.95 : 0.8);
  const sym = (card.symbol || '').slice(0, 10);
  text(ctx, sym, x + w / 2, y + h - (big ? 44 : 38), { size: fitText(ctx, sym, w - 10, big ? 15 : 13), align: 'center' });
  text(ctx, fmtPrice(card.price), x + w / 2, y + h - (big ? 29 : 25), { size: fitText(ctx, fmtPrice(card.price), w - 10, 10, true), align: 'center', body: true, weight: 'bold', color: '#fff3d0', strokeW: 2.4 });
  if (s && !s.spell) {
    const wk = weightKey(s.level), wc = wk === 'weight.heavy' ? '#ffcf5a' : wk === 'weight.rapid' ? '#7ff0ff' : '#e7e2ff';
    // colour says heavy (gold) / rapid (cyan); the words are on the army list
    const lab = `${Math.round(s.dmg)} / ${(s.intervalTicks / 20).toFixed(1)}s`;
    rr(ctx, x + 5, y + h - 19, w - 10, 15, 7); ctx.fillStyle = 'rgba(20,14,40,0.6)'; ctx.fill();
    text(ctx, lab, x + w / 2, y + h - 11.5, { size: fitText(ctx, lab, w - 14, 11, true), align: 'center', body: true, weight: 'bold', color: wc, stroke: false });
  } else if (s) {
    const lab = t('card.area', { d: s.dmg });
    rr(ctx, x + 5, y + h - 19, w - 10, 15, 7); ctx.fillStyle = 'rgba(20,14,40,0.6)'; ctx.fill();
    text(ctx, lab, x + w / 2, y + h - 11.5, { size: fitText(ctx, lab, w - 14, 11, true), align: 'center', body: true, weight: 'bold', color: '#ffd9a8', stroke: false });
  }
  if (card.dex || card.coin?.startsWith('sol:')) {   // priced from Solana DEX pools via CoinGecko's on-chain data
    const by = o.budget !== null && o.budget !== undefined ? y + 21 : y + 4;
    rr(ctx, x + w - 30, by, 26, 14, 7); ctx.fillStyle = 'rgba(20,14,40,0.8)'; ctx.fill();
    text(ctx, 'DEX', x + w - 17, by + 7, { size: 9.5, align: 'center', body: true, weight: 'bold', color: '#9be7ff', stroke: false });
  }
  if (o.budget !== null && o.budget !== undefined) {
    rr(ctx, x + w - 26, y + 4, 22, 14, 7); ctx.fillStyle = o.budget > 0 ? C.green2 : C.red2; ctx.fill();
    text(ctx, 'x' + o.budget, x + w - 15, y + 11, { size: 10, align: 'center', strokeW: 2 });
  }
  if (o.dim) {
    rr(ctx, x, y, w, h - 3, 12); ctx.fillStyle = 'rgba(20,14,40,0.55)'; ctx.fill();
    if (o.fill !== undefined) { ctx.save(); rr(ctx, x, y, w, h - 3, 12); ctx.clip(); const fh = (h - 3) * o.fill; ctx.fillStyle = 'rgba(196,92,255,0.28)'; ctx.fillRect(x, y + h - 3 - fh, w, fh); ctx.restore(); }
  }
}

// ---------------------------------------------------------------- screens
function drawBackdrop() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (backLayer) ctx.drawImage(backLayer, 0, 0, view.Wd, view.Hd); else { ctx.fillStyle = '#2b5f33'; ctx.fillRect(0, 0, view.Wd, view.Hd); }
  stageTransform(ctx);
}
function shade(a = 0.6) { ctx.fillStyle = `rgba(16,10,34,${a})`; ctx.fillRect(view.L, view.T, view.R - view.L, view.B - view.T); }

function drawBoot() {
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#1a1630'; ctx.fillRect(0, 0, view.Wd, view.Hd); stageTransform(ctx);
  const f = S.boot.done / S.boot.total, w = 200, x = STAGE_W / 2 - w / 2, y = STAGE_H / 2;
  rr(ctx, x, y, w, 12, 6); ctx.fillStyle = '#2b2550'; ctx.fill();
  rr(ctx, x, y, Math.max(12, w * f), 12, 6); ctx.fillStyle = C.gold; ctx.fill();
  ctx.font = `12px ${FONT}`; ctx.fillStyle = C.dim; ctx.textAlign = 'center'; ctx.fillText(Math.round(f * 100) + '%', STAGE_W / 2, y + 30);
}

function drawTitle(now) {
  drawWorld(now, attractWorld());
  const g = ctx.createLinearGradient(0, view.T, 0, 330); g.addColorStop(0, 'rgba(16,10,34,0.85)'); g.addColorStop(1, 'rgba(16,10,34,0)');
  ctx.fillStyle = g; ctx.fillRect(view.L, view.T, view.R - view.L, 330 - view.T);
  const g2 = ctx.createLinearGradient(0, 470, 0, view.B); g2.addColorStop(0, 'rgba(16,10,34,0)'); g2.addColorStop(0.35, 'rgba(16,10,34,0.75)'); g2.addColorStop(1, 'rgba(16,10,34,0.9)');
  ctx.fillStyle = g2; ctx.fillRect(view.L, 470, view.R - view.L, view.B - 470);
  const cx = STAGE_W / 2, bounce = Math.sin(now / 700) * 3;
  ['cg:bitcoin', 'cg:bonk', 'cg:solana', 'cg:dogwifcoin'].forEach((k, i) => {
    const m = S.coinMeta.get(k); if (!m) return;
    const a = now / 1600 + i * Math.PI / 2;
    drawToken(ctx, m.image, m.symbol, cx + Math.cos(a) * 150, 118 + Math.sin(a) * 26, 14, 'none');
  });
  text(ctx, 'COIN', cx, 92 + bounce, { size: 62, align: 'center', color: C.gold, strokeW: 10 });
  text(ctx, 'HORDE', cx, 150 + bounce, { size: 62, align: 'center', color: '#ffffff', strokeW: 10 });
  if (lang === 'zh') text(ctx, '幣大軍', cx + 112, 172 + bounce, { size: 15, align: 'center', body: true, weight: 'bold', color: C.gold, strokeW: 4 });
  text(ctx, t('title.tag'), cx, 198, { size: 21, align: 'center', body: true, weight: 'bold', strokeW: 5 });
  text(ctx, t('title.sub1'), cx, 226, { size: fitText(ctx, t('title.sub1'), 340, 12.5, true), align: 'center', body: true, weight: 'bold', color: '#ffe3a0', strokeW: 3.5 });
  text(ctx, t('title.sub2'), cx, 245, { size: fitText(ctx, t('title.sub2'), 340, 12.5, true), align: 'center', body: true, weight: 'bold', color: '#a9f3ff', strokeW: 3.5 });
  const bw = 250, bx = cx - bw / 2;
  button('battle', bx, 520, bw, 62, '', playVsBot, {
    skin: 'gold', draw: (x, y) => {
      text(ctx, t('btn.battle'), x + bw / 2, y + 27, { size: 28, align: 'center', strokeW: 5 });
      const lv = botLv(), lab = t('bot.vs', { l: t('bot.lv' + lv) }) + '  ' + '★'.repeat(lv) + '☆'.repeat(3 - lv);
      text(ctx, lab, x + bw / 2, y + 50, { size: 11, align: 'center', body: true, weight: 'bold', color: '#5a3a00', stroke: false });
    },
  });
  const md = missionsToday(), done = md.list.filter(x => x.done).length, st = streak();
  button('missions', bx - 10, 392, bw + 20, 42, '', () => { play('click'); S.screen = 'missions'; }, {
    skin: 'glass', r: 14, draw: (x, y) => {
      const l = t('mis.pill', { n: done }) + (st.cur ? '  ·  ' + t('mis.streak', { d: st.cur }) : '');
      text(ctx, l, x + (bw + 20) / 2, y + 19, { size: fitText(ctx, l, bw, 15), align: 'center', color: done === 3 ? C.green : C.gold, strokeW: 3.5 });
    },
  });
  const BD = S.boss.data?.boss;
  button('boss', bx - 10, 446, bw + 20, 62, '', openBoss, {
    skin: 'purple', draw: (x, y) => {
      if (BD) { drawToken(ctx, BD.image, BD.symbol, x + 36, y + 31, 21, 'red'); crownSmall(x + 36, y + 6); }
      const l1 = BD ? t('boss.today', { s: BD.symbol }) : t('btn.boss'), l2 = BD ? (BD.source === 'trending' ? t('boss.src', { n: BD.trendRank || 1 }) : t('boss.fallback')) : t('boss.loading');
      text(ctx, l1, x + 66, y + 22, { size: fitText(ctx, l1, bw - 70, 19), strokeW: 4 });
      text(ctx, l2, x + 66, y + 45, { size: fitText(ctx, l2, bw - 70, 11, true), body: true, weight: 'bold', color: '#ffe3a0', stroke: false });
    },
  });
  button('duel', bx, 592, bw, 48, t('btn.duel'), () => { play('click'); createRoom('practice'); }, { skin: 'blue' });
  button('army', bx, 648, bw, 48, t('btn.army'), () => { play('click'); S.armyFrom = null; S.armyFor = null; S.screen = 'army'; }, { skin: 'green' });
  button('cups', bx, 704, bw, 48, t('btn.cups'), openCups, { skin: 'purple' });
  button('armyStrip', cx - 125, 762, 250, 60, '', () => { play('click'); S.armyFrom = null; S.armyFor = null; S.screen = 'army'; }, {
    skin: 'glass', r: 14, draw: (bx, by) => {
      text(ctx, t('armyTap'), cx, by + 13, { size: 11, align: 'center', body: true, weight: 'bold', color: C.gold, stroke: false });
      S.deck.forEach((c, i) => { const m = S.coinMeta.get(c.coin); unitIcon(c.cls, cx - 84 + i * 56, by + 38, 11, m?.image, m?.symbol, 'none', now); });
    },
  });
  button('lang', STAGE_W - 104, 10, 46, 34, lang === 'zh' ? 'EN' : '中', () => { setLang(lang === 'zh' ? 'en' : 'zh'); searchEl.placeholder = t('search.ph'); play('click'); }, { skin: 'dark', size: 16, focusable: false });
  button('mute', STAGE_W - 52, 10, 42, 34, '', () => { setMuted(!audio.muted); }, { skin: 'dark', focusable: false, draw: (x, y) => speaker(x + 21, y + 15, audio.muted) });
  text(ctx, t('data') + ' · Solana', cx, 830, { size: 9.5, align: 'center', body: true, color: C.dim, stroke: false });
  cgLink(cx - 90, 820, 180, 20);
  if (S.modal === 'duel') drawDuelModal();
}
function speaker(x, y, muted) {
  ctx.save(); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(x - 9, y - 4); ctx.lineTo(x - 4, y - 4); ctx.lineTo(x + 2, y - 9); ctx.lineTo(x + 2, y + 9); ctx.lineTo(x - 4, y + 4); ctx.lineTo(x - 9, y + 4); ctx.closePath(); ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.lineCap = 'round';
  if (muted) { ctx.beginPath(); ctx.moveTo(x + 5, y - 5); ctx.lineTo(x + 11, y + 5); ctx.moveTo(x + 11, y - 5); ctx.lineTo(x + 5, y + 5); ctx.stroke(); }
  else { ctx.beginPath(); ctx.arc(x + 3, y, 5, -0.9, 0.9); ctx.stroke(); ctx.beginPath(); ctx.arc(x + 3, y, 9, -0.9, 0.9); ctx.stroke(); }
  ctx.restore();
}
function drawDuelModal() {
  shade(0.6);
  const x = 30, y = 250, w = STAGE_W - 60, h = 300, cx = STAGE_W / 2;
  panel(ctx, x, y, w, h, 'glass', 18, 5);
  text(ctx, t('duel.title'), cx, y + 30, { size: 24, align: 'center', color: C.gold });
  button('practice', x + 20, y + 58, w - 40, 54, t('duel.practice'), () => { play('click'); S.modal = null; createRoom('practice'); }, { skin: 'gold' });
  text(ctx, t('duel.practiceDesc'), cx, y + 124, { size: 12, align: 'center', body: true, weight: 'bold', stroke: false, color: C.dim });
  button('walletduel', x + 20, y + 144, w - 40, 54, t('duel.wallet'), () => { play('click'); S.modal = null; createRoom('wallet'); }, { skin: 'purple' });
  text(ctx, t('duel.walletDesc'), cx, y + 210, { size: 12, align: 'center', body: true, weight: 'bold', stroke: false, color: C.dim });
  button('cancel', cx - 70, y + h - 64, 140, 44, t('btn.cancel'), () => { play('click'); S.modal = null; }, { skin: 'grey' });
}

const CLS_ORDER = ['knight', 'archer', 'mage', 'golem', 'swarm', 'fireball'];
function drawArmy(now) {
  drawWorld(now, attractWorld()); shade(0.78);
  const cx = STAGE_W / 2;
  button('back', 8, 8, 78, 38, t('btn.back'), () => { play('click'); goBack(); }, { skin: 'grey', size: 16 });
  text(ctx, t('army.title'), cx + 20, 27, { size: 26, align: 'center', color: C.gold });
  for (let i = 0; i < 4; i++) {
    const c = S.deck[i], m = S.coinMeta.get(c.coin);
    const card = m ? { ...m, cls: c.cls, coin: c.coin, stats: sim.cardStats(c.cls, m.price) } : null;
    const x = 8 + i * 87, y = 56;
    drawCard(x, y, 82, 112, card, { selected: S.slot === i, budget: S.wallet.coins ? walletDeploys(c.coin) : null });
    if (S.deck.some((d, j) => j !== i && d.cls === c.cls && d.coin === c.coin)) { panel(ctx, x + 12, y + 44, 58, 22, 'red', 10, 2); text(ctx, t('army.dupMark'), x + 41, y + 54, { size: 13, align: 'center' }); }
    ui.buttons.push({ id: 'slot' + i, x, y, w: 82, h: 112, onClick: () => { S.slot = i; play('hover'); }, focusable: true });
  }
  text(ctx, t('army.rule1'), cx, 182, { size: 11.5, align: 'center', body: true, weight: 'bold', color: '#ffffff', stroke: false });
  text(ctx, t('army.rule2'), cx, 196, { size: fitText(ctx, t('army.rule2'), 344, 10.5, true), align: 'center', body: true, color: C.dim, stroke: false });
  const cur = S.deck[S.slot];
  CLS_ORDER.forEach((cls, i) => {
    const x = 8 + i * 58, y = 210, on = cur.cls === cls;
    button('cls' + cls, x, y, 54, 54, '', () => { if (wouldRepeat(S.slot, cls, cur.coin)) return; cur.cls = cls; saveDeck(); play('click'); }, {
      skin: on ? 'gold' : 'dark', draw: (bx, by) => {
        const m = S.coinMeta.get(cur.coin);
        unitIcon(cls, bx + 27, by + 22, 10, m?.image, m?.symbol, 'none', now);
        text(ctx, t('cls.' + cls), bx + 27, by + 43, { size: fitText(ctx, t('cls.' + cls), 50, 11), align: 'center', strokeW: 2.5 });
        costDrop(bx + 9, by + 11, sim.CLASSES[cls].cost, false, 0.55);
        const ar = sim.CLASSES[cls].armor;
        if (ar) shield(bx + 45, by + 11, ar, 0.8);
      },
    });
  });
  const K = sim.CLASSES[cur.cls];
  const line1 = K.spell ? t('tip.' + cur.cls) : `${t('tip.' + cur.cls)} · ${t('cls.line', { hp: K.hp, ar: K.armor, rng: K.ranged ? t('rng.ranged', { r: K.range }) : t('rng.melee') })}`;
  text(ctx, line1, cx, 274, { size: fitText(ctx, line1, 344, 12, true), align: 'center', body: true, weight: 'bold', color: C.gold, strokeW: 3 });
  const curMeta = S.coinMeta.get(cur.coin), cs = curMeta && sim.cardStats(cur.cls, curMeta.price);
  if (cs && !cs.spell) {
    const eff = sim.effectiveHit(cs.dmg, sim.CLASSES.golem.armor), pct = Math.round(eff / cs.dmg * 100);
    const l2 = t('armor.vs', { a: Math.round(cs.dmg), b: Math.round(eff), p: pct });
    shield(cx - measure(ctx, l2, 11, true) / 2 - 12, 292, 5, 0.62);
    text(ctx, l2, cx, 292, { size: fitText(ctx, l2, 320, 11, true), align: 'center', body: true, weight: 'bold', color: pct >= 85 ? C.green : pct >= 60 ? '#ffd54a' : '#ff8a8a', stroke: false });
  } else text(ctx, t('armor.spell'), cx, 292, { size: 11, align: 'center', body: true, weight: 'bold', color: C.dim, stroke: false });
  [['popular', 'tab.popular'], ['wallet', 'tab.wallet'], ['search', 'tab.search']].forEach(([id, key], i) => {
    button('tab' + id, 8 + i * 116, 306, 112, 34, t(key), () => { S.tab = id; S.listScroll = 0; play('hover'); if (id === 'search') setTimeout(() => searchEl.focus(), 0); }, { skin: S.tab === id ? 'gold' : 'dark', size: 15 });
  });
  const ly = 346, lh = S.armyFor ? 360 : 410;
  panel(ctx, 6, ly, STAGE_W - 12, lh, 'glass', 14, 3);
  const rows = S.tab === 'popular' ? S.pool : S.tab === 'wallet' ? (S.wallet.coins || []) : S.search.rows;
  let listTop = ly + 6;
  searchEl.style.display = S.tab === 'search' ? 'block' : 'none';
  const note = (s, yy, col = C.dim) => text(ctx, s, cx, yy, { size: 12, align: 'center', body: true, weight: 'bold', color: col, stroke: false });
  if (S.tab === 'search') {
    placeSearch(14, ly + 8, STAGE_W - 28, 32);
    listTop = ly + 46;
    if (S.search.busy) note(t('search.busy'), listTop + 16);
    else if (S.search.err) note(S.search.err, listTop + 16, C.red);
    else if (!rows.length) { note(S.search.q ? t('search.none') : t('search.hint'), listTop + 16); if (!S.search.q) wrapLines(t('search.hint2'), STAGE_W - 40, 12).forEach((ln, j) => note(ln, listTop + 40 + j * 16, '#9be7ff')); }
  }
  if (S.tab === 'wallet' && !S.wallet.address) {
    note(t('wallet.need1'), listTop + 40, '#fff'); note(t('wallet.need2'), listTop + 60, '#fff');
    button('wconnect', cx - 100, listTop + 84, 200, 48, t('btn.wallet'), connectWallet, { skin: 'purple' });
  } else if (S.tab === 'wallet' && !rows.length) note(S.wallet.coins ? t('wallet.empty') : t('wallet.reading'), listTop + 24);
  const rowH = 44, maxRows = Math.floor((ly + lh - 6 - listTop) / rowH);
  S.listScroll = Math.max(0, Math.min(S.listScroll, Math.max(0, rows.length - maxRows)));
  ctx.save(); ctx.beginPath(); ctx.rect(8, listTop, STAGE_W - 16, ly + lh - 6 - listTop); ctx.clip();
  rows.slice(S.listScroll, S.listScroll + maxRows).forEach((c, i) => {
    const y = listTop + i * rowH, chosen = cur.coin === c.key;
    const r = { x: 12, y, w: STAGE_W - 24, h: rowH - 4 };
    rr(ctx, r.x, r.y, r.w, r.h, 10); ctx.fillStyle = chosen ? 'rgba(255,213,74,0.28)' : 'rgba(255,255,255,0.06)'; ctx.fill();
    if (chosen) { ctx.lineWidth = 2; ctx.strokeStyle = C.gold; ctx.stroke(); }
    drawToken(ctx, c.image, c.symbol, r.x + 22, y + 20, 14, 'none');
    text(ctx, c.symbol.slice(0, 10), r.x + 44, y + 13, { size: 15, strokeW: 3 });
    text(ctx, fmtPrice(c.price), r.x + r.w - 8, y + 13, { size: 13, align: 'right', strokeW: 3 });
    const st = sim.cardStats(cur.cls, c.price);
    const desc = c.blocked ? t('dex.' + c.blocked) : S.tab === 'wallet' ? t('wallet.deploys', { n: c.deploys, usd: c.usd }) : !st ? '' : st.spell ? t('stat.spell', { d: st.dmg, r: st.radius.toFixed(1) }) : `${t(weightKey(st.level))} · ${t('stat.unit', { d: Math.round(st.dmg), s: (st.intervalTicks / 20).toFixed(1) })}`;
    const dc = c.blocked ? '#ff8a8a' : S.tab === 'wallet' ? (c.deploys > 0 ? C.green : C.red) : st && !st.spell ? (weightKey(st.level) === 'weight.heavy' ? '#ffcf5a' : weightKey(st.level) === 'weight.rapid' ? '#7ff0ff' : '#e7e2ff') : '#ffd9a8';
    text(ctx, desc, r.x + r.w - 8, y + 29, { size: 10.5, align: 'right', body: true, weight: 'bold', color: dc, stroke: false });
    // the name gets whatever room the stats line leaves
    let nm = (c.name || '').slice(0, 22) + (c.dex ? ' · ' + t('dex.tag') : '');
    const room = r.w - 74 - measure(ctx, desc, 10.5, true);
    while (nm.length > 3 && measure(ctx, nm, 10, true) > room) nm = nm.slice(0, -2) + '…';
    text(ctx, nm, r.x + 44, y + 29, { size: 10, body: true, color: c.dex ? '#9be7ff' : C.dim, stroke: false });
    ui.buttons.push({ id: 'coin' + c.key, ...r, focusable: false, onClick: () => { if (c.blocked) { toast(t('dex.' + c.blocked), 3000); return; } if (wouldRepeat(S.slot, cur.cls, c.key)) return; cur.coin = c.key; S.coinMeta.set(c.key, c); saveDeck(); play('click'); } });
  });
  ctx.restore();
  if (rows.length > maxRows) text(ctx, t('scroll', { a: S.listScroll + 1, b: Math.min(rows.length, S.listScroll + maxRows), n: rows.length }), 14, ly + lh + 10, { size: 10, body: true, color: C.dim, stroke: false });
  text(ctx, t('data'), STAGE_W - 12, ly + lh + 10, { size: 10, align: 'right', body: true, color: C.dim, stroke: false });
  cgLink(STAGE_W - 150, ly + lh, 144, 20);
  S.listRect = { x: 6, y: listTop, w: STAGE_W - 12, h: ly + lh - listTop, rowH };
  if (S.armyFor) {
    const A = S.armyFor, has = S.deck.some(d => d.coin === A.coin);
    const lab = t(has ? 'cups.prepOk' : 'cups.prepFor', { s: A.symbol });
    panel(ctx, 30, 728, STAGE_W - 60, 28, has ? 'green' : 'red', 10, 2);
    text(ctx, lab, cx, 741, { size: fitText(ctx, lab, STAGE_W - 80, 13, true), align: 'center', body: true, weight: 'bold', strokeW: 3 });
    button('fight', 30, 762, STAGE_W - 60, 52, t('cups.joinThis', { s: A.symbol }), () => { searchEl.style.display = 'none'; playCup(A); }, { skin: 'gold', size: 22, disabled: !has });
    button('leaveCup', 60, 818, STAGE_W - 120, 18, '', () => { play('click'); S.armyFor = null; }, { skin: 'dark', r: 8, draw: (bx, by) => text(ctx, t('cups.leaveCup'), cx, by + 8, { size: 10, align: 'center', body: true, color: C.dim, stroke: false }) });
  } else if (S.armyFrom === 'boss' && S.boss.data?.boss) {
    const lbl = t('boss.fightBoss', { s: S.boss.data.boss.symbol });
    button('fight', 30, 774, STAGE_W - 60, 58, lbl, () => { searchEl.style.display = 'none'; playBoss(); }, { skin: 'gold', size: fitText(ctx, lbl, STAGE_W - 100, 24) });
  } else button('fight', 30, 774, STAGE_W - 60, 58, t('btn.battle'), () => { searchEl.style.display = 'none'; playVsBot(); }, { skin: 'gold', size: 26 });
}
function wouldRepeat(slot, cls, coin) {
  const j = S.deck.findIndex((c, i) => i !== slot && c.cls === cls && c.coin === coin);
  if (j < 0) return false;
  const m = S.coinMeta.get(coin);
  play('deny'); toast(t('toast.dup', { c: `${m?.symbol || ''} ${t('cls.' + cls)}` }), 2600);
  return true;
}
function deckHasRepeat() { return new Set(S.deck.map(c => c.cls + '|' + c.coin)).size !== S.deck.length; }
function walletDeploys(key) { const c = (S.wallet.coins || []).find(r => r.key === key); return c ? c.deploys : 0; }

const searchEl = document.getElementById('search');
searchEl.placeholder = t('search.ph');
let searchTimer = null, searchSeq = 0;
searchEl.addEventListener('input', () => {
  S.search.q = searchEl.value.trim();
  clearTimeout(searchTimer);
  if (!S.search.q) { S.search.rows = []; return; }
  const seq = ++searchSeq;
  searchTimer = setTimeout(async () => {
    S.search.busy = true; S.search.err = '';
    try {
      const r = await fetch('/api/search?q=' + encodeURIComponent(S.search.q));
      const j = await r.json();
      if (seq !== searchSeq) return;           // a newer search is on its way: drop this one
      if (!r.ok) throw new Error(j.error || 'Search failed');
      S.search.rows = j.coins || [];
    } catch (e) { if (seq !== searchSeq) return; S.search.err = tServer(e.message); S.search.rows = []; }
    S.search.busy = false;
  }, 350);
});
function placeSearch(x, y, w, h) {
  const p = stageToCss(x, y);
  Object.assign(searchEl.style, { left: p.x + 'px', top: p.y + 'px', width: (w * p.k) + 'px', height: (h * p.k) + 'px', fontSize: Math.max(14, 13 * p.k) + 'px' });
}

function drawLobby(now) {
  drawWorld(now, attractWorld()); shade(0.6);
  const x = 24, y = 220, w = STAGE_W - 48, h = 330, cx = STAGE_W / 2;
  panel(ctx, x, y, w, h, 'glass', 18, 5);
  if (S.room?.joining) {
    text(ctx, t('lobby.joining', { c: S.room.code }), cx, y + 60, { size: 24, align: 'center', color: C.gold });
    text(ctx, t('lock.title') + '…', cx, y + 100, { size: 14, align: 'center', body: true, weight: 'bold', stroke: false });
  } else if (S.room) {
    text(ctx, S.room.mode === 'wallet' ? t('lobby.wallet') : t('lobby.practice'), cx, y + 34, { size: 24, align: 'center', color: C.gold });
    text(ctx, t('lobby.send'), cx, y + 70, { size: 13, align: 'center', body: true, weight: 'bold', stroke: false });
    panel(ctx, x + 24, y + 88, w - 48, 52, 'paper', 12, 3);
    text(ctx, t('lobby.room', { c: S.room.code }), cx, y + 113, { size: 26, align: 'center', color: C.ink, stroke: false });
    const link = location.origin + '/?room=' + S.room.code;
    button('copy', x + 24, y + 156, w - 48, 52, navigator.share ? t('lobby.share') : t('lobby.copy'), async () => {
      play('click');
      try { if (navigator.share) await navigator.share({ title: 'Coinhorde', text: 'Fight my coin army', url: link }); else { await navigator.clipboard.writeText(link); toast(t('toast.copied')); } } catch { }
    }, { skin: 'gold' });
    text(ctx, t('lobby.wait') + '.'.repeat(1 + Math.floor(now / 400) % 3), cx, y + 232, { size: 13, align: 'center', body: true, color: C.dim, stroke: false });
  }
  button('leave', cx - 70, y + h - 64, 140, 44, t('btn.cancel'), () => { play('click'); wsSend({ t: 'leave' }); S.room = null; S.screen = 'title'; }, { skin: 'grey' });
}

function drawLocking(now) {
  drawWorld(now, attractWorld()); shade(0.7);
  const cx = STAGE_W / 2, y = 330;
  text(ctx, t('lock.title'), cx, y, { size: 30, align: 'center', color: C.gold });
  text(ctx, t('lock.sub'), cx, y + 34, { size: 12.5, align: 'center', body: true, weight: 'bold', stroke: false, color: C.dim });
  S.deck.forEach((c, i) => {
    const m = S.coinMeta.get(c.coin);
    drawToken(ctx, m?.image, m?.symbol, cx - 90 + i * 60, y + 90 + Math.sin(now / 160 + i) * 6, 20, 'none');
  });
  button('lockCancel', cx - 70, y + 150, 140, 44, t('btn.cancel'), () => { play('click'); goBack(); }, { skin: 'grey' });
}

function drawBattle(now) {
  const M = S.match, w = battleWorld(now);
  drawWorld(now, w);
  const last = M.snaps[M.snaps.length - 1];
  const tick = last ? last.tick + (now - last.at) / 1000 * sim.TICK_HZ : 0;
  const selCard = M.sel !== null ? myCards().find(c => c.ref === M.sel) : null;
  if (selCard && M.phase === 'running') {
    if (!selCard.card.stats.spell) {
      if (G.land) {
        ctx.fillStyle = 'rgba(61,139,255,0.14)'; ctx.fillRect(0, AY, 15 * TS, G.AH);
        ctx.fillStyle = 'rgba(255,77,90,0.10)'; ctx.fillRect(17 * TS, AY, 15 * TS, G.AH);
        ctx.fillStyle = 'rgba(61,139,255,0.8)'; ctx.fillRect(15 * TS - 2, AY, 2, G.AH);
      } else {
        ctx.fillStyle = 'rgba(61,139,255,0.14)'; ctx.fillRect(0, AY + 17 * TS, STAGE_W, 15 * TS);
        ctx.fillStyle = 'rgba(255,77,90,0.10)'; ctx.fillRect(0, AY, STAGE_W, 15 * TS);
        ctx.fillStyle = 'rgba(61,139,255,0.8)'; ctx.fillRect(0, AY + 17 * TS, STAGE_W, 2);
      }
    }
    if (M.ghost) {
      const g = M.ghost; ctx.globalAlpha = 0.65;
      if (selCard.card.stats.spell) { ctx.beginPath(); ctx.arc(g.px, g.py, selCard.card.stats.radius * TS, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,213,74,0.2)'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = C.gold; ctx.stroke(); }
      else unitIcon(selCard.card.cls, g.px, g.py, unitRadius(selCard.card.cls, selCard.card.stats.level), selCard.card.image, selCard.card.symbol, g.ok ? 'blue' : 'red', now);
      ctx.globalAlpha = 1;
    }
  }
  for (const q of M.pending || []) {
    const age = now - q.at; if (age > 1500) continue;
    ctx.globalAlpha = 0.75;
    if (q.card.stats.spell) { ctx.beginPath(); ctx.arc(q.px, q.py, q.card.stats.radius * TS, 0, Math.PI * 2); ctx.strokeStyle = C.gold; ctx.lineWidth = 2; ctx.stroke(); }
    else unitIcon(q.card.cls, q.px, q.py - 10 + Math.min(10, age / 15), unitRadius(q.card.cls, q.card.stats.level), q.card.image, q.card.symbol, 'blue', now);
    ctx.globalAlpha = 1;
  }
  if (G.land) panel(ctx, 4, 3, G.W - 8, TOP_H - 6, 'glass', 12, 2);
  else panel(ctx, view.L + 4, Math.min(3, view.T + 3), view.R - view.L - 8, TOP_H - 6 - Math.min(0, view.T), 'glass', 12, 2);
  ctx.beginPath(); ctx.arc(20, TOP_H / 2, 6, 0, Math.PI * 2); ctx.fillStyle = C.red; ctx.fill();
  const en = M.boss ? t('boss.dmg', { d: Math.round(sim.BOSS.hp - Math.max(0, (M.snaps.at(-1)?.bases || [0, sim.BOSS.hp])[1])).toLocaleString('en-US') }) : M.names[1 - M.side];
  text(ctx, en, 32, TOP_H / 2, { size: fitText(ctx, en, 106, 17), strokeW: 3, color: M.boss ? C.gold : '#fff' });
  if (M.phase === 'running' && !S.result) {
    const armed = S.leaveArmed > now;
    button('retreat', G.W - 84, TOP_H + 8, 76, 30, armed ? t('leave.sure') : M.boss ? t('boss.retreat') : t('btn.leave'), () => { play('click'); goBack(); }, { skin: armed ? 'red' : 'grey', size: 14 });
    if (armed) { const msg = t(M.boss ? 'leave.confirmBoss' : 'leave.confirm'); text(ctx, msg, G.W - 10, TOP_H + 52, { size: fitText(ctx, msg, G.W - 40, 13, true), align: 'right', body: true, weight: 'bold', color: '#ffd7db', strokeW: 3.5 }); }
  }
  const secs = M.phase === 'running' ? Math.max(0, Math.ceil((sim.MATCH_TICKS - tick) / sim.TICK_HZ)) : sim.MATCH_TICKS / sim.TICK_HZ;
  const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  rr(ctx, G.W / 2 - 34, 8, 68, TOP_H - 16, 10); ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fill();
  text(ctx, clock, G.W / 2, TOP_H / 2, { size: 20, align: 'center', color: secs <= 10 ? C.red : '#fff' });
  // double energy is shown on the energy bar itself, so it never covers the CoinGecko credit on narrow screens
  text(ctx, t('data'), G.W - 12, TOP_H / 2, { size: 9, align: 'right', body: true, color: C.dim, stroke: false });
  cgLink(G.W - 130, 6, 124, TOP_H - 12);
  const hy = AY + G.AH;
  if (G.land) panel(ctx, 0, hy, G.W, HUD_H + 20, 'glass', 0, 0);
  else panel(ctx, view.L, hy, view.R - view.L, Math.max(HUD_H, view.B - hy) + 4, 'glass', 0, 0);
  const e = M.phase === 'running' ? myEnergy(now) : sim.ENERGY.start / 100;
  costDrop(22, hy + 18, Math.floor(e), false, 1.05);
  const bx = 40, bw = G.W - 50;
  rr(ctx, bx, hy + 9, bw, 18, 9); ctx.fillStyle = '#120d26'; ctx.fill();
  if (e > 0) { rr(ctx, bx + 2, hy + 11, Math.max(14, (bw - 4) * e / 10), 14, 7); const eg = ctx.createLinearGradient(0, hy + 11, 0, hy + 25); eg.addColorStop(0, '#f6b8ff'); eg.addColorStop(1, '#a020d8'); ctx.fillStyle = eg; ctx.fill(); }
  ctx.fillStyle = 'rgba(18,13,38,0.8)'; for (let i = 1; i < 10; i++) ctx.fillRect(bx + 2 + (bw - 4) * i / 10 - 1, hy + 11, 2, 14);
  if (tick >= sim.DOUBLE_ENERGY_TICK) text(ctx, t('x2'), bx + bw - 8, hy + 18, { size: 11, align: 'right', color: '#fff', strokeW: 3 });
  const cards = myCards();
  const base = cards.filter(c => !c.loot), loot = cards.filter(c => c.loot);
  M.cardRects = [];
  base.forEach((c, i) => {
    const x = (G.land ? G.W / 2 - 174 : 8) + i * 87, y = hy + 34 - (M.sel === c.ref ? 8 : 0);
    const cost = sim.CLASSES[c.card.cls].cost, bl = budgetLeft(c.card);
    drawCard(x, y, 82, 112, c.card, { selected: M.sel === c.ref, dim: M.phase === 'running' && (e < cost || bl === 0), fill: Math.min(1, e / cost), budget: bl });
    M.cardRects.push({ ref: c.ref, x, y, w: 82, h: 112 });
  });
  loot.forEach((c, i) => {
    const lw = G.land ? 64 : 70;
    const x = G.land ? 10 + i * 70 : STAGE_W - 76, y = G.land ? hy + 46 - (M.sel === c.ref ? 6 : 0) : hy - 108 - i * 116 - (M.sel === c.ref ? 6 : 0);
    const cost = sim.CLASSES[c.card.cls].cost;
    drawCard(x, y, lw, 96, c.card, { selected: M.sel === c.ref, loot: true, dim: e < cost, fill: Math.min(1, e / cost) });
    text(ctx, t('loot'), x + lw / 2, y - 8, { size: 12, align: 'center', color: C.gold });
    M.cardRects.push({ ref: c.ref, x, y, w: lw, h: 96 });
  });
  if (S.lootBanner && now < S.lootBanner.until) {
    const lb = S.lootBanner;
    const label = t(lb.mine ? 'loot.mine' : 'loot.theirs', { c: `${lb.card.symbol} ${t('cls.' + lb.card.cls)}` });
    const lw = Math.min(360, G.W - 80), ly2 = AY + G.AH / 2 - 70;
    panel(ctx, G.W / 2 - lw / 2, ly2, lw, 44, lb.mine ? 'gold' : 'red', 14, 3);
    text(ctx, label, G.W / 2, ly2 + 21, { size: fitText(ctx, label, lw - 20, 20), align: 'center' });
  }
  if (!localStorage.getItem('cw.hinted') && M.phase === 'running') {
    const label = M.sel === null ? t('hint.card') : t('hint.field');
    const pulse = Math.sin(now / 200) * 3;
    const hw = Math.min(380, G.W - 60);
    panel(ctx, G.W / 2 - hw / 2, hy - 52 + pulse, hw, 38, 'paper', 12, 3);
    text(ctx, label, G.W / 2, hy - 34 + pulse, { size: fitText(ctx, label, hw - 20, 15, true), align: 'center', body: true, weight: 'bold', color: C.ink, stroke: false });
  }
  if (M.phase === 'prep') drawPrep(now);
  else if (M.phase === 'countdown') {
    const left = M.startIn - (now - M.goAt);
    shade(0.35);
    const n = Math.ceil(left / 1000), frac = (left % 1000) / 1000;
    if (n > 0) text(ctx, String(n), G.W / 2, AY + G.AH / 2, { size: 110 * (1 + frac * 0.35), align: 'center', color: C.gold, strokeW: 14 });
  } else if (M.phase === 'running' && M.goAt && now - M.goAt - M.startIn < 800) {
    const k = Math.max(0, (now - M.goAt - M.startIn) / 800);
    ctx.globalAlpha = 1 - k * k;
    text(ctx, t('fight'), G.W / 2, AY + G.AH / 2, { size: 64 * (1 + k * 0.3), align: 'center', color: C.gold, strokeW: 10 });
    ctx.globalAlpha = 1;
  }
}

function drawPrep(now) {
  const M = S.match, cx = G.W / 2;
  // vertical positions: portrait / landscape
  const P = G.land ? { title: 20, time: 40, opp: 62, ch: 100, vs: 194, you: 212, tip: 338, ready: 352, rh: 54, chg: 414, auto: 470 }
    : { title: 28, time: 54, opp: 84, ch: 112, vs: 238, you: 266, tip: 420, ready: 446, rh: 64, chg: 522, auto: 584 };
  shade(0.72);
  text(ctx, t('prep.title'), cx, AY + P.title, { size: G.land ? 24 : 28, align: 'center', color: C.gold });
  const at = M.cards[M.side][0]?.priceAt;
  if (at) text(ctx, t('prep.time', { t: at.replace('T', ' ').slice(0, 19) + ' UTC' }), cx, AY + P.time, { size: 10.5, align: 'center', body: true, color: C.dim, stroke: false });
  const row = (side, y, label, col) => {
    text(ctx, label, cx, y, { size: 17, align: 'center', color: col });
    M.cards[side].forEach((c, i) => drawCard(cx - 172 + i * 87, y + 12, 82, P.ch, c, {}));
  };
  row(1 - M.side, AY + P.opp, `${t('prep.opp')} · ${M.names[1 - M.side]}`, '#ff8f99');
  text(ctx, 'VS', cx, AY + P.vs, { size: G.land ? 26 : 34, align: 'center', color: '#fff', strokeW: 7 });
  row(M.side, AY + P.you, t('prep.you'), '#8cc2ff');
  text(ctx, t('prep.tip'), cx, AY + P.tip, { size: 12.5, align: 'center', body: true, weight: 'bold', color: '#fff', stroke: false });
  if (!M.readyFlags[M.side]) button('ready', cx - 140, AY + P.ready, 280, P.rh, t('prep.ready'), sendReady, { skin: 'gold', size: 30 });
  else text(ctx, t('prep.waiting'), cx, AY + P.ready + P.rh / 2, { size: 16, align: 'center', body: true, weight: 'bold', color: C.gold, strokeW: 4 });
  button('prepBack', 8, AY + 8, 74, 34, t('btn.back'), () => { play('click'); goBack(); }, { skin: 'grey', size: 15 });
  button('prepChange', cx - 90, AY + P.chg, 180, 44, t('prep.change'), () => {
    play('click'); const wasCup = S.match?.cup, wasBoss = !!S.match?.boss; wsSend({ t: 'leave' }); S.match = null; S.result = null; S.armyFor = wasCup && S.cupLast ? S.cupLast : null; S.armyFrom = wasBoss ? 'boss' : null; S.screen = 'army'; toast(t('toast.pickThenFight'));
  }, { skin: 'green', size: 18 });
  const left = Math.max(0, Math.ceil((M.prepEnds - now) / 1000));
  if (left <= 30) text(ctx, t('prep.auto', { s: left }), cx, AY + P.auto, { size: 11, align: 'center', body: true, color: C.dim, stroke: false });
}

function drawResult(now) {
  if (S.match) drawBattle(now);
  shade(0.66);
  const R = S.result, cx = G.W / 2;
  if (R.raid) return drawRaidResult(R, cx, now);
  const title = R.reason === 'disconnected' ? t('res.disc') : R.draw ? t('res.draw') : R.won ? t('res.win') : t('res.lose');
  const y = G.land ? 118 : 230, pop = Math.min(1, (now - (R.shownAt || (R.shownAt = now))) / 250);
  if (R.won) crown(cx, y - 62, now);
  text(ctx, title, cx, y, { size: 64 * (0.6 + 0.4 * pop), align: 'center', color: R.won ? C.gold : R.draw ? '#fff' : C.red, strokeW: 11 });
  const why = R.reason === 'base' ? t(R.won ? 'why.baseWin' : 'why.baseLose') : R.reason === 'time' ? t('why.time') : R.reason === 'forfeit' ? t(R.won ? 'why.forfeitWin' : 'why.forfeitLose') : '';
  text(ctx, why, cx, y + 52, { size: 15, align: 'center', body: true, weight: 'bold', strokeW: 4 });
  if (R.cup) text(ctx, `${t('cups.gain', { n: R.cupGain || 0 })}${R.cupScore ? ' · ' + t('cups.total', { p: R.cupScore.pts }) : ''}`, cx, y + 98, { size: 17, align: 'center', color: C.green, strokeW: 4 });
  if (R.cup && R.cupNote && t('cups.note.' + R.cupNote) !== 'cups.note.' + R.cupNote) text(ctx, t('cups.note.' + R.cupNote), cx, y + 120, { size: 13, align: 'center', color: '#e8e0ff', strokeW: 3 });
  if (R.levelChange) text(ctx, t(R.levelChange > 0 ? 'bot.up' : 'bot.down', { l: t('bot.lv' + botLv()) }), cx, y + 98, { size: 15, align: 'center', color: R.levelChange > 0 ? C.gold : '#e8e0ff', strokeW: 4 });
  if (R.bases && S.match) text(ctx, t('res.hp', { a: Math.max(0, Math.round(R.bases[S.match.side])), b: Math.max(0, Math.round(R.bases[1 - S.match.side])) }), cx, y + 76, { size: 12.5, align: 'center', body: true, color: C.dim, stroke: false });
  const bw = 260, bx = cx - bw / 2, by = y + 106 + (R.cup || R.levelChange ? 22 : 0);
  drawMvp(R, cx, bw, by, y, now);
  ctx.globalAlpha = Math.min(1, Math.max(0.15, (now - R.shownAt - 250) / 650));
  button('share', bx + bw - 78, by, 78, 60, t('btn.share'), () => { play('click'); doShare(R); }, { skin: 'purple', size: 17 });
  button('again', bx, by, bw - 86, 60, R.cup ? t('cups.again') : t('res.again'), () => { const cupId = R.cup; S.match = null; S.result = null; if (cupId && S.cupLast) playCup(S.cupLast); else if (S.room) { S.room = null; S.screen = 'title'; } else playVsBot(); }, { skin: 'gold', size: R.cup ? 22 : 26 });
  button('toarmy', bx, by + 70, bw, 48, t('res.army'), () => { play('click'); S.armyFor = R.cup && S.cupLast ? S.cupLast : null; S.armyFrom = null; S.match = null; S.result = null; S.screen = 'army'; }, { skin: 'green' });
  button('home', bx, by + 126, bw, 48, t('res.home'), () => { play('click'); S.match = null; S.result = null; S.screen = 'title'; }, { skin: 'blue' });
  if (R.replayId) {
    const label = R.verify === 'ok' ? t('res.verified') : R.verify === 'bad' ? t('res.mismatch') : R.verify === 'running' ? t('res.checking') : t('res.verify');
    button('verify', bx, by + 182, bw, 48, label, verifyReplay, { skin: R.verify === 'ok' ? 'green' : R.verify === 'bad' ? 'red' : 'grey' });
    text(ctx, t('res.verifyDesc'), cx, by + 244, { size: 11, align: 'center', body: true, color: C.dim, stroke: false });
  }
  ctx.globalAlpha = 1;
}
function crown(x, y, now) {
  const b = Math.sin(now / 300) * 3;
  ctx.save(); ctx.translate(x, y + b);
  ctx.beginPath(); ctx.moveTo(-36, 18); ctx.lineTo(-40, -14); ctx.lineTo(-18, 4); ctx.lineTo(0, -24); ctx.lineTo(18, 4); ctx.lineTo(40, -14); ctx.lineTo(36, 18); ctx.closePath();
  const g = ctx.createLinearGradient(0, -24, 0, 18); g.addColorStop(0, '#fff1a0'); g.addColorStop(1, '#f29d1b');
  ctx.fillStyle = g; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke();
  for (const [px, py] of [[-40, -14], [0, -24], [40, -14]]) { ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fillStyle = C.red; ctx.fill(); ctx.lineWidth = 2; ctx.stroke(); }
  ctx.restore();
}

function drawOffline() {
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#1a1630'; ctx.fillRect(0, 0, view.Wd, view.Hd); stageTransform(ctx);
  text(ctx, t('offline1'), STAGE_W / 2, STAGE_H / 2 - 14, { size: 18, align: 'center', body: true, weight: 'bold' });
  text(ctx, t('offline2'), STAGE_W / 2, STAGE_H / 2 + 14, { size: 14, align: 'center', body: true, color: C.dim });
}
function drawToast(now) {
  if (!S.toast || now > S.toast.until) return;
  const size = 14, w = Math.min(G.W - 30, measure(ctx, S.toast.msg, size, true) + 36), x = G.W / 2 - w / 2, y = 60;
  panel(ctx, x, y, w, 40, 'dark', 12, 3);
  text(ctx, S.toast.msg, G.W / 2, y + 19, { size: fitText(ctx, S.toast.msg, w - 20, size, true), align: 'center', body: true, weight: 'bold', strokeW: 3 });
}


// ---------------------------------------------------------------- cups (sponsored, on Solana devnet in the hackathon build)
S.cups = { list: [], cfg: null, at: 0, loading: false, detail: null, host: null };
async function loadCups(force) {
  if (S.cups.loading || (!force && performance.now() - S.cups.at < 10000)) return;
  S.cups.loading = true;
  try {
    if (!S.cups.cfg) S.cups.cfg = await (await fetch('/api/cups/config')).json();
    const j = await (await fetch('/api/cups' + (force ? '?fresh=1' : ''), { headers: S.wallet.token ? { authorization: 'Bearer ' + S.wallet.token } : {} })).json();
    S.cups.list = j.cups || []; S.cups.at = performance.now();
    for (const c of S.cups.list) if (c.coin && c.image) S.coinMeta.set(c.coin, { ...(S.coinMeta.get(c.coin) || {}), key: c.coin, symbol: c.symbol, image: c.image, price: c.price, name: c.name });
  } catch { } finally { S.cups.loading = false; }
}
function openCups() { play('click'); S.screen = 'cups'; S.cups.detail = null; S.cups.host = null; loadCups(true); }
let SB = null;
async function sol() { return SB || (SB = await import('./solana-bundle.js')); }
async function signAndSend(tx) {
  const p = phantom(); if (!p) throw new Error(t('toast.phantom'));
  const L = await sol();
  const conn = new L.Connection(S.cups.cfg.rpc, 'confirmed');
  tx.feePayer = new L.PublicKey(S.wallet.address);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  toast(t('cups.signing'), 8000);
  const signed = await p.signTransaction(tx);
  const sig = await conn.sendRawTransaction(signed.serialize());
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
  return sig;
}
function walletErr(e) { const m = String(e?.message || e || ''); return /reject|cancel/i.test(m) ? t('toast.cancelled') : m.slice(0, 120); }
async function playCup(c) {
  unlock(); play('click');
  if (!S.wallet.token) { toast(t('toast.walletFirst')); connectWallet(); return; }
  if (!S.deck.some(d => d.coin === c.coin)) { toast(t('cups.needCoin', { s: c.symbol }), 3200); S.armyFor = { id: c.id, coin: c.coin, symbol: c.symbol }; S.armyFrom = null; S.screen = 'army'; return; }
  S.armyFor = null;
  if (deckHasRepeat()) { S.screen = 'army'; toast(tServer('Each card must be different: change the class or the coin of the repeated card'), 3000); return; }
  S.cupLast = { id: c.id, coin: c.coin, symbol: c.symbol };
  wsSend({ t: 'play', vs: 'cup', cup: c.id, deck: S.deck });
}
async function getFaucet(coin) {
  unlock(); play('click');
  if (!S.wallet.token) { toast(t('toast.walletFirst')); connectWallet(); return; }
  try {
    toast('…', 8000);
    const r = await fetch('/api/faucet', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + S.wallet.token }, body: JSON.stringify({ coin }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    toast(t('cups.got', { a: Math.round(j.amount).toLocaleString('en-US'), s: j.symbol, u: j.usd, x: j.sol ? t('cups.gotSol', { n: j.sol }) : '' }), 4000);
    play('coins', 0.7);
  } catch (e) { toast(tServer(e.message), 3500); play('deny'); }
}
async function claimCup(c) {
  try {
    const L = await sol(); const w = new L.PublicKey(S.wallet.address);
    const tx = new L.Transaction().add(...L.claimIxs({ payer: w, winner: w, cup: new L.PublicKey(c.id), prizeMint: new L.PublicKey(c.prizeMint), place: c.myPlace }));
    await signAndSend(tx); toast(t('cups.claimOk'), 3500); play('coins', 0.9); loadCups(true);
  } catch (e) { toast(walletErr(e), 4000); play('deny'); }
}
async function hostCup() {
  const H = S.cups.host, cfg = S.cups.cfg;
  const price = S.coinMeta.get(H.coin)?.price;
  const symbol = S.coinMeta.get(H.coin)?.symbol || '';
  if (!(price > 0)) return;
  const authed = { 'content-type': 'application/json', authorization: 'Bearer ' + S.wallet.token };
  try {
    let tc = cfg.testCoins.find(c => c.coin === H.coin);
    if (!tc) {
      toast(t('host.making', { s: symbol }), 15000);
      const r = await fetch('/api/testcoin', { method: 'POST', headers: authed, body: JSON.stringify({ coin: H.coin }) });
      const j = await r.json(); if (!r.ok) throw new Error(tServer(j.error));
      tc = j; cfg.testCoins.push(j);
    }
    const L = await sol(); const w = new L.PublicKey(S.wallet.address), mint = new L.PublicKey(tc.mint);
    const units = BigInt(Math.round(H.usd / price * 10 ** tc.decimals));
    const conn = new L.Connection(cfg.rpc, 'confirmed');
    const balance = async () => (await conn.getParsedTokenAccountsByOwner(w, { mint })).value.reduce((a, v) => a + BigInt(v.account.data.parsed.info.tokenAmount.amount), 0n);
    if (await balance() < units) {
      toast(t('host.topping', { s: tc.symbol }), 15000);
      const r = await fetch('/api/faucet', { method: 'POST', headers: authed, body: JSON.stringify({ coin: H.coin }) });
      if (!r.ok) throw new Error(tServer((await r.json()).error));
    }
    if (await balance() < units) { toast(t('host.need', { s: tc.symbol }), 3500); play('deny'); return; }
    const now = Math.floor(Date.now() / 1000);
    const { ix } = L.createCupIx({ sponsor: w, treasury: new L.PublicKey(cfg.treasury), prizeMint: mint, cupId: BigInt(Date.now()), entryMint: mint, startTs: now, endTs: now + H.secs, payoutBps: [5000, 3000, 2000], prizeAmount: units });
    await signAndSend(new L.Transaction().add(ix));
    toast(t('host.done'), 3000); play('win', 0.6); S.cups.host = null; loadCups(true);
  } catch (e) { toast(walletErr(e), 4000); play('deny'); }
}
function fmtLeft(secs) {
  if (secs <= 0) return '0';
  const d = Math.floor(secs / 86400), h = Math.floor(secs % 86400 / 3600), m = Math.floor(secs % 3600 / 60);
  return d ? (lang === 'zh' ? `${d} 天 ${h} 小時` : `${d}d ${h}h`) : h ? (lang === 'zh' ? `${h} 小時 ${m} 分` : `${h}h ${m}m`) : (lang === 'zh' ? `${m} 分 ${Math.floor(secs % 60)} 秒` : `${m}m ${Math.floor(secs % 60)}s`);
}
const shortW = w => w ? w.slice(0, 4) + '…' + w.slice(-4) : '';
function drawCups(now) {
  drawWorld(now, attractWorld()); shade(0.8);
  if (performance.now() - S.cups.at > 15000) loadCups();
  const cx = STAGE_W / 2;
  button('back', 8, 8, 78, 38, t('btn.back'), () => { play('click'); S.screen = 'title'; }, { skin: 'grey', size: 16 });
  text(ctx, t('cups.title'), cx + 20, 27, { size: 26, align: 'center', color: C.gold });
  text(ctx, t('data'), STAGE_W - 10, 47, { size: 9, align: 'right', body: true, color: C.dim, stroke: false }); cgLink(STAGE_W - 120, 38, 112, 18);
  if (!S.wallet.address) {
    button('cwallet', 20, 56, STAGE_W - 40, 46, S.wallet.busy ? t('btn.walletBusy') : t('btn.wallet'), connectWallet, { skin: 'purple' });
  } else {
    panel(ctx, 20, 56, STAGE_W - 40, 40, 'dark', 12, 2);
    text(ctx, t('btn.walletOn', { a: shortW(S.wallet.address) }), cx, 75, { size: 15, align: 'center', color: C.green });
  }
  text(ctx, t('cups.phantom'), cx, 114, { size: 10.5, align: 'center', body: true, weight: 'bold', color: '#ffe3a0', stroke: false });
  text(ctx, t('cups.note'), cx, 130, { size: fitText(ctx, t('cups.note'), 340, 10, true), align: 'center', body: true, color: C.dim, stroke: false });
  const cfg = S.cups.cfg;
  if (cfg && !cfg.enabled) {
    text(ctx, t('cups.off'), cx, 210, { size: 16, align: 'center', body: true, weight: 'bold' });
    if (location.hostname !== 'coinhorde.xyz') text(ctx, t('cups.offLocal'), cx, 236, { size: fitText(ctx, t('cups.offLocal'), STAGE_W - 40, 12, true), align: 'center', body: true, color: C.dim, stroke: false });
  }
  else if (!S.cups.list.length) text(ctx, S.cups.loading ? '…' : t('cups.none'), cx, 220, { size: 16, align: 'center', body: true, weight: 'bold' });
  const nowS = Date.now() / 1000;
  // a prize waiting to be claimed comes first, then live cups; 3 to a page
  const rank = c => (c.myPlace !== null && c.myPlace !== undefined && !c.myClaimed) ? 0 : c.status === 'live' ? 1 : 2;
  const L = S.cups.list.map((c, i) => [c, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(a => a[0]);
  const pages = Math.max(1, Math.ceil(L.length / 3)), pg = Math.min(S.cups.page || 0, pages - 1);
  if (pages > 1) {
    button('cupPrev', 20, 730, 74, 40, '◀', () => { S.cups.page = (pg - 1 + pages) % pages; play('hover'); }, { skin: 'steel', size: 18 });
    text(ctx, t('cups.page', { p: pg + 1, n: pages }), cx, 750, { size: 15, align: 'center', body: true, weight: 'bold', strokeW: 3 });
    button('cupNext', STAGE_W - 94, 730, 74, 40, '▶', () => { S.cups.page = (pg + 1) % pages; play('hover'); }, { skin: 'steel', size: 18 });
  }
  L.slice(pg * 3, pg * 3 + 3).forEach((c, i) => {
    const y = 146 + i * 196, x = 8, w = STAGE_W - 16, h = 186;
    panel(ctx, x, y, w, h, c.status === 'live' ? 'blue' : 'dark', 16, 4);
    drawToken(ctx, c.image, c.symbol, x + 40, y + 42, 26, 'none');
    text(ctx, t('cups.name', { s: c.symbol }), x + 78, y + 24, { size: 22, color: '#fff' });
    const st = c.status === 'live' ? t('cups.live', { t: fmtLeft(c.endTs - nowS) }) : c.status === 'upcoming' ? t('cups.upcoming') : c.status === 'ended' ? t('cups.ended') : t('cups.settled');
    text(ctx, st, x + 78, y + 49, { size: 12, body: true, weight: 'bold', color: c.status === 'live' ? C.green : C.dim, strokeW: 3 });
    const prize = t('cups.prize', { a: Math.round(c.prizeUi || 0).toLocaleString('en-US'), s: c.prizeSymbol }) + (c.prizeUsd ? ` ≈ $${Math.round(c.prizeUsd)}` : '');
    text(ctx, prize, x + 78, y + 72, { size: fitText(ctx, prize, w - 90, 15), color: C.gold });
    const mine = c.me ? t('cups.mine', { p: c.me.pts, r: c.myRank }) : '';
    text(ctx, t('cups.entrants', { n: c.entrants }) + (mine ? ' · ' + mine : ''), x + 78, y + 94, { size: 11.5, body: true, weight: 'bold', color: '#e8e4ff', stroke: false });
    const by = y + 116;
    if (c.myPlace !== null && c.myPlace !== undefined && c.status === 'settled') {
      button('claim' + c.id, x + 12, by, 150, 44, c.myClaimed ? t('cups.claimed') : t('cups.claim'), () => { if (!c.myClaimed) claimCup(c); }, { skin: c.myClaimed ? 'grey' : 'gold', disabled: c.myClaimed });
    } else button('join' + c.id, x + 12, by, 150, 44, t('cups.join'), () => playCup(c), { skin: 'gold', disabled: c.status !== 'live', size: 20 });
    button('fau' + c.id, x + 168, by, 112, 44, t('cups.faucet', { s: c.symbol }), () => getFaucet(c.coin), { skin: 'green', size: 13 });
    button('lb' + c.id, x + 286, by, w - 298, 44, t('cups.board'), () => { play('click'); S.cups.detail = c; }, { skin: 'steel', size: 13 });
    if (c.top?.length) text(ctx, c.top.slice(0, 3).map((r, k) => `${k + 1}. ${shortW(r.wallet)} ${r.pts}`).join('   '), x + w / 2, y + 172, { size: 10, align: 'center', body: true, color: C.dim, stroke: false });
  });
  button('host', 30, 776, STAGE_W - 60, 52, t('cups.host'), () => { play('click'); searchEl.value = ''; S.search.q = ''; S.search.rows = []; S.cups.host = { coin: S.cups.cfg?.testCoins?.[0]?.coin, usd: 20, secs: 86400 }; }, { skin: 'purple', size: 18 });
  if (S.cups.detail) drawCupDetail(S.cups.detail);
  if (S.cups.host) drawHost(now);
  else if (searchEl.style.display !== 'none') { searchEl.style.display = 'none'; searchEl.placeholder = t('search.ph'); }
}
function drawCupDetail(c) {
  shade(0.6);
  const x = 16, y = 90, w = STAGE_W - 32, h = 660, cx = STAGE_W / 2;
  panel(ctx, x, y, w, h, 'glass', 18, 5);
  text(ctx, t('cups.name', { s: c.symbol }), cx, y + 30, { size: 24, align: 'center', color: C.gold });
  const parts = c.payoutBps.map(b => Math.round((c.prizeUi || 0) * b / 10000).toLocaleString('en-US'));
  text(ctx, `1st ${parts[0]} · 2nd ${parts[1]} · 3rd ${parts[2]} ${c.prizeSymbol}`, cx, y + 58, { size: fitText(ctx, `1st ${parts[0]} · 2nd ${parts[1]} · 3rd ${parts[2]} ${c.prizeSymbol}`, w - 30, 12, true), align: 'center', body: true, weight: 'bold', color: '#fff', stroke: false });
  (c.top || []).slice(0, 10).forEach((r, i) => {
    const ry = y + 82 + i * 30, me = r.wallet === S.wallet.address;
    rr(ctx, x + 14, ry, w - 28, 26, 8); ctx.fillStyle = me ? 'rgba(255,213,74,0.25)' : 'rgba(255,255,255,0.06)'; ctx.fill();
    text(ctx, `${i + 1}`, x + 32, ry + 13, { size: 15, align: 'center', color: i < 3 ? C.gold : '#fff' });
    text(ctx, shortW(r.wallet), x + 52, ry + 13, { size: 13, body: true, weight: 'bold', stroke: false });
    text(ctx, `${r.pts} pts · ${r.wins}/${r.played}`, x + w - 24, ry + 13, { size: 13, align: 'right', strokeW: 3 });
  });
  if (!(c.top || []).length) text(ctx, '—', cx, y + 110, { size: 16, align: 'center' });
  text(ctx, t('cups.rules'), x + 20, y + 400, { size: 18, color: C.gold });
  let ry = y + 422;
  ['cups.r1', 'cups.r2', 'cups.r3', 'cups.r4'].forEach((k, i) => { const ls = wrapLines(`${i + 1}. ${t(k)}`, w - 40, 12); ls.forEach((ln, j) => text(ctx, ln, x + 20, ry + j * 15, { size: 12, body: true, weight: 'bold', color: '#fff', stroke: false })); ry += ls.length * 15 + 10; });
  button('closeDetail', cx - 70, y + h - 62, 140, 44, t('btn.back'), () => { play('click'); S.cups.detail = null; }, { skin: 'grey' });
}
function drawHost(now) {
  shade(0.6);
  const H = S.cups.host, cfg = S.cups.cfg || {};
  const x = 16, y = 110, w = STAGE_W - 32, h = 600, cx = STAGE_W / 2;
  panel(ctx, x, y, w, h, 'glass', 18, 5);
  text(ctx, t('host.title'), cx, y + 30, { size: 24, align: 'center', color: C.gold });
  text(ctx, t('host.sub'), cx, y + 58, { size: 12, align: 'center', body: true, weight: 'bold', color: '#fff', stroke: false });
  text(ctx, t('host.coin'), x + 20, y + 88, { size: 16 });
  // the team searches for its own coin (name, ticker or Solana mint); quick picks below when nothing is typed
  searchEl.style.display = 'block';
  if (searchEl.placeholder !== t('host.searchPh')) searchEl.placeholder = t('host.searchPh');
  placeSearch(x + 14, y + 102, w - 28, 34);
  const found = S.search.q ? S.search.rows : [];
  const choices = (found.length ? found.map(c => { S.coinMeta.set(c.key, c); return c.key; })
    : [...new Set([...(cfg.testCoins || []).map(c => c.coin), ...S.deck.map(d => d.coin), ...S.pool.slice(0, 8).map(c => c.key)])]).filter(k => S.coinMeta.get(k)?.price > 0).slice(0, 6);
  text(ctx, S.search.busy ? t('search.busy') : found.length ? '' : S.search.q ? t('search.none') : t('host.quick'), x + 20, y + 146, { size: 10, body: true, color: C.dim, stroke: false });
  choices.forEach((k, i) => {
    const m = S.coinMeta.get(k);
    button('hc' + k, x + 14 + i * 48, y + 156, 44, 46, '', () => { H.coin = k; play('hover'); }, { skin: H.coin === k ? 'gold' : 'dark', r: 10, draw: (bx, by) => { drawToken(ctx, m?.image, m?.symbol, bx + 22, by + 17, 11, 'none'); text(ctx, (m?.symbol || '').slice(0, 6), bx + 22, by + 36, { size: fitText(ctx, (m?.symbol || '').slice(0, 6), 40, 10), align: 'center', strokeW: 2 }); } });
  });
  const pick = S.coinMeta.get(H.coin);
  if (pick) text(ctx, t('host.picked', { s: `${pick.symbol} · ${pick.name || ''}`.trim() }), x + 20, y + 210, { size: fitText(ctx, t('host.picked', { s: `${pick.symbol} · ${pick.name || ''}` }), w - 40, 12, true), body: true, weight: 'bold', color: C.green, stroke: false });
  text(ctx, t('host.prize'), x + 20, y + 240, { size: 16 });
  [10, 20].forEach((u, i) => button('hp' + u, x + 20 + i * 104, y + 254, 96, 44, '$' + u, () => { H.usd = u; play('hover'); }, { skin: H.usd === u ? 'gold' : 'dark' }));
  const price = S.coinMeta.get(H.coin)?.price, sym = S.coinMeta.get(H.coin)?.symbol || '';
  if (price) text(ctx, `≈ ${Math.round(H.usd / price).toLocaleString('en-US')} ${sym}`, x + 230, y + 276, { size: 12, body: true, weight: 'bold', color: C.dim, stroke: false });
  text(ctx, t('host.len'), x + 20, y + 320, { size: 16 });
  [[3600, 'host.h1'], [86400, 'host.d1'], [3 * 86400, 'host.d3']].forEach(([sec, k], i) => button('hl' + sec, x + 20 + i * 104, y + 334, 96, 44, t(k), () => { H.secs = sec; play('hover'); }, { skin: H.secs === sec ? 'gold' : 'dark', size: 16 }));
  text(ctx, t('host.fee', { f: cfg.feeSol ?? '?' }), cx, y + 408, { size: fitText(ctx, t('host.fee', { f: cfg.feeSol ?? '?' }), w - 30, 12, true), align: 'center', body: true, weight: 'bold', color: '#ffe3a0', stroke: false });
  text(ctx, t('cups.phantom'), cx, y + 428, { size: 11, align: 'center', body: true, color: C.dim, stroke: false });
  if (!S.wallet.address) button('hwallet', x + 30, y + 450, w - 60, 52, t('btn.wallet'), connectWallet, { skin: 'purple' });
  else {
    button('hgo', x + 30, y + 450, w - 60, 52, t('host.go'), hostCup, { skin: 'gold', size: 20 });

  }
  button('closeHost', cx - 70, y + h - 56, 140, 42, t('btn.cancel'), () => { play('click'); S.cups.host = null; searchEl.blur(); }, { skin: 'grey' });
}
function drawCupQueue(now) {
  drawWorld(now, attractWorld()); shade(0.65);
  const Q = S.cupQ, cx = STAGE_W / 2, y = 250;
  panel(ctx, 30, y, STAGE_W - 60, 300, 'glass', 18, 5);
  text(ctx, t('cups.queue') + '.'.repeat(1 + Math.floor(now / 400) % 3), cx, y + 40, { size: 26, align: 'center', color: C.gold });
  const left = Math.max(0, Math.ceil((Q.until - now) / 1000));
  text(ctx, t('cups.queueSub', { s: left }), cx, y + 80, { size: 13, align: 'center', body: true, weight: 'bold', color: '#fff', stroke: false });
  const m = S.coinMeta.get(Q.coin);
  drawToken(ctx, m?.image, Q.symbol, cx, y + 140, 28, 'none');
  text(ctx, t('cups.cardLeft', { s: Q.symbol, n: Q.deploys }), cx, y + 192, { size: 14, align: 'center', body: true, weight: 'bold', color: C.green, strokeW: 3 });
  button('qcancel', cx - 70, y + 230, 140, 44, t('btn.cancel'), () => { play('click'); wsSend({ t: 'leave' }); S.screen = 'cups'; }, { skin: 'grey' });
}

// ---------------------------------------------------------------- input
function battlePointer(kind, p) {
  const M = S.match; if (!M || S.result) return false;
  if (M.phase !== 'running') return false;
  const onCard = (M.cardRects || []).find(r => hit(r, p));
  if (ui.buttons.some(b => b.id === 'retreat' && hit(b, p))) return false;   // the retreat button sits on the field
  const inArena = p.y >= AY && p.y < AY + G.AH && p.x >= 0 && p.x < G.AW;
  if (kind === 'down') {
    if (onCard) { M.sel = M.sel === onCard.ref ? null : onCard.ref; M.drag = M.sel !== null; play('hover', 0.4); return true; }
    if (M.sel !== null && inArena) { M.armed = true; updateGhost(p); return true; }
    return false;
  }
  if (kind === 'move') { if (M.sel !== null && inArena) updateGhost(p); return true; }
  if (kind === 'up') {
    if (M.sel !== null && inArena && (M.drag || M.armed)) deployAt(p);
    M.drag = false; M.armed = false;
    return true;
  }
  return false;
}
function screenToWorld(p) {
  let x, y;
  if (G.land) { const sx = p.x / TS, sy = (p.y - AY) / TS; if (S.match.side === 1) { y = sx; x = 18 - sy; } else { y = 32 - sx; x = sy; } }
  else { x = p.x / TS; y = (p.y - AY) / TS; if (S.match.side === 1) { x = 18 - x; y = 32 - y; } }
  return { x: Math.round(x * 2) / 2, y: Math.round(y * 2) / 2 };
}
function updateGhost(p) {
  const M = S.match, w = screenToWorld(p);
  const c = myCards().find(c => c.ref === M.sel);
  M.ghost = { px: p.x, py: p.y, ok: c && sim.inZone(M.side, w.x, w.y, c.card.stats.spell) };
}
function deployAt(p) {
  const M = S.match, w = screenToWorld(p);
  const c = myCards().find(c => c.ref === M.sel); if (!c) return;
  if (!sim.inZone(M.side, w.x, w.y, c.card.stats.spell)) { play('deny'); toast(t('deny.half'), 1200); return; }
  if (myEnergy(performance.now()) < sim.CLASSES[c.card.cls].cost) { play('deny'); toast(t('deny.energy'), 1000); return; }
  wsSend({ t: 'deploy', card: c.ref, x: w.x, y: w.y });
  M.pending = (M.pending || []).filter(q => performance.now() - q.at < 1500);
  M.pending.push({ card: c.card, px: p.x, py: p.y, at: performance.now() });
  play('drop', 0.5);
  localStorage.setItem('cw.hinted', '1');
  M.sel = null; M.ghost = null;
}

let drag = null;
function onDown(ev) {
  unlock(); S.keyboardUsed = false;
  const p = toStage(ev.clientX, ev.clientY);
  if (S.screen === 'offline') { location.reload(); return; }
  if (S.screen === 'battle' && battlePointer('down', p)) return;
  if (S.screen === 'result' && performance.now() - (S.result?.shownAt || 0) < 900) return;   // taps meant for the battle
  const b = [...ui.buttons].reverse().find(b => !b.disabled && hit(b, p));
  ui.pressed = b ? { id: b.id, inside: true, b } : null;
  drag = S.screen === 'army' && S.listRect && hit(S.listRect, p) ? { y: p.y, scroll: S.listScroll, moved: false } : null;
}
function onMove(ev) {
  const p = toStage(ev.clientX, ev.clientY);
  if (S.screen === 'battle') { battlePointer('move', p); return; }
  if (ui.pressed) ui.pressed.inside = hit(ui.pressed.b, p);
  if (drag) {
    if (Math.abs(drag.y - p.y) > 6) { drag.moved = true; if (ui.pressed?.id?.startsWith('coin')) ui.pressed = null; }
    S.listScroll = Math.max(0, drag.scroll + Math.round((drag.y - p.y) / S.listRect.rowH));
  }
  const over = ui.buttons.find(b => !b.disabled && hit(b, p) && b.focusable);
  if (over && over.id !== ui.hoverId && ev.pointerType === 'mouse') { ui.hoverId = over.id; play('hover', 0.25); }
}
function onUp(ev) {
  const p = toStage(ev.clientX, ev.clientY);
  if (S.screen === 'battle' && battlePointer('up', p)) return;
  const pr = ui.pressed; ui.pressed = null;
  if (pr && hit(pr.b, p) && !(drag && drag.moved)) pr.b.onClick();
  drag = null;
}
addEventListener('pointerdown', ev => { if (ev.target === cv) { ev.preventDefault(); onDown(ev); } });
addEventListener('pointermove', onMove);
addEventListener('pointerup', onUp);
addEventListener('pointercancel', () => { ui.pressed = null; drag = null; if (S.match) { S.match.drag = false; S.match.ghost = null; } });
addEventListener('blur', () => { ui.pressed = null; drag = null; });
addEventListener('wheel', ev => { if (S.screen === 'army') S.listScroll = Math.max(0, S.listScroll + Math.sign(ev.deltaY)); }, { passive: true });
addEventListener('keydown', ev => {
  if (document.activeElement === searchEl) { if (ev.key === 'Escape') searchEl.blur(); return; }
  unlock(); S.keyboardUsed = true;
  if (S.screen === 'battle' && S.match && !S.result) {
    if (S.match.phase === 'prep' && (ev.key === 'Enter' || ev.key === ' ')) { sendReady(); return; }
    const n = Number(ev.key);
    if (n >= 1 && n <= 6) { const c = myCards()[n - 1]; if (c) { S.match.sel = c.ref; play('hover', 0.4); } }
    if (ev.key === 'Escape') { if (S.match.sel !== null) S.match.sel = null; else goBack(); }
    return;
  }
  const focusables = ui.buttons.filter(b => b.focusable && !b.disabled);
  if (['ArrowDown', 'ArrowRight', 'Tab'].includes(ev.key)) { ev.preventDefault(); ui.focus = (ui.focus + 1) % Math.max(1, focusables.length); play('hover', 0.25); }
  else if (['ArrowUp', 'ArrowLeft'].includes(ev.key)) { ev.preventDefault(); ui.focus = (ui.focus - 1 + focusables.length) % Math.max(1, focusables.length); play('hover', 0.25); }
  else if (ev.key === 'Enter' || ev.key === ' ') { const b = focusables[ui.focus]; if (b) { ev.preventDefault(); b.onClick(); } }
  else if (ev.key === 'Escape') goBack();
});

// ---------------------------------------------------------------- frame loop
let lastT = performance.now(), lastScreen = null;
function frame(now) {
  const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  if (S.screen !== lastScreen) { ui.focus = 0; lastScreen = S.screen; if (S.screen !== 'army') searchEl.style.display = 'none'; }
  const wide = innerWidth >= 900 && innerWidth / innerHeight >= 1.2;
  setLayout(wide && (S.screen === 'battle' || S.screen === 'result') ? 'land' : 'port');
  G = GEOM[view.layout];
  ui.buttons = [];
  if (S.screen !== 'battle' && S.screen !== 'result') stepAttract(dt, now);
  stepFx(dt);
  if (S.screen === 'boot') drawBoot();
  else if (S.screen === 'offline') drawOffline();
  else {
    if (sceneGen !== view.gen) buildScenery();
    drawBackdrop();
    if (S.screen === 'title') drawTitle(now);
    else if (S.screen === 'army') drawArmy(now);
    else if (S.screen === 'lobby') drawLobby(now);
    else if (S.screen === 'locking') drawLocking(now);
    else if (S.screen === 'battle') drawBattle(now);
    else if (S.screen === 'result') drawResult(now);
    else if (S.screen === 'cups') drawCups(now);
    else if (S.screen === 'boss') drawBossPage(now);
    else if (S.screen === 'missions') drawMissions(now);
    if (S.modal === 'share') drawShareModal(now);
    else if (S.screen === 'cupQueue') drawCupQueue(now);
  }
  drawToast(now);
  if (S.screen !== 'boot') panelsFrame(S, now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
boot();
window.__cw = S; window.__cwView = view; window.__cwUI = ui;


// ---------------------------------------------------------------- daily boss
async function loadBoss(force) {
  if (S.boss.loading || (!force && performance.now() - S.boss.at < 30000 && S.boss.data)) return;
  S.boss.loading = true;
  try {
    const j = await (await fetch('/api/boss', { headers: S.wallet.token ? { authorization: 'Bearer ' + S.wallet.token } : {} })).json();
    S.boss.data = j; S.boss.at = performance.now();
    for (const l of j.board?.legions || []) if (l.image) S.coinMeta.set(l.coin, { ...(S.coinMeta.get(l.coin) || {}), key: l.coin, symbol: l.symbol, image: l.image });
  } catch { } finally { S.boss.loading = false; }
}
function openBoss() { play('click'); S.screen = 'boss'; loadBoss(true); }
function playBoss() {
  unlock(); play('click');
  if (deckHasRepeat()) { S.armyFrom = 'boss'; S.screen = 'army'; toast(tServer('Each card must be different: change the class or the coin of the repeated card'), 3000); return; }
  if (!S.boss.data?.boss) { toast(t('boss.none')); return; }
  if (wsSend({ t: 'play', vs: 'boss', deck: S.deck })) { S.room = null; S.lastPlay = 'boss'; S.screen = 'locking'; }
}
function bossStyle(B) {
  const st = B.stats, secs = (st.slamEvery / sim.TICK_HZ).toFixed(1);
  const k = weightKey(st.level);
  const line = k === 'weight.heavy' ? t('boss.heavy', { s: secs }) : k === 'weight.rapid' ? t('boss.rapid', { s: secs }) : t('boss.mid', { s: secs });
  const tip = k === 'weight.heavy' ? t('boss.tipHeavy') : k === 'weight.rapid' ? t('boss.tipRapid') : t('boss.tipMid');
  return { line, tip, armor: st.armor };
}
const fmtN = n => Math.round(n || 0).toLocaleString('en-US');
function crownSmall(x, y) {
  ctx.save(); ctx.beginPath(); ctx.moveTo(x - 10, y + 6); ctx.lineTo(x - 10, y - 3); ctx.lineTo(x - 5, y + 1); ctx.lineTo(x, y - 6); ctx.lineTo(x + 5, y + 1); ctx.lineTo(x + 10, y - 3); ctx.lineTo(x + 10, y + 6); ctx.closePath();
  ctx.fillStyle = C.gold; ctx.fill(); ctx.lineWidth = 1.6; ctx.strokeStyle = C.ink; ctx.stroke(); ctx.restore();
}
function drawBossPage(now) {
  const cx = STAGE_W / 2;
  shade(0.35);
  button('back', 8, 8, 78, 38, t('btn.back'), () => { play('click'); S.screen = 'title'; }, { skin: 'grey', size: 16 });
  text(ctx, t('boss.title'), cx, 28, { size: 26, align: 'center', color: C.gold, strokeW: 6 });
  const D = S.boss.data, B = D?.boss;
  if (!B) { text(ctx, S.boss.loading ? t('boss.loading') : t('boss.none'), cx, 220, { size: 16, align: 'center', body: true, weight: 'bold', strokeW: 4 }); return; }
  panel(ctx, 12, 54, STAGE_W - 24, 252, 'glass', 16, 2);
  const pulse = 1 + Math.sin(now / 420) * 0.04;
  drawToken(ctx, B.image, B.symbol, cx, 126, 42 * pulse, 'red');
  ctx.save(); ctx.translate(cx, 84); ctx.scale(1.6, 1.6); crownSmall(0, 0); ctx.restore();
  const nm = `${B.name} (${B.symbol})`;
  text(ctx, nm, cx, 182, { size: fitText(ctx, nm, 300, 20), align: 'center', strokeW: 5 });
  text(ctx, `${fmtPrice(B.price)} · ${t('boss.locked')}`, cx, 204, { size: 12.5, align: 'center', body: true, weight: 'bold', color: '#ffe3a0', strokeW: 3 });
  const src = B.source === 'trending' ? t('boss.src', { n: B.trendRank || 1 }) : t('boss.fallback');
  text(ctx, src, cx, 223, { size: fitText(ctx, src, 320, 11.5, true), align: 'center', body: true, color: '#a9f3ff', stroke: false });
  const sty = bossStyle(B);
  text(ctx, sty.line, cx, 248, { size: fitText(ctx, sty.line, 320, 12.5, true), align: 'center', body: true, weight: 'bold', strokeW: 3 });
  if (sty.armor) text(ctx, t('boss.armor', { a: sty.armor }), cx, 267, { size: 11.5, align: 'center', body: true, color: C.dim, stroke: false });
  text(ctx, sty.tip, cx, 289, { size: fitText(ctx, sty.tip, 320, 12, true), align: 'center', body: true, weight: 'bold', color: C.green, strokeW: 3 });
  const W = D.board?.world || { runs: 0, dealt: 0, kills: 0 };
  const wl = t('boss.world', { r: fmtN(W.runs), d: fmtN(W.dealt), k: fmtN(W.kills) });
  text(ctx, wl, cx, 326, { size: fitText(ctx, wl, 330, 12.5, true), align: 'center', body: true, weight: 'bold', color: C.gold, strokeW: 3 });
  // two boards side by side
  const colW = (STAGE_W - 30) / 2, top = 344, rowH = 27;
  for (const [ci, title] of [[0, t('boss.legions')], [1, t('boss.players')]]) {
    const x0 = 12 + ci * (colW + 6);
    panel(ctx, x0, top, colW, 232, 'glass', 12, 2);
    text(ctx, title, x0 + colW / 2, top + 16, { size: 13, align: 'center', color: C.gold, strokeW: 3 });
    const rows = ci === 0 ? (D.board?.legions || []) : (D.board?.top || []);
    if (!rows.length) text(ctx, t('boss.empty'), x0 + colW / 2, top + 60, { size: 11.5, align: 'center', body: true, color: C.dim, stroke: false });
    rows.slice(0, 7).forEach((r, i) => {
      const y = top + 42 + i * rowH;
      text(ctx, String(i + 1), x0 + 12, y, { size: 12, align: 'center', color: i === 0 ? C.gold : '#fff', strokeW: 2.5 });
      if (ci === 0) {
        drawToken(ctx, r.image, r.symbol, x0 + 32, y, 9, 'blue');
        text(ctx, r.symbol || r.coin.slice(3), x0 + 46, y, { size: fitText(ctx, r.symbol || '', 52, 12), strokeW: 2.5 });
      } else {
        const me = r.wallet === S.wallet.address;
        text(ctx, shortW(r.wallet), x0 + 24, y, { size: 11, body: true, weight: 'bold', color: me ? C.gold : '#fff', stroke: false });
        if (r.killed) crownSmall(x0 + colW - 62, y - 1);
      }
      text(ctx, fmtN(ci === 0 ? r.dealt : r.score), x0 + colW - 8, y, { size: 12, align: 'right', strokeW: 2.5 });
    });
  }
  const me = D.board?.me;
  let ly = 592;
  const myBest = Number(localStorage.getItem('cw.raidBest.' + B.day)) || 0, myMedal = localStorage.getItem('cw.raidMedal.' + B.day);
  if (me) text(ctx, t('boss.me', { s: fmtN(me.score), r: me.rank }), cx, ly, { size: 12.5, align: 'center', body: true, weight: 'bold', color: C.gold, strokeW: 3 });
  else if (myBest) text(ctx, t('boss.mine', { s: fmtN(myBest) }) + (myMedal ? ' · ' + t('medal.' + myMedal) : ''), cx, ly, { size: 12.5, align: 'center', body: true, weight: 'bold', color: C.gold, strokeW: 3 });
  if (!me && !S.wallet.address) text(ctx, t('boss.signin'), cx, ly + (myBest ? 19 : 0), { size: 12, align: 'center', body: true, color: '#e8e0ff', stroke: false });
  const Y = D.board?.yesterday;
  if (Y && !(myBest && !me && !S.wallet.address)) {
    const yl = Y.champion ? t('boss.yesterday', { s: Y.symbol, w: shortW(Y.champion.wallet), p: fmtN(Y.champion.score) }) : t('boss.yesterdayNone', { s: Y.symbol });
    text(ctx, yl, cx, ly + 20, { size: fitText(ctx, yl, 330, 11, true), align: 'center', body: true, color: C.dim, stroke: false });
  }
  button('bossGo', cx - 125, 640, 250, 62, t('boss.go'), playBoss, { skin: 'gold', size: 28 });
  button('bossArmy', cx - 125, 712, 250, 48, t('btn.army'), () => { play('click'); S.armyFrom = 'boss'; S.armyFor = null; S.screen = 'army'; }, { skin: 'green' });
  button('armyStripB', cx - 125, 768, 250, 50, '', () => { play('click'); S.armyFrom = 'boss'; S.armyFor = null; S.screen = 'army'; }, {
    skin: 'glass', r: 14, draw: (bx, by) => { S.deck.forEach((c, i) => { const m = S.coinMeta.get(c.coin); unitIcon(c.cls, cx - 84 + i * 56, by + 25, 11, m?.image, m?.symbol, 'none', now); }); },
  });
  text(ctx, t('data'), cx, 830, { size: 9.5, align: 'center', body: true, color: C.dim, stroke: false });
  cgLink(cx - 80, 820, 160, 20);
}
// the boss stands where the enemy castle would be: its coin, a crown, an aura that heats up with each phase
function drawBossBody(w, now) {
  const B = w.boss, live = w.bossLive, hp = w.bases[1];
  const [bx, by] = W2S(sim.BOSS.x, sim.BOSS.y, w.flip);
  const r = sim.BOSS.radius * TS * 0.82, phase = live?.phase || 1;
  ctx.save();
  ctx.beginPath(); ctx.ellipse(bx, by + r * 0.82, r * 1.05, r * 0.36, 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(0,0,0,0.32)'; ctx.fill();
  const g = ctx.createRadialGradient(bx, by, r * 0.5, bx, by, r * 1.6);
  g.addColorStop(0, phase === 3 ? 'rgba(255,50,60,0.55)' : phase === 2 ? 'rgba(255,140,50,0.42)' : 'rgba(255,214,90,0.3)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(bx, by, r * 1.6, 0, Math.PI * 2); ctx.fill();
  const breathe = hp > 0 ? 1 + Math.sin(now / (phase === 3 ? 180 : 420)) * 0.035 : 1;
  drawToken(ctx, B.image, B.symbol, bx, by + 2, r * breathe, 'red');
  if (hp > 0) { ctx.save(); ctx.translate(bx, by + 2 - r * 0.92); ctx.scale(1.7, 1.7); crownSmall(0, 0); ctx.restore(); }
  else { ctx.globalAlpha = 0.55; ctx.beginPath(); ctx.arc(bx, by + 2, r, 0, Math.PI * 2); ctx.fillStyle = '#1a1030'; ctx.fill(); ctx.globalAlpha = 1; }
  // HP bar with the two rage marks
  const bw = Math.min(170, r * 3.2), yy = by + r + 6, frac = Math.max(0, hp / sim.BOSS.hp);
  rr(ctx, bx - bw / 2 - 2, yy - 2, bw + 4, 16, 8); ctx.fillStyle = C.ink; ctx.fill();
  rr(ctx, bx - bw / 2, yy, bw, 12, 6); ctx.fillStyle = '#3b3160'; ctx.fill();
  if (frac > 0) { rr(ctx, bx - bw / 2, yy, Math.max(12, bw * frac), 12, 6); ctx.fillStyle = phase === 3 ? '#ff4d5a' : phase === 2 ? '#ff9a3c' : '#ff6b77'; ctx.fill(); }
  ctx.fillStyle = C.ink; for (const f of [1 / 3, 2 / 3]) ctx.fillRect(bx - bw / 2 + bw * f - 1, yy, 2, 12);
  text(ctx, `${fmtN(Math.max(0, hp))} / ${fmtN(sim.BOSS.hp)}`, bx, yy + 6, { size: 10, align: 'center', strokeW: 2.5 });
  ctx.restore();
}
function drawSlamWarning(w, now) {
  const [x, y, r, left] = w.bossLive.slam, [sx, sy] = W2S(x, y, w.flip), R = r * TS;
  const k = Math.max(0, Math.min(1, 1 - left / sim.BOSS.warn));
  ctx.save();
  ctx.beginPath(); ctx.arc(sx, sy, R, 0, Math.PI * 2); ctx.fillStyle = `rgba(255,40,60,${0.12 + 0.22 * k})`; ctx.fill();
  ctx.setLineDash([9, 6]); ctx.lineDashOffset = -now / 40; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,70,90,0.95)'; ctx.stroke(); ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(sx, sy, R * k, 0, Math.PI * 2); ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,220,220,0.8)'; ctx.stroke();
  ctx.restore();
}
function drawRaidResult(R, cx, now) {
  const r = R.raid, y = G.land ? 118 : 230, pop = Math.min(1, (now - (R.shownAt || (R.shownAt = now))) / 250);
  if (r.killed) crown(cx, y - 62, now);
  const title = r.killed ? t('res.killed') : t('res.raid', { d: fmtN(r.dealt) });
  text(ctx, title, cx, y, { size: fitText(ctx, title, G.W - 30, 54) * (0.6 + 0.4 * pop), align: 'center', color: r.killed ? C.gold : '#fff', strokeW: 10 });
  const why = R.reason === 'retreat' ? t('why.retreat') : R.reason === 'boss' ? t('why.boss') : R.reason === 'base' ? t('why.bossBase') : t('why.bossTime');
  text(ctx, why, cx, y + 50, { size: 14, align: 'center', body: true, weight: 'bold', strokeW: 4 });
  if (r.medal) drawMedal(cx + (G.land ? 250 : 120), y - 58, r.medal, now);
  const sl = t('res.score', { s: fmtN(r.score) }) + (r.rank ? ' · ' + t('res.rank', { r: r.rank }) : '') + (R.newBest && R.prevBest ? ' · ' + t('res.newBest') : '');
  text(ctx, sl, cx, y + 80, { size: fitText(ctx, sl, G.W - 30, 19), align: 'center', color: C.gold, strokeW: 4 });
  const beat = r.short ? t('res.raidShort') : r.raids > 1 ? t('res.beat', { p: r.beat, n: fmtN(r.raids - 1) }) : r.raids === 1 ? t('res.firstRaid') : '';
  text(ctx, beat, cx, y + 104, { size: fitText(ctx, beat, G.W - 30, 13.5, true), align: 'center', body: true, weight: 'bold', color: '#a9f3ff', strokeW: 3 });
  const next = r.killed ? null : r.dealt < sim.BOSS.hp * 0.3 ? ['medal.bronze', sim.BOSS.hp * 0.3] : r.dealt < sim.BOSS.hp * 0.6 ? ['medal.silver', sim.BOSS.hp * 0.6] : ['medal.gold', sim.BOSS.hp];
  const hint = next && !r.short ? t('res.nextMedal', { m: t(next[0]), d: fmtN(next[1] - r.dealt) }) : '';
  const sub = [hint, !r.rank && !r.short ? t('boss.signin') : ''].filter(Boolean).join(' · ');
  if (sub) text(ctx, sub, cx, y + 124, { size: fitText(ctx, sub, G.W - 30, 12, true), align: 'center', body: true, color: '#e8e0ff', stroke: false });
  const bw = 260, bx = cx - bw / 2, by = y + 140;
  drawMvp(R, cx, bw, by, y, now);
  ctx.globalAlpha = Math.min(1, Math.max(0.15, (now - R.shownAt - 250) / 650));
  button('share', bx + bw - 78, by, 78, 60, t('btn.share'), () => { play('click'); doShare(R); }, { skin: 'purple', size: 17 });
  button('again', bx, by, bw - 86, 60, t('res.again'), () => { S.match = null; S.result = null; playBoss(); }, { skin: 'gold', size: 24 });
  button('board', bx, by + 70, bw, 48, t('res.board'), () => { play('click'); S.match = null; S.result = null; openBoss(); }, { skin: 'purple' });
  button('home', bx, by + 126, bw, 48, t('res.home'), () => { play('click'); S.match = null; S.result = null; S.screen = 'title'; }, { skin: 'blue' });
  if (R.replayId) {
    const label = R.verify === 'ok' ? t('res.verified') : R.verify === 'bad' ? t('res.mismatch') : R.verify === 'running' ? t('res.checking') : t('res.verify');
    button('verify', bx, by + 182, bw, 48, label, verifyReplay, { skin: R.verify === 'ok' ? 'green' : R.verify === 'bad' ? 'red' : 'grey' });
  }
  ctx.globalAlpha = 1;
}


// ---------------------------------------------------------------- one back action for every screen
// On-screen back buttons, Esc and the phone's back gesture all come here, so no screen is a dead end.
function goBack() {
  const sc = S.screen, M = S.match;
  if (S.modal) { S.modal = null; return; }
  if (sc === 'battle' && M && !S.result) {
    if (M.phase === 'running') {
      // leaving a running match ends it (a loss; in a boss raid the damage counts): ask with a second tap
      if (S.leaveArmed > performance.now()) { S.leaveArmed = 0; wsSend({ t: 'leave' }); }
      else { S.leaveArmed = performance.now() + 3000; play('deny', 0.4); }
      return;
    }
    const wasBoss = !!M.boss;
    wsSend({ t: 'leave' }); S.match = null; S.result = null; S.screen = wasBoss ? 'boss' : 'title';
    return;
  }
  if (sc === 'result') { const wasBoss = !!S.result?.raid; S.match = null; S.result = null; S.screen = wasBoss ? 'boss' : 'title'; return; }
  if (sc === 'locking') { S.lockCancelled = true; wsSend({ t: 'leave' }); S.screen = S.lastPlay === 'boss' ? 'boss' : 'title'; S.room = null; return; }
  if (sc === 'lobby') { wsSend({ t: 'leave' }); S.room = null; S.screen = 'title'; return; }
  if (sc === 'cupQueue') { wsSend({ t: 'leave' }); S.screen = 'cups'; return; }
  if (sc === 'cups') { if (S.cups.detail) S.cups.detail = null; else if (S.cups.host) S.cups.host = null; else S.screen = 'title'; return; }
  if (sc === 'army') { searchEl.style.display = 'none'; S.screen = S.armyFrom === 'boss' ? 'boss' : S.armyFor ? 'cups' : 'title'; S.armyFor = null; S.armyFrom = null; return; }
  if (sc === 'boss' || sc === 'missions') { S.screen = 'title'; return; }
}
// the browser/phone back gesture steps back inside the game instead of leaving the site
addEventListener('popstate', () => { if (S.screen !== 'title' && S.screen !== 'boot' && S.screen !== 'offline') goBack(); });
setInterval(() => {
  const inGame = S.screen !== 'title' && S.screen !== 'boot' && S.screen !== 'offline';
  if (inGame && !history.state?.cw) history.pushState({ cw: 1 }, '');
  // back on the title by an in-game button: drop our extra history entry so one back press leaves the site
  else if (S.screen === 'title' && history.state?.cw && !S.popping) { S.popping = true; history.back(); setTimeout(() => { S.popping = false; }, 500); }
}, 250);


// medal: bronze 30% of the boss's HP, silver 60%, gold = the kill
const MEDAL_COL = { bronze: ['#e6a066', '#a8622e'], silver: ['#eef1f6', '#9aa3b5'], gold: ['#ffe27a', '#d69a12'] };
function drawMedal(x, y, kind, now) {
  const [c1, c2] = MEDAL_COL[kind], b = Math.sin(now / 350) * 2;
  ctx.save(); ctx.translate(x, y + b);
  ctx.fillStyle = '#e8434f'; ctx.beginPath(); ctx.moveTo(-14, -30); ctx.lineTo(-4, -30); ctx.lineTo(4, -6); ctx.lineTo(-6, -6); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#3d7bff'; ctx.beginPath(); ctx.moveTo(14, -30); ctx.lineTo(4, -30); ctx.lineTo(-4, -6); ctx.lineTo(6, -6); ctx.closePath(); ctx.fill();
  const g = ctx.createLinearGradient(0, -6, 0, 30); g.addColorStop(0, c1); g.addColorStop(1, c2);
  ctx.beginPath(); ctx.arc(0, 10, 20, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill(); ctx.lineWidth = 3; ctx.strokeStyle = C.ink; ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 10, 13, 0, Math.PI * 2); ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.stroke();
  ctx.restore();
  text(ctx, t('medal.' + kind), x, y + 46, { size: 13, align: 'center', color: c1, strokeW: 3.5 });
}
// MVP: the player's card that dealt the most damage. Phones: a strip above the title; wide screens: the card beside the buttons.
function drawMvp(R, cx, bw, by, ty, now) {
  const v = R.mvp; if (!v) return;
  const l = t(R.raid ? 'res.mvpDmgAll' : 'res.mvpDmg', { d: fmtN(v.dmg), k: v.kills });
  if (G.land) {
    const x = cx + bw / 2 + 24;
    text(ctx, t('res.mvp'), x + 41, by - 10, { size: 15, align: 'center', color: C.gold, strokeW: 4 });
    drawCard(x, by, 82, 112, v.card, {});
    text(ctx, l, x + 41, by + 126, { size: fitText(ctx, l, 160, 12, true), align: 'center', body: true, weight: 'bold', strokeW: 3 });
    return;
  }
  const w = 300, h = 46, x = cx - w / 2, y = ty - 152;
  panel(ctx, x, y, w, h, 'glass', 14, 2);
  unitIcon(v.card.cls, x + 28, y + h / 2 + 2, 13, v.card.image, v.card.symbol, 'blue', now);
  text(ctx, t('res.mvp'), x + 52, y + 15, { size: 12, color: C.gold, strokeW: 3 });
  const nm = `${v.card.symbol} ${t('cls.' + v.card.cls)}`;
  text(ctx, nm, x + 52 + measure(ctx, t('res.mvp'), 12) + 8, y + 15, { size: fitText(ctx, nm, 150, 13), strokeW: 3 });
  text(ctx, l, x + 52, y + 33, { size: fitText(ctx, l, w - 64, 11.5, true), body: true, weight: 'bold', color: '#e8e0ff', stroke: false });
}

function cgLink(x, y, w, h) { ui.buttons.push({ id: 'cgLink' + x, x, y, w, h, focusable: false, onClick: () => window.open('https://www.coingecko.com/en/api', '_blank', 'noopener') }); }


// ---------------------------------------------------------------- share a result
// A picture of the result plus a line of text: phones get the system share sheet, desktops a small menu.
const SHARE_URL = 'https://coinhorde.xyz';
const MEDAL_EMOJI = { gold: '🥇', silver: '🥈', bronze: '🥉' };
function shareText(R) {
  if (R.raid) return t('share.raid', { d: fmtN(R.raid.dealt), s: S.match?.boss?.symbol || '' }) + (R.raid.medal ? ' ' + MEDAL_EMOJI[R.raid.medal] : '');
  const who = S.match?.botLevel ? t('share.bot', { l: t('bot.lv' + S.match.botLevel) }) : t('share.friend');
  const mv = R.mvp ? ' ' + t('share.mvp', { c: `${R.mvp.card.symbol} ${t('cls.' + R.mvp.card.cls)}` }) : '';
  return t(R.won ? 'share.win' : R.draw ? 'share.draw' : 'share.lose', { o: who }) + mv;
}
function drawShareCard(R) {
  const W = 1200, H = 630, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), saved = ctx; ctx = g;
  try {
    const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, '#2d1f5c'); bg.addColorStop(1, '#120d26');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.fillStyle = '#3f9a45'; g.fillRect(0, H - 92, W, 92); g.fillStyle = '#2c7a35'; g.fillRect(0, H - 92, W, 10);
    const M = S.match, raid = R.raid, B = M?.boss;
    const hero = raid ? { image: B.image, symbol: B.symbol, cls: null } : (R.mvp?.card || M?.cards?.[M.side]?.[0]);
    g.beginPath(); g.arc(290, 300, 205, 0, Math.PI * 2); g.fillStyle = raid ? 'rgba(255,90,90,0.18)' : 'rgba(110,170,255,0.18)'; g.fill();
    if (hero) {
      drawToken(g, hero.image, hero.symbol, 290, 300, 150, raid ? 'red' : 'blue');
      if (hero.cls && hero.cls !== 'fireball') drawGear(g, hero.cls, 290, 300, 150, 1, 0, 0, 0);
    }
    if (raid) { g.save(); g.translate(290, 160); g.scale(4, 4); crownSmall(0, 0); g.restore(); }
    if (raid?.medal) { g.save(); g.translate(430, 420); g.scale(2.2, 2.2); drawMedal(0, 0, raid.medal, 0); g.restore(); }
    const x = 560;
    text(g, 'COINHORDE', x, 92, { size: 58, color: C.gold, strokeW: 9 });
    if (lang === 'zh') text(g, '幣大軍', x + measure(g, 'COINHORDE', 58) + 18, 98, { size: 34, color: C.gold, strokeW: 6 });
    let head, sub1, sub2;
    if (raid) {
      head = raid.killed ? t('res.killed') : t('res.raid', { d: fmtN(raid.dealt) });
      sub1 = t('card.boss', { s: B.symbol });
      sub2 = raid.short ? t('res.raidShort') : raid.raids > 1 ? t('res.beat', { p: raid.beat, n: fmtN(raid.raids - 1) }) : t('res.firstRaid');
    } else {
      head = R.won ? t('res.win') : R.draw ? t('res.draw') : t('res.lose');
      sub1 = M?.botLevel ? t('card.vsBot', { l: t('bot.lv' + M.botLevel) }) : t('card.vsFriend');
      sub2 = R.mvp ? `${t('res.mvp')}${lang === 'zh' ? '：' : ': '}${R.mvp.card.symbol} ${t('cls.' + R.mvp.card.cls)} · ${t('res.mvpDmg', { d: fmtN(R.mvp.dmg), k: R.mvp.kills })}` : '';
    }
    text(g, head, x, 205, { size: fitText(g, head, W - x - 40, 84), color: raid ? '#fff' : R.won ? C.gold : '#fff', strokeW: 12 });
    text(g, sub1, x, 290, { size: fitText(g, sub1, W - x - 40, 34, true), body: true, weight: 'bold', color: '#ffe3a0', strokeW: 6 });
    if (sub2) text(g, sub2, x, 340, { size: fitText(g, sub2, W - x - 40, 28, true), body: true, weight: 'bold', color: '#a9f3ff', strokeW: 5 });
    text(g, t('card.tag'), x, 420, { size: fitText(g, t('card.tag'), W - x - 40, 30, true), body: true, weight: 'bold', strokeW: 5 });
    text(g, 'coinhorde.xyz', 40, H - 44, { size: 40, strokeW: 7 });
    text(g, t('data'), W - 32, H - 44, { size: 22, align: 'right', body: true, weight: 'bold', strokeW: 4 });
  } finally { ctx = saved; }
  return c;
}
async function doShare(R) {
  const card = drawShareCard(R), txt = shareText(R);
  const blob = await new Promise(r => card.toBlob(r, 'image/png'));
  noteMission('share');
  const phone = typeof navigator.share === 'function' && matchMedia('(pointer: coarse)').matches;
  if (phone) {
    try {
      const file = blob && new File([blob], 'coinhorde.png', { type: 'image/png' });
      if (file && navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], text: `${txt} ${SHARE_URL}` });
      else await navigator.share({ text: txt, url: SHARE_URL });
      return;
    } catch (e) { if (e?.name === 'AbortError') return; }
  }
  if (S.share?.objUrl) URL.revokeObjectURL(S.share.objUrl);
  S.share = { txt, card, objUrl: blob ? URL.createObjectURL(blob) : null };
  S.modal = 'share';
}
const SHARE_TO = [
  ['X', u => `https://x.com/intent/tweet?text=${encodeURIComponent(S.share.txt)}&url=${encodeURIComponent(u)}`],
  ['Telegram', u => `https://t.me/share/url?url=${encodeURIComponent(u)}&text=${encodeURIComponent(S.share.txt)}`],
  ['LINE', u => `https://social-plugins.line.me/lineit/share?url=${encodeURIComponent(u)}`],
  ['Threads', u => `https://www.threads.com/intent/post?text=${encodeURIComponent(S.share.txt)}&url=${encodeURIComponent(u)}`],
  ['Facebook', u => `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(u)}`],
];
function drawShareModal(now) {
  shade(0.7);
  ui.buttons.push({ id: 'shareBlock', x: -9999, y: -9999, w: 99999, h: 99999, focusable: false, onClick: () => {} });   // taps never reach the screen below
  const w = 320, h = 430, x = G.W / 2 - w / 2, y = Math.max(view.T + 10, (G.land ? 560 : 840) / 2 - h / 2);
  panel(ctx, x, y, w, h, 'glass', 18, 5);
  text(ctx, t('share.title'), x + w / 2, y + 28, { size: 22, align: 'center', color: C.gold });
  if (S.share?.card) ctx.drawImage(S.share.card, x + 16, y + 52, w - 32, (w - 32) * 630 / 1200);
  const by = y + 52 + (w - 32) * 630 / 1200 + 14;
  SHARE_TO.forEach(([name, url], i) => {
    const col = i % 3, row = Math.floor(i / 3), bw = (w - 32 - 16) / 3;
    button('sh' + name, x + 16 + col * (bw + 8), by + row * 52, bw, 44, name, () => { play('click'); window.open(url(SHARE_URL), '_blank', 'noopener'); }, { skin: 'blue', size: 15 });
  });
  const bw = (w - 32 - 16) / 3;
  button('shCopy', x + 16 + 2 * (bw + 8), by + 52, bw, 44, t('share.copy'), async () => {
    play('click'); try { await navigator.clipboard.writeText(`${S.share.txt} ${SHARE_URL}`); toast(t('share.copied')); } catch { toast(SHARE_URL, 4000); }
  }, { skin: 'green', size: 14 });
  button('shSave', x + 16, by + 104, (w - 40) / 2, 44, t('share.save'), () => {
    play('click'); if (!S.share.objUrl) return; const a = document.createElement('a'); a.href = S.share.objUrl; a.download = 'coinhorde.png'; document.body.appendChild(a); a.click(); a.remove();
  }, { skin: 'green', size: 15 });
  button('shClose', x + w / 2 + 4, by + 104, (w - 40) / 2, 44, t('btn.close'), () => { play('click'); S.modal = null; }, { skin: 'grey', size: 15 });
}


// ---------------------------------------------------------------- daily missions
// Three a UTC day, the same for everyone (one boss mission + two battle missions), plus a bonus: share a result.
// Finishing all three extends the streak. Kept on the device: cosmetic only, so guests have them too.
const MISSIONS = {
  win: { goal: 1, group: 'battle' }, winCheap: { goal: 1, group: 'battle' }, winPricey: { goal: 1, group: 'battle' },
  capture: { goal: 2, group: 'battle' }, beatVet: { goal: 1, group: 'battle' },
  raids: { goal: 2, group: 'boss' }, bossDmg: { goal: 3000, group: 'boss', max: true }, bossMedal: { goal: 1, group: 'boss' },
};
const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
function missionIds(day) {
  let h = 2166136261; for (const ch of day) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const r = rand(h), pick = arr => arr.splice(Math.floor(r() * arr.length), 1)[0];
  const boss = Object.keys(MISSIONS).filter(k => MISSIONS[k].group === 'boss'), battle = Object.keys(MISSIONS).filter(k => MISSIONS[k].group === 'battle');
  return [pick(boss), pick(battle), pick(battle)];
}
function missionsToday() {
  const day = utcDay();
  let prog = {}; try { prog = JSON.parse(localStorage.getItem('cw.m.' + day)) || {}; } catch { }
  const list = missionIds(day).map(id => ({ id, goal: MISSIONS[id].goal, have: Math.min(MISSIONS[id].goal, prog[id] || 0), done: (prog[id] || 0) >= MISSIONS[id].goal }));
  return { day, prog, list, shared: (prog.share || 0) >= 1 };
}
function streak() { try { const s = JSON.parse(localStorage.getItem('cw.streak')) || {}; const alive = s.last === utcDay() || s.last === utcDay(Date.now() - 864e5); return { cur: alive ? s.cur || 0 : 0, best: s.best || 0, last: s.last }; } catch { return { cur: 0, best: 0 }; } }
function noteMission(kind, amount = 1, isMax = false) {
  const md = missionsToday(), before = md.list.filter(x => x.done).length;
  const cur = md.prog[kind] || 0;
  md.prog[kind] = isMax ? Math.max(cur, amount) : cur + amount;
  localStorage.setItem('cw.m.' + md.day, JSON.stringify(md.prog));
  const after = missionsToday(), justDone = after.list.filter(x => x.done && !md.list.find(y => y.id === x.id).done);
  for (const m of justDone) { toast(t('mis.doneToast', { m: missionLabel(m) }), 2600); play('coins', 0.6); }
  if (kind === 'share' && !md.shared) toast(t('mis.bonusToast'), 2200);
  if (before < 3 && after.list.every(x => x.done)) {
    const st = streak(), y = utcDay(Date.now() - 864e5), cur = st.last === y ? st.cur + 1 : st.last === md.day ? st.cur : 1;
    localStorage.setItem('cw.streak', JSON.stringify({ cur, best: Math.max(st.best || 0, cur), last: md.day }));
    setTimeout(() => { toast(t('mis.allDone', { d: cur }), 3200); play('win', 0.6); }, 1400);
  }
}
function missionLabel(m) { return t('mis.' + m.id, { n: fmtN(m.goal) }); }
function drawMissions(now) {
  const cx = STAGE_W / 2, md = missionsToday(), st = streak();
  shade(0.35);
  button('back', 8, 8, 78, 38, t('btn.back'), () => { play('click'); goBack(); }, { skin: 'grey', size: 16 });
  text(ctx, t('mis.title'), cx, 28, { size: 26, align: 'center', color: C.gold, strokeW: 6 });
  const left = Math.max(0, Date.parse(md.day + 'T00:00:00Z') + 864e5 - Date.now()), hh = Math.floor(left / 3600e3), mm = Math.floor(left % 3600e3 / 60e3);
  text(ctx, t('mis.reset', { h: hh, m: mm }), cx, 62, { size: 12, align: 'center', body: true, color: C.dim, stroke: false });
  md.list.forEach((m, i) => {
    const y = 84 + i * 106;
    panel(ctx, 14, y, STAGE_W - 28, 96, m.done ? 'green' : 'glass', 14, 2);
    const lab = missionLabel(m);
    text(ctx, lab, 30, y + 26, { size: fitText(ctx, lab, STAGE_W - 150, 16, true), body: true, weight: 'bold', strokeW: 3 });
    rr(ctx, 30, y + 48, STAGE_W - 170, 14, 7); ctx.fillStyle = '#120d26'; ctx.fill();
    if (m.have > 0) { rr(ctx, 30, y + 48, Math.max(14, (STAGE_W - 170) * m.have / m.goal), 14, 7); ctx.fillStyle = m.done ? '#7dff9a' : C.gold; ctx.fill(); }
    text(ctx, `${fmtN(m.have)} / ${fmtN(m.goal)}`, 30, y + 78, { size: 12, body: true, weight: 'bold', color: '#e8e0ff', stroke: false });
    if (m.done) text(ctx, '✓', STAGE_W - 66, y + 48, { size: 40, align: 'center', color: '#7dff9a', strokeW: 5 });
    else button('go' + i, STAGE_W - 122, y + 26, 96, 44, t('mis.go'), () => { if (MISSIONS[m.id].group === 'boss') openBoss(); else playVsBot(); }, { skin: MISSIONS[m.id].group === 'boss' ? 'purple' : 'gold', size: 18 });
  });
  const by = 84 + 3 * 106 + 6;
  panel(ctx, 14, by, STAGE_W - 28, 60, md.shared ? 'green' : 'glass', 14, 2);
  text(ctx, t('mis.bonus'), 30, by + 30, { size: fitText(ctx, t('mis.bonus'), STAGE_W - 90, 14.5, true), body: true, weight: 'bold', strokeW: 3 });
  if (md.shared) text(ctx, '✓', STAGE_W - 66, by + 30, { size: 30, align: 'center', color: '#7dff9a', strokeW: 4 });
  const sy = by + 92;
  text(ctx, t('mis.streakNow', { d: st.cur }), cx, sy, { size: 24, align: 'center', color: st.cur ? C.gold : '#fff', strokeW: 5 });
  text(ctx, t('mis.streakBest', { d: st.best }), cx, sy + 30, { size: 13, align: 'center', body: true, color: C.dim, stroke: false });
  text(ctx, t('mis.how'), cx, sy + 58, { size: fitText(ctx, t('mis.how'), STAGE_W - 40, 12, true), align: 'center', body: true, color: '#e8e0ff', stroke: false });
  button('misBattle', cx - 125, 712, 250, 54, t('btn.battle'), playVsBot, { skin: 'gold', size: 24 });
  button('misBoss', cx - 125, 772, 250, 46, t('btn.boss'), openBoss, { skin: 'purple', size: 20 });
}

// split a line into at most two lines that fit the width (words for English, characters for Chinese)
function wrapLines(str, maxW, size) {
  if (measure(ctx, str, size, true) <= maxW) return [str];
  const parts = /\s/.test(str) ? str.split(/(\s+)/) : [...str];
  let a = '';
  for (let i = 0; i < parts.length; i++) {
    if (measure(ctx, a + parts[i], size, true) > maxW && a.trim()) return [a.trimEnd(), parts.slice(i).join('').trimStart()];
    a += parts[i];
  }
  return [a];
}
