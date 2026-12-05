// Frame-time measurement on a phone-like setup: 390x844 @3x, CPU slowed 4x.
const puppeteer = require(process.env.PUPPETEER || 'puppeteer');
(async () => {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--enable-gpu-rasterization', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: Number(process.env.DSF || 3), isMobile: true, hasTouch: true });
  if (process.env.THROTTLE === '0') process.env.NO_THROTTLE = '1';
  await page.evaluateOnNewDocument(() => { localStorage.setItem('cw.lang', 'zh'); localStorage.setItem('cw.hinted', '1'); });
  await page.goto(process.argv[2] || 'http://127.0.0.1:5053', { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => window.__cw && window.__cw.screen === 'title', { timeout: 20000 });
  const cdp = await page.target().createCDPSession();
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: process.env.NO_THROTTLE ? 1 : 4 });
  const measure = async (label, ms = 4000) => {
    const r = await page.evaluate((ms) => new Promise(res => {
      const d = []; let last = performance.now(); const end = last + ms;
      function f(now) { d.push(now - last); last = now; if (now < end) requestAnimationFrame(f); else { d.sort((a, b) => a - b); res({ fps: Math.round(1000 / (d.reduce((a, b) => a + b, 0) / d.length)), p50: d[Math.floor(d.length * 0.5)].toFixed(1), p95: d[Math.floor(d.length * 0.95)].toFixed(1), worst: d[d.length - 1].toFixed(0) }); } }
      requestAnimationFrame(f);
    }), ms);
    console.log(label.padEnd(16), JSON.stringify(r));
  };
  await measure('title');
  await page.evaluate(() => { window.__cw.screen = 'army'; });
  await measure('army');
  await page.evaluate(() => { window.__cw.screen = 'title'; });
  await new Promise(r => setTimeout(r, 300));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__cw.match && window.__cw.match.phase === 'prep', { timeout: 20000 });
  await measure('prep');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__cw.match.phase === 'running', { timeout: 15000 });
  const box = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  for (let i = 0; i < 8; i++) { await page.keyboard.press(String(1 + (i % 4))); await page.touchscreen.tap(box.w * (0.3 + 0.05 * i), box.h * 0.62); await new Promise(r => setTimeout(r, 900)); }
  await measure('battle (busy)', 6000);
  await browser.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
