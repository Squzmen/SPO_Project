import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { openDatabase } from './db.js';
import { log } from './log.js';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const dbPath = process.env.DB_PATH || join(root, 'data', 'app.db');
export const db = openDatabase(dbPath);

const statements = new Map();
// Prepared statements are reused: the catalogue and survey reads run on every page view.
const prepare = sql => { let s = statements.get(sql); if (!s) statements.set(sql, s = db.prepare(sql)); return s; };
export const databaseOperations = Object.fromEntries(['read', 'write', 'transaction'].map(kind => [kind, { count: 0, errors: 0, seconds: 0 }]));
function measure(kind, execute) {
  const stat = databaseOperations[kind], start = performance.now();
  stat.count++;
  try {
    return execute();
  } catch (error) {
    stat.errors++;
    log('database_error', { operation: kind }, 'error');
    throw error;
  } finally {
    stat.seconds += (performance.now() - start) / 1000;
  }
}
export const query = (sql, ...args) => measure('read', () => prepare(sql).all(...args));
export const one = (sql, ...args) => measure('read', () => prepare(sql).get(...args));
export const run = (sql, ...args) => {
  const result = measure('write', () => prepare(sql).run(...args));
  requestCheckpoint();
  return result;
};
// Nested calls become savepoints, so batch jobs can wrap many domain operations in one transaction.
export function transaction(fn) {
  const nested = db.isTransaction;
  measure('transaction', () => db.exec(nested ? 'SAVEPOINT nested' : 'BEGIN IMMEDIATE'));
  try { const result = fn(); measure('transaction', () => db.exec(nested ? 'RELEASE nested' : 'COMMIT')); return result; }
  catch (e) { measure('transaction', () => db.exec(nested ? 'ROLLBACK TO nested; RELEASE nested' : 'ROLLBACK')); throw e; }
}

// Changes with every write, so cached reads can tell whether they are still current: total_changes() grows with each
// row this connection inserts, updates or deletes (triggers included), PRAGMA data_version — when another
// connection commits (a second process on the same file). Two lookups without table access: ~2 µs.
const ownChanges = db.prepare('SELECT total_changes() AS n'), foreignChanges = db.prepare('PRAGMA data_version');
export const dataVersion = () => ownChanges.get().n + ':' + foreignChanges.get().data_version;

// WAL checkpoints. SQLite's automatic checkpoint runs inside the commit that crosses the page threshold, and since
// node:sqlite is synchronous its disk sync stalled the whole server (every ~57th answer waited ~0.4 s together with
// everything queued behind it). A worker thread with its own connection now moves the log into the database file
// shortly after writes; db.js keeps the automatic checkpoint only as a far safety net (CHECKPOINT_PAGES).
// WAL_CHECKPOINT_THREAD=off returns to the automatic checkpoint alone.
let checkpointer = null, writes = 0, askedAt = -1;
if (dbPath !== ':memory:' && process.env.WAL_CHECKPOINT_THREAD !== 'off') {
  checkpointer = new Worker(new URL('./checkpoint-worker.js', import.meta.url), { workerData: { path: dbPath, delay: 50 } });
  checkpointer.on('message', message => { if (message?.done) { const covered = askedAt; askedAt = -1; if (writes !== covered) requestCheckpoint(); } });
  checkpointer.on('error', () => { log('database_checkpoint_worker_failed', {}, 'error'); checkpointer = null; });
  checkpointer.unref(); // after the listeners are attached: the thread never keeps the process (or a test run) alive
}
function requestCheckpoint() {
  writes++;
  if (checkpointer && askedAt < 0) { askedAt = writes; checkpointer.postMessage('write'); }
}
// Stops the checkpoint thread, then closes the database: the last connection to close folds the log into the file.
export async function closeDatabase() {
  if (checkpointer) {
    const worker = checkpointer; checkpointer = null;
    await Promise.race([new Promise(done => { worker.on('message', m => m === 'closed' && done()); worker.postMessage('close'); }), new Promise(done => setTimeout(done, 3000))]);
    await worker.terminate();
  }
  db.close();
}
