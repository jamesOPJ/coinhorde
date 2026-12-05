// Desktop side panels (HTML, updated only when something changes, never every frame).
// Left: battle intel (locked prices, damage per coin, MVP) or the price -> fighting style chart.
// Right: battle log, or how to play.
import * as sim from '../sim.mjs';
import { t, lang } from './i18n.js';
import { view } from './gfx.js';

const L = document.getElementById('leftPanel'), R = document.getElementById('rightPanel');
const ui = { mode: '', lang: '', dirty: true, last: 0, width: 0, chartKey: '' };
let B = null; // stats of the current battle

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const weightClass = lv => lv >= 0.62 ? ['heavy', 'weight.heavy'] : lv <= 0.4 ? ['rapid', 'weight.rapid'] : ['mid', 'weight.mid'];
function fmtPrice(p) {
  if (!(p > 0)) return '?';
  if (p >= 1000) return '$' + Math.round(p).toLocaleString('en-US');
  if (p >= 1) return '$' + p.toFixed(2);
  if (p >= 0.01) return '$' + p.toFixed(4);
  return '$' + p.toFixed(Math.min(12, 2 - Math.floor(Math.log10(p))));
}

export function panelsReset(match) {
  B = { match, dmg: new Map(), kills: new Map(), lastHit: new Map(), info: new Map(), feed: [] };
  feed(t('feed.start'));
  ui.dirty = true;
}
export function panelsEnd() { ui.dirty = true; }
// the player's card that dealt the most damage this battle (for the result screen)
export function panelsMyMvp() {
  if (!B) return null;
  const side = B.match.side; let best = null;
  for (const [k, d] of B.dmg) {
    const [s, o, i] = k.split('|').map(Number);
    if (s !== side || !(d > 0)) continue;
    if (!best || d > best.dmg) best = { owner: o, idx: i, dmg: d, kills: B.kills.get(k) || 0, card: cardOf(o, i) };
  }
  return best && best.card ? best : null;
}

function cardOf(owner, idx) { return B.match.cards?.[owner]?.[idx]; }
function label(side, owner, idx) {
  const c = cardOf(owner, idx);
  const who = side === B.match.side ? 'me' : 'opp';
  return `<b class="${who}">${esc(c ? `${c.symbol} ${t('cls.' + c.cls)}` : '?')}</b>`;
}
function feed(html) {
  if (!B) return;
  B.fresh = (B.fresh || 0) + 1;
  B.feed.unshift(html);
  if (B.feed.length > 40) B.feed.pop();
  ui.dirty = true;
}
const keyOf = (side, owner, idx) => `${side}|${owner}|${idx}`;

// every snapshot: remember who each unit is, and announce new squads
export function panelsUnits(units) {
  if (!B) return;
  const fresh = new Map();
  for (const u of units) {
    if (!B.info.has(u.id)) {
      const k = keyOf(u.side, u.owner, u.idx);
      if (!fresh.has(k)) fresh.set(k, u);
    }
    B.info.set(u.id, { side: u.side, owner: u.owner, idx: u.idx, cls: u.cls });
  }
  for (const u of fresh.values()) feed(t(u.side === B.match.side ? 'feed.spawnMe' : 'feed.spawnOpp', { c: label(u.side, u.owner, u.idx) }));
}

export function panelsEvents(evs) {
  if (!B || !evs.length) return;
  // spell damage has no attacker id: credit it to the fireball of the side whose spell landed
  const booms = evs.filter(e => e.k === 'boom');
  const spellCard = side => {
    const i = (B.match.cards[side] || []).findIndex(c => c.cls === 'fireball');
    return i >= 0 ? { side, owner: side, idx: i } : null;
  };
  const spellHits = new Map();
  for (const e of evs) {
    if (e.k === 'hit') {
      let a = e.a !== null && e.a !== undefined && e.a >= 0 ? B.info.get(e.a) : null;
      if (e.a === null && booms.length) { a = spellCard(booms[0].side); if (a) spellHits.set(a.side, (spellHits.get(a.side) || 0) + 1); }
      if (!a) continue;
      const k = keyOf(a.side, a.owner, a.idx);
      B.dmg.set(k, (B.dmg.get(k) || 0) + e.d);
      if (e.t >= 0) B.lastHit.set(e.t, a);
      ui.dirty = true;
    } else if (e.k === 'die') {
      const v = B.info.get(e.id), a = B.lastHit.get(e.id);
      if (v && a) {
        const k = keyOf(a.side, a.owner, a.idx);
        B.kills.set(k, (B.kills.get(k) || 0) + 1);
        feed(t('feed.kill', { a: label(a.side, a.owner, a.idx), b: label(v.side, v.owner, v.idx) }));
      }
    } else if (e.k === 'loot') {
      feed(t(e.side === B.match.side ? 'feed.lootMe' : 'feed.lootOpp', { c: label(e.from, e.from, e.idx) }));
    }
  }
  for (const [side, n] of spellHits) { const sc = spellCard(side); if (sc) feed(t('feed.boom', { c: label(side, sc.owner, sc.idx), n })); }
}

