// Touch test of the army screen: tap a card slot, tap a coin row, check the deck changed.
const puppeteer = require(process.env.PUPPETEER || 'puppeteer');
require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
(async () => {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await page.evaluateOnNewDocument(() => localStorage.setItem('cw.lang', 'zh'));
  await page.goto(process.argv[2] || 'http://127.0.0.1:5053', { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => window.__cw && window.__cw.screen === 'title', { timeout: 20000 });
  // stage units -> css px
  const tapStage = async (sx, sy) => {
    const p = await page.evaluate((sx, sy) => { const v = window.__cwView; return { x: (v.ox + sx * v.k) / v.dpr, y: (v.oy + sy * v.k) / v.dpr }; }, sx, sy);
    await page.touchscreen.tap(p.x, p.y); await new Promise(r => setTimeout(r, 400));
  };
  const btn = async (id) => {
    const b = await page.evaluate((id) => (window.__cwUI.buttons.find(b => b.id === id) || null), id);
    if (!b) throw new Error('no button ' + id);
    await tapStage(b.x + b.w / 2, b.y + b.h / 2);
  };
  await btn('armyStrip');
  console.log('screen after tapping army strip:', await page.evaluate(() => window.__cw.screen));
  const before = await page.evaluate(() => window.__cw.deck.map(c => c.coin).join(','));
  await btn('slot1');
  await btn('coincg:ethereum');
  const after = await page.evaluate(() => window.__cw.deck.map(c => c.coin).join(','));
  console.log('deck before:', before); console.log('deck after: ', after);
  await btn('clsmage');
  console.log('slot 2 class:', await page.evaluate(() => window.__cw.deck[1].cls));
  await page.screenshot({ path: __dirname + '/shots/7-army-picked.png' });
  // go fight and use "change army" on the prep screen
  await btn('fight');
  await page.waitForFunction(() => window.__cw.match && window.__cw.match.phase === 'prep', { timeout: 20000 });
  await new Promise(r => setTimeout(r, 500));
  const locked = await page.evaluate(() => window.__cw.match.cards[window.__cw.match.side].map(c => c.symbol + ':' + c.cls).join(' '));
  console.log('locked army:', locked);
  await page.screenshot({ path: __dirname + '/shots/8-prep.png' });
  await btn('prepChange');
  console.log('after change-army on prep:', await page.evaluate(() => window.__cw.screen));
  console.log('errors:', errors.length ? errors.join(' | ') : 'none');
  await browser.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
