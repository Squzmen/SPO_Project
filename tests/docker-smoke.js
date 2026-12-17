import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const observability = process.env.VERIFY_OBSERVABILITY === '1';
const project = 'opros-ci-' + randomBytes(6).toString('hex');
const temp = mkdtempSync(join(tmpdir(), 'opros-docker-ci-'));
const pathForDocker = path => path.replaceAll('\\', '/');
const ports = await Promise.all(Array.from({ length: 4 }, async () => {
  const socket = createServer();
  await new Promise((done, fail) => socket.once('error', fail).listen(0, '127.0.0.1', done));
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  return String(port);
}));
const [appPort, restorePort, promPort, kibanaPort] = ports;
const base = 'http://127.0.0.1:' + appPort;
const restoredBase = 'http://127.0.0.1:' + restorePort;
const kibana = 'http://127.0.0.1:' + kibanaPort;
const prometheus = 'http://127.0.0.1:' + promPort;
const secret = join(temp, 'metrics_token');
const backup = join(temp, 'snapshot.db');
writeFileSync(secret, randomBytes(32).toString('base64url'), { mode: 0o644 });
const env = { ...process.env, APP_PORT: appPort, APP_ORIGIN: base, METRICS_TOKEN_PATH: pathForDocker(secret),
  PROMETHEUS_PORT: promPort, KIBANA_PORT: kibanaPort, DEV_LOGIN: 'off', ANALYTICS_ENABLED: 'off', COOKIE_SECURE: 'false', COMPOSE_PROFILES: '' };
const profiles = observability ? ['--profile', 'monitoring', '--profile', 'logging'] : [];
const compose = (...args) => exec('docker', ['compose', '-f', 'compose.yaml', '-p', project, ...profiles, ...args], { env, timeout: 480_000 });
const docker = (...args) => exec('docker', args, { env, timeout: 240_000 });
const nodeInApp = (...args) => compose('exec', '-T', 'app', 'node', ...args);
const api = (origin, path) => fetch(origin + '/api/v1' + path, { signal: AbortSignal.timeout(5000) });
const restored = project + '-restored';

async function until(label, predicate, attempts = 90) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try { const result = await predicate(); if (result) return result; } catch (error) { lastError = error; }
    await delay(1000);
  }
  throw new Error(label, { cause: lastError });
}

async function seed() {
  const script = `
    import { run, closeDatabase } from './src/store.js';
    import { createSurvey, detail, validateSurvey, validateAnswers, saveResponse } from './src/surveys.js';
    const owner = Number(run("INSERT INTO users(name,email,password) VALUES('Fixture','fixture@example.invalid','unused')").lastInsertRowid);
    const id = createSurvey(owner, validateSurvey({title:'Docker restore fixture',category:'other',publicResults:true,
      questions:[{type:'radio', title:'Да или нет?', options:['Да','Нет'], required:true}]}));
    run("UPDATE surveys SET status='published' WHERE id=?", id);
    const survey = detail(id), q = survey.questions[0];
    saveResponse(survey, validateAnswers(survey,{[q.id]:q.options[0].id}));
    await closeDatabase();
    console.log(id);
  `;
  const { stdout } = await compose('exec', '-T', '-e', 'WAL_CHECKPOINT_THREAD=off', 'app', 'node', '--no-warnings', '--input-type=module', '-e', script);
  return Number(stdout.trim());
}

