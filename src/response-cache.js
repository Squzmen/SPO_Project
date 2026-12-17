// Ready-made response bodies for values that come from a cache (a catalogue page, survey results). Such a value is
// the same object until the data changes, so its JSON/XML/CSV text and its ETag are built once and kept beside it.
// Bodies from COMPRESS_FROM bytes are also compressed on the libuv thread pool — never on the request path, where
// a synchronous brotli pass over a 1.4 MB export would stall every other request — and are served compressed
// once that is ready. The store is bounded by MAX_BYTES and MAX_ENTRIES; the least recently used entry goes first.
import { brotliCompress, gzip, constants } from 'node:zlib';

const MAX_BYTES = 32 * 1024 * 1024, MAX_ENTRIES = 300, COMPRESS_FROM = 8 * 1024;
const entries = new Map();
let bytes = 0;

function drop(key) {
  const memo = entries.get(key);
  if (memo) { bytes -= memo.bytes; memo.dead = true; entries.delete(key); }
}
function grow(memo, size) {
  memo.bytes += size; bytes += size;
  while (bytes > MAX_BYTES && entries.size > 1) drop(entries.keys().next().value);
}

// owner is the cached value itself, guard — the text of anything else the response contains (e.g. the survey row
// next to its cached results). Another owner or guard under the same key starts the entry over.
export function responseMemo(key, owner, guard = '') {
  let memo = entries.get(key);
  if (memo && (memo.owner !== owner || memo.guard !== guard)) { drop(key); memo = null; }
  if (memo) { entries.delete(key); entries.set(key, memo); return memo; }
  memo = { owner, guard, bytes: 0, etag: null, bodies: {}, dead: false };
  entries.set(key, memo);
  if (entries.size > MAX_ENTRIES) drop(entries.keys().next().value);
  return memo;
}

export function remember(memo, format, text) {
  const body = Buffer.from(text), item = { body, br: null, gzip: null };
  memo.bodies[format] = item; grow(memo, body.length);
  if (body.length >= COMPRESS_FROM) {
    const keep = name => (error, out) => { if (!error && !memo.dead) { item[name] = out; grow(memo, out.length); } };
    brotliCompress(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }, keep('br'));
    gzip(body, { level: 6 }, keep('gzip'));
  }
  return item;
}

// Brotli where the client takes it, else gzip; null while the compressed copy is not ready or not accepted.
export function encodingFor(item, acceptEncoding = '') {
  if (item.br && /\bbr\b/.test(acceptEncoding)) return 'br';
  if (item.gzip && /\bgzip\b/.test(acceptEncoding)) return 'gzip';
  return null;
}
