// Modern 2D rendering at full device resolution. Game code draws in "stage units":
// the stage is 360 x 840; one world tile = 20 units.
export const TS = 20;
export const STAGE_W = 360, TOP_H = 46, ARENA_H = 640, HUD_H = 154;
export const STAGE_H = TOP_H + ARENA_H + HUD_H;

export const C = {
  ink: '#1a1630', ink2: '#2b2550', text: '#fffdf6', dim: '#c9c2e6', gold: '#ffd54a', gold2: '#f29d1b',
  blue: '#3d8bff', blue2: '#1c4fc4', red: '#ff4d5a', red2: '#b5172d', purple: '#c45cff', purple2: '#7b2fd6',
  green: '#4fd06a', green2: '#1f8f3b', grass1: '#6cc46a', grass2: '#5db35c', path: '#e7c891', path2: '#c9a56a',
};
export const FONT = '"Lilita One", "PingFang TC", "Noto Sans CJK TC", "Microsoft JhengHei", system-ui, sans-serif';
export const FONT_BODY = '"PingFang TC", "Noto Sans CJK TC", "Microsoft JhengHei", system-ui, -apple-system, "Segoe UI", sans-serif';

export const LAYOUT = { port: { W: STAGE_W, H: STAGE_H }, land: { W: 640, H: 560 } };
export const view = { cv: null, ctx: null, dpr: 1, k: 1, ox: 0, oy: 0, Wd: 0, Hd: 0, L: 0, R: 0, T: 0, B: 0, gen: 0, layout: 'port', SW: STAGE_W, SH: STAGE_H };
export function setLayout(mode) { if (view.layout !== mode) { view.layout = mode; resize(); } }

export function setupCanvas(cv) {
  view.cv = cv; view.ctx = cv.getContext('2d');
  resize(); addEventListener('resize', resize);
}
// Pixel budget: the canvas only covers the play column (the forest on the sides is a
// static page background), and its resolution is capped so big Retina windows stay smooth.
const MAX_PIXELS = 1.8e6;
export function resize() {
  const cssW = innerWidth, cssH = innerHeight;
  const { W: SW, H: SH } = LAYOUT[view.layout];
  view.SW = SW; view.SH = SH;
  // landscape battle on wide screens: leave room for the two side panels
  const availW = view.layout === 'land' && cssW >= 1280 ? cssW - 540 : cssW;
  const kc = Math.min(availW / SW, cssH / SH);
  let cw = SW * kc, ch = SH * kc;
  const phone = view.layout === 'port' && cssW <= 820 && cssH >= cssW * 1.15;
  if (phone || cssW - cw < 80) cw = cssW;      // phones: the whole screen; the world extends to the edges
  if (phone || cssH - ch < 140) ch = cssH;
  let dpr = Math.min(devicePixelRatio || 1, 2);
  if (cw * ch * dpr * dpr > MAX_PIXELS) dpr = Math.sqrt(MAX_PIXELS / (cw * ch));
  view.dpr = dpr;
  view.Wd = Math.round(cw * dpr); view.Hd = Math.round(ch * dpr);
  view.cv.width = view.Wd; view.cv.height = view.Hd;
  view.cssLeft = Math.round((cssW - cw) / 2); view.cssTop = Math.round((cssH - ch) / 2);
  view.cssW = cw; view.cssH = ch;
  Object.assign(view.cv.style, { width: cw + 'px', height: ch + 'px', left: view.cssLeft + 'px', top: view.cssTop + 'px' });
  view.k = Math.min(view.Wd / SW, view.Hd / SH);
  view.ox = (view.Wd - SW * view.k) / 2; view.oy = (view.Hd - SH * view.k) / 2;
  // visible stage-unit rectangle (wider or taller than the stage)
  view.L = -view.ox / view.k; view.R = SW + view.ox / view.k; view.T = -view.oy / view.k; view.B = SH + view.oy / view.k;
  view.gen++;
}
export function stageTransform(ctx) { ctx.setTransform(view.k, 0, 0, view.k, view.ox, view.oy); }
export function toStage(clientX, clientY) {
  return { x: ((clientX - view.cssLeft) * view.dpr - view.ox) / view.k, y: ((clientY - view.cssTop) * view.dpr - view.oy) / view.k };
}
// stage units -> page CSS pixels (for the one HTML input)
export function stageToCss(x, y) {
  return { x: view.cssLeft + (view.ox + x * view.k) / view.dpr, y: view.cssTop + (view.oy + y * view.k) / view.dpr, k: view.k / view.dpr };
}
// offscreen canvas sized in stage units but rendered at device resolution
export function layer(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.ceil(w * view.k); c.height = Math.ceil(h * view.k);
  const x = c.getContext('2d'); x.scale(view.k, view.k);
  return [c, x];
}

