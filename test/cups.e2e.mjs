// Cups end to end against a local validator and a game server on :5063 (run via onchain/scripts/cups-local-e2e.sh).
import crypto from 'node:crypto';
import fs from 'node:fs';
import WebSocket from '../node_modules/ws/wrapper.mjs';
import * as K from '../onchain/client/server-kit.mjs';
import * as cups from '../server/cups.mjs';

const BASE = 'http://127.0.0.1:5063', RPC = process.env.RPC_URL;
const conn = new K.Connection(RPC, 'confirmed');
let fails = 0; const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function signIn(kp) {
  const wallet = kp.publicKey.toBase58();
  const { nonce } = await (await fetch(BASE + '/api/nonce')).json();
  const tpl = (await (await fetch(BASE + '/api/sign-message')).json()).template;
  const key = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(kp.secretKey.slice(0, 32))]), format: 'der', type: 'pkcs8' });
  const signature = crypto.sign(null, Buffer.from(tpl.replace('{wallet}', wallet).replace('{nonce}', nonce)), key).toString('base64');
  const r = await (await fetch(BASE + '/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet, nonce, signature }) })).json();
  return r.token;
}
function connect(token) {
  return new Promise(res => {
    const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws'); const q = []; let waiter = null;
    ws.on('message', d => { const m = JSON.parse(d); if (waiter && waiter.f(m)) { const w = waiter; waiter = null; w.res(m); } else q.push(m); });
    ws.next = (f, ms = 30000) => { const i = q.findIndex(f); if (i >= 0) return Promise.resolve(q.splice(i, 1)[0]); return new Promise((r2, rej) => { waiter = { f, res: r2 }; setTimeout(() => rej(new Error('timeout')), ms); }); };
    ws.on('open', () => { ws.send(JSON.stringify({ t: 'hello', token })); res(ws); });
  });
}
const tokenBalance = async (owner, mint) => { const r = await conn.getParsedTokenAccountsByOwner(owner, { mint: new K.PublicKey(mint) }); return r.value.reduce((a, v) => a + BigInt(v.account.data.parsed.info.tokenAmount.amount), 0n); };

const A = K.Keypair.generate(), B = K.Keypair.generate(), C = K.Keypair.generate(), D = K.Keypair.generate();
for (const kp of [A, B, C, D]) await conn.confirmTransaction(await conn.requestAirdrop(kp.publicKey, 1e9), 'confirmed');
const [tA, tB, tC] = [await signIn(A), await signIn(B), await signIn(C)];
ok(tA && tB && tC, 'players sign in with their wallets');

const cfg = await (await fetch(BASE + '/api/cups/config')).json();
ok(cfg.enabled && cfg.feeSol === 0.05 && cfg.testCoins.length === 3, `cups enabled, fee ${cfg.feeSol} SOL, ${cfg.testCoins.length} test coins`);
const list = (await (await fetch(BASE + '/api/cups', { headers: { authorization: 'Bearer ' + tA } })).json()).cups;
const theCup = list.find(c => c.status === 'live');
ok(!!theCup && theCup.symbol === 'POPCAT' && theCup.prizeUi > 0, `live cup listed: ${theCup?.symbol} prize ${theCup?.prizeUi}`);

const deckWith = [{ cls: 'knight', coin: 'cg:bitcoin' }, { cls: 'archer', coin: 'cg:popcat' }, { cls: 'swarm', coin: 'cg:bonk' }, { cls: 'fireball', coin: 'cg:dogwifcoin' }];
const deckWithout = [{ cls: 'knight', coin: 'cg:bitcoin' }, { cls: 'archer', coin: 'cg:solana' }, { cls: 'swarm', coin: 'cg:bonk' }, { cls: 'fireball', coin: 'cg:dogwifcoin' }];
const wsA = await connect(tA), wsB = await connect(tB), wsC = await connect(tC);
await sleep(300);

// entry rules
wsB.send(JSON.stringify({ t: 'play', vs: 'cup', cup: theCup.id, deck: deckWith }));
const e1 = await wsB.next(m => m.t === 'err');
ok(/Hold at least \$1/.test(e1.msg), 'no tokens -> refused: ' + e1.msg);
for (const [tk, label] of [[tA, 'A'], [tB, 'B'], [tC, 'C']]) {
  const r = await fetch(BASE + '/api/faucet', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tk }, body: JSON.stringify({ coin: 'cg:popcat' }) });
  const j = await r.json(); ok(r.ok && j.amount > 0, `faucet gives ${label} ${Math.round(j.amount)} test POPCAT ($${j.usd})`);
}
const r2 = await fetch(BASE + '/api/faucet', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tA }, body: JSON.stringify({ coin: 'cg:popcat' }) });
ok(r2.status === 400, 'faucet refuses a second request right away');
wsA.send(JSON.stringify({ t: 'play', vs: 'cup', cup: theCup.id, deck: deckWithout }));
const e2 = await wsA.next(m => m.t === 'err');
ok(/at least one POPCAT/.test(e2.msg), 'army without the cup coin -> refused: ' + e2.msg);

