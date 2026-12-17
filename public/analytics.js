const screenNames = {
  '': 'home', all: 'catalog', mine: 'workspace', new: 'editor', edit: 'editor',
  survey: 'survey', results: 'results', summary: 'summary', account: 'account',
  api: 'docs', feedback: 'feedback', admin: 'admin',
};
const sessionKey = 'opros-analytics-session';
const idleMs = 30 * 60_000;
let screen = null, enabled = false, lastPath = null, session, lastTick, active;

function newSession(now) {
  return { id: crypto.randomUUID(), elapsed: 0, lastSeen: now };
}

function record(kind, action) {
  if (!enabled || !screen) return;
  const now = Date.now();
  if (now - session.lastSeen > idleMs) session = newSession(now);
  if (active) session.elapsed = Math.min(43_200_000, session.elapsed + Math.max(0, Math.min(now - lastTick, 30_000)));
  session.lastSeen = now;
  lastTick = now;
  try { sessionStorage.setItem(sessionKey, JSON.stringify(session)); } catch { /* Counting can continue for this page. */ }
  const device = matchMedia('(max-width: 600px)').matches ? 'mobile'
    : matchMedia('(max-width: 1024px) and (pointer: coarse)').matches ? 'tablet' : 'desktop';
  fetch('/api/v1/analytics/events', {
    method: 'POST', credentials: 'omit', keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session: session.id, device, duration: Math.floor(session.elapsed / 1000), kind, screen, action }),
  }).catch(() => {});
}

export function trackScreen(path) {
  if (path === lastPath) return;
  if (!screen && enabled) lastTick = Date.now();
  lastPath = path;
  const segment = path.split('/')[1];
  screen = Object.hasOwn(screenNames, segment) ? screenNames[segment] : null;
  record('view');
}

export const trackError = () => record('error');

export function trackRequest(path, method) {
  let action;
  if (method === 'GET' && /^\/surveys\?.*\bq=[^&]/.test(path)) action = 'search';
  else if (method === 'GET' && /^\/surveys\/\d+\/results$/.test(path)) action = 'open_results';
  else if (method === 'POST' && /^\/surveys\/\d+\/responses$/.test(path)) action = 'submit_response';
  else if ((method === 'POST' && path === '/surveys') || (['PATCH', 'PUT'].includes(method) && /^\/surveys\/\d+$/.test(path))) action = 'save_survey';
  else if (method === 'POST' && path === '/feedback') action = 'send_feedback';
  if (action) record('action', action);
}

export async function startAnalytics() {
  try {
    const res = await fetch('/api/v1/analytics/config', { credentials: 'omit' });
    if (!res.ok || !(await res.json()).enabled || !crypto.randomUUID) return;
    const now = Date.now();
    try { session = JSON.parse(sessionStorage.getItem(sessionKey)); } catch { /* Storage is optional. */ }
    if (typeof session?.id !== 'string' || !Number.isFinite(session.elapsed) || !(now - session.lastSeen < idleMs)) session = newSession(now);
    lastTick = now;
    active = !document.hidden;
    enabled = true;
    record('view');
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) record('heartbeat');
      else lastTick = Date.now();
      active = !document.hidden;
    });
    setInterval(() => { if (active) record('heartbeat'); }, 20_000);
    window.addEventListener('error', trackError);
    document.addEventListener('invalid', trackError, true);
    document.addEventListener('click', event => {
      const target = event.target.closest('a[download]');
      if (target && /^\/api\/v1\/surveys\/\d+\/(results|responses)\?/.test(target.getAttribute('href'))) record('action', 'export_results');
    });
  } catch { /* The application works independently of analytics. */ }
}
