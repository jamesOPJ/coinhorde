// Headless check: open the game on a phone-sized screen, take screenshots of each screen, collect console errors.
const puppeteer = require(process.env.PUPPETEER || 'puppeteer');
require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
const base = process.argv[2] || 'http://localhost:5053';
(async () => {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('response', r => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ' ' + r.url()); });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  if (process.env.LANG_ZH) await page.evaluateOnNewDocument(() => localStorage.setItem('cw.lang', 'zh'));
  await page.goto(base, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => window.__cw && window.__cw.screen === 'title', { timeout: 20000 });
  await new Promise(r => setTimeout(r, 2500));
  await page.screenshot({ path: __dirname + '/shots/1-title.png' });
  // tap BATTLE: find the button rect from the immediate-mode UI list
  const tapBtn = async (id) => {
    const r = await page.evaluate((id) => {
      const cv = document.getElementById('game'); const b = cv.getBoundingClientRect();
      const S = window.__cw; return null;
    }, id);
  };
  await page.evaluate(() => { window.__cw.screen = 'army'; });
  await new Promise(r => setTimeout(r, 1500));
  await page.screenshot({ path: __dirname + '/shots/2-army.png' });
  await page.evaluate(() => { window.__cw.screen = 'title'; });
  await new Promise(r => setTimeout(r, 300));
  // press Enter on the focused first button (BATTLE)
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__cw.screen === 'battle', { timeout: 20000 });
  await new Promise(r => setTimeout(r, 1500));
  await page.screenshot({ path: __dirname + '/shots/3-prep.png' });
  await page.keyboard.press('Enter');
  await new Promise(r => setTimeout(r, 1200));
  await page.screenshot({ path: __dirname + '/shots/3b-countdown.png' });
  await page.waitForFunction(() => window.__cw.match && window.__cw.match.phase === 'running', { timeout: 15000 });
  await new Promise(r => setTimeout(r, 500));
  // deploy: select card 1 and tap my half
  const box = await page.evaluate(() => { const r = document.getElementById('game').getBoundingClientRect(); return { w: r.width, h: r.height }; });
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press(String(1 + (i % 4)));
    await page.mouse.click(box.w * (0.35 + 0.1 * (i % 3)), box.h * 0.66);
    await new Promise(r => setTimeout(r, 2200));
  }
  await page.screenshot({ path: __dirname + '/shots/4-battle.png' });
  await new Promise(r => setTimeout(r, 6000));
  await page.screenshot({ path: __dirname + '/shots/5-battle-later.png' });
  console.log('screen:', await page.evaluate(() => window.__cw.screen));
  console.log('errors:', errors.length ? errors.slice(0, 15).join('\n') : 'none');
  await browser.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