// PvP: A queues, B joins -> matched; A leaves right after the start -> B wins, but a game under 60 s scores nobody (anti-farming)
wsA.send(JSON.stringify({ t: 'play', vs: 'cup', cup: theCup.id, deck: deckWith }));
const qA = await wsA.next(m => m.t === 'cupQueue');
ok(qA.deploys >= 20 && qA.deploys <= 30, `A queued, POPCAT card can deploy ${qA.deploys} times ($25 held, cap 30)`);
wsB.send(JSON.stringify({ t: 'play', vs: 'cup', cup: theCup.id, deck: deckWith }));
const sA = await wsA.next(m => m.t === 'start'), sB = await wsB.next(m => m.t === 'start');
ok(sA.id === sB.id && sA.cup === theCup.id, 'two cup players are matched with each other');
ok(sA.budget && Object.keys(sA.budget[0]).join() === 'cg:popcat', 'only the cup coin is limited: ' + JSON.stringify(sA.budget));
wsA.send(JSON.stringify({ t: 'ready' })); wsB.send(JSON.stringify({ t: 'ready' }));
await wsA.next(m => m.t === 'go'); await sleep(3500);
wsA.send(JSON.stringify({ t: 'leave' }));
const endB = await wsB.next(m => m.t === 'end');
ok(endB.winner === sB.side && endB.cupGain === 0 && endB.cupNote === 'short', `quick forfeit: B wins but scores ${endB.cupGain} (${endB.cupNote})`);
// scoring rules, straight through the module (same data dir as the server)
const W = (kp) => kp.publicKey.toBase58();
const g1 = cups.recordResult(theCup.id, W(B), { won: true, vsHuman: true, opponent: W(A), ticks: 2400, reason: 'base' });
const g2 = cups.recordResult(theCup.id, W(B), { won: true, vsHuman: true, opponent: W(A), ticks: 2400, reason: 'base' });
ok(g1.gain === 3 && g2.gain === 0 && g2.note === 'same-opponent', `a full win vs a player = 3, the same opponent again within 6 h = ${g2.gain} (${g2.note})`);
const capCup = K.Keypair.generate().publicKey.toBase58(), E = W(K.Keypair.generate());
const gains = Array.from({ length: 11 }, () => cups.recordResult(capCup, E, { won: true, vsHuman: false, ticks: 2400 }).gain);
ok(gains.slice(0, 10).every(g => g === 1) && gains[10] === 0, 'bot wins score 1 each, at most 10 a day');
// a wallet can only be in one cup game at a time (second tab)
const wsB2 = await connect(tB); await sleep(300);
wsA.send(JSON.stringify({ t: 'play', vs: 'cup', cup: theCup.id, deck: deckWith }));
await wsA.next(m => m.t === 'cupQueue');
wsB.send(JSON.stringify({ t: 'play', vs: 'cup', cup: theCup.id, deck: deckWith }));
const sAB = await wsA.next(m => m.t === 'start');
wsB2.send(JSON.stringify({ t: 'play', vs: 'cup', cup: theCup.id, deck: deckWith }));
const busy = await wsB2.next(m => m.t === 'err');
ok(/another tab/.test(busy.msg), 'same wallet in a second tab is refused: ' + busy.msg);
wsA.send(JSON.stringify({ t: 'leave' })); await wsA.next(m => m.t === 'cancelled'); await wsB.next(m => m.t === 'cancelled'); wsB2.close();

