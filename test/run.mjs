// npm test: simulation tests, then a throwaway game server (own port, own temp data folder, keyless CoinGecko
// so tests never spend the deployment's API budget) for the API tests.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const run = (f, env = {}) => execFileSync(process.execPath, [path.join(ROOT, 'test', f)], { stdio: 'inherit', env: { ...process.env, ...env } });
run('sim.test.mjs');
const PORT = String(5090 + Math.floor(Math.random() * 9));
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'coinhorde-test-'));
const srv = spawn(process.execPath, [path.join(ROOT, 'server', 'index.mjs')], { env: { ...process.env, PORT, HOST: '127.0.0.1', CW_DATA: data, CW_LAZY: '1', COINGECKO_API_KEY: process.env.TEST_CG_KEY || '' }, stdio: ['ignore', 'ignore', 'inherit'] });
const BASE = 'http://127.0.0.1:' + PORT;
let code = 1;
try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch { } await new Promise(r => setTimeout(r, 500)); }
  run('server.test.mjs', { TEST_BASE: BASE });
  run('boss.test.mjs', { TEST_BASE: BASE });
  code = 0;
} catch { code = 1; }
finally { srv.kill(); fs.rmSync(data, { recursive: true, force: true }); }
process.exit(code);
