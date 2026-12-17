import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { transferDatabase, verifyDatabase } from '../tools/database-backup.js';

const directory = mkdtempSync(join(tmpdir(), 'opros-local-tests-'));
process.env.DB_PATH = join(directory, 'live.db');
process.env.LOG_PATH = join(directory, 'app.log');
process.env.NODE_ENV = 'test';
process.env.ANALYTICS_ENABLED = 'off';
const { server } = await import('../server.js');
const { closeDatabase, run } = await import('../src/store.js');
const { hashPassword } = await import('../src/security.js');
const base = await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const password = 'test-long-phrase-for-local-scenarios';
let admin, author;

async function call(path, { method = 'GET', body, cookie, headers } = {}) {
  return fetch(base + '/api/v1' + path, {
    method, headers: { Origin: base, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }), ...headers },
    body: body && JSON.stringify(body),
  });
}

before(async () => {
  for (const role of ['admin', 'user']) {
    const email = role + '@fixture.invalid';
    run('INSERT INTO users(name,email,password,role) VALUES(?,?,?,?)', role, email, await hashPassword(password), role);
    const res = await call('/session', { method: 'POST', body: { email, password } });
    assert.equal(res.status, 201);
    const cookie = res.headers.getSetCookie()[0].split(';')[0];
    if (role === 'admin') admin = cookie;
    else author = cookie;
  }
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  await closeDatabase();
  rmSync(directory, { recursive: true, force: true });
});

test('Feedback is classified, validated, paginated and readable only by an administrator', async () => {
  const send = body => call('/feedback', { method: 'POST', body });
  assert.equal((await send({ type: 'invalid', message: 'Тестовое обращение' })).status, 400);
  assert.equal((await send({ type: 'bug', message: 'Коротко' })).status, 400);
  assert.equal((await send({ type: 'bug', message: 'Тестовая ошибка каталога' })).status, 201);
  assert.equal((await send({ type: 'suggestion', message: 'Тестовое предложение' })).status, 201);
  assert.equal((await call('/admin/feedback', { cookie: author })).status, 403);
  const result = await call('/admin/feedback?type=bug&limit=1', { cookie: admin });
  assert.equal(result.headers.get('x-total-count'), '1');
  const { items } = await result.json();
  assert.deepEqual(items.map(item => item.type), ['bug']);
  assert.equal(items[0].message, 'Тестовая ошибка каталога');
  assert.equal((await call('/admin/feedback?type=invalid', { cookie: admin })).status, 400);
});

test('Analytics is opt-in and aggregates only allowed fields without linking sessions to accounts', async () => {
  const envelope = { session: randomUUID(), device: 'mobile', duration: 8, screen: 'catalog' };
  const send = body => call('/analytics/events', { method: 'POST', body });
  assert.deepEqual(await (await call('/analytics/config')).json(), { enabled: false });
  assert.equal((await send({ ...envelope, kind: 'view' })).status, 404);
  process.env.ANALYTICS_ENABLED = 'on';
  try {
    assert.deepEqual(await (await call('/analytics/config')).json(), { enabled: true });
    assert.equal((await send({ ...envelope, session: [envelope.session], kind: 'view' })).status, 400);
    assert.equal((await send({ ...envelope, screen: 'survey/42', kind: 'view' })).status, 400);
    assert.equal((await send({ ...envelope, kind: 'view', email: 'ignored@fixture.invalid' })).status, 204);
    assert.equal((await send({ ...envelope, duration: 27, kind: 'action', action: 'search' })).status, 204);
    assert.equal((await send({ ...envelope, duration: 15, kind: 'error' })).status, 204);
    assert.equal((await call('/admin/analytics', { cookie: author })).status, 403);
    assert.equal((await call('/admin/analytics?days=31', { cookie: admin })).status, 400);
    assert.deepEqual(await (await call('/admin/analytics?days=7', { cookie: admin })).json(), {
      enabled: true, days: 7, sessions: 1, avgDuration: 27, devices: [{ device: 'mobile', count: 1 }],
      screens: [{ screen: 'catalog', count: 1 }], actions: [{ action: 'search', count: 1 }], errors: [{ screen: 'catalog', count: 1 }],
    });
  } finally {
    delete process.env.ANALYTICS_ENABLED;
  }
});

test('A consistent copy restores actual application data and rejects a broken copy', async () => {
  const backup = join(directory, 'copy.db'), restored = join(directory, 'restored.db'), corrupt = join(directory, 'broken.db');
  const seed = await call('/surveys', { method: 'POST', cookie: author, body: { title: 'Копия', category: 'other',
    questions: [{ title: 'Пример?', type: 'radio', required: true, options: ['Да', 'Нет'] }] } });
  assert.equal(seed.status, 201);
  const survey = await seed.json();
  assert.equal((await call('/surveys/' + survey.id, { method: 'PATCH', cookie: author, body: { status: 'published' } })).status, 200);
  assert.equal((await call(`/surveys/${survey.id}/responses`, { method: 'POST', body: {
    answers: { [survey.questions[0].id]: survey.questions[0].options[0].id },
  } })).status, 201);
  transferDatabase('backup', process.env.DB_PATH, backup);
  transferDatabase('restore', backup, restored);
  const db = new DatabaseSync(restored, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT response_count FROM surveys WHERE id=?').get(survey.id).response_count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM answer_options').get().count, 1);
  } finally {
    db.close();
  }
  writeFileSync(corrupt, 'incorrect file');
  assert.throws(() => verifyDatabase(corrupt));
  assert.throws(() => transferDatabase('restore', corrupt, join(directory, 'invalid-restore.db')));
  assert.equal(existsSync(join(directory, 'invalid-restore.db')), false);
  assert.throws(() => transferDatabase('restore', backup, restored), /уже существует/);
});

test('API and database errors are correlated without logging request data', async () => {
  run('DROP TABLE feedback');
  const res = await call('/admin/feedback', { cookie: admin, headers: { Accept: 'application/json' } });
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.detail, 'Внутренняя ошибка сервера.');
  assert.equal(body.requestId, res.headers.get('x-request-id'));
  const raw = readFileSync(process.env.LOG_PATH, 'utf8');
  const lines = raw.trim().split('\n').map(line => JSON.parse(line));
  const related = lines.filter(line => line.requestId === body.requestId);
  assert.deepEqual(related.map(line => line.event), ['database_error', 'api_error', 'request']);
  assert.ok(lines.some(line => line.event === 'security' && line.action === 'login'));
  for (const secret of [admin, password, 'admin@fixture.invalid', 'SELECT ']) assert.ok(!raw.includes(secret));
  const metrics = await (await call('/metrics')).text();
  assert.match(metrics, /opros_database_errors_total\{operation="read"\} 1/);
  assert.match(metrics, /opros_database_operation_duration_seconds_total\{operation="write"\} [\d.]+/);
});