async function checkObservability() {
  const query = async expression => {
    const res = await fetch(prometheus + '/api/v1/query?' + new URLSearchParams({ query: expression }), { signal: AbortSignal.timeout(5000) });
    return (await res.json()).data.result;
  };
  await until('Prometheus did not see app, SQLite and local OS metrics', async () => {
    const [up, database, system] = await Promise.all([query('up{job="opros"}'), query('opros_database_operations_total'), query('node_memory_MemTotal_bytes')]);
    return up[0]?.value[1] === '1' && database.length === 3 && system.length > 0;
  });
  const { stdout } = await docker('run', '--rm', '--mount', 'type=bind,source=' + pathForDocker(resolve('deploy')) + ',target=/rules,readonly',
    '-w', '/rules', '--entrypoint', '/bin/promtool', 'prom/prometheus:v2.53.1', 'test', 'rules', 'alerts.test.yml');
  assert.match(stdout, /SUCCESS/);
  const failure = await api(base, '/missing-test-endpoint');
  assert.equal(failure.status, 404);
  const requestId = failure.headers.get('x-request-id');
  const search = async body => {
    const params = new URLSearchParams({ path: 'filebeat-*/_search', method: 'POST' });
    const res = await fetch(kibana + '/api/console/proxy?' + params, {
      method: 'POST', headers: { 'kbn-xsrf': 'check', 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: body }), signal: AbortSignal.timeout(5000),
    });
    return res.ok ? (await res.json()).hits.hits : [];
  };
  await until('Kibana could not find the indexed request by requestId', async () => {
    const hits = await search({ match_phrase: { 'opros.requestId': requestId } });
    return hits.some(hit => hit._source.opros.event === 'api_error');
  });
  await until('Kibana could not find start and stop records', async () => {
    const [start, stop] = await Promise.all([search({ match_phrase: { 'opros.event': 'app_started' } }),
      search({ match_phrase: { 'opros.event': 'app_stopped' } })]);
    return start.length && stop.length;
  });
  console.log('Prometheus, SQLite/OS metrics, alert rules and Kibana search passed.');
}

try {
  console.log('Building and starting isolated Compose project ' + project);
  await compose('up', '-d', '--build', '--wait', '--wait-timeout', '240');
  const fresh = await (await api(base, '/health')).json();
  assert.equal(fresh.schemaVersion, 6);
  assert.equal((await (await api(base, '/surveys')).json()).total, 0);
  const smoke = await exec(process.execPath, ['tests/smoke.js'], { env: { ...env, BASE_URL: base, SMOKE_WRITE: '1' } });
  console.log(smoke.stdout.trim());
  const id = await seed();
  assert.ok(Number.isInteger(id) && id > 0);
  const summary = '/surveys/' + id + '/summary';
  const before = await (await api(base, summary)).json();
  assert.equal(before.results[0].counts[0].count, 1);
  await compose('restart', 'app');
  await until('Container did not restart', async () => (await api(base, '/health')).ok);
  assert.deepEqual(await (await api(base, summary)).json(), before);

  await nodeInApp('tools/database-backup.js', 'backup', '/app/data/app.db', '/app/data/ci-snapshot.db');
  await compose('cp', 'app:/app/data/ci-snapshot.db', backup);
  await docker('volume', 'create', restored);
  const volume = 'type=volume,source=' + restored + ',target=/app/data';
  const image = project + '-app';
  await docker('run', '--rm', '--mount', volume, '--mount', 'type=bind,source=' + pathForDocker(backup) + ',target=/backup.db,readonly',
    image, 'node', 'tools/database-backup.js', 'restore', '/backup.db', '/app/data/app.db');
  await docker('run', '-d', '--name', restored, '--mount', volume, '-p', '127.0.0.1:' + restorePort + ':3000', image);
  await until('Restored app did not start', async () => (await api(restoredBase, '/health')).ok);
  assert.deepEqual(await (await api(restoredBase, summary)).json(), before);
  console.log('Clean Docker start, container restart, backup and restore to a separate volume passed.');
  if (observability) await checkObservability();
} catch (error) {
  console.error(error);
  try { console.error((await compose('logs', '--tail', '30')).stdout); } catch {}
  process.exitCode = 1;
} finally {
  try { await docker('rm', '-f', restored); } catch {}
  try { await docker('volume', 'rm', restored); } catch {}
  try { await compose('down', '--volumes', '--rmi', 'local'); } catch (error) { console.error(error.message); process.exitCode = 1; }
  rmSync(temp, { recursive: true, force: true });
}