// ---------- shapes ----------
export function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
const SKIN = {
  gold: ['#ffe27a', '#ffb31f', '#a35f00'], blue: ['#6fb1ff', '#2f6fe0', '#163c8a'], green: ['#7ee38c', '#2fb04e', '#145c27'],
  purple: ['#d98bff', '#8d3ae6', '#4a1590'], red: ['#ff8a8a', '#e23c4b', '#7d1020'], grey: ['#a9a6c4', '#6d6990', '#383559'],
  dark: ['#3a3266', '#262049', '#120f26'], paper: ['#fff8e6', '#f1dfb8', '#8a6a3a'], glass: ['rgba(40,32,80,0.92)', 'rgba(24,19,52,0.94)', '#0d0a1f'],
  steel: ['#9fb4d8', '#5d77a8', '#25365c'], wood: ['#c98d55', '#8c5a2e', '#4a2c12'], orange: ['#ffb36b', '#f0702a', '#7a2e05'], teal: ['#7fe8e0', '#22a7a0', '#0b4f4b'],
};
// Everything static is drawn once into a small bitmap and then only copied each frame.
const panelCache = new Map();
export function panel(ctx, x, y, w, h, skin = 'glass', r = 12, depth = 4) {
  const key = `${Math.round(w)}|${Math.round(h)}|${skin}|${r}|${depth}|${view.gen}`;
  let e = panelCache.get(key);
  if (!e) {
    const pad = 2, [c, x2] = layer(w + pad * 2, h + depth + pad * 2);
    panelRaw(x2, pad, pad, w, h, skin, r, depth);
    e = { c, w: w + pad * 2, h: h + depth + pad * 2, pad };
    if (panelCache.size > 300) panelCache.clear();
    panelCache.set(key, e);
  }
  ctx.drawImage(e.c, x - e.pad, y - e.pad, e.w, e.h);
}
function panelRaw(ctx, x, y, w, h, skin, r, depth) {
  const s = SKIN[skin] || SKIN.glass;
  ctx.save();
  rr(ctx, x, y + depth, w, h, r); ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fill();
  rr(ctx, x, y, w, h, r); ctx.fillStyle = s[2]; ctx.fill();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, s[0]); g.addColorStop(1, s[1]);
  rr(ctx, x + 2, y + 2, w - 4, h - 4 - Math.min(3, h * 0.08), Math.max(2, r - 2)); ctx.fillStyle = g; ctx.fill();
  ctx.globalAlpha = 0.35; rr(ctx, x + 5, y + 4, w - 10, Math.min(h * 0.38, 18), Math.max(2, r - 4)); ctx.fillStyle = '#ffffff'; ctx.fill();
  ctx.restore();
}

