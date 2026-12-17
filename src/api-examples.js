import { SCHEMA_VERSION } from './db.js';

const created = '2026-11-25 10:00:00';
const user = { id: 1, name: 'Пример', email: 'author@example.invalid', role: 'user' };
const adminUser = { ...user, blocked: false, created };
const session = { user, via: 'session' };
const question = { id: 1, title: 'Какой формат предпочтительнее?', type: 'radio', required: true, position: 0,
  options: [{ id: 1, label: 'Онлайн' }, { id: 2, label: 'Очно' }] };
const surveyRow = { id: 1, owner_id: 1, title: 'Формат занятий', description: '', category: 'Образование',
  categorySlug: 'education', status: 'published', author: user.name, created, updated: created, questionCount: 1, responseCount: 1 };
const survey = { ...surveyRow, questions: [question] };
const draft = { ...survey, status: 'draft', responseCount: 0 };
const response = { id: 1, created, answers: { 1: 1 } };
const summary = { survey, results: [{ ...question, answered: 1, counts: [{ ...question.options[0], count: 1 }, { ...question.options[1], count: 0 }] }] };
const token = { id: 1, name: 'Скрипт выгрузки', prefix: 'opr_…', scopes: ['results:read'],
  created: '2026-11-25T10:00:00Z', expires: '2026-12-25T10:00:00Z', lastUsed: null, expired: false };
const list = (...items) => ({ items, total: items.length });
const page = (...items) => ({ ...list(...items), page: 1, pages: items.length ? 1 : 0 });

export const responseExamples = {
  index: { name: 'Опросник API', version: '1', documentation: { openapi: '/api/v1/openapi.json', html: '/#/api' },
    links: Object.fromEntries(['categories', 'surveys', 'session', 'users', 'health'].map(name => [name, '/api/v1/' + name])) },
  health: { status: 'ok', version: '2.0.0', schemaVersion: SCHEMA_VERSION, uptime: 60, checks: { database: 'ok' } },
  openapi: { openapi: '3.1.0', info: { title: 'Опросник API', version: '1.0.0' }, paths: { '/health': { get: { responses: { 200: { description: 'Успешно' } } } } } },
  metrics: '# TYPE opros_uptime_seconds gauge\nopros_uptime_seconds 60\n',
  categories: list({ id: 1, slug: 'education', name: 'Образование' }),
  analyticsConfig: { enabled: false },
  sendFeedback: { id: 1 },
  adminFeedback: page({ id: 1, type: 'suggestion', message: 'Добавьте фильтр по дате.', created }),
  adminAnalytics: { enabled: true, days: 7, sessions: 1, avgDuration: 40, devices: [{ device: 'desktop', count: 1 }],
    screens: [{ screen: 'catalog', count: 2 }], actions: [{ action: 'search', count: 1 }], errors: [] },
  getSession: { user: null, via: null },
  login: session,
  register: session,
  me: { ...user, stats: { surveys: 1, responses: 1 } },
  updateMe: { ...user, name: 'Автор опроса' },
  tokens: list(token),
  createToken: { ...token, token: 'opr_ПРИМЕР_ТОКЕНА' },
  events: list({ id: 1, event: 'login', detail: null, created }),
  listSurveys: page(surveyRow),
  createSurvey: draft,
  getSurvey: { ...survey, viewer: { answered: false, needsLogin: false } },
  replaceSurvey: draft,
  patchSurvey: survey,
  questions: list(question),
  copySurvey: { ...draft, id: 2, title: 'Формат занятий (копия)' },
  listResponses: page(response),
  submitResponse: { id: 1, surveyId: 1 },
  getResponse: response,
  results: summary,
  summary,
  adminStats: { users: 2, admins: 1, blocked: 0, surveys: 1, hidden: 0, responses: 1 },
  adminUsers: page({ ...adminUser, surveys: 1 }),
  adminUpdateUser: { ...adminUser, blocked: true },
  adminSurveys: page({ ...surveyRow, authorEmail: user.email, ownerBlocked: false, hiddenReason: null }),
  adminUpdateSurvey: { ...survey, hiddenReason: 'Реклама' },
};

const password = 'пример-длинной-фразы';
const newPassword = 'пример-новой-фразы';
export const requestBodies = {
  register: { name: user.name, email: user.email, password },
  resetPassword: { email: user.email, newPassword, repeatPassword: newPassword },
  updateMe: { name: 'Автор опроса' },
  deleteMe: { password },
  changePassword: { currentPassword: password, newPassword },
};

export function exampleRequest(route, path, parameters, payload) {
  const target = path.replace(/\{\w+\}/g, '1');
  const filter = parameters.find(param => param.in === 'query' && ['q', 'type', 'days'].includes(param.name));
  const query = filter ? '?' + new URLSearchParams({ [filter.name]: filter.schema.enum?.[0] ?? (filter.name === 'days' ? 7 : 'формат') }) : '';
  const lines = [`${route.method} /api/v1${target === '/' ? '' : target}${query} HTTP/1.1`, 'Host: localhost:3000'];
  if (route.handler === 'metrics') lines.push('Authorization: Bearer <токен-метрик>');
  else if (route.auth) lines.push(['session', 'admin'].includes(route.auth) ? 'Cookie: session=<сессия>' : 'Authorization: Bearer <токен-API>');
  if (payload !== undefined) lines.push('Content-Type: application/json', 'Origin: http://localhost:3000', '', JSON.stringify(payload, null, 2));
  return lines.join('\n');
}