// nobody else queued -> C plays the bot after 15 s
wsC.send(JSON.stringify({ t: 'play', vs: 'cup', cup: theCup.id, deck: deckWith }));
await wsC.next(m => m.t === 'cupQueue');
const sC = await wsC.next(m => m.t === 'start', 25000);
ok(sC.names[1] === 'Bot' && sC.cup === theCup.id, 'alone in the queue -> a bot match after 15 s');
wsC.send(JSON.stringify({ t: 'leave' }));
cups.recordResult(theCup.id, A.publicKey.toBase58(), { won: true, vsHuman: false });
const lb = (await (await fetch(BASE + '/api/cups')).json()).cups.find(c => c.id === theCup.id).top;
ok(lb[0].wallet === B.publicKey.toBase58() && lb[0].pts === 3 && lb[1].wallet === A.publicKey.toBase58() && lb[1].pts === 1, 'leaderboard: B 3 pts, A 1 pt');
// a sponsor may pay 1st place only: the referee must leave unpaid places empty or the program rejects the whole settle
const keyOf = n => K.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(new URL('../onchain/keys/' + n + '.json', import.meta.url)))));
const sponsor = keyOf('faucet');
const cfgOn = await K.cup.fetchConfig(conn);
const pm = new K.PublicKey(theCup.prizeMint);
const ata = K.getAssociatedTokenAddressSync(pm, sponsor.publicKey);
const nowS = Math.floor(Date.now() / 1000);
await K.sendAndConfirmTransaction(conn, new K.Transaction().add(K.createAssociatedTokenAccountIdempotentInstruction(sponsor.publicKey, ata, sponsor.publicKey, pm)).add(K.createMintToInstruction(pm, ata, sponsor.publicKey, 1000000n)), [sponsor], { commitment: 'confirmed' });
const one = K.cup.createCupIx({ sponsor: sponsor.publicKey, treasury: cfgOn.treasury, prizeMint: pm, cupId: BigInt(Date.now()) * 10n + 7n, entryMint: pm, startTs: nowS, endTs: nowS + 40, payoutBps: [10000, 0, 0], prizeAmount: 1000000n });
await K.sendAndConfirmTransaction(conn, new K.Transaction().add(one.ix), [sponsor], { commitment: 'confirmed' });
const oneId = one.cup.toBase58();
await fetch(BASE + '/api/cups?fresh=1'); await sleep(2500); await fetch(BASE + '/api/cups?fresh=1');
cups.recordResult(oneId, W(B), { won: true, vsHuman: true, opponent: W(A), ticks: 2400 });
cups.recordResult(oneId, W(A), { won: true, vsHuman: false, ticks: 2400 });

// the cup ends; the server settles the top 3 on chain
const waitS = theCup.endTs - Math.floor(Date.now() / 1000);
console.log(`     waiting ${waitS}s for the cup to end and the referee to settle…`);
let onchain = null;
for (let i = 0; i < (waitS + 90) / 5; i++) { await sleep(5000); onchain = await K.cup.fetchCup(conn, theCup.id); if (onchain?.settled) break; }
ok(onchain?.settled, 'referee settled the cup on chain');
let oneOn = null;
for (let i = 0; i < 20; i++) { oneOn = await K.cup.fetchCup(conn, oneId); if (oneOn?.settled) break; await sleep(5000); }
ok(oneOn?.settled && oneOn.winners[0].equals(B.publicKey) && oneOn.winners[1].equals(K.PublicKey.default), 'a 1st-place-only cup settles: 1st = B, 2nd stays empty');
ok(onchain.winners[0].equals(B.publicKey) && onchain.winners[1].equals(A.publicKey), '1st = B, 2nd = A on chain');

// winners claim from the program with their own wallets
const mint = theCup.prizeMint;
for (const [kp, place, bps] of [[B, 0, 5000n], [A, 1, 3000n]]) {
  const before = await tokenBalance(kp.publicKey, mint);
  const tx = new K.Transaction().add(...K.cup.claimIxs({ payer: kp.publicKey, winner: kp.publicKey, cup: new K.PublicKey(theCup.id), prizeMint: new K.PublicKey(mint), place }));
  await K.sendAndConfirmTransaction(conn, tx, [kp], { commitment: 'confirmed' });
  const got = (await tokenBalance(kp.publicKey, mint)) - before;
  ok(got === onchain.prizeAmount * bps / 10000n, `place ${place + 1} claimed ${got} (= ${bps / 100n}% of the prize)`);
}
try {
  const tx = new K.Transaction().add(...K.cup.claimIxs({ payer: D.publicKey, winner: D.publicKey, cup: new K.PublicKey(theCup.id), prizeMint: new K.PublicKey(mint), place: 2 }));
  await K.sendAndConfirmTransaction(conn, tx, [D], { commitment: 'confirmed' });
  ok(false, 'a non-winner could claim');
} catch (e) { ok(true, 'a non-winner cannot claim (' + (K.cup.cupError(e)?.name || 'rejected') + ')'); }
const after = (await (await fetch(BASE + '/api/cups?fresh=1', { headers: { authorization: 'Bearer ' + tB } })).json()).cups.find(c => c.id === theCup.id);
ok(after.status === 'settled' && after.myPlace === 0 && after.myClaimed === true, 'cup list shows B as 1st, claimed');

[wsA, wsB, wsC].forEach(w => w.close());
console.log(fails ? `${fails} FAILED` : 'ALL OK');
process.exit(fails ? 1 : 0);
