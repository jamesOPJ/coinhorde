// Plays one whole match against the bot (spamming cards), then checks the result screen and replay verification.
const puppeteer = require(process.env.PUPPETEER || 'puppeteer');
require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
const base = process.argv[2] || 'http://localhost:5053';
(async () => {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(base, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => window.__cw && window.__cw.screen === 'title', { timeout: 20000 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__cw.screen === 'battle', { timeout: 20000 });
  await new Promise(r => setTimeout(r, 800));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__cw.match && window.__cw.match.phase === 'running', { timeout: 15000 });
  const box = await page.evaluate(() => { const r = document.getElementById('game').getBoundingClientRect(); return { w: r.width, h: r.height }; });
  const t0 = Date.now(); let deploys = 0;
  while (Date.now() - t0 < 200000) {
    const sc = await page.evaluate(() => window.__cw.screen);
    if (sc === 'result') break;
    await page.keyboard.press(String(1 + (deploys % 4)));
    await page.mouse.click(box.w * (0.3 + 0.2 * Math.random()), box.h * (0.6 + 0.08 * Math.random()));
    deploys++;
    await new Promise(r => setTimeout(r, 1500));
  }
  await new Promise(r => setTimeout(r, 1500));
  const res = await page.evaluate(() => ({ screen: window.__cw.screen, result: window.__cw.result && { won: window.__cw.result.won, reason: window.__cw.result.reason, replayId: window.__cw.result.replayId } }));
  console.log('after', Math.round((Date.now() - t0) / 1000), 's, deploy attempts', deploys, JSON.stringify(res));
  await page.screenshot({ path: __dirname + '/shots/6-result.png' });
  // press VERIFY REPLAY via the UI list
  await page.evaluate(() => { const S = window.__cw; });
  const vb = await page.evaluate(() => {
    const cv = document.getElementById('game'); const r = cv.getBoundingClientRect();
    return { k: r.width / cv.width };
  });
  await page.evaluate(async () => { /* same as the button */ });
  const ok = await page.evaluate(async () => {
    const R = window.__cw.result; const sim = await import('/sim.mjs');
    const rec = await (await fetch('/api/replay/' + R.replayId)).json();
    const out = sim.replay(rec); return { out, saved: rec.result, inputs: rec.inputs.length };
  });
  console.log('browser replay:', JSON.stringify(ok));
  console.log('errors:', errors.length ? errors.join('\n') : 'none');
  await browser.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
