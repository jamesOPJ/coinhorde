// UI walk-through of cups on the local test server (:5063) with a fake Phantom that signs with a throwaway key.
const puppeteer = require(process.env.PUPPETEER || 'puppeteer');
require('fs').mkdirSync(__dirname + '/shots', { recursive: true });
const crypto = require('crypto');
const BASE = process.argv[2] || 'http://127.0.0.1:5063';
(async () => {
  const seed = crypto.randomBytes(32);
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.evaluateOnNewDocument((seedArr) => {
    localStorage.setItem('cw.lang', 'zh'); localStorage.setItem('cw.hinted', '1');
    const der = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20, ...seedArr]);
    window.phantom = { solana: {
      isPhantom: true,
      async connect() { const L = await import('/js/solana-bundle.js'); this.kp = L.Keypair.fromSeed(new Uint8Array(seedArr)); this.publicKey = this.kp.publicKey; return { publicKey: this.kp.publicKey }; },
      async signMessage(msg) { const k = await crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']); return { signature: new Uint8Array(await crypto.subtle.sign('Ed25519', k, msg)) }; },
      async signTransaction(tx) { tx.partialSign(this.kp); return tx; },
    } };
  }, [...seed]);
  await page.goto(BASE, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => window.__cw && window.__cw.screen === 'title', { timeout: 20000 });
  const tap = async (id, wait = 600) => {
    const p = await page.evaluate((id) => { const b = window.__cwUI.buttons.find(b => b.id === id || b.id.startsWith(id)); if (!b) return null; const v = window.__cwView; return { x: v.cssLeft + (v.ox + (b.x + b.w / 2) * v.k) / v.dpr, y: v.cssTop + (v.oy + (b.y + b.h / 2) * v.k) / v.dpr }; }, id);
    if (!p) throw new Error('no button ' + id);
    await page.touchscreen.tap(p.x, p.y); await new Promise(r => setTimeout(r, wait));
  };
  const shot = n => page.screenshot({ path: __dirname + '/shots/' + n + '.png' });
  await tap('cups', 1500);
  await tap('cwallet', 3000);
  console.log('wallet:', await page.evaluate(() => window.__cw.wallet.address));
  await page.evaluate(() => { window.__cw.cups.at = 0; });
  await new Promise(r => setTimeout(r, 2500));
  const cupsList = await page.evaluate(() => window.__cw.cups.list.map(c => `${c.symbol}:${c.status}`));
  console.log('cups listed:', cupsList.join(' '));
  await shot('20-cups');
  const bonk = await page.evaluate(() => window.__cw.cups.list.find(c => c.symbol === 'BONK' && c.status === 'live')?.id);
  await tap('fau' + bonk, 6000);
  console.log('toast after faucet:', await page.evaluate(() => window.__cw.toast?.msg));
  await tap('lb' + bonk, 800); await shot('21-cup-board'); await tap('closeDetail', 500);
  await tap('join' + bonk, 2500);
  console.log('after join:', await page.evaluate(() => window.__cw.screen));
  await shot('22-cup-queue');
  await page.waitForFunction(() => window.__cw.match && window.__cw.match.phase === 'prep', { timeout: 30000 });
  console.log('cup match vs', await page.evaluate(() => window.__cw.match.names[1]), 'budget', await page.evaluate(() => JSON.stringify(window.__cw.match.budget)));
  if (process.env.LIGHT) {  // public server: leave during prep (no score recorded) and do not host a cup
    await shot('27-public-prep');
    await page.evaluate(() => window.__cw.ws.send(JSON.stringify({ t: 'leave' })));
    await new Promise(r => setTimeout(r, 1500));
    console.log('screen after leaving in prep:', await page.evaluate(() => window.__cw.screen));
    console.log('errors:', errors.length ? errors.join(' | ') : 'none');
    await browser.close(); return;
  }
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__cw.match && window.__cw.match.phase === 'running', { timeout: 15000 });
  await new Promise(r => setTimeout(r, 1500)); await shot('23-cup-battle');
  // back to the cup list and host a cup as a coin team
  await page.evaluate(() => { const S = window.__cw; S.ws.send(JSON.stringify({ t: 'leave' })); });
  await page.waitForFunction(() => window.__cw.screen === 'result', { timeout: 15000 });
  await new Promise(r => setTimeout(r, 1200)); await shot('24-cup-result');
  await page.evaluate(() => { const S = window.__cw; S.match = null; S.result = null; S.screen = 'cups'; });
  await new Promise(r => setTimeout(r, 800));
  const before = await page.evaluate(() => window.__cw.cups.list.length);
  await tap('host', 800); await tap('hc' + (process.env.HOST_COIN || 'cg:bonk'), 300); await tap('hp10', 300); await tap('hl3600', 300); await shot('25-host');
  await tap('hgo', 9000);
  await page.evaluate(() => { window.__cw.cups.at = 0; }); await new Promise(r => setTimeout(r, 3000));
  const after = await page.evaluate(() => window.__cw.cups.list.length);
  console.log('hosted a cup with the wallet:', before, '->', after, 'cups;', await page.evaluate(() => window.__cw.toast?.msg));
  await shot('26-cups-after-host');
  console.log('errors:', errors.length ? errors.join(' | ') : 'none');
  await browser.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