// ---------- text ----------
const textCache = new Map();
export function text(ctx, str, x, y, o = {}) {
  str = String(str);
  const size = o.size || 16;
  const sw = o.stroke === false ? 0 : (o.strokeW || Math.max(2, size * 0.22));
  const key = `${str}|${size}|${o.weight || ''}|${o.body ? 1 : 0}|${o.color || ''}|${sw}|${o.strokeColor || ''}|${o.drop === false ? 0 : 1}|${view.gen}`;
  let e = textCache.get(key);
  if (!e) {
    ctx.font = `${o.weight || ''} ${size}px ${o.body ? FONT_BODY : FONT}`.trim();
    const tw = ctx.measureText(str).width;
    const pad = sw + 3, w = tw + pad * 2, h = size * 1.5 + pad * 2;
    const [c, x2] = layer(w, h);
    textRaw(x2, str, pad, h / 2, { ...o, align: 'left', base: 'middle' });
    e = { c, w, h, pad, tw };
    if (textCache.size > 900) textCache.delete(textCache.keys().next().value);
    textCache.set(key, e);
  }
  const al = o.align || 'left';
  const dx = al === 'center' ? x - e.tw / 2 - e.pad : al === 'right' ? x - e.tw - e.pad : x - e.pad;
  const dy = o.base === 'top' ? y - e.pad - size * 0.25 : y - e.h / 2;
  ctx.drawImage(e.c, dx, dy, e.w, e.h);
  return e.tw;
}
function textRaw(ctx, str, x, y, o = {}) {
  const size = o.size || 16;
  ctx.font = `${o.weight || ''} ${size}px ${o.body ? FONT_BODY : FONT}`.trim();
  ctx.textAlign = o.align || 'left'; ctx.textBaseline = o.base || 'middle';
  if (o.stroke !== false) {
    ctx.lineJoin = 'round'; ctx.miterLimit = 2;
    ctx.lineWidth = o.strokeW || Math.max(2, size * 0.22);
    ctx.strokeStyle = o.strokeColor || 'rgba(20,14,40,0.95)';
    if (o.drop !== false) { ctx.save(); ctx.translate(0, Math.max(1, size * 0.08)); ctx.strokeText(str, x, y); ctx.restore(); }
    ctx.strokeText(str, x, y);
  }
  ctx.fillStyle = o.color || C.text; ctx.fillText(str, x, y);
  return ctx.measureText(str).width;
}
const mCache = new Map();
export function measure(ctx, str, size = 16, body) {
  const k = `${str}|${size}|${body ? 1 : 0}`;
  let w = mCache.get(k);
  if (w === undefined) { ctx.font = `${size}px ${body ? FONT_BODY : FONT}`; w = ctx.measureText(str).width; if (mCache.size > 3000) mCache.clear(); mCache.set(k, w); }
  return w;
}
const fCache = new Map();
export function fitText(ctx, str, maxW, size, body) {
  const k = `${str}|${maxW}|${size}|${body ? 1 : 0}`;
  let s = fCache.get(k);
  if (s === undefined) { s = size; while (s > 7 && measure(ctx, str, s, body) > maxW) s -= 0.5; if (fCache.size > 3000) fCache.clear(); fCache.set(k, s); }
  return s;
}
export async function loadFonts() {
  const f = new FontFace('Lilita One', 'url(/assets/fonts/LilitaOne-Regular.ttf)');
  await f.load(); document.fonts.add(f);
}

