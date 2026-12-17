// Identity, credentials and abuse protection.
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { query, one, run } from './store.js';
import { fail } from './http.js';
import { log } from './log.js';

const scryptAsync = promisify(scrypt);
export const SCOPES = ['surveys:read', 'surveys:write', 'results:read'];
export const SESSION_DAYS = 7;
export const hashToken = t => createHash('sha256').update(t).digest('hex');

// scrypt runs on the libuv pool so a burst of logins does not block other requests.
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await scryptAsync(password, salt, 64)).toString('hex');
}
export async function verifyPassword(password, stored) {
  const [salt, hash] = (stored || 'missing:' + '0'.repeat(128)).split(':');
  return timingSafeEqual(await scryptAsync(password, salt, 64), Buffer.from(hash, 'hex')) && !!stored;
}

const COMMON = new Set(['password', 'password1', '12345678', '123456789', '1234567890', 'qwerty123', 'qwertyuiop', '11111111', '00000000', 'iloveyou', 'admin123', 'abc12345', 'йцукенгш', 'пароль123', 'password123', 'qwerty12345']);
export function checkPassword(password, email = '') {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) fail('Пароль должен содержать от 8 до 128 символов.');
  const lower = password.toLocaleLowerCase('ru');
  if (COMMON.has(lower) || new Set(lower).size < 4) fail('Пароль слишком простой. Используйте фразу или более разнообразные символы.');
  if (email && lower.includes(email.split('@')[0]) && email.split('@')[0].length >= 4) fail('Пароль не должен содержать имя из email.');
  return password;
}

// Behind a reverse proxy the socket address is the proxy itself. TRUST_PROXY=true (or a comma-separated
// list of proxy addresses) takes the client from the last X-Forwarded-For entry, the one the proxy appended.
// Never enable it when the app port is reachable directly: clients could then forge their address.
export function clientIp(req) {
  const peer = req.socket.remoteAddress, setting = process.env.TRUST_PROXY || '';
  const trusted = setting === 'true' || setting.split(',').map(s => s.trim()).filter(Boolean).includes(peer);
  if (!trusted || setting === 'false') return peer;
  return (req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean).at(-1) || peer;
}

export function audit(userId, event, detail = null) {
  run('INSERT INTO audit_log(user_id,event,detail) VALUES(?,?,?)', userId, event, detail);
  log('security', { action: event });
}

export function createSession(userId) {
  const token = randomBytes(32).toString('hex');
  run('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)', hashToken(token), userId, Date.now() + SESSION_DAYS * 86_400_000);
  return token;
}
export const sessionCookie = (token, age) => `session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${process.env.COOKIE_SECURE === 'true' ? '; Secure' : ''}`;
export const sessionToken = req => (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('session='))?.slice(8) || null;

// Bearer tokens (opr_…) carry explicit scopes; cookie sessions act with every scope of their owner.
const LAST_USED_STEP_MS = 60_000;
export function identify(req, { allowCookie }) {
  const header = req.headers.authorization || '';
  if (/^bearer\s/i.test(header)) {
    const raw = header.slice(7).trim();
    const token = one('SELECT t.id,t.user_id,t.expires,t.last_used FROM api_tokens t WHERE t.token_hash=?', hashToken(raw)), now = Date.now();
    if (!token || token.expires < now) fail('Токен API недействителен или истёк.', 401, { code: 'invalid_token' });
    // "Last used" is shown to the minute; writing it on every request turned each read into a database write.
    if (!token.last_used || now - token.last_used >= LAST_USED_STEP_MS) run('UPDATE api_tokens SET last_used=? WHERE id=?', now, token.id);
    const user = one('SELECT * FROM users WHERE id=?', token.user_id);
    if (user.blocked) fail('Аккаунт заблокирован администратором.', 403, { code: 'account_blocked' });
    return { user, via: 'token', tokenId: token.id, scopes: query('SELECT scope FROM api_token_scopes WHERE token_id=?', token.id).map(s => s.scope) };
  }
  const session = allowCookie ? sessionToken(req) : null;
  // Blocking deletes sessions; the blocked=0 condition also covers a session created in a race with it.
  const user = session ? one('SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=? AND s.expires>? AND u.blocked=0', hashToken(session), Date.now()) : null;
  return user ? { user, via: 'session', session, scopes: SCOPES } : { user: null, via: null, scopes: [] };
}

