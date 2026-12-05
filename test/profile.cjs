// CPU profile of the battle screen on a Mac-like window (1440x900 @2x): top functions by self time.
const puppeteer = require(process.env.PUPPETEER || 'puppeteer');
(async () => {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  await page.evaluateOnNewDocument(() => { localStorage.setItem('cw.lang', 'zh'); localStorage.setItem('cw.hinted', '1'); });
  await page.goto('http://127.0.0.1:5053', { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => window.__cw && window.__cw.screen === 'title', { timeout: 20000 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__cw.match && window.__cw.match.phase === 'prep', { timeout: 20000 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__cw.match.phase === 'running', { timeout: 15000 });
  for (let i = 0; i < 6; i++) { await page.keyboard.press(String(1 + (i % 4))); await page.mouse.click(620 + i * 30, 560); await new Promise(r => setTimeout(r, 900)); }
  const cdp = await page.target().createCDPSession();
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  const fps = page.evaluate(() => new Promise(res => { let n = 0; const t0 = performance.now(); function f(now) { n++; if (now - t0 < 4000) requestAnimationFrame(f); else res(Math.round(n / ((now - t0) / 1000))); } requestAnimationFrame(f); }));
  await cdp.send('Profiler.start');
  const f = await fps;
  const { profile } = await cdp.send('Profiler.stop');
  const self = new Map(); const total = profile.samples.length;
  const byId = new Map(profile.nodes.map(n => [n.id, n]));
  for (const s of profile.samples) { const n = byId.get(s); const k = (n.callFrame.functionName || '(anon)') + ' ' + (n.callFrame.url.split('/').pop() || '') + ':' + n.callFrame.lineNumber; self.set(k, (self.get(k) || 0) + 1); }
  console.log('fps', f);
  [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18).forEach(([k, v]) => console.log((v / total * 100).toFixed(1).padStart(5) + '%', k));
  await browser.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
