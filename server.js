import http from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import zlib, { gzipSync, brotliCompressSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { root, closeDatabase } from './src/store.js';
import { handleApi, PREFIX } from './src/api.js';
import { sendProblem } from './src/http.js';
import { log, withRequest } from './src/log.js';
export { validateSurvey, validateAnswers } from './src/surveys.js';
import { seedDevAccounts, devLoginEnabled } from './src/dev-accounts.js'; // DEV-LOGIN

const assets = {
  '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/components.js': ['components.js', 'text/javascript'],
  '/account.js': ['account.js', 'text/javascript'], '/admin.js': ['admin.js', 'text/javascript'], '/editor.js': ['editor.js', 'text/javascript'],
  '/analytics.js': ['analytics.js', 'text/javascript'], '/engagement.js': ['engagement.js', 'text/javascript'],
  '/respond.js': ['respond.js', 'text/javascript'], '/page-transition.js': ['page-transition.js', 'text/javascript'], '/page-transition.css': ['page-transition.css', 'text/css'],
  '/theme.js': ['theme.js', 'text/javascript'], '/error-page.js': ['error-page.js', 'text/javascript'], '/error-page.css': ['error-page.css', 'text/css'], '/theme-init.js': ['theme-init.js', 'text/javascript'], '/theme.css': ['theme.css', 'text/css'], '/theme-dark.css': ['theme-dark.css', 'text/css'], '/results-view.js': ['results-view.js', 'text/javascript'], '/docs.js': ['docs.js', 'text/javascript'], '/brand-animation.js': ['brand-animation.js', 'text/javascript'],
  '/styles.css': ['styles.css', 'text/css'], '/refinement.css': ['refinement.css', 'text/css'], '/catalog-theme.css': ['catalog-theme.css', 'text/css'],
  '/brand-animation.css': ['brand-animation.css', 'text/css'], '/pages.css': ['pages.css', 'text/css'], '/fonts/Tiny5-Regular.ttf': ['fonts/Tiny5-Regular.ttf', 'font/ttf'],
};
if (devLoginEnabled()) Object.assign(assets, { '/dev-login.js': ['dev-login.js', 'text/javascript'], '/dev-login.css': ['dev-login.css', 'text/css'] }); // DEV-LOGIN
const secure = process.env.COOKIE_SECURE === 'true';
// PUBLIC_DIR switches the served frontend directory (default: public).
const publicDir = resolve(root, process.env.PUBLIC_DIR || 'public');

export const server = http.createServer((req, res) => {
  const requestId = randomUUID();
  res.setHeader('X-Request-Id', requestId);
  withRequest(requestId, () => {
    handleRequest(req, res, requestId).catch(() => {
      log('request_failed', {}, 'error');
      if (!res.headersSent) sendProblem(req, res, 500, 'Внутренняя ошибка сервера.', requestId);
      else res.destroy();
    });
  });
});

async function handleRequest(req, res, requestId) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === PREFIX || url.pathname.startsWith(PREFIX + '/')) return handleApi(req, res, url, requestId);
  // The unversioned health path stays for external monitors configured for the first release.
  if (url.pathname === '/api/health') return handleApi(req, res, new URL(PREFIX + '/health' + url.search, url), requestId);
  if (url.pathname.startsWith('/api/')) {
    res.setHeader('Link', `<${PREFIX}/openapi.json>; rel="service-desc"`);
    log('api_error', { route: 'legacy_api', method: req.method, status: 410 }, 'warn');
    sendProblem(req, res, 410, `API первой версии отключено. Используйте ${PREFIX}, описание — ${PREFIX}/openapi.json.`, requestId);
    return;
  }
  const asset = assets[url.pathname];
  if (!asset || !['GET', 'HEAD'].includes(req.method)) {
    res.statusCode = asset ? 405 : 404; if (asset) res.setHeader('Allow', 'GET, HEAD');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.end(asset ? 'Метод не поддерживается.' : 'Страница не найдена.'); return;
  }
  let file;
  file = staticFile(asset[0]);
  // Brotli where the browser accepts it, else gzip; each encoding is a separate representation with its own ETag.
  const accepted = req.headers['accept-encoding'] || '', encoding = /\bbr\b/.test(accepted) ? 'br' : /\bgzip\b/.test(accepted) ? 'gzip' : null;
  const etag = `"${file.hash}${encoding ? '-' + encoding : ''}"`;
  res.setHeader('Content-Type', asset[1] + '; charset=utf-8');
  res.setHeader('Vary', 'Accept-Encoding'); res.setHeader('ETag', etag);
  // Every module and stylesheet is requested with ?v=N, bumped on each change, so such URLs never go stale.
  res.setHeader('Cache-Control', url.pathname === '/' ? 'no-cache' : url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
  if ((req.headers['if-none-match'] || '').split(',').map(s => s.trim()).includes(etag)) { res.statusCode = 304; res.end(); return; }
  const body = encoding ? file[encoding] : file.raw;
  if (encoding) res.setHeader('Content-Encoding', encoding);
  res.setHeader('Content-Length', body.length);
  res.end(req.method === 'HEAD' ? undefined : body);
}

// Static files are read and compressed once and kept in memory. Compression at the highest level is paid once per
// file version. In production the files never change while the server runs; in development a changed modification
// time (checked at most once a second — stat calls are slow on Windows) reloads the file, so edits need no restart.
const staticCache = new Map(), watchFiles = process.env.NODE_ENV !== 'production';
function staticFile(name) {
  const cached = staticCache.get(name), now = Date.now();
  if (cached && (!watchFiles || now - cached.checked < 1000)) return cached;
  const path = join(publicDir, name), mtime = statSync(path).mtimeMs;
  if (cached?.mtime === mtime) { cached.checked = now; return cached; }
  let raw = readFileSync(path);
  if (name === 'index.html' && devLoginEnabled()) {
    raw = Buffer.from(raw.toString('utf8').replace('</head>', '<meta name="dev-login" content="on"></head>'));
  }
  const file = { mtime, checked: now, raw, hash: createHash('sha1').update(raw).digest('base64url').slice(0, 16), gzip: gzipSync(raw, { level: 9 }),
    br: brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }) };
  staticCache.set(name, file);
  return file;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await seedDevAccounts(); // DEV-LOGIN
  // Compress every file before accepting connections, so the first visitors do not wait for brotli level 11.
  for (const [name] of Object.values(assets)) { try { staticFile(name); } catch { log('asset_load_failed', { asset: name }, 'error'); } }
  const port = Number(process.env.PORT || 3000);
  server.listen(port, process.env.HOST || '127.0.0.1', () => log('app_started', { port: server.address().port }));
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    log('app_stopping', { signal });
    server.close(async () => {
      try { await closeDatabase(); log('app_stopped'); process.exitCode = 0; }
      catch { log('database_close_failed', {}, 'error'); process.exitCode = 1; }
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