// ---------------------------------------------------------------- rendering
function intelHtml() {
  const M = B.match;
  const rowsFor = (side) => {
    const keys = M.cards[side].map((c, i) => [keyOf(side, side, i), side, i]);
    for (const k of B.dmg.keys()) { const [s, o, i] = k.split('|').map(Number); if (s === side && o !== side) keys.push([k, o, i]); }
    return keys.map(([k, owner, idx]) => ({ k, owner, idx, card: cardOf(owner, idx), dmg: B.dmg.get(k) || 0, kills: B.kills.get(k) || 0 }));
  };
  const all = [...rowsFor(1 - M.side), ...rowsFor(M.side)];
  const max = Math.max(1, ...all.map(r => r.dmg));
  const mvp = all.reduce((a, r) => r.dmg > (a?.dmg || 0) ? r : a, null);
  const row = r => {
    const c = r.card; if (!c) return '';
    const s = c.stats || {};
    const [wc, wk] = s.spell ? ['mid', null] : weightClass(s.level ?? 0.5);
    return `<div class="row${mvp && mvp.k === r.k && r.dmg > 0 ? ' mvp' : ''}"><img src="${esc(c.image)}" alt=""><span class="sym">${esc(c.symbol)}</span>
      <span class="cls">${esc(t('cls.' + c.cls))} · ${esc(fmtPrice(c.price))}${wk ? ` · <span class="${wc}">${esc(t(wk))}</span>` : ''}${r.kills ? ` · ${esc(t('side.kills', { n: r.kills }))}` : ''}
      <div class="bar" style="width:${Math.round(r.dmg / max * 100)}%"></div></span><span class="num">${Math.round(r.dmg)}</span></div>`;
  };
  const opp = rowsFor(1 - M.side), me = rowsFor(M.side);
  return `<div class="box"><h2>${esc(t('side.intel'))}</h2><p class="sub">${esc(t('side.intelSub'))}</p>
    <h3 class="opp">${esc(t('prep.opp'))} · ${esc(M.names[1 - M.side])}</h3>${opp.map(row).join('')}
    <h3 class="me">${esc(t('prep.you'))}</h3>${me.map(row).join('')}
    ${mvp && mvp.dmg > 0 ? `<p class="sub" style="margin-top:10px;color:#ffd54a">${esc(t('side.mvp', { c: `${mvp.card.symbol} ${t('cls.' + mvp.card.cls)}` }))}</p>` : ''}
    <p class="sub" style="margin-top:6px"><a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener" style="color:inherit">${esc(t('data'))}</a></p></div>`;
}
function feedHtml() {
  return `<div class="box"><h2>${esc(t('side.report'))}</h2><p class="sub">${esc(t('side.reportSub'))}</p>
    <div class="feed">${B.feed.length ? B.feed.map((f, i) => `<div${i < (B.shown ?? 0) ? ' class="new"' : ''}>${f}</div>`).join('') : esc(t('side.waiting'))}</div></div>`;
}
function howHtml() {
  return `<div class="box"><h2>${esc(t('side.how'))}</h2><ol>${[1, 2, 3, 4, 5].map(i => `<li>${esc(t('how.' + i))}</li>`).join('')}</ol></div>`;
}
function chartHtml() {
  return `<div class="box"><h2>${esc(t('side.chart'))}</h2><p class="sub">${esc(t('side.chartSub'))}</p><canvas id="priceChart"></canvas><p class="sub" style="margin-top:6px"><a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener" style="color:inherit">${esc(t('data'))}</a></p></div>`;
}
const chartImgs = new Map();
function drawChart(pool) {
  const cv = document.getElementById('priceChart'); if (!cv) return;
  const w = cv.clientWidth, h = Math.round(w * 0.78), dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + 'px';
  const x = cv.getContext('2d'); x.scale(dpr, dpr);
  const pl = 34, pr = 10, pt = 10, pb = 26, gw = w - pl - pr, gh = h - pt - pb;
  const lo = sim.PRICE_LOG_MIN, hi = sim.PRICE_LOG_MAX;
  const secs = p => sim.cardStats('knight', p).intervalTicks / sim.TICK_HZ;
  const maxS = secs(Math.pow(10, hi)), minS = secs(Math.pow(10, lo));
  const X = lp => pl + (lp - lo) / (hi - lo) * gw, Y = s => pt + gh - (s - 0) / (maxS * 1.08) * gh;
  x.strokeStyle = 'rgba(255,255,255,0.15)'; x.lineWidth = 1; x.font = '10px system-ui'; x.fillStyle = '#c9c2e6';
  for (let lp = lo; lp <= hi; lp += 2) { x.beginPath(); x.moveTo(X(lp), pt); x.lineTo(X(lp), pt + gh); x.stroke(); x.textAlign = 'center'; x.fillText(lp >= 0 ? '$' + Math.pow(10, lp).toLocaleString('en-US') : '$1e' + lp, X(lp), h - 12); }
  for (let s = 0; s <= maxS; s += 1) { x.beginPath(); x.moveTo(pl, Y(s)); x.lineTo(pl + gw, Y(s)); x.stroke(); x.textAlign = 'right'; x.fillText(s + 's', pl - 4, Y(s) + 3); }
  x.textAlign = 'left'; x.fillText(t('side.axisY'), pl + 4, pt + 10);
  x.textAlign = 'right'; x.fillText(t('side.axisX'), pl + gw, pt + gh - 4);
  x.beginPath(); for (let i = 0; i <= 100; i++) { const lp = lo + (hi - lo) * i / 100; const yy = Y(secs(Math.pow(10, lp))); if (i) x.lineTo(X(lp), yy); else x.moveTo(X(lp), yy); }
  x.lineWidth = 3; x.strokeStyle = '#ffd54a'; x.stroke();
  for (const c of pool) {
    if (!(c.price > 0)) continue;
    const lp = Math.min(hi, Math.max(lo, Math.log10(c.price))), px = X(lp), py = Y(secs(c.price));
    let im = chartImgs.get(c.image);
    if (!im) { im = new Image(); im.crossOrigin = 'anonymous'; im.src = c.image; im.onload = () => { ui.chartKey = ''; ui.dirty = true; }; chartImgs.set(c.image, im); }
    x.beginPath(); x.arc(px, py, 9, 0, Math.PI * 2); x.fillStyle = '#1a1630'; x.fill();
    if (im.complete && im.naturalWidth) { x.save(); x.beginPath(); x.arc(px, py, 7.5, 0, Math.PI * 2); x.clip(); x.drawImage(im, px - 7.5, py - 7.5, 15, 15); x.restore(); }
  }
}

