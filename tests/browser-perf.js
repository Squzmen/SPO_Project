// Frontend performance in a real browser (headless Edge/Chrome over the DevTools protocol, no npm packages):
//  1) first visit on a throttled network — time until the page content is drawn, bytes and requests;
//  2) repeat visit with a warm HTTP cache;
//  3) the page-transition animation — preparation time and frame pacing of the flip.
// Start the app first (npm start), then: LABEL=before node tests/browser-perf.js   → docs/perf/browser-before.json
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE_URL || 'http://localhost:3000', label = process.env.LABEL || 'run', RUNS = Number(process.env.RUNS || 5);
const BROWSER = process.env.BROWSER_PATH || ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(p => existsSync(p));
// A slow mobile link: 150 ms round trip, 1.6 Mbit/s down, 750 kbit/s up (bytes per second below).
const NETWORK = { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 };
const browser = spawn(BROWSER, ['--headless=new', '--remote-debugging-port=9334', '--no-first-run', '--hide-scrollbars', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'perf-browser-'))}`, 'about:blank']);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let target; for (let i = 0; i < 60 && !target; i++) { try { target = (await (await fetch('http://127.0.0.1:9334/json')).json()).find(t => t.type === 'page'); } catch { /* starting */ } await sleep(200); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let seq = 0; const pending = new Map(), listeners = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) pending.get(m.id)?.(m); else listeners.forEach(l => l(m)); };
const send = (method, params = {}) => new Promise(r => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async expr => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.result.value;
await send('Page.enable'); await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

// Network accounting: bytes on the wire per request and how many came from the cache.
let bytes = 0, requests = 0, cached = 0;
listeners.push(m => {
  if (m.method === 'Network.loadingFinished') bytes += m.params.encodedDataLength;
  if (m.method === 'Network.responseReceived') { requests++; if (m.params.response.fromDiskCache || m.params.response.fromMemoryCache || m.params.response.status === 304) cached++; }
  if (m.method === 'Network.requestServedFromCache') cached++;
});
const median = xs => { const s = [...xs].sort((a, b) => a - b); return +s[Math.floor(s.length / 2)].toFixed(1); };
// The page counts as shown when the catalogue cards (home page) are drawn.
const READY = `new Promise(r => { const t0 = performance.timeOrigin; const check = () => document.querySelector('#app .card, #app article, #app .survey-card') ? r(performance.now()) : requestAnimationFrame(check); check(); })`;

async function visit(cold) {
  if (cold) { await send('Network.clearBrowserCache'); }
  bytes = 0; requests = 0; cached = 0;
  await send('Page.navigate', { url: BASE + '/?visit=' + Date.now() + '#/' });
  await sleep(300);
  const shown = await evaluate(READY), dcl = await evaluate(`performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd`);
  await sleep(1500);
  return { shownMs: shown, domContentLoadedMs: dcl, kb: bytes / 1024, requests, cached };
}
await send('Network.emulateNetworkConditions', NETWORK);
await send('Network.setCacheDisabled', { cacheDisabled: false });
const first = [], repeat = [];
for (let i = 0; i < RUNS; i++) { first.push(await visit(true)); repeat.push(await visit(false)); }
await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
const summarize = list => ({ shownMs: median(list.map(v => v.shownMs)), domContentLoadedMs: median(list.map(v => v.domContentLoadedMs)), kb: median(list.map(v => v.kb)), requests: median(list.map(v => v.requests)), fromCache: median(list.map(v => v.cached)) });

// Transitions: walk a fixed route of pages; for each, read the marks the transition leaves and record every frame
// of the flip with requestAnimationFrame.
await send('Page.navigate', { url: BASE + '/?perf#/' }); await sleep(2500);
const ROUTE = ['#/all', '#/survey/5', '#/', '#/api', '#/nowhere', '#/all', '#/', '#/survey/5', '#/nowhere', '#/'];
const transitions = [];
for (const hash of ROUTE) {
  const r = await evaluate(`new Promise(done => {
    performance.clearMarks(); performance.clearMeasures();
    const frames = []; let playing = false, ended = false, nodes = 0, heap = 0;
    const tick = t => {
      const overlay = document.querySelector('.pt-overlay');
      if (overlay && overlay.classList.contains('pt-play')) { if (!playing) { playing = true; nodes = overlay.getElementsByTagName('*').length; heap = performance.memory?.usedJSHeapSize || 0; } frames.push(t); }
      else if (playing) ended = true;
      if (!ended) requestAnimationFrame(tick); else finish();
    };
    const finish = () => {
      const m = name => performance.getEntriesByName(name)[0]?.duration ?? null, mark = name => performance.getEntriesByName(name)[0]?.startTime ?? null;
      const gaps = frames.slice(1).map((t, i) => t - frames[i]).sort((a, b) => a - b);
      done({ prepareOldMs: m('pt-prepare-old'), prepareNewMs: m('pt-prepare-new'), toFirstFrameMs: mark('pt-play') - mark('pt-begin'),
        flipMs: frames.at(-1) - frames[0], frames: frames.length, avgFps: (frames.length - 1) / ((frames.at(-1) - frames[0]) / 1000),
        p95FrameMs: gaps[Math.floor(gaps.length * .95)], maxFrameMs: gaps.at(-1), longFrames: gaps.filter(g => g > 50).length, overlayNodes: nodes, heapMb: heap / 1048576 });
    };
    requestAnimationFrame(tick);
    location.hash = '${hash}';
    setTimeout(() => { if (!playing) done(null); }, 6000);
  })`);
  if (r) transitions.push({ page: hash, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(1) : v])) });
  await sleep(800);
}
const avg = key => +(transitions.reduce((s, t) => s + t[key], 0) / transitions.length).toFixed(1);
const result = { label, date: new Date().toISOString(), network: 'RTT 150 мс, 1,6 Мбит/с', firstVisit: summarize(first), repeatVisit: summarize(repeat),
  transition: { count: transitions.length, prepareOldMs: avg('prepareOldMs'), prepareNewMs: avg('prepareNewMs'), toFirstFrameMs: avg('toFirstFrameMs'), avgFps: avg('avgFps'),
    p95FrameMs: avg('p95FrameMs'), maxFrameMs: Math.max(...transitions.map(t => t.maxFrameMs)), longFrames: transitions.reduce((s, t) => s + t.longFrames, 0), overlayNodes: avg('overlayNodes'), heapMb: avg('heapMb') }, transitions };
console.log('Первый визит:', result.firstVisit); console.log('Повторный визит:', result.repeatVisit); console.log('Переходы:', result.transition);
console.table(transitions.map(({ page, prepareOldMs, prepareNewMs, toFirstFrameMs, avgFps, p95FrameMs, maxFrameMs, longFrames, overlayNodes }) => ({ page, prepareOldMs, prepareNewMs, toFirstFrameMs, avgFps, p95FrameMs, maxFrameMs, longFrames, overlayNodes })));
mkdirSync('docs/perf', { recursive: true });
writeFileSync(`docs/perf/browser-${label}.json`, JSON.stringify(result, null, 2));
ws.close(); browser.kill(); process.exit(0);
