// REST API v1: route table, authentication, content negotiation and handlers.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, one, run, query } from './store.js';
import { SCHEMA_VERSION } from './db.js';
import { fail, readBody, negotiate, toXml, toCsv, sendProblem, int, bool, mediaType, FORMATS } from './http.js';
import * as surveys from './surveys.js';
import * as security from './security.js';
import { observe, metrics, uptime } from './metrics.js';
import { openapi } from './openapi.js';
import { responseMemo, remember, encodingFor } from './response-cache.js';
import { log } from './log.js';
import { analyticsEnabled, activityReport, createFeedback, listFeedback, recordActivity } from './engagement.js';

export const VERSION = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
export const PREFIX = '/api/v1';
const publicUser = u => ({ id: u.id, name: u.name, email: u.email, role: u.role });
const etagOf = data => '"' + createHash('sha1').update(JSON.stringify(data)).digest('base64url') + '"';
// Requests per minute per IP (auth, responses) or per user (create); tunable for tests and proxies.
const LIMITS = { auth: Number(process.env.RATE_LIMIT_AUTH || 15), create: Number(process.env.RATE_LIMIT_CREATE || 30), responses: Number(process.env.RATE_LIMIT_RESPONSES || 30) };
// Docker secrets arrive as files; an empty or missing file means "localhost only".
let metricsFileToken;
const metricsTokenFile = () => {
  if (metricsFileToken === undefined) { try { metricsFileToken = process.env.METRICS_TOKEN_FILE ? readFileSync(process.env.METRICS_TOKEN_FILE, 'utf8').trim() : ''; } catch { metricsFileToken = ''; } }
  return metricsFileToken;
};
const corsOrigins = () => (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const page = (url, max, fallback) => ({
  page: Math.max(1, int(url.searchParams.get('page') || '1') || 1),
  limit: Math.min(max, Math.max(1, int(url.searchParams.get('limit') || String(fallback)) || fallback)),
});

// Pagination metadata is repeated in headers so CSV and XML clients can page too.
function paginate(ctx, result) {
  const { url, res } = ctx, link = p => { const u = new URL(url); u.searchParams.set('page', p); return `<${u.pathname}${u.search}>`; };
  res.setHeader('X-Total-Count', result.total);
  const links = [`${link(1)}; rel="first"`];
  if (result.page > 1) links.push(`${link(result.page - 1)}; rel="prev"`);
  if (result.page < result.pages) links.push(`${link(result.page + 1)}; rel="next"`);
  if (result.pages) links.push(`${link(result.pages)}; rel="last"`);
  res.setHeader('Link', links.join(', '));
}

const isAdmin = ctx => ctx.auth.via === 'session' && ctx.auth.user?.role === 'admin';
// Loads a survey and applies visibility: drafts exist only for their author; surveys hidden by a moderator
// or belonging to a blocked author exist only for the author and administrators.
function loadSurvey(ctx, { owner = false, scope, admin = false } = {}) {
  const survey = surveys.detail(Number(ctx.params.id));
  const isOwner = ctx.auth.user?.id === survey.owner_id && ctx.auth.scopes.includes('surveys:read');
  if (!isOwner && survey.status === 'draft') fail('Опрос не найден.', 404);
  if (!isOwner && !isAdmin(ctx) && (survey.hiddenReason || survey.ownerBlocked)) fail('Опрос не найден.', 404);
  if (owner) {
    ctx.require(scope);
    if (ctx.auth.user.id !== survey.owner_id && !(admin && isAdmin(ctx))) fail('Доступ разрешён только автору.', 403);
  }
  return survey;
}

// Repeat protection: a claim is a hash of survey + account or survey + random browser cookie.
const respondentCookie = req => (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('respondent='))?.slice(11) || null;
function viewer(ctx, survey) {
  if (survey.responseMode === 'account') return ctx.auth.user
    ? { answered: surveys.hasAnswered(survey.id, surveys.respondentKey(survey.id, 'u', ctx.auth.user.id)), needsLogin: false }
    : { answered: false, needsLogin: true };
  const cookie = survey.responseMode === 'browser' ? respondentCookie(ctx.req) : null;
  return { answered: !!cookie && surveys.hasAnswered(survey.id, surveys.respondentKey(survey.id, 'b', cookie)), needsLogin: false };
}
// GET adds the viewer block to the representation, so both forms of the ETag are accepted.
function checkIfMatch(ctx, survey) {
  const header = ctx.req.headers['if-match'];
  const current = [etagOf(survey), etagOf({ ...survey, viewer: viewer(ctx, survey) })];
  if (header && header.trim() !== '*' && !header.split(',').map(s => s.trim()).some(t => current.includes(t))) fail('Опрос изменён другим запросом. Загрузите актуальную версию и повторите.', 412);
}
const NOT_ACCEPTING = { draft: 'Опрос ещё не опубликован.', closed: 'Опрос закрыт автором и больше не принимает ответы.', deadline: 'Срок приёма ответов истёк.', limit: 'Лимит ответов исчерпан.', hidden: 'Опрос скрыт модератором.' };

const handlers = {
  index: ctx => ctx.send({ name: 'Опросник API', version: '1', documentation: { openapi: `${PREFIX}/openapi.json`, html: '/#/api' },
    links: Object.fromEntries(['categories', 'surveys', 'session', 'users', 'health'].map(k => [k, `${PREFIX}/${k}`])) }, { root: 'api' }),
  health: ctx => {
    try { one('SELECT 1'); } catch { fail('База данных недоступна.', 503); }
    ctx.send({ status: 'ok', version: VERSION, schemaVersion: SCHEMA_VERSION, uptime: uptime(), checks: { database: 'ok' } }, { root: 'health' });
  },
  openapi: ctx => { ctx.res.setHeader('Cache-Control', 'public, max-age=300'); ctx.send(openapi(routes), { root: 'openapi' }); },
  metrics: ctx => {
    const expected = process.env.METRICS_TOKEN || metricsTokenFile(), given =(ctx.req.headers.authorization || '').replace(/^bearer\s+/i, '');
    if (expected ? !(given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected)))
      : !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ctx.req.socket.remoteAddress)) fail('Метрики доступны только системе мониторинга.', 403);
    ctx.res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8'); ctx.res.end(metrics());
  },
  categories: ctx => {
    ctx.res.setHeader('Cache-Control', 'public, max-age=3600');
    const items = surveys.categories().map(({ id, slug, name }) => ({ id, slug, name }));
    ctx.send({ items, total: items.length }, { root: 'categories', csv: d => [['id', 'slug', 'name'], ...d.items.map(c => [c.id, c.slug, c.name])] });
  },
  analyticsConfig: ctx => ctx.send({ enabled: analyticsEnabled() }),
  async recordAnalytics(ctx) {
    if (!analyticsEnabled()) fail('Сбор аналитики отключён.', 404);
    if (ctx.crossOrigin) fail('Недопустимый источник запроса.', 403);
    if (mediaType(ctx.req) !== 'application/json') fail('Поддерживается только JSON.', 415);
    security.rateLimit(ctx.res, `analytics:${ctx.ip}`, 180);
    recordActivity(await ctx.body());
    ctx.send(null, { status: 204 });
  },
  async sendFeedback(ctx) {
    if (ctx.crossOrigin) fail('Недопустимый источник запроса.', 403);
    if (mediaType(ctx.req) !== 'application/json') fail('Поддерживается только JSON.', 415);
    security.rateLimit(ctx.res, `feedback:${ctx.ip}`, 5);
    ctx.send(createFeedback(await ctx.body()), { status: 201, root: 'feedback' });
  },
  adminFeedback: ctx => {
    const { page: number, limit } = page(ctx.url, 100, 20);
    const result = listFeedback(ctx.url.searchParams.get('type'), number, limit);
    paginate(ctx, result);
    ctx.send(result, { root: 'feedback' });
  },
  adminAnalytics: ctx => {
    const raw = ctx.url.searchParams.get('days');
    const days = raw === null ? 7 : int(raw);
    if (!Number.isInteger(days) || days < 1 || days > 30) fail('Выберите период от 1 до 30 дней.');
    ctx.send(activityReport(days), { root: 'analytics' });
  },

  getSession: ctx => ctx.send({ user: ctx.auth.user ? publicUser(ctx.auth.user) : null, via: ctx.auth.via }, { root: 'session' }),
  async login(ctx) {
    security.rateLimit(ctx.res, `auth:${ctx.ip}`, LIMITS.auth);
    const b = await ctx.body(), email = surveys.clean(b.email, 254, 'Email').toLowerCase();
    if (typeof b.password !== 'string' || !b.password) fail('Введите пароль.');
    const account = one('SELECT * FROM users WHERE email=?', email);
    const until = security.lockedUntil(account, email);
    if (until > Date.now()) { ctx.res.setHeader('Retry-After', Math.ceil((until - Date.now()) / 1000)); fail(`Слишком много неудачных попыток. Повторите вход через ${Math.ceil((until - Date.now()) / 60000)} мин.`, 429); }
    if (!(await security.verifyPassword(b.password.slice(0, 128), account?.password))) { security.loginFailed(account, email); fail('Неверный email или пароль.', 401); }
    if (account.blocked) fail('Аккаунт заблокирован администратором.', 403, { code: 'account_blocked' });
    run('UPDATE users SET failed_logins=0,locked_until=NULL WHERE id=?', account.id);
    security.audit(account.id, 'login');
    ctx.res.setHeader('Set-Cookie', security.sessionCookie(security.createSession(account.id), security.SESSION_DAYS * 86400));
    ctx.send({ user: publicUser(account), via: 'session' }, { status: 201, root: 'session' });
  },
  logout: ctx => {
    if (ctx.auth.session) run('DELETE FROM sessions WHERE token=?', security.hashToken(ctx.auth.session));
    if (ctx.auth.via === 'session') security.audit(ctx.auth.user.id, 'logout');
    ctx.res.setHeader('Set-Cookie', security.sessionCookie('', 0)); ctx.send(null, { status: 204 });
  },

  async register(ctx) {
    security.rateLimit(ctx.res, `auth:${ctx.ip}`, LIMITS.auth);
    const b = await ctx.body(), email = surveys.clean(b.email, 254, 'Email').toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Введите корректный email.');
    const name = surveys.clean(b.name, 80, 'Имя'); security.checkPassword(b.password, email);
    if (one('SELECT id FROM users WHERE email=?', email)) fail('Этот email уже зарегистрирован.', 409);
    const id = Number(run("INSERT INTO users(name,email,password,created) VALUES(?,?,?,datetime('now'))", name, email, await security.hashPassword(b.password)).lastInsertRowid);
    security.audit(id, 'register');
    ctx.res.setHeader('Set-Cookie', security.sessionCookie(security.createSession(id), security.SESSION_DAYS * 86400));
    ctx.res.setHeader('Location', `${PREFIX}/users/me`);
    ctx.send({ user: { id, name, email, role: 'user' }, via: 'session' }, { status: 201, root: 'session' });
  },
  // Educational imitation of password recovery: the email is trusted without a confirmation letter.
  // A real deployment would mail a one-time link instead; SIMULATED_RESET=off disables this endpoint.
  async resetPassword(ctx) {
    if (process.env.SIMULATED_RESET === 'off') fail('Восстановление пароля отключено.', 404);
    security.rateLimit(ctx.res, `auth:${ctx.ip}`, LIMITS.auth);
    const b = await ctx.body(), email = surveys.clean(b.email, 254, 'Email').toLowerCase();
    if (typeof b.newPassword !== 'string' || b.newPassword !== b.repeatPassword) fail('Пароли не совпадают.');
    const account = one('SELECT * FROM users WHERE email=?', email);
    if (!account) fail('Аккаунт с таким email не найден.', 404);
    if (account.blocked) fail('Аккаунт заблокирован администратором.', 403, { code: 'account_blocked' });
    security.checkPassword(b.newPassword, email);
    run('UPDATE users SET password=?,failed_logins=0,locked_until=NULL WHERE id=?', await security.hashPassword(b.newPassword), account.id);
    run('DELETE FROM sessions WHERE user_id=?', account.id);
    security.audit(account.id, 'password_reset', 'имитация восстановления');
    ctx.send(null, { status: 204 });
  },
  me: ctx => {
    const stats = one('SELECT COUNT(*) AS surveys,COALESCE(SUM(response_count),0) AS responses FROM surveys WHERE owner_id=?', ctx.auth.user.id);
    ctx.send({ ...publicUser(ctx.auth.user), stats }, { root: 'user' });
  },
  async updateMe(ctx) {
    const name = surveys.clean((await ctx.body()).name, 80, 'Имя');
    run('UPDATE users SET name=? WHERE id=?', name, ctx.auth.user.id); security.audit(ctx.auth.user.id, 'profile_updated');
    ctx.send({ ...publicUser(ctx.auth.user), name }, { root: 'user' });
  },
  async changePassword(ctx) {
    security.rateLimit(ctx.res, `auth:${ctx.ip}`, LIMITS.auth);
    const b = await ctx.body(), user = ctx.auth.user;
    if (typeof b.currentPassword !== 'string' || !(await security.verifyPassword(b.currentPassword.slice(0, 128), user.password))) fail('Текущий пароль указан неверно.', 403);
    security.checkPassword(b.newPassword, user.email);
    run('UPDATE users SET password=? WHERE id=?', await security.hashPassword(b.newPassword), user.id);
    // Other devices are signed out; the current session stays valid.
    run('DELETE FROM sessions WHERE user_id=? AND token<>?', user.id, security.hashToken(ctx.auth.session));
    security.audit(user.id, 'password_changed'); ctx.send(null, { status: 204 });
  },
  async deleteMe(ctx) {
    security.rateLimit(ctx.res, `auth:${ctx.ip}`, LIMITS.auth);
    const b = await ctx.body();
    if (typeof b.password !== 'string' || !(await security.verifyPassword(b.password.slice(0, 128), ctx.auth.user.password))) fail('Пароль указан неверно.', 403);
    run('DELETE FROM users WHERE id=?', ctx.auth.user.id);
    ctx.res.setHeader('Set-Cookie', security.sessionCookie('', 0)); ctx.send(null, { status: 204 });
  },
  tokens: ctx => { const items = security.listApiTokens(ctx.auth.user.id); ctx.send({ items, total: items.length }, { root: 'tokens' }); },
  async createToken(ctx) {
    const b = await ctx.body(), name = surveys.clean(b.name, 80, 'Название токена');
    const scopes = [...new Set(Array.isArray(b.scopes) ? b.scopes : [b.scopes].filter(Boolean))];
    if (!scopes.length || scopes.some(s => !security.SCOPES.includes(s))) fail(`Выберите права токена: ${security.SCOPES.join(', ')}.`);
    const days = b.days === undefined ? 90 : int(b.days);
    if (!Number.isInteger(days) || days < 1 || days > 365) fail('Срок действия токена — от 1 до 365 дней.');
    const token = security.createApiToken(ctx.auth.user.id, { name, scopes, days });
    security.audit(ctx.auth.user.id, 'token_created', name);
    ctx.res.setHeader('Location', `${PREFIX}/users/me/tokens/${token.id}`); ctx.send(token, { status: 201, root: 'token' });
  },
  deleteToken: ctx => {
    const token = one('SELECT name FROM api_tokens WHERE id=? AND user_id=?', Number(ctx.params.tokenId), ctx.auth.user.id);
    if (!token) fail('Токен не найден.', 404);
    run('DELETE FROM api_tokens WHERE id=?', Number(ctx.params.tokenId)); security.audit(ctx.auth.user.id, 'token_revoked', token.name);
    ctx.send(null, { status: 204 });
  },
  events: ctx => {
    const items = query('SELECT id,event,detail,created FROM audit_log WHERE user_id=? ORDER BY id DESC LIMIT 50', ctx.auth.user.id);
    ctx.send({ items, total: items.length }, { root: 'events', csv: d => [['id', 'event', 'detail', 'created'], ...d.items.map(e => [e.id, e.event, e.detail, e.created])] });
  },

  listSurveys: ctx => {
    const p = ctx.url.searchParams, mine = p.get('owner') === 'me';
    if (mine) ctx.require('surveys:read');
    const sort = ['popular', 'oldest'].includes(p.get('sort')) ? p.get('sort') : 'newest';
    const result = surveys.listSurveys({ ownerId: mine ? ctx.auth.user.id : null, q: p.get('q') || '', category: p.get('category') || '', status: p.get('status') || '', sort, ...page(ctx.url, 100, 12) });
    paginate(ctx, result);
    // A public catalogue page is the same cached object for everyone until the data changes.
    ctx.send(result, { root: 'surveys', memo: mine ? undefined : responseMemo('catalogue:' + ctx.url.search, result), csv: d => [['id', 'title', 'category', 'status', 'author', 'questionCount', 'responseCount', 'created', 'updated'],
      ...d.items.map(s => [s.id, s.title, s.category, s.status, s.author, s.questionCount, s.responseCount, s.created, s.updated])] });
  },
  async createSurvey(ctx) {
    security.rateLimit(ctx.res, `create:${ctx.auth.user.id}`, LIMITS.create);
    const input = surveys.validateSurvey(await ctx.body()); surveys.checkDeadline(input);
    const id = surveys.createSurvey(ctx.auth.user.id, input);
    ctx.res.setHeader('Location', `${PREFIX}/surveys/${id}`); ctx.send(surveys.detail(id), { status: 201, root: 'survey' });
  },
  getSurvey: ctx => { const survey = loadSurvey(ctx); ctx.send({ ...survey, viewer: viewer(ctx, survey) }, { root: 'survey' }); },
  async replaceSurvey(ctx) {
    const survey = loadSurvey(ctx, { owner: true, scope: 'surveys:write' }); checkIfMatch(ctx, survey);
    if (survey.responseCount) fail('После получения ответов менять вопросы нельзя. Создайте копию опроса.', 409);
    const input = surveys.validateSurvey(await ctx.body()); surveys.checkDeadline(input, survey.closesAt);
    surveys.replaceSurvey(survey.id, input);
    ctx.send(surveys.detail(survey.id), { root: 'survey' });
  },
  async patchSurvey(ctx) {
    const survey = loadSurvey(ctx, { owner: true, scope: 'surveys:write' }); checkIfMatch(ctx, survey);
    const b = await ctx.body(), changes = surveys.validateMeta(b, true); surveys.checkDeadline(changes, survey.closesAt);
    if (b.status !== undefined) { if (!surveys.STATUSES.includes(b.status)) fail('Некорректный статус.'); changes.status = b.status; }
    surveys.patchSurvey(survey.id, changes); ctx.send(surveys.detail(survey.id), { root: 'survey' });
  },
  deleteSurvey: ctx => {
    const survey = loadSurvey(ctx, { owner: true, scope: 'surveys:write', admin: true }); checkIfMatch(ctx, survey);
    surveys.deleteSurvey(survey.id); security.audit(ctx.auth.user.id, 'survey_deleted', survey.title);
    if (ctx.auth.user.id !== survey.owner_id) security.audit(survey.owner_id, 'survey_deleted_by_admin', survey.title);
    ctx.send(null, { status: 204 });
  },
  questions: ctx => { const items = loadSurvey(ctx).questions; ctx.send({ items, total: items.length }, { root: 'questions' }); },
  copySurvey: ctx => {
    ctx.require('surveys:write'); security.rateLimit(ctx.res, `create:${ctx.auth.user.id}`, LIMITS.create);
    const id = surveys.copySurvey(loadSurvey(ctx), ctx.auth.user.id);
    ctx.res.setHeader('Location', `${PREFIX}/surveys/${id}`); ctx.send(surveys.detail(id), { status: 201, root: 'survey' });
  },
  listResponses: ctx => {
    const survey = loadSurvey(ctx, { owner: true, scope: 'results:read' });
    const paging = ctx.format === 'csv' && !ctx.url.searchParams.has('limit') ? { page: 1, limit: 10_000 } : page(ctx.url, 100, 20);
    const result = surveys.listResponses(survey, paging); paginate(ctx, result);
    ctx.send(result, { root: 'responses', csv: d => surveys.responsesCsv(survey, d.items), filename: `opros-${survey.id}-responses.csv` });
  },
  async submitResponse(ctx) {
    const survey = loadSurvey(ctx);
    if (!survey.acceptingResponses) fail(NOT_ACCEPTING[survey.closedReason], 409, { code: 'not_accepting' });
    security.rateLimit(ctx.res, `responses:${ctx.ip}`, LIMITS.responses);
    let claim = null;
    if (survey.responseMode === 'account') {
      if (!ctx.auth.user) { ctx.res.setHeader('WWW-Authenticate', 'Bearer realm="opros"'); fail('Автор разрешил отвечать только вошедшим пользователям, по одному разу. Войдите в аккаунт.', 401); }
      claim = surveys.respondentKey(survey.id, 'u', ctx.auth.user.id);
    } else if (survey.responseMode === 'browser') {
      let cookie = respondentCookie(ctx.req);
      if (!/^[a-f0-9]{32}$/.test(cookie || '')) {
        cookie = randomBytes(16).toString('hex');
        ctx.res.setHeader('Set-Cookie', `respondent=${cookie}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${process.env.COOKIE_SECURE === 'true' ? '; Secure' : ''}`);
      }
      claim = surveys.respondentKey(survey.id, 'b', cookie);
    }
    const id = surveys.saveResponse(survey, surveys.validateAnswers(survey, (await ctx.body()).answers), claim);
    ctx.res.setHeader('Location', `${PREFIX}/surveys/${survey.id}/responses/${id}`);
    ctx.send({ id, surveyId: survey.id }, { status: 201, root: 'response' });
  },
  getResponse: ctx => ctx.send(surveys.getResponse(loadSurvey(ctx, { owner: true, scope: 'results:read' }), Number(ctx.params.responseId)), { root: 'response' }),
  deleteResponse: ctx => { surveys.deleteResponse(loadSurvey(ctx, { owner: true, scope: 'surveys:write' }), Number(ctx.params.responseId)); ctx.send(null, { status: 204 }); },
  // Aggregates without free-text answers, for anyone when the author opted in (publicResults), else the author only.
  summary: ctx => {
    const survey = loadSurvey(ctx);
    if (!(survey.publicResults && survey.status !== 'draft') && ctx.auth.user?.id !== survey.owner_id) fail('Автор не открыл результаты этого опроса для участников.', 403);
    ctx.send(surveys.publicSummary(survey), { root: 'summary' });
  },
  results: ctx => {
    const survey = loadSurvey(ctx, { owner: true, scope: 'results:read' }), items = surveys.results(survey);
    // items are cached per version of the answers; the survey row beside them is small and guards the stored body.
    ctx.send({ survey, results: items }, { root: 'results', memo: responseMemo('results:' + survey.id, items, JSON.stringify(survey)),
      csv: () => surveys.resultsCsv(survey, items), filename: `opros-${survey.id}-results.csv` });
  },

  // Administration: browser session of a user with role=admin only. Drafts stay private even for admins.
  adminStats: ctx => ctx.send(one(`SELECT (SELECT COUNT(*) FROM users) AS users,(SELECT COUNT(*) FROM users WHERE role='admin') AS admins,(SELECT COUNT(*) FROM users WHERE blocked=1) AS blocked,
    (SELECT COUNT(*) FROM surveys WHERE status<>'draft') AS surveys,(SELECT COUNT(*) FROM surveys WHERE hidden_reason IS NOT NULL) AS hidden,(SELECT COUNT(*) FROM responses) AS responses`), { root: 'stats' }),
  adminUsers: ctx => {
    const q = (ctx.url.searchParams.get('q') || '').trim().toLocaleLowerCase('ru'), { page: p, limit } = page(ctx.url, 100, 20);
    const where = q ? "WHERE instr(ru_lower(u.name),?)>0 OR instr(u.email,?)>0" : '', args = q ? [q, q] : [];
    const total = one(`SELECT COUNT(*) AS n FROM users u ${where}`, ...args).n;
    const items = query(`SELECT u.id,u.name,u.email,u.role,u.blocked,u.created,(SELECT COUNT(*) FROM surveys s WHERE s.owner_id=u.id) AS surveys FROM users u ${where} ORDER BY u.id DESC LIMIT ? OFFSET ?`, ...args, limit, (p - 1) * limit)
      .map(u => ({ ...u, blocked: !!u.blocked }));
    const result = { items, total, page: p, pages: Math.ceil(total / limit) }; paginate(ctx, result);
    ctx.send(result, { root: 'users', csv: d => [['id', 'name', 'email', 'role', 'blocked', 'created', 'surveys'], ...d.items.map(u => [u.id, u.name, u.email, u.role, u.blocked, u.created, u.surveys])] });
  },
  async adminUpdateUser(ctx) {
    const target = one('SELECT * FROM users WHERE id=?', Number(ctx.params.userId));
    if (!target) fail('Пользователь не найден.', 404);
    if (target.id === ctx.auth.user.id) fail('Свою роль и блокировку менять нельзя: так можно потерять доступ к администрированию.', 409);
    const b = await ctx.body(), role = b.role ?? target.role, blocked = b.blocked === undefined ? !!target.blocked : bool(b.blocked);
    if (!['user', 'admin'].includes(role)) fail('Роль — user или admin.');
    if (blocked && role === 'admin') fail('Администратора нельзя заблокировать. Сначала снимите роль.', 409);
    run('UPDATE users SET role=?,blocked=? WHERE id=?', role, Number(blocked), target.id);
    if (blocked) { run('DELETE FROM sessions WHERE user_id=?', target.id); }
    if (blocked !== !!target.blocked) security.audit(target.id, blocked ? 'account_blocked' : 'account_unblocked');
    if (role !== target.role) security.audit(target.id, 'role_changed', role);
    security.audit(ctx.auth.user.id, 'admin_action', `${target.email}: роль ${role}${blocked ? ', заблокирован' : ''}`);
    ctx.send({ ...publicUser({ ...target, role }), blocked, created: target.created }, { root: 'user' });
  },
  adminSurveys: ctx => {
    const p = ctx.url.searchParams, q = (p.get('q') || '').trim().toLocaleLowerCase('ru'), { page: pg, limit } = page(ctx.url, 100, 20);
    const where = ["s.status<>'draft'"], args = [];
    if (p.get('filter') === 'hidden') where.push('s.hidden_reason IS NOT NULL');
    if (q) { where.push('instr(s.search_title,?)>0'); args.push(q); }
    const from = `FROM surveys s JOIN users u ON u.id=s.owner_id WHERE ${where.join(' AND ')}`;
    const total = one(`SELECT COUNT(*) AS n ${from}`, ...args).n;
    const items = query(`SELECT s.id,s.title,s.status,s.response_count AS responseCount,s.hidden_reason AS hiddenReason,s.created,u.id AS ownerId,u.name AS author,u.email AS authorEmail,u.blocked AS authorBlocked ${from} ORDER BY s.id DESC LIMIT ? OFFSET ?`, ...args, limit, (pg - 1) * limit)
      .map(s => ({ ...s, authorBlocked: !!s.authorBlocked }));
    const result = { items, total, page: pg, pages: Math.ceil(total / limit) }; paginate(ctx, result);
    ctx.send(result, { root: 'surveys' });
  },
  async adminUpdateSurvey(ctx) {
    const survey = surveys.detail(Number(ctx.params.id));
    if (survey.status === 'draft') fail('Опрос не найден.', 404);
    const b = await ctx.body(), reason = b.hiddenReason == null || b.hiddenReason === '' ? null : surveys.clean(b.hiddenReason, 300, 'Причина скрытия');
    surveys.patchSurvey(survey.id, { hiddenReason: reason });
    security.audit(survey.owner_id, reason ? 'survey_hidden' : 'survey_unhidden', reason ? `${survey.title}: ${reason}` : survey.title);
    security.audit(ctx.auth.user.id, 'admin_action', `${reason ? 'скрыт' : 'возвращён'} опрос №${survey.id}`);
    ctx.send(surveys.detail(survey.id), { root: 'survey' });
  },
};

