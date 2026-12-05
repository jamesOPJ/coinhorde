// Web Audio sound kit. Unlocked on the first press; fast hits are throttled.
const FILES = {
  click: 'click_002', hover: 'select_003', start: 'confirmation_002', win: 'confirmation_004', lose: 'error_008', deny: 'error_004',
  drop: 'drop_002', light: 'impactPlate_light_000', melee: 'impactPunch_medium_000', heavy: 'impactMetal_heavy_002', golem: 'impactMining_000',
  boom: 'impactPunch_heavy_001', die: 'impactSoft_heavy_002', arrow: 'knifeSlice', coins: 'handleCoins', draw: 'drawKnife1',
};
let ac = null, master = null;
const buf = {}, lastPlay = {};
let voices = 0;
export const audio = { muted: localStorage.getItem('cw.muted') === '1' };

export async function loadSounds(onEach) {
  const raw = {};
  await Promise.all(Object.entries(FILES).map(async ([k, f]) => {
    try { raw[k] = await (await fetch(`/assets/sfx/${f}.mp3`)).arrayBuffer(); } catch { /* sound is optional */ }
    onEach && onEach();
  }));
  audio.raw = raw;
}

export function unlock() {
  if (ac) { if (ac.state === 'suspended') ac.resume(); return; }
  ac = new (window.AudioContext || window.webkitAudioContext)();
  master = ac.createGain(); master.gain.value = audio.muted ? 0 : 0.7; master.connect(ac.destination);
  for (const [k, ab] of Object.entries(audio.raw || {})) ac.decodeAudioData(ab.slice(0), b => { buf[k] = b; }, () => {});
}

export function setMuted(m) {
  audio.muted = m; localStorage.setItem('cw.muted', m ? '1' : '0');
  if (master) master.gain.value = m ? 0 : 0.7;
}

export function play(name, vol = 1, rate = 1, gapMs = 40) {
  if (!ac || !buf[name] || voices > 12) return;
  const now = performance.now();
  if (now - (lastPlay[name] || 0) < gapMs) return;
  lastPlay[name] = now;
  const src = ac.createBufferSource(); src.buffer = buf[name]; src.playbackRate.value = rate;
  const g = ac.createGain(); g.gain.value = vol;
  src.connect(g); g.connect(master);
  voices++; src.onended = () => voices--;
  src.start();
}