// ---------- coin tokens: the coin itself is the soldier ----------
const coinImg = new Map();
function getImg(url) {
  if (!url) return null;
  let im = coinImg.get(url);
  if (!im) { im = new Image(); im.crossOrigin = 'anonymous'; im.decoding = 'async'; im.src = url; coinImg.set(url, im); }
  return im.complete && im.naturalWidth ? im : null;
}
export function imgReady(url) { return !!getImg(url); }
const tokCache = new Map();
// team: 'blue' | 'red' | 'none'
export function coinToken(url, symbol, r, team) {
  const key = `${url}|${r}|${team}|${view.gen}`;
  if (tokCache.has(key)) return tokCache.get(key);
  const pad = 3, size = (r + pad) * 2;
  const [c, x] = layer(size, size);
  const cx = r + pad, cy = r + pad;
  const ring = team === 'blue' ? ['#9cc8ff', '#2f6fe0'] : team === 'red' ? ['#ffb0b6', '#d2263a'] : ['#fff1b0', '#e2a514'];
  x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fillStyle = C.ink; x.fill();
  const g = x.createLinearGradient(0, cy - r, 0, cy + r); g.addColorStop(0, ring[0]); g.addColorStop(1, ring[1]);
  x.beginPath(); x.arc(cx, cy, r - 1.2, 0, Math.PI * 2); x.fillStyle = g; x.fill();
  const inner = r - Math.max(2.4, r * 0.2);
  const im = getImg(url);
  x.save(); x.beginPath(); x.arc(cx, cy, inner, 0, Math.PI * 2); x.clip();
  if (im) { x.fillStyle = '#ffffff'; x.fill(); x.imageSmoothingQuality = 'high'; x.drawImage(im, cx - inner, cy - inner, inner * 2, inner * 2); }
  else { x.fillStyle = '#3a3266'; x.fill(); x.fillStyle = '#fff'; x.font = `${Math.round(inner * 0.8)}px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText((symbol || '?').slice(0, 3), cx, cy + 1); }
  // glossy highlight
  const hg = x.createLinearGradient(0, cy - inner, 0, cy);
  hg.addColorStop(0, 'rgba(255,255,255,0.45)'); hg.addColorStop(1, 'rgba(255,255,255,0)');
  x.beginPath(); x.ellipse(cx, cy - inner * 0.45, inner * 0.8, inner * 0.5, 0, 0, Math.PI * 2); x.fillStyle = hg; x.fill();
  x.restore();
  x.beginPath(); x.arc(cx, cy, inner, 0, Math.PI * 2); x.lineWidth = 1; x.strokeStyle = 'rgba(20,14,40,0.6)'; x.stroke();
  const out = { c, size, ready: !!im };
  if (im || !url) tokCache.set(key, out);
  if (tokCache.size > 800) tokCache.clear();
  return out;
}
export function drawToken(ctx, url, symbol, x, y, r, team) {
  const t = coinToken(url, symbol, r, team);
  ctx.drawImage(t.c, x - t.size / 2, y - t.size / 2, t.size, t.size);
}

// class gear drawn around the coin (dir = +1 facing right, -1 left; swing 0..1)
const gearCache = new Map();
export function drawGear(ctx, cls, x, y, r, dir, swing, now, glow) {
  const sq = Math.round(swing * 5) / 5;
  const flap = cls === 'swarm' ? Math.floor(((now / 55 + x) % (Math.PI * 2)) / (Math.PI * 2) * 6) : 0;
  const rq = Math.round(r * 2) / 2;
  const key = `${cls}|${rq}|${dir}|${sq}|${flap}|${view.gen}`;
  let e = gearCache.get(key);
  if (!e) {
    const span = rq * 4.4, [c, x2] = layer(span, span);
    gearRaw(x2, cls, span / 2, span / 2, rq, dir, sq, flap * (Math.PI * 2) / 6 * 55, sq, true);
    e = { c, span };
    if (gearCache.size > 1500) gearCache.clear();
    gearCache.set(key, e);
  }
  ctx.drawImage(e.c, x - e.span / 2, y - e.span / 2, e.span, e.span);
}
function gearRaw(ctx, cls, x, y, r, dir, swing, now, glow, centered) {
  ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const ink = C.ink;
  if (cls === 'knight') {
    // helmet
    ctx.beginPath(); ctx.arc(x, y - r * 0.15, r * 1.02, Math.PI * 1.08, Math.PI * 1.92); ctx.lineTo(x + r * 0.95, y - r * 0.55); ctx.lineTo(x - r * 0.95, y - r * 0.55); ctx.closePath();
    const hg = ctx.createLinearGradient(0, y - r * 1.2, 0, y - r * 0.5); hg.addColorStop(0, '#e4ecff'); hg.addColorStop(1, '#7f93bd');
    ctx.fillStyle = hg; ctx.fill(); ctx.lineWidth = 1.4; ctx.strokeStyle = ink; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x, y - r * 1.17); ctx.lineTo(x, y - r * 1.55); ctx.lineWidth = 2.4; ctx.strokeStyle = C.red; ctx.stroke();
    // sword
    const a = (-0.9 + swing * 1.9) * dir;
    ctx.translate(x + dir * r * 0.95, y + r * 0.2); ctx.rotate(a);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -r * 1.7); ctx.lineWidth = 3.2; ctx.strokeStyle = ink; ctx.stroke();
    ctx.lineWidth = 1.8; ctx.strokeStyle = '#eef3ff'; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-r * 0.35, -r * 0.15); ctx.lineTo(r * 0.35, -r * 0.15); ctx.lineWidth = 2.6; ctx.strokeStyle = ink; ctx.stroke(); ctx.lineWidth = 1.4; ctx.strokeStyle = C.gold; ctx.stroke();
  } else if (cls === 'archer') {
    // hood band + bow
    ctx.beginPath(); ctx.arc(x, y, r * 1.0, Math.PI * 1.15, Math.PI * 1.85); ctx.lineWidth = 3; ctx.strokeStyle = '#2f9a48'; ctx.stroke();
    const bx = x + dir * r * 1.05, pull = swing * r * 0.5;
    ctx.beginPath(); ctx.arc(bx - dir * r * 0.2, y, r * 0.95, dir > 0 ? -1.2 : Math.PI - 1.2, dir > 0 ? 1.2 : Math.PI + 1.2); ctx.lineWidth = 3.2; ctx.strokeStyle = ink; ctx.stroke(); ctx.lineWidth = 1.8; ctx.strokeStyle = '#b5732e'; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(bx - dir * r * 0.2 + Math.cos(1.2) * r * 0.95 * dir, y - Math.sin(1.2) * r * 0.95); ctx.lineTo(bx - dir * (r * 0.45 + pull), y); ctx.lineTo(bx - dir * r * 0.2 + Math.cos(1.2) * r * 0.95 * dir, y + Math.sin(1.2) * r * 0.95); ctx.lineWidth = 0.8; ctx.strokeStyle = '#fff'; ctx.stroke();
  } else if (cls === 'mage') {
    // pointed hat
    ctx.beginPath(); ctx.moveTo(x - r * 1.05, y - r * 0.55); ctx.quadraticCurveTo(x, y - r * 0.9, x + r * 1.05, y - r * 0.55);
    ctx.lineTo(x + r * 0.25, y - r * 1.0); ctx.lineTo(x - dir * r * 0.45, y - r * 2.05); ctx.lineTo(x - r * 0.35, y - r * 1.0); ctx.closePath();
    const mg = ctx.createLinearGradient(0, y - r * 2, 0, y - r * 0.5); mg.addColorStop(0, '#b76bff'); mg.addColorStop(1, '#5a1fb0');
    ctx.fillStyle = mg; ctx.fill(); ctx.lineWidth = 1.4; ctx.strokeStyle = ink; ctx.stroke();
    ctx.fillStyle = C.gold; ctx.beginPath(); ctx.arc(x - r * 0.05, y - r * 1.2, r * 0.16, 0, Math.PI * 2); ctx.fill();
    // staff with orb
    const sx = x + dir * r * 1.15;
    ctx.beginPath(); ctx.moveTo(sx, y + r * 0.9); ctx.lineTo(sx, y - r * 1.0); ctx.lineWidth = 3; ctx.strokeStyle = ink; ctx.stroke(); ctx.lineWidth = 1.6; ctx.strokeStyle = '#9b6a3c'; ctx.stroke();
    const og = ctx.createRadialGradient(sx, y - r * 1.15, 0, sx, y - r * 1.15, r * (0.55 + glow * 0.5));
    og.addColorStop(0, '#ffffff'); og.addColorStop(0.35, '#e7b6ff'); og.addColorStop(1, 'rgba(196,92,255,0)');
    ctx.fillStyle = og; ctx.beginPath(); ctx.arc(sx, y - r * 1.15, r * (0.55 + glow * 0.5), 0, Math.PI * 2); ctx.fill();
  } else if (cls === 'golem') {
    // stone plates around the coin
    for (let i = 0; i < 6; i++) {
      const a = i / 6 * Math.PI * 2 + 0.3;
      const px = x + Math.cos(a) * r * 0.98, py = y + Math.sin(a) * r * 0.98;
      ctx.beginPath(); ctx.ellipse(px, py, r * 0.36, r * 0.27, a, 0, Math.PI * 2);
      const sg = ctx.createLinearGradient(px, py - r * 0.3, px, py + r * 0.3); sg.addColorStop(0, '#b9a58c'); sg.addColorStop(1, '#6e5a46');
      ctx.fillStyle = sg; ctx.fill(); ctx.lineWidth = 1.3; ctx.strokeStyle = ink; ctx.stroke();
    }
    // fists
    const fy = y + r * 0.35 - swing * r * 0.5;
    for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(x + s * r * 1.25, fy, r * 0.34, 0, Math.PI * 2); ctx.fillStyle = '#8a7660'; ctx.fill(); ctx.lineWidth = 1.3; ctx.strokeStyle = ink; ctx.stroke(); }
  } else if (cls === 'swarm') {
    const flap = Math.sin(now / 55) * 0.6;
    for (const s of [-1, 1]) {
      ctx.save(); ctx.translate(x + s * r * 0.85, y - r * 0.2); ctx.rotate(s * (0.5 + flap));
      ctx.beginPath(); ctx.ellipse(s * r * 0.55, 0, r * 0.75, r * 0.38, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fill(); ctx.lineWidth = 1.1; ctx.strokeStyle = ink; ctx.stroke(); ctx.restore();
    }
  }
  ctx.restore();
}

// fireball icon
export function fireIcon(ctx, x, y, r, now = 0) {
  ctx.save();
  const f = Math.sin(now / 90) * 0.1;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath(); ctx.ellipse(x + r * (0.5 + i * 0.35), y - r * (0.5 + i * 0.35), r * (0.55 - i * 0.12), r * (0.3 - i * 0.06), -0.8, 0, Math.PI * 2);
    ctx.fillStyle = ['rgba(255,120,40,0.9)', 'rgba(255,170,60,0.7)', 'rgba(255,220,120,0.5)'][i]; ctx.fill();
  }
  const g = ctx.createRadialGradient(x - r * 0.25, y - r * 0.25, r * 0.1, x, y, r * (1 + f));
  g.addColorStop(0, '#fffbe0'); g.addColorStop(0.35, '#ffd34a'); g.addColorStop(0.75, '#ff7a1f'); g.addColorStop(1, '#c2280e');
  ctx.beginPath(); ctx.arc(x, y, r * (1 + f), 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = C.ink; ctx.stroke();
  ctx.restore();
}

// ---------- effects ----------
export const fx = { parts: [], nums: [], shots: [], rings: [], flashes: [], shake: 0 };
export function burst(x, y, color, n = 8, speed = 60, life = 450, grav = 80, size = 2.2, glow = false) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, v = speed * (0.35 + Math.random() * 0.9);
    fx.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * 0.3, life: life * (0.6 + Math.random() * 0.6), t: 0, color, grav, size: size * (0.6 + Math.random() * 0.8), glow });
  }
}
export function floatNum(key, x, y, d, now, blocked = false) {
  const last = fx.nums.find(n => n.key === key && now - n.born < 180 && n.blocked === blocked);
  if (last) { last.d += d; last.born = now; return; }
  fx.nums.push({ key, x: x + (Math.random() * 8 - 4), y, d, born: now, blocked });
}
export function stepFx(dt) {
  for (const p of fx.parts) { p.t += dt * 1000; p.vy += p.grav * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.98; }
  fx.parts = fx.parts.filter(p => p.t < p.life);
  fx.shake = Math.max(0, fx.shake - dt * 22);
}
export function drawFx(ctx, now) {
  for (const p of fx.parts) {
    const a = Math.max(0, 1 - p.t / p.life);
    ctx.globalAlpha = a;
    if (p.glow) ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.5 + a * 0.5), 0, Math.PI * 2); ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.globalAlpha = 1;
  fx.flashes = fx.flashes.filter(f => now - f.t0 < f.dur);
  for (const f of fx.flashes) {
    const k = (now - f.t0) / f.dur;
    const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r * (0.6 + 0.6 * k));
    g.addColorStop(0, `rgba(255,250,220,${0.9 * (1 - k)})`); g.addColorStop(0.4, `rgba(255,170,60,${0.6 * (1 - k)})`); g.addColorStop(1, 'rgba(255,90,30,0)');
    ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(f.x, f.y, f.r * (0.6 + 0.6 * k), 0, Math.PI * 2); ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
  fx.nums = fx.nums.filter(n => now - n.born < 850);
  for (const n of fx.nums) {
    const age = (now - n.born) / 850;
    const big = n.d >= 60, small = n.d < 15;
    const pop = age < 0.12 ? 1 + (0.12 - age) * 5 : 1;
    const size = (big ? 19 : small ? 10 : 13) * pop;
    ctx.globalAlpha = age > 0.7 ? (1 - age) / 0.3 : 1;
    const ny = n.y - 6 - age * 18;
    if (n.blocked) {
      // armour soaked up part of this hit: grey number with a small shield
      const w = textRaw(ctx, String(Math.round(n.d)), n.x + 5, ny, { size, align: 'center', color: '#b9c3d8', strokeW: 3, drop: false });
      const sx = n.x + 5 - w / 2 - 7;
      ctx.beginPath(); ctx.moveTo(sx, ny - 6); ctx.lineTo(sx + 5, ny - 4); ctx.quadraticCurveTo(sx + 5, ny + 3, sx, ny + 6); ctx.quadraticCurveTo(sx - 5, ny + 3, sx - 5, ny - 4); ctx.closePath();
      ctx.fillStyle = '#dfe7ff'; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = C.ink; ctx.stroke();
    } else textRaw(ctx, String(Math.round(n.d)), n.x, ny, { size, align: 'center', color: big ? C.gold : small ? '#ffffff' : '#ffe9c2', strokeW: big ? 4.5 : 3, drop: false });
  }
  ctx.globalAlpha = 1;
}
