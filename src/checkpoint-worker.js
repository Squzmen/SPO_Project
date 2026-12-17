// WAL checkpoints off the main thread (started by store.js). A passive checkpoint from a second connection blocks
// neither readers nor the writer; its slow part — syncing the log and the database file to disk, ~300 ms plus
// ~0.1 ms per page on Windows — happens here instead of stalling the event loop of the server.
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(workerData.path);
db.exec('PRAGMA busy_timeout=0');
const checkpoint = db.prepare('PRAGMA wal_checkpoint(PASSIVE)');
let timer = null;
parentPort.on('message', message => {
  if (message === 'close') { clearTimeout(timer); db.close(); parentPort.postMessage('closed'); return; }
  // Writes arrive in bursts: wait a moment so one checkpoint covers the whole burst.
  timer ??= setTimeout(() => {
    timer = null;
    let result = null;
    try { result = checkpoint.get(); } catch { /* busy or locked: the next write asks again */ }
    parentPort.postMessage({ done: true, log: result?.log ?? null, checkpointed: result?.checkpointed ?? null });
  }, workerData.delay);
});
