import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, renameSync, statSync } from 'node:fs';

const context = new AsyncLocalStorage();
const file = process.env.LOG_PATH;
const maxBytes = 5 * 1024 * 1024;
let bytes = file ? (statSync(file, { throwIfNoEntry: false })?.size ?? 0) : 0;
let fileErrorReported = false;

export const withRequest = (requestId, fn) => context.run(requestId, fn);

// Callers supply only selected fields. Do not pass request bodies, SQL or exception messages.
export function log(event, fields = {}, level = 'info') {
  if (process.env.NODE_ENV === 'test' && !file) return;
  const requestId = context.getStore();
  const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...(requestId ? { requestId } : {}), ...fields }) + '\n';
  if (process.env.NODE_ENV !== 'test') process.stdout.write(line);
  if (!file) return;
  try {
    if (bytes >= maxBytes) {
      renameSync(file, file + '.1');
      bytes = 0;
    }
    appendFileSync(file, line, { mode: 0o640 });
    bytes += Buffer.byteLength(line);
    fileErrorReported = false;
  } catch {
    if (!fileErrorReported) process.stderr.write('{"level":"error","event":"log_file_failed"}\n');
    fileErrorReported = true;
  }
}
