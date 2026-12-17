// Performance benchmark of the whole server: latency, throughput, bytes on the wire and the server's own CPU and memory.
// Runs the app as a separate process on a copy of a seeded database, so every run starts from the same data:
//   DB_PATH=/tmp/load.db SURVEYS=2000 RESPONSES=10 BIG=20000 node tests/seed.js
//   PERF_DB=/tmp/load.db LABEL=before node tests/perf.js      → docs/perf/before.json
// Phases send real HTTP requests over keep-alive connections, like a browser; responses are read raw, so the byte
// counts are what crosses the network (compressed when the server compresses).
import http from 'node:http';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { scryptSync, randomBytes } from 'node:crypto';

const source = process.env.PERF_DB;
if (!source) throw new Error('Set PERF_DB to a database seeded by tests/seed.js (with BIG).');
const label = process.env.LABEL || 'run', port = Number(process.env.PERF_PORT || 3217), scale = Number(process.env.PERF_SCALE || 1);
const dir = mkdtempSync(join(tmpdir(), 'opros-perf-')), dbFile = join(dir, 'perf.db');
copyFileSync(source, dbFile);

// The seeded author gets a known password so the benchmark can log in and read results.
const password = 'perf-password-2026', salt = randomBytes(16).toString('hex');
const setup = new DatabaseSync(dbFile);
const author = setup.prepare("SELECT id,email FROM users WHERE email LIKE 'seed-%' ORDER BY id DESC LIMIT 1").get();
setup.prepare('UPDATE users SET password=? WHERE id=?').run(salt + ':' + scryptSync(password, salt, 64).toString('hex'), author.id);
const big = setup.prepare("SELECT id FROM surveys WHERE title='Нагрузка: большой опрос'").get();
const small = setup.prepare("SELECT id FROM surveys WHERE owner_id=? AND id<>? ORDER BY id LIMIT 1").get(author.id, big?.id ?? 0);
setup.close();
if (!big) throw new Error('The database has no big survey: seed it with BIG=20000.');

const log = openSync(join(dir, 'server.log'), 'w');
// PERF_PROFILE=<file.cpuprofile> records a V8 CPU profile of the server for the whole run through the inspector protocol.
const profileFile = process.env.PERF_PROFILE;
const server = spawn(process.execPath, [...(profileFile ? ['--inspect=127.0.0.1:9339'] : []), 'server.js'], { cwd: resolve('.'), stdio: ['ignore', log, log], env: { ...process.env,
  DB_PATH: dbFile, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'production', DEV_LOGIN: 'off',
  RATE_LIMIT_AUTH: '100000', RATE_LIMIT_RESPONSES: '1000000', RATE_LIMIT_CREATE: '100000' } });
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
process.once('exit', () => { agent.destroy(); server.kill(); });

function request(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((ok, bad) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, agent, headers: { 'accept-encoding': 'gzip, deflate, br', ...headers } }, res => {
      let bytes = 0; const chunks = [];
      res.on('data', c => { bytes += c.length; chunks.push(c); });
      res.on('end', () => ok({ status: res.statusCode, headers: res.headers, bytes, body: Buffer.concat(chunks) }));
    });
    req.on('error', bad); req.end(body);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (let i = 0; ; i++) { try { if ((await request('/api/v1/health')).status === 200) break; } catch { /* starting */ } if (i > 100) throw new Error('Server did not start.'); await sleep(100); }

let inspector = null;
if (profileFile) {
  const targets = await (await fetch('http://127.0.0.1:9339/json')).json(), ws = new WebSocket(targets[0].webSocketDebuggerUrl), waiting = new Map(); let id = 0;
  await new Promise(r => ws.onopen = r);
  ws.onmessage = e => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m.result); };
  inspector = (method, params = {}) => new Promise(r => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  await inspector('Profiler.enable'); await inspector('Profiler.setSamplingInterval', { interval: 200 }); await inspector('Profiler.start');
}

async function serverStats() {
  const text = (await request('/api/v1/metrics', { headers: { 'accept-encoding': 'identity' } })).body.toString();
  const metric = name => Number(text.match(new RegExp(`^${name} (\\S+)`, 'm'))?.[1] ?? NaN);
  return { cpu: metric('opros_process_cpu_seconds_total'), rss: metric('opros_process_resident_memory_bytes'), heap: metric('opros_process_heap_used_bytes') };
}

