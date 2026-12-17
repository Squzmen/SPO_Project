import { dateTime } from '/components.js?v=3';

const feedbackTypes = { bug: 'Ошибка', complaint: 'Жалоба', suggestion: 'Предложение', feature: 'Новая функция' };
const screens = { home: 'Главная', catalog: 'Каталог', workspace: 'Мои опросы', editor: 'Конструктор', survey: 'Прохождение', results: 'Результаты', summary: 'Публичная сводка', account: 'Профиль', docs: 'Документация API', feedback: 'Обратная связь', admin: 'Админ-панель' };
const actions = { search: 'Поиск', save_survey: 'Сохранение опроса', submit_response: 'Отправка анкеты', open_results: 'Открытие результатов', export_results: 'Выгрузка', send_feedback: 'Отправка обращения' };
const devices = { desktop: 'Компьютер', tablet: 'Планшет', mobile: 'Телефон' };
const options = selected => Object.entries(feedbackTypes).map(([key, name]) =>
  `<option value="${key}" ${key === selected ? 'selected' : ''}>${name}</option>`).join('');

export function feedbackPage({ app, api }) {
  app.innerHTML = `<div class="narrow"><h1 class="page-title">Обратная связь</h1>
    <form class="panel" id="feedback-form">
      <label class="field"><span>Тип обращения</span><select name="type"><option value="">Выберите тип</option>${options('')}</select></label>
      <label class="field">Сообщение<textarea name="message" rows="5" required minlength="10" maxlength="2000" aria-describedby="feedback-hint"></textarea></label>
      <p class="muted" id="feedback-hint">Опишите ситуацию без паролей, email и данных участников опросов.</p>
      <p id="feedback-error" role="alert"></p>
      <button type="submit">Отправить обращение</button>
    </form></div>`;
  const form = app.querySelector('#feedback-form');
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    const error = form.querySelector('#feedback-error');
    const data = Object.fromEntries(new FormData(form));
    if (!data.type) {
      error.textContent = 'Выберите тип обращения.';
      form.querySelector('[role="combobox"]')?.focus();
      return;
    }
    error.textContent = '';
    button.disabled = true;
    try {
      await api('/feedback', 'POST', data);
      const success = document.createElement('p');
      success.className = 'panel success';
      success.setAttribute('role', 'status');
      success.textContent = 'Спасибо. Обращение отправлено.';
      form.replaceWith(success);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  };
}

export async function engagementAdmin({ app, api, esc, user, version, current }, kind, params) {
  if (!user) { location.hash = '#/login'; return; }
  if (user.role !== 'admin') throw Object.assign(new Error('Раздел доступен только администратору.'), { status: 403 });
  const analytics = kind === 'analytics';
  const result = await api(`/admin/${kind}?${params}`);
  if (version !== current()) return;
  app.innerHTML = `<div class="narrow admin"><a class="back" href="#/admin">← Админ-панель</a>
    <h1 class="page-title">${analytics ? 'Аналитика использования' : 'Обращения'}</h1>
    ${analytics ? report(result, esc) : inbox(result, params.get('type') ?? '', esc)}</div>`;
  app.querySelector('#engagement-filter').onsubmit = event => {
    event.preventDefault();
    const query = new URLSearchParams(new FormData(event.currentTarget));
    location.hash = `#/admin/${kind}?${query}`;
  };
}

function inbox({ items, page, pages }, type, esc) {
  const pageLink = number => '#/admin/feedback?' + new URLSearchParams({ type, page: number });
  return `<form class="filters" id="engagement-filter"><label class="field"><span>Тип обращения</span><select name="type">
    <option value="">Все типы</option>${options(type)}</select></label><button type="submit">Показать</button></form>
    ${items.length ? items.map(item => `<article class="panel">
      <h2>${esc(feedbackTypes[item.type])}</h2><p class="muted">${esc(dateTime(item.created.replace(' ', 'T') + 'Z'))}</p>
      <p class="text-answer">${esc(item.message)}</p></article>`).join('') : '<p class="notice">Обращений не найдено.</p>'}
    ${pages > 1 ? `<nav class="actions" aria-label="Страницы обращений">${page > 1 ? `<a class="button secondary" href="${esc(pageLink(page - 1))}">← Назад</a>` : ''}
      <span>Страница ${page} из ${pages}</span>${page < pages ? `<a class="button secondary" href="${esc(pageLink(page + 1))}">Далее →</a>` : ''}</nav>` : ''}`;
}

function report(result, esc) {
  const breakdown = (title, rows, key, labels) => `<section class="panel"><h2>${title}</h2>
    ${rows.length ? `<dl class="response-answers">${rows.map(row => `<dt>${esc(labels[row[key]] ?? row[key])}</dt><dd>${row.count}</dd>`).join('')}</dl>` : '<p class="muted">За этот период данных нет.</p>'}</section>`;
  return `<form class="filters" id="engagement-filter"><label class="field">Период, дней
    <input name="days" type="number" min="1" max="30" required value="${result.days}"></label><button type="submit">Показать</button></form>
    ${result.enabled ? '' : '<p class="notice">Сбор событий отключён.</p>'}
    <div class="admin-stats"><div class="panel"><div class="stat">${result.sessions}</div><p>Сеансов</p></div>
    <div class="panel"><div class="stat">${result.avgDuration} с</div><p>Среднее активное время</p></div></div>
    ${breakdown('Экраны', result.screens, 'screen', screens)}
    ${breakdown('Действия', result.actions, 'action', actions)}
    ${breakdown('Ошибки по экранам', result.errors, 'screen', screens)}
    ${breakdown('Устройства', result.devices, 'device', devices)}`;
}