// auth: undefined — public; 'user' — any signed-in client; 'session' — browser session only
// (account and token management cannot be done with a token); otherwise the required token scope.
const J = ['json', 'xml'], C = ['json', 'xml', 'csv'];
export const routes = [
  ['GET', '/', 'index', { tag: 'Служебные', summary: 'Точка входа API со ссылками на ресурсы' }],
  ['GET', '/health', 'health', { tag: 'Служебные', summary: 'Проверка работоспособности приложения и БД' }],
  ['GET', '/openapi.json', 'openapi', { tag: 'Служебные', summary: 'Спецификация OpenAPI 3.1', formats: ['json'] }],
  ['GET', '/metrics', 'metrics', { tag: 'Служебные', summary: 'Метрики Prometheus для мониторинга', identify: false, formats: [] }],
  ['GET', '/categories', 'categories', { tag: 'Категории', summary: 'Список категорий', formats: C }],
  ['GET', '/analytics/config', 'analyticsConfig', { tag: 'Аналитика', summary: 'Включён ли сбор событий', formats: ['json'], identify: false }],
  ['POST', '/analytics/events', 'recordAnalytics', { tag: 'Аналитика', summary: 'Записать обезличенное событие', formats: ['json'], identify: false }],
  ['POST', '/feedback', 'sendFeedback', { tag: 'Обратная связь', summary: 'Отправить обращение о сервисе', formats: ['json'], identify: false }],
  ['GET', '/session', 'getSession', { tag: 'Сессия', summary: 'Текущий пользователь или null' }],
  ['POST', '/session', 'login', { tag: 'Сессия', summary: 'Вход: создать сессию (cookie)' }],
  ['DELETE', '/session', 'logout', { tag: 'Сессия', summary: 'Выход: удалить текущую сессию' }],
  ['POST', '/users', 'register', { tag: 'Пользователи', summary: 'Регистрация и вход' }],
  ['POST', '/password-resets', 'resetPassword', { tag: 'Пользователи', summary: 'Восстановление пароля (учебная имитация без письма)' }],
  ['GET', '/users/me', 'me', { tag: 'Пользователи', summary: 'Профиль текущего пользователя', auth: 'user' }],
  ['PATCH', '/users/me', 'updateMe', { tag: 'Пользователи', summary: 'Изменить имя', auth: 'session' }],
  ['DELETE', '/users/me', 'deleteMe', { tag: 'Пользователи', summary: 'Удалить аккаунт со всеми опросами', auth: 'session' }],
  ['PUT', '/users/me/password', 'changePassword', { tag: 'Пользователи', summary: 'Сменить пароль', auth: 'session' }],
  ['GET', '/users/me/tokens', 'tokens', { tag: 'Токены API', summary: 'Список токенов API', auth: 'session' }],
  ['POST', '/users/me/tokens', 'createToken', { tag: 'Токены API', summary: 'Выпустить токен (значение показывается один раз)', auth: 'session' }],
  ['DELETE', '/users/me/tokens/:tokenId', 'deleteToken', { tag: 'Токены API', summary: 'Отозвать токен', auth: 'session' }],
  ['GET', '/users/me/events', 'events', { tag: 'Пользователи', summary: 'Журнал безопасности аккаунта', auth: 'session', formats: C }],
  ['GET', '/surveys', 'listSurveys', { tag: 'Опросы', summary: 'Каталог опубликованных или собственных опросов', formats: C }],
  ['POST', '/surveys', 'createSurvey', { tag: 'Опросы', summary: 'Создать черновик опроса', auth: 'surveys:write' }],
  ['GET', '/surveys/:id', 'getSurvey', { tag: 'Опросы', summary: 'Опрос с вопросами' }],
  ['PUT', '/surveys/:id', 'replaceSurvey', { tag: 'Опросы', summary: 'Заменить опрос целиком (до первых ответов)', auth: 'surveys:write' }],
  ['PATCH', '/surveys/:id', 'patchSurvey', { tag: 'Опросы', summary: 'Изменить статус, название, описание или категорию', auth: 'surveys:write' }],
  ['DELETE', '/surveys/:id', 'deleteSurvey', { tag: 'Опросы', summary: 'Удалить опрос и все ответы', auth: 'surveys:write' }],
  ['GET', '/surveys/:id/questions', 'questions', { tag: 'Опросы', summary: 'Вопросы опроса' }],
  ['POST', '/surveys/:id/copies', 'copySurvey', { tag: 'Опросы', summary: 'Создать копию-черновик', auth: 'surveys:write' }],
  ['GET', '/surveys/:id/responses', 'listResponses', { tag: 'Ответы', summary: 'Анкеты участников (автор)', auth: 'results:read', formats: C }],
  ['POST', '/surveys/:id/responses', 'submitResponse', { tag: 'Ответы', summary: 'Отправить анкету (анонимно)' }],
  ['GET', '/surveys/:id/responses/:responseId', 'getResponse', { tag: 'Ответы', summary: 'Одна анкета (автор)', auth: 'results:read' }],
  ['DELETE', '/surveys/:id/responses/:responseId', 'deleteResponse', { tag: 'Ответы', summary: 'Удалить анкету, например спам (автор)', auth: 'surveys:write' }],
  ['GET', '/surveys/:id/summary', 'summary', { tag: 'Ответы', summary: 'Сводка без текстовых ответов (если автор открыл результаты)' }],
  ['GET', '/surveys/:id/results', 'results', { tag: 'Ответы', summary: 'Сводные результаты (автор)', auth: 'results:read', formats: C }],
  ['GET', '/admin/stats', 'adminStats', { tag: 'Администрирование', summary: 'Сводка для администратора', auth: 'admin' }],
  ['GET', '/admin/analytics', 'adminAnalytics', { tag: 'Аналитика', summary: 'Сводка событий за период', auth: 'admin', formats: ['json'] }],
  ['GET', '/admin/feedback', 'adminFeedback', { tag: 'Обратная связь', summary: 'Обращения с фильтрацией по типу', auth: 'admin', formats: ['json'] }],
  ['GET', '/admin/users', 'adminUsers', { tag: 'Администрирование', summary: 'Пользователи: поиск и пагинация', auth: 'admin', formats: C }],
  ['PATCH', '/admin/users/:userId', 'adminUpdateUser', { tag: 'Администрирование', summary: 'Изменить роль или заблокировать пользователя', auth: 'admin' }],
  ['GET', '/admin/surveys', 'adminSurveys', { tag: 'Администрирование', summary: 'Все не черновые опросы, включая скрытые', auth: 'admin' }],
  ['PATCH', '/admin/surveys/:id', 'adminUpdateSurvey', { tag: 'Администрирование', summary: 'Скрыть опрос с причиной или вернуть его', auth: 'admin' }],
].map(([method, path, handler, meta]) => ({ method, path, handler, formats: J, ...meta,
  pattern: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>\\d{1,12})') + '$') }));

function match(method, path) {
  const candidates = routes.filter(r => r.pattern.test(path));
  const lookup = method === 'HEAD' ? 'GET' : method;
  return { route: candidates.find(r => r.method === lookup), allow: [...new Set(candidates.flatMap(r => r.method === 'GET' ? ['GET', 'HEAD'] : [r.method]))] };
}

export async function handleApi(req, res, url, requestId) {
  const started = Date.now(), method = req.method;
  const path = url.pathname.slice(PREFIX.length).replace(/(.)\/$/, '$1') || '/';
  const ctx = { req, res, url, format: 'json', ip: security.clientIp(req), auth: { user: null, scopes: [] } };
  let routeName = 'unmatched';
  res.setHeader('X-Request-Id', requestId); res.setHeader('Vary', 'Accept, Accept-Encoding, Authorization, Cookie, Origin');
  res.setHeader('Cache-Control', 'no-store');
  // memo (response-cache.js) comes with data taken from a cache: the body and ETag are then built once per version
  // of that data instead of on every request, and large bodies are served compressed.
  ctx.send = (data, { status = 200, root = 'response', csv, filename, memo } = {}) => {
    res.statusCode = status;
    if (status === 204 || data === null) { res.statusCode = 204; res.end(); return; }
    if (ctx.format === 'csv') { if (!csv) fail('CSV недоступен для этого ресурса.', 406); res.setHeader('Content-Disposition', `attachment; filename="${filename || root + '.csv'}"`); }
    let item = memo?.bodies[ctx.format];
    if (!item) {
      const text = ctx.format === 'xml' ? toXml(root, data) : ctx.format === 'csv' ? toCsv(csv(data)) : JSON.stringify(data);
      item = memo ? remember(memo, ctx.format, text) : { body: text };
    }
    let body = item.body, encoding = null;
    if (status === 200 && ['GET', 'HEAD'].includes(method)) {
      const plain = memo ? (memo.etag ??= etagOf(data)) : etagOf(data), stem = plain.slice(0, -1);
      encoding = memo ? encodingFor(item, req.headers['accept-encoding']) : null;
      if (encoding) body = item[encoding];
      // Each encoding is its own representation (own ETag); a client may revalidate with any of them.
      res.setHeader('ETag', encoding ? `${stem}-${encoding}"` : plain);
      if ((req.headers['if-none-match'] || '').split(',').map(s => s.trim()).some(tag => tag === plain || tag.startsWith(stem + '-'))) { res.statusCode = 304; res.end(); return; }
    }
    if (encoding) res.setHeader('Content-Encoding', encoding);
    res.setHeader('Content-Type', FORMATS[ctx.format] + '; charset=utf-8');
    res.end(method === 'HEAD' ? undefined : body);
  };
  try {
    const { route, allow } = match(method, path);
    routeName = route ? route.path : allow.length ? path.replace(/\d+/g, ':id') : 'unmatched';
    // CORS: listed origins may call the API with Bearer tokens; cookies are never honoured cross-origin.
    const origin = req.headers.origin, appOrigin = process.env.APP_ORIGIN || `http://${req.headers.host}`;
    const crossOrigin = !!origin && origin !== appOrigin, corsAllowed = crossOrigin && corsOrigins().includes(origin);
    ctx.crossOrigin = crossOrigin;
    if (corsAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Expose-Headers', 'ETag, Link, Location, X-Total-Count, X-Request-Id, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After');
    }
    if (method === 'OPTIONS') {
      if (!allow.length) fail('Маршрут не найден.', 404);
      res.setHeader('Allow', [...allow, 'OPTIONS'].join(', '));
      if (corsAllowed) { res.setHeader('Access-Control-Allow-Methods', [...allow, 'OPTIONS'].join(', ')); res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, If-Match, If-None-Match, X-Request-Id'); res.setHeader('Access-Control-Max-Age', '600'); }
      res.statusCode = 204; res.end(); return;
    }
    if (!route) {
      if (allow.length) { res.setHeader('Allow', [...allow, 'OPTIONS'].join(', ')); fail(`Метод ${method} не поддерживается для этого ресурса.`, 405); }
      fail('Маршрут не найден.', 404);
    }
    const mutating = !['GET', 'HEAD'].includes(method);
    if (crossOrigin && !corsAllowed && mutating) fail('Недопустимый источник запроса.', 403);
    if (route.formats.length) ctx.format = negotiate(req, url, route.formats);
    if (route.identify !== false) ctx.auth = security.identify(req, { allowCookie: !crossOrigin });
    // CSRF: HTML forms can only POST. A cookie-authenticated POST without an Origin header must at least
    // be JSON, which browsers cannot send cross-site without a CORS preflight. SameSite=Lax is the first barrier.
    if (method === 'POST' && ctx.auth.via === 'session' && !origin && mediaType(req) !== 'application/json') fail('Изменения через cookie-сессию принимаются только в JSON или с заголовком Origin.', 403);
    ctx.params = url.pathname.slice(PREFIX.length).match(route.pattern)?.groups ?? {};
    ctx.body = () => readBody(req);
    ctx.require = (scope = 'user') => {
      if (!ctx.auth.user) { res.setHeader('WWW-Authenticate', 'Bearer realm="opros"'); fail('Войдите в аккаунт или передайте токен API.', 401); }
      if (['session', 'admin'].includes(scope) && ctx.auth.via !== 'session') fail('Это действие доступно только из браузерной сессии.', 403);
      if (scope === 'admin' && ctx.auth.user.role !== 'admin') fail('Действие доступно только администратору.', 403);
      if (!['user', 'session', 'admin'].includes(scope) && !ctx.auth.scopes.includes(scope)) { res.setHeader('WWW-Authenticate', `Bearer realm="opros", error="insufficient_scope", scope="${scope}"`); fail(`У токена нет права ${scope}.`, 403); }
    };
    if (route.auth) ctx.require(route.auth);
    // Personal data never enters a cache; public reads may be revalidated with ETag.
    if (ctx.auth.user) res.setHeader('Cache-Control', 'private, no-store');
    else if (!mutating) res.setHeader('Cache-Control', 'no-cache');
    await handlers[route.handler](ctx);
  } catch (e) {
    const status = e.status || 500, detail = e.status ? e.message : 'Внутренняя ошибка сервера.';
    log('api_error', { method, route: PREFIX + routeName, status }, status >= 500 ? 'error' : 'warn');
    if (!res.headersSent) {
      sendProblem(req, res, status, detail, requestId, { instance: url.pathname, ...(e.status && e.code ? { code: e.code } : {}), ...(e.questionId ? { questionId: e.questionId } : {}) });
    }
  } finally {
    observe(method, routeName, res.statusCode, Date.now() - started);
    log('request', { method, route: PREFIX + routeName, status: res.statusCode, ms: Date.now() - started });
  }
}
