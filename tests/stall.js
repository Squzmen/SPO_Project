// Event-loop stalls while answers are written at a steady rate: how long does the server stop for everybody?
// The database driver is synchronous, so a disk sync on the main thread is a pause for all requests.
//   DB_PATH=/tmp/copy-of-load.db node tests/stall.js                              → checkpoints in the worker thread
//   DB_PATH=/tmp/copy-of-load.db WAL_CHECKPOINT_THREAD=off node tests/stall.js    → automatic checkpoints on the main thread
// Writes into the database it is given: use a copy seeded by tests/seed.js, never data/app.db.
import { resolve } from 'node:path';
if (!process.env.DB_PATH || resolve(process.env.DB_PATH) === resolve('data/app.db')) throw new Error('Set DB_PATH to a separate database file.');
process.env.NODE_ENV = 'test';
const { db, one } = await import('../src/store.js');
const { detail, saveResponse, validateAnswers } = await import('../src/surveys.js');
// BURST answers are written back to back every EVERY_MS: 1 and 4 — an unbroken stream, 20 and 700 — bursts with pauses.
const seconds = Number(process.env.SECONDS || 6), everyMs = Number(process.env.EVERY_MS || 4), burst = Number(process.env.BURST || 1);
// PAGES=1000 restores SQLite's default automatic checkpoint, as it was before the worker thread existed.
if (process.env.PAGES) db.exec(`PRAGMA wal_autocheckpoint=${Number(process.env.PAGES)}`);
const survey = detail(one("SELECT id FROM surveys WHERE title<>'Нагрузка: большой опрос' ORDER BY id LIMIT 1").id), [radio, check, text, rating] = survey.questions;
const answers = j => validateAnswers(survey, { [radio.id]: radio.options[j % 3].id, [check.id]: [check.options[j % 3].id], [text.id]: 'Ответ ' + j, [rating.id]: { 0: 1 + j % 5, 1: 1 + (j * 3) % 5 } });

// A 1 ms ticker shows every pause of the loop as a gap between its ticks.
const gaps = []; let last = performance.now(), written = 0;
const ticker = setInterval(() => { const now = performance.now(); gaps.push(now - last); last = now; }, 1);
const started = performance.now();
await new Promise(done => { const writer = setInterval(() => { for (let i = 0; i < burst; i++) saveResponse(survey, answers(written++)); if (performance.now() - started > seconds * 1000) { clearInterval(writer); done(); } }, everyMs); });
clearInterval(ticker);
gaps.sort((a, b) => b - a);
const long = gaps.filter(g => g > 50), wal = db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();
const result = { load: burst > 1 ? `${burst} answers every ${everyMs} ms` : 'unbroken stream', mode: process.env.WAL_CHECKPOINT_THREAD === 'off' ? 'main thread' : 'worker thread', autocheckpointPages: db.prepare('PRAGMA wal_autocheckpoint').get().wal_autocheckpoint,
  answers: written, maxStallMs: Math.round(gaps[0]), top5Ms: gaps.slice(0, 5).map(Math.round), stallsOver50ms: long.length, stalledMs: Math.round(long.reduce((a, b) => a + b, 0)), walPagesAtEnd: wal.log, walPagesCheckpointed: wal.checkpointed };
console.log(JSON.stringify(result));
process.exit(0);
