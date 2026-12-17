import { createHash } from 'node:crypto';
import { fail } from './http.js';
import { one, query, run, transaction } from './store.js';

export const feedbackTypes = ['bug', 'complaint', 'suggestion', 'feature'];
export const screens = ['home', 'catalog', 'workspace', 'editor', 'survey', 'results', 'summary', 'account', 'docs', 'feedback', 'admin'];
export const actions = ['search', 'save_survey', 'submit_response', 'open_results', 'export_results', 'send_feedback'];
export const devices = ['desktop', 'tablet', 'mobile'];
export const analyticsEnabled = () => process.env.ANALYTICS_ENABLED === 'on';
const retentionDays = 30;
const dayMs = 86_400_000;
let nextCleanup = 0;

export function createFeedback(body) {
  if (!feedbackTypes.includes(body.type)) fail('Выберите тип обращения.');
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (message.length < 10 || message.length > 2000) fail('Сообщение должно содержать от 10 до 2000 символов.');
  const id = Number(run('INSERT INTO feedback(type,message) VALUES(?,?)', body.type, message).lastInsertRowid);
  return { id };
}

export function listFeedback(type, page, limit) {
  if (type && !feedbackTypes.includes(type)) fail('Неизвестный тип обращения.');
  const filter = type ? ' WHERE type=?' : '';
  const args = type ? [type] : [];
  const total = one('SELECT COUNT(*) AS total FROM feedback' + filter, ...args).total;
  const items = query('SELECT id,type,message,created FROM feedback' + filter + ' ORDER BY id DESC LIMIT ? OFFSET ?', ...args, limit, (page - 1) * limit);
  return { items, total, page, pages: Math.ceil(total / limit) };
}

export function recordActivity({ session, device, duration, kind, screen, action }) {
  if (typeof session !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(session) || !devices.includes(device) ||
      !Number.isInteger(duration) || duration < 0 || duration > 43_200 || !['view', 'action', 'error', 'heartbeat'].includes(kind) ||
      !screens.includes(screen) || (kind === 'action' ? !actions.includes(action) : action !== undefined)) {
    fail('Некорректное событие аналитики.');
  }
  const now = Date.now();
  const id = createHash('sha256').update(session.toLowerCase()).digest('hex');
  transaction(() => {
    run(`INSERT INTO analytics_sessions(id,device,duration,updated) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET duration=MAX(duration,excluded.duration), updated=excluded.updated`, id, device, duration, now);
    if (kind !== 'heartbeat') run('INSERT INTO analytics_events(kind,screen,action,recorded) VALUES(?,?,?,?)', kind, screen, action ?? null, now);
    if (now >= nextCleanup) {
      run('DELETE FROM analytics_sessions WHERE updated<?', now - retentionDays * dayMs);
      run('DELETE FROM analytics_events WHERE recorded<?', now - retentionDays * dayMs);
    }
  });
  if (now >= nextCleanup) nextCleanup = now + 3_600_000;
}

export function activityReport(days) {
  const since = Date.now() - days * dayMs;
  const sessionStats = one('SELECT COUNT(*) AS sessions, COALESCE(ROUND(AVG(duration)),0) AS avgDuration FROM analytics_sessions WHERE updated>=?', since);
  return {
    enabled: analyticsEnabled(), days, ...sessionStats,
    devices: query('SELECT device,COUNT(*) AS count FROM analytics_sessions WHERE updated>=? GROUP BY device ORDER BY count DESC,device', since),
    screens: query("SELECT screen,COUNT(*) AS count FROM analytics_events WHERE recorded>=? AND kind='view' GROUP BY screen ORDER BY count DESC,screen", since),
    actions: query("SELECT action,COUNT(*) AS count FROM analytics_events WHERE recorded>=? AND kind='action' GROUP BY action ORDER BY count DESC,action", since),
    errors: query("SELECT screen,COUNT(*) AS count FROM analytics_events WHERE recorded>=? AND kind='error' GROUP BY screen ORDER BY count DESC,screen", since),
  };
}