function layout() {
  const space = view.cssLeft || 0, pw = Math.min(330, space - 28);
  const show = pw >= 230;
  if (!show) { L.style.display = 'none'; R.style.display = 'none'; return false; }
  Object.assign(L.style, { display: 'block', width: pw + 'px', left: (view.cssLeft - pw - 16) + 'px' });
  Object.assign(R.style, { display: 'block', width: pw + 'px', left: (view.cssLeft + view.cssW + 16) + 'px' });
  if (pw !== ui.width) { ui.width = pw; ui.dirty = true; ui.chartKey = ''; }
  return true;
}

export function panelsFrame(S, now) {
  if (!layout()) return;
  const inBattle = (S.screen === 'battle' || S.screen === 'result') && B && S.match && B.match.id === S.match.id;
  const mode = inBattle ? 'battle' : 'menu';
  if (mode !== ui.mode || lang !== ui.lang) { ui.mode = mode; ui.lang = lang; ui.dirty = true; ui.chartKey = ''; }
  if (!ui.dirty || now - ui.last < 250) return;
  ui.dirty = false; ui.last = now;
  if (mode === 'battle') { B.shown = Math.min(B.fresh || 0, 6); B.fresh = 0; L.innerHTML = intelHtml(); R.innerHTML = feedHtml(); }
  else {
    const key = lang + '|' + S.pool.length + '|' + ui.width;
    if (key !== ui.chartKey) { L.innerHTML = chartHtml(); drawChart(S.pool); ui.chartKey = key; }
    R.innerHTML = howHtml();
  }
}
