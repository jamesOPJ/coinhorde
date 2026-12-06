import crypto from 'node:crypto';
import WebSocket from 'ws';
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5053';
let fails = 0; const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) fails++; };
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = (buf) => { let n = BigInt('0x' + buf.toString('hex')); let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const b of buf) { if (b === 0) s = '1' + s; else break; } return s; };

// 1. wallet sign-in with a throwaway ed25519 key
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
const wallet = b58(pub);
const { nonce } = await (await fetch(BASE + '/api/nonce')).json();
const tpl = (await (await fetch(BASE + '/api/sign-message')).json()).template;
const msg = tpl.replace('{wallet}', wallet).replace('{nonce}', nonce);
const sig = crypto.sign(null, Buffer.from(msg), privateKey).toString('base64');
let r = await fetch(BASE + '/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet, nonce, signature: sig }) });
const auth = await r.json();
ok(r.status === 200 && auth.token, 'valid signature signs in');
r = await fetch(BASE + '/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet, nonce, signature: sig }) });
ok(r.status === 400, 'nonce cannot be reused');
const { nonce: n2 } = await (await fetch(BASE + '/api/nonce')).json();
const other = crypto.generateKeyPairSync('ed25519');
const badSig = crypto.sign(null, Buffer.from(tpl.replace('{wallet}', wallet).replace('{nonce}', n2)), other.privateKey).toString('base64');
r = await fetch(BASE + '/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet, nonce: n2, signature: badSig }) });
ok(r.status === 401, 'signature from another key is rejected');
r = await fetch(BASE + '/api/holdings', { headers: { authorization: 'Bearer ' + auth.token } });
const h = await r.json();
ok(r.status === 200 && Array.isArray(h.coins), 'holdings for a fresh wallet: ' + JSON.stringify(h.coins).slice(0, 80));
r = await fetch(BASE + '/api/holdings');
ok(r.status === 401, 'holdings need sign-in');

// 2. duel room: create, join, both start, deploy, leave = forfeit
const connect = () => new Promise(res => { const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws'); const q = []; let waiter = null; ws.on('message', d => { const m = JSON.parse(d); if (waiter && waiter.f(m)) { const w = waiter; waiter = null; w.res(m); } else q.push(m); }); ws.next = (f, ms = 15000) => { const i = q.findIndex(f); if (i >= 0) return Promise.resolve(q.splice(i, 1)[0]); return new Promise((res2, rej) => { waiter = { f, res: res2 }; setTimeout(() => rej(new Error('timeout')), ms); }); }; ws.on('open', () => res(ws)); });
const deck = [{ cls: 'knight', coin: 'cg:bitcoin' }, { cls: 'archer', coin: 'cg:solana' }, { cls: 'swarm', coin: 'cg:bonk' }, { cls: 'fireball', coin: 'cg:dogwifcoin' }];
const A = await connect(), Bc = await connect();
A.send(JSON.stringify({ t: 'hello' })); Bc.send(JSON.stringify({ t: 'hello' }));
A.send(JSON.stringify({ t: 'play', vs: 'create', mode: 'practice', deck }));
const room = await A.next(m => m.t === 'room');
ok(/^[0-9A-F]{5}$/.test(room.code), 'room created ' + room.code);
Bc.send(JSON.stringify({ t: 'play', vs: 'join', code: room.code, deck }));
const sa = await A.next(m => m.t === 'start'), sb = await Bc.next(m => m.t === 'start');
ok(sa.side === 0 && sb.side === 1 && sa.id === sb.id, 'both players start the same match on opposite sides');
ok(sa.cards[0][0].price > 1000 && sa.cards[0][0].stats.intervalTicks > 0, 'prices locked: BTC $' + sa.cards[0][0].price);
Bc.send(JSON.stringify({ t: 'play', vs: 'join', code: room.code, deck }));
const e2 = await Bc.next(m => m.t === 'err');
ok(/Already|gone/.test(e2.msg), 'room cannot be joined twice: ' + e2.msg);
A.send(JSON.stringify({ t: 'deploy', card: 2, x: 9, y: 24 }));
const d0 = await A.next(m => m.t === 'deny');
ok(d0.msg === 'not started', 'no deploys before the countdown ends');
A.send(JSON.stringify({ t: 'ready' }));
const r1 = await Bc.next(m => m.t === 'ready');
ok(r1.side === 0, 'B sees that A is ready');
Bc.send(JSON.stringify({ t: 'ready' }));
const go1 = await A.next(m => m.t === 'go');
ok(go1.startIn === 3000, 'both ready -> 3 s countdown');
await new Promise(r => setTimeout(r, 3300));
A.send(JSON.stringify({ t: 'deploy', card: 0, x: 9, y: 10 }));
const d1 = await A.next(m => m.t === 'deny');
ok(d1.msg === 'outside your half', 'cannot drop units on the enemy half');
A.send(JSON.stringify({ t: 'deploy', card: 2, x: 9, y: 24 }));
const s1 = await A.next(m => m.t === 's' && m.units.length > 0);
ok(s1.units.length === 4, 'swarm of 4 deployed');
Bc.send(JSON.stringify({ t: 'deploy', card: 0, x: 9, y: 24 }));
const d2 = await Bc.next(m => m.t === 'deny');
ok(d2.msg === 'outside your half', 'side 1 cannot drop on side 0 half');
await new Promise(r => setTimeout(r, 10500));   // games under 10 s keep no replay
A.send(JSON.stringify({ t: 'leave' }));
const endB = await Bc.next(m => m.t === 'end');
ok(endB.winner === 1 && endB.reason === 'forfeit', 'leaving forfeits the match');
const rep = await (await fetch(BASE + '/api/replay/' + endB.replayId)).json();
ok(rep.inputs.length >= 1 && rep.hash.length === 64, 'replay saved with ' + rep.inputs.length + ' inputs');
// 3. junk input never crashes the server
const C = await connect();
for (const junk of ['{', '{"t":"play","deck":"x"}', '{"t":"play","vs":"bot","deck":[1,2,3,4]}', '{"t":"deploy","card":99}', JSON.stringify({ t: 'play', vs: 'bot', deck: deck.map(c => ({ ...c, coin: 'cg:../../etc' })) })]) C.send(junk);
const e3 = await C.next(m => m.t === 'err');
ok(!!e3.msg, 'bad deck rejected: ' + e3.msg);
await new Promise(r => setTimeout(r, 500));   // let the junk burst settle (one start at a time per connection)
C.send(JSON.stringify({ t: 'play', vs: 'bot', deck: [deck[0], deck[0], deck[2], deck[3]] }));
const e4 = await C.next(m => m.t === 'err' && /different/.test(m.msg));
ok(/different/.test(e4.msg), 'deck with the same card twice is refused');
C.send(JSON.stringify({ t: 'play', vs: 'bot', deck: [deck[0], { cls: 'knight', coin: 'cg:bonk' }, deck[2], deck[3]] }));
const st4 = await C.next(m => m.t === 'start');
ok(st4.t === 'start', 'same class with a different coin is allowed');
C.send(JSON.stringify({ t: 'leave' }));
// Solana tokens outside CoinGecko's main list: a sol:<mint> card passes the deck check (pricing it needs a key)
const D = await connect();
D.send(JSON.stringify({ t: 'play', vs: 'bot', deck: [{ cls: 'knight', coin: 'sol:4vSbybT93yC5M35SKhcQpXtthZnPTnxUaURiHB5Wm8Fu' }, deck[1], deck[2], deck[3]] }));
const e5 = await D.next(m => m.t === 'err' || m.t === 'start');
ok(!/Pick 4 cards/.test(e5.msg || ''), 'a sol: card passes the deck check (' + (e5.t === 'start' ? 'priced' : e5.msg) + ')');
if (e5.t === 'start') { D.send(JSON.stringify({ t: 'leave' })); await D.next(m => m.t === 'cancelled' || m.t === 'end'); }
D.send(JSON.stringify({ t: 'play', vs: 'bot', deck: [{ cls: 'knight', coin: 'sol:not-a-mint' }, deck[1], deck[2], deck[3]] }));
const e6 = await D.next(m => m.t === 'err');
ok(/Pick 4 cards/.test(e6.msg), 'a malformed sol: key is refused');
D.close();
// the logo proxy only fetches from GeckoTerminal's image host
r = await fetch(BASE + '/api/img?u=' + encodeURIComponent('http://169.254.169.254/latest/meta-data'));
ok(r.status === 400, 'logo proxy refuses other hosts');
r = await fetch(BASE + '/api/img?u=' + encodeURIComponent('https://assets.geckoterminal.com.evil.example/x'));
ok(r.status === 400, 'logo proxy refuses look-alike hosts');
const health = await (await fetch(BASE + '/api/health')).json();
ok(health.ok, 'server still healthy');
A.close(); Bc.close(); C.close();
console.log(fails ? fails + ' FAILED' : 'ALL OK');
process.exit(fails ? 1 : 0);