const login = await request('/api/v1/session', { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ email: author.email, password }) });
const cookie = (login.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
if (login.status !== 200 && login.status !== 201) throw new Error('Login failed: ' + login.status);
const asAuthor = { cookie };

// Every asset a first visit downloads (the page plus the modules and styles it pulls in).
const index = (await request('/', { headers: { 'accept-encoding': 'identity' } })).body.toString();
const linked = [...index.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map(m => m[1]);
const ASSETS = [...new Set(['/', ...linked, '/components.js', '/respond.js', '/editor.js', '/account.js', '/admin.js', '/results-view.js', '/docs.js',
  '/page-transition.js', '/page-transition.css', '/theme.js', '/error-page.js', '/brand-animation.js', '/fonts/Tiny5-Regular.ttf'])];
const answers = JSON.parse((await request(`/api/v1/surveys/${small.id}`, { headers: { 'accept-encoding': 'identity' } })).body).questions;
const answerBody = JSON.stringify({ answers: Object.fromEntries(answers.map(q => [q.id, q.type === 'radio' ? q.options[0].id : q.type === 'checkbox' ? [q.options[1].id]
  : q.type === 'rating' ? { 0: 3, 1: 4 } : 'Нагрузочный ответ'])) });

const n = k => Math.max(1, Math.round(k * scale));
const PHASES = [
  ['Статика: все файлы первой загрузки', n(150), 10, () => ASSETS.map(p => [p, {}])],
  ['GET /surveys — каталог', n(2000), 20, () => [['/api/v1/surveys', {}]]],
  ['GET /surveys?q= — поиск', n(2000), 20, () => [['/api/v1/surveys?q=' + encodeURIComponent('опрос кино'), {}]]],
  ['GET /surveys/{id} — опрос', n(2000), 20, () => [[`/api/v1/surveys/${small.id}`, {}]]],
  ['GET /surveys/{id} — повтор с ETag', n(2000), 20, null],
  ['GET /results — 20 000 анкет', n(60), 4, () => [[`/api/v1/surveys/${big.id}/results`, asAuthor]]],
  ['GET /results?format=csv', n(60), 4, () => [[`/api/v1/surveys/${big.id}/results?format=csv`, asAuthor]]],
  ['GET /responses — страница 100 анкет', n(300), 8, () => [[`/api/v1/surveys/${big.id}/responses?limit=100&page=7`, asAuthor]]],
  ['POST /responses — отправка анкеты', n(1000), 10, () => [[`/api/v1/surveys/${small.id}/responses`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: answerBody }]]],
];
// The ETag phase replays the survey read with the tag the server gave, as a browser revalidating its cache.
const tag = (await request(`/api/v1/surveys/${small.id}`)).headers.etag;
PHASES[4][3] = () => [[`/api/v1/surveys/${small.id}`, { headers: { 'if-none-match': tag } }]];

const report = [];
for (const [name, total, concurrency, make] of PHASES) {
  const jobs = make(), latencies = []; let next = 0, bytes = 0, errors = 0, peakRss = 0;
  const before = await serverStats(), started = performance.now();
  const sampler = setInterval(async () => { try { peakRss = Math.max(peakRss, (await serverStats()).rss); } catch { /* ignore */ } }, 250);
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < total) {
      next++;
      const t = performance.now();
      // A "request" of the static phase is one whole first visit: every asset, fetched in parallel.
      const results = await Promise.allSettled(jobs.map(([path, opts]) => request(path, { ...opts, headers: { ...opts.headers, ...(opts.cookie ? { cookie: opts.cookie } : {}) } })));
      latencies.push(performance.now() - t);
      for (const result of results) {
        if (result.status === 'rejected') errors++;
        else {
          bytes += result.value.bytes;
          if (result.value.status >= 400) errors++;
        }
      }
    }
  }));
  clearInterval(sampler);
  const seconds = (performance.now() - started) / 1000, after = await serverStats();
  latencies.sort((a, b) => a - b);
  const pick = q => +latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * q))].toFixed(1);
  report.push({ phase: name, requests: latencies.length, concurrency, errors, rps: Math.round(latencies.length / seconds), p50ms: pick(.5), p95ms: pick(.95), p99ms: pick(.99),
    kbPerRequest: +(bytes / latencies.length / 1024).toFixed(1), cpuMsPerRequest: +((after.cpu - before.cpu) * 1000 / latencies.length).toFixed(2),
    cpuLoad: +((after.cpu - before.cpu) / seconds).toFixed(2), peakRssMb: +(Math.max(peakRss, after.rss) / 1048576).toFixed(1) });
}
const final = await serverStats();
console.table(report.map(({ phase, rps, p50ms, p95ms, p99ms, kbPerRequest, cpuMsPerRequest, peakRssMb, errors }) => ({ phase, rps, p50ms, p95ms, p99ms, kbPerRequest, cpuMsPerRequest, peakRssMb, errors })));
mkdirSync('docs/perf', { recursive: true });
writeFileSync(`docs/perf/${label}.json`, JSON.stringify({ label, date: new Date().toISOString(), node: process.version, platform: `${process.platform} ${process.arch}`,
  data: { surveys: 2000, responsesPerSurvey: 10, bigSurveyResponses: 20000 }, finalRssMb: +(final.rss / 1048576).toFixed(1), finalHeapMb: +(final.heap / 1048576).toFixed(1), phases: report }, null, 2));
if (inspector) writeFileSync(profileFile, JSON.stringify((await inspector('Profiler.stop')).profile));
process.exit(report.some(phase => phase.errors > 0) ? 1 : 0);
