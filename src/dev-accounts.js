// DEV-LOGIN: demo accounts for the local quick-login panel (public/dev-login.js).
// Removal: delete this file, public/dev-login.js, public/dev-login.css and every line marked DEV-LOGIN.
// DEV_LOGIN=off disables the accounts and the panel without deleting anything.
import { one, run } from './store.js';
import { hashPassword } from './security.js';
import * as surveys from './surveys.js';

// Keep in sync with ACCOUNTS in public/dev-login.js.
export const DEV_ACCOUNTS = [
  { email: 'admin@opros.test', password: 'admin-test-2026', name: 'Администратор (тест)', role: 'admin' },
  { email: 'author@opros.test', password: 'author-test-2026', name: 'Автор (тест)', role: 'user' },
  { email: 'user@opros.test', password: 'user-test-2026', name: 'Пользователь (тест)', role: 'user' },
];
export const devLoginEnabled = () => process.env.DEV_LOGIN === 'on';

// Every start restores the known password, role and unblocked state, so the panel always works
// even after someone changed the password or blocked a demo account while testing.
export async function seedDevAccounts() {
  if (!devLoginEnabled()) return;
  for (const a of DEV_ACCOUNTS) {
    const hash = await hashPassword(a.password), existing = one('SELECT id FROM users WHERE email=?', a.email);
    if (existing) run('UPDATE users SET password=?,role=?,blocked=0,failed_logins=0,locked_until=NULL WHERE id=?', hash, a.role, existing.id);
    else run("INSERT INTO users(name,email,password,role,created) VALUES(?,?,?,?,datetime('now'))", a.name, a.email, hash, a.role);
  }
  const author = one("SELECT id FROM users WHERE email='author@opros.test'");
  const missing = title => !one('SELECT 1 FROM surveys WHERE owner_id=? AND title=?', author.id, title);
  if (missing('Демо: удобство учебного портала')) seedPortalSurvey(author.id);
  if (missing('Демо: все возможности конструктора')) seedBuilderSurvey(author.id);
}

// A published survey with answers, so the author's results page has something to show.
function seedPortalSurvey(authorId) {
  const id = surveys.createSurvey(authorId, surveys.validateSurvey({
    title: 'Демо: удобство учебного портала', category: 'education', responseMode: 'browser',
    description: 'Тестовый опрос для проверки интерфейса. Создаётся автоматически для аккаунта автора.',
    purpose: 'Проверка работы приложения; ответы не используются для исследований.',
    questions: [
      { title: 'Как часто вы заходите на портал?', type: 'radio', required: true, options: ['Каждый день', 'Несколько раз в неделю', 'Реже'] },
      { title: 'Чем пользуетесь чаще всего?', type: 'checkbox', options: ['Расписание', 'Оценки', 'Материалы курсов'] },
      { title: 'Оцените портал', type: 'rating', required: true, rating: { labels: ['Плохо', 'Нормально', 'Отлично'], rows: ['Скорость', 'Понятность'] } },
      { title: 'Что улучшить?', type: 'textarea' },
    ] }));
  run("UPDATE surveys SET status='published' WHERE id=?", id);
  const s = surveys.detail(id), [often, uses, rating, text] = s.questions;
  ['Добавить тёмную тему', 'Расписание на телефоне', '', 'Быстрее грузить материалы', ''].forEach((comment, i) =>
    surveys.saveResponse(s, surveys.validateAnswers(s, { [often.id]: often.options[i % 3].id, [uses.id]: [uses.options[i % 3].id], [rating.id]: { 0: 1 + i % 3, 1: 1 + (i + 1) % 3 }, [text.id]: comment })));
}

// Every item type and setting: sections, hints, "other", choice limits, shuffling, formats, scale, condition.
function seedBuilderSurvey(authorId) {
  const id = surveys.createSurvey(authorId, surveys.validateSurvey({
    title: 'Демо: все возможности конструктора', category: 'other', responseMode: 'anonymous', publicResults: true,
    description: 'Тестовый опрос, на котором видны все типы вопросов, разделы и условный показ.',
    purpose: 'Проверка интерфейса; ответы не используются для исследований.', thanksMessage: 'Спасибо! Итоги открыты всем — посмотрите, как ответили другие.',
    questions: [
      { type: 'section', title: 'Знакомство', hint: 'Пара вопросов о вас. Вопрос про курс появится, только если вы студент.' },
      { type: 'radio', title: 'Кто вы?', required: true, options: ['Студент', 'Преподаватель'], allowOther: true, hint: 'Если ни то, ни другое — выберите «Другое» и напишите.' },
      { type: 'select', title: 'На каком вы курсе?', required: true, options: ['1 курс', '2 курс', '3 курс', '4 курс'], showIf: { question: 1, option: 0 } },
      { type: 'short', title: 'Сколько часов в неделю вы учитесь самостоятельно?', format: 'number', minValue: 0, maxValue: 80 },
      { type: 'section', title: 'Инструменты', hint: 'Что помогает вам в учёбе или работе.' },
      { type: 'checkbox', title: 'Чем пользуетесь чаще всего?', options: ['Конспекты', 'Видеолекции', 'ИИ-помощники', 'Учебники', 'Форумы'], minChoices: 1, maxChoices: 3, shuffle: true, allowOther: true },
      { type: 'short', title: 'Когда последний раз сдавали экзамен?', format: 'date' },
      { type: 'scale', title: 'Насколько вероятно, что вы порекомендуете Опросник другу?', required: true, minValue: 0, maxValue: 10, minLabel: 'Точно нет', maxLabel: 'Обязательно' },
      { type: 'textarea', title: 'Что улучшить?', hint: 'Необязательно, но очень полезно.' },
    ] }));
  run("UPDATE surveys SET status='published' WHERE id=?", id);
  const s = surveys.detail(id), q = s.questions;
  [[0, 1, 12, [0, 2], 9], [0, 3, 6, [1], 10], [1, null, 4, [3, 4], 7], [0, 0, 20, [2], 4], [null, null, 8, [0, 1, 2], 9]].forEach(([who, course, hours, uses, score], i) =>
    surveys.saveResponse(s, surveys.validateAnswers(s, {
      [q[1].id]: who === null ? { choices: [], other: 'Выпускник' } : q[1].options[who].id, [q[2].id]: course === null ? undefined : q[2].options[course].id,
      [q[3].id]: hours, [q[5].id]: uses.map(k => q[5].options[k].id), [q[6].id]: `2026-0${i + 1}-15`, [q[7].id]: score, [q[8].id]: ['Тёмная тема', '', 'Экспорт в PDF', '', 'Больше шаблонов'][i] })));
}