export function createApiToken(userId, { name, scopes, days }) {
  if (one('SELECT COUNT(*) AS n FROM api_tokens WHERE user_id=?', userId).n >= 20) fail('Можно создать не больше 20 токенов. Удалите неиспользуемые.', 409);
  const raw = 'opr_' + randomBytes(32).toString('base64url'), now = Date.now();
  const id = Number(run('INSERT INTO api_tokens(user_id,name,token_hash,prefix,created,expires) VALUES(?,?,?,?,?,?)', userId, name, hashToken(raw), raw.slice(0, 12), now, now + days * 86_400_000).lastInsertRowid);
  for (const scope of scopes) run('INSERT INTO api_token_scopes(token_id,scope) VALUES(?,?)', id, scope);
  return { token: raw, ...listApiTokens(userId).find(t => t.id === id) };
}
export function listApiTokens(userId) {
  const scopes = query('SELECT s.token_id,s.scope FROM api_token_scopes s JOIN api_tokens t ON t.id=s.token_id WHERE t.user_id=?', userId);
  const iso = ms => ms == null ? null : new Date(ms).toISOString();
  return query('SELECT id,name,prefix,created,expires,last_used FROM api_tokens WHERE user_id=? ORDER BY id DESC', userId).map(t => ({
    id: t.id, name: t.name, prefix: t.prefix, scopes: SCOPES.filter(s => scopes.some(x => x.token_id === t.id && x.scope === s)),
    created: iso(t.created), expires: iso(t.expires), lastUsed: iso(t.last_used), expired: t.expires < Date.now() }));
}

// Five wrong passwords in a row lock the account for 15 minutes; a correct login resets the counter.
// Unknown emails get the same in-memory treatment so the lock message does not reveal which accounts exist.
export const LOCK_AFTER = 5, LOCK_MS = 15 * 60_000;
const ghosts = new Map();
export const lockedUntil = (user, email) => (user ? user.locked_until : ghosts.get(email)?.until) ?? 0;
export function loginFailed(user, email) {
  if (!user) {
    const item = ghosts.get(email) ?? { failures: 0, until: 0 };
    if (++item.failures >= LOCK_AFTER) Object.assign(item, { failures: 0, until: Date.now() + LOCK_MS });
    if (ghosts.size > 10_000) ghosts.clear();
    ghosts.set(email, item); return;
  }
  const failures = user.failed_logins + 1;
  run('UPDATE users SET failed_logins=?,locked_until=? WHERE id=?', failures >= LOCK_AFTER ? 0 : failures, failures >= LOCK_AFTER ? Date.now() + LOCK_MS : null, user.id);
  audit(user.id, failures >= LOCK_AFTER ? 'account_locked' : 'login_failed');
}

const buckets = new Map();
// Fixed one-minute windows per client and action. Headers follow the IETF RateLimit draft.
export function rateLimit(res, key, limit) {
  const now = Date.now();
  let item = buckets.get(key);
  if (!item || item.until < now) buckets.set(key, item = { count: 0, until: now + 60_000 });
  item.count++;
  const reset = Math.ceil((item.until - now) / 1000);
  res.setHeader('RateLimit-Limit', limit); res.setHeader('RateLimit-Remaining', Math.max(0, limit - item.count)); res.setHeader('RateLimit-Reset', reset);
  if (item.count > limit) { res.setHeader('Retry-After', reset); fail('Слишком много запросов. Попробуйте через минуту.', 429); }
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of buckets) if (v.until < now) buckets.delete(k);
  run('DELETE FROM sessions WHERE expires<?', now);
  run("DELETE FROM audit_log WHERE created<datetime('now','-90 days')");
}, 60_000).unref();
