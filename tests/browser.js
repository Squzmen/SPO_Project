import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.PLAYWRIGHT_MODULE;
if (!modulePath) throw new Error('Укажите PLAYWRIGHT_MODULE — путь к playwright/index.mjs.');
const { chromium } = await import(pathToFileURL(modulePath));
const directory = mkdtempSync(join(tmpdir(), 'opros-browser-'));
process.env.DB_PATH = join(directory, 'browser.db');
process.env.NODE_ENV = 'test';
process.env.DEV_LOGIN = 'off';
process.env.ANALYTICS_ENABLED = 'on';
const { server } = await import('../server.js');
const { run, closeDatabase } = await import('../src/store.js');
const { hashPassword } = await import('../src/security.js');
const base = await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const password = 'local-browser-phrase-42';
let browser;

try {
  run("INSERT INTO users(name,email,password,role) VALUES('Тестовый администратор','browser@fixture.invalid',?,'admin')", await hashPassword(password));
  browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_PATH });
  const author = await browser.newPage({ baseURL: base, viewport: { width: 1440, height: 900 } });
  const guest = await browser.newPage({ baseURL: base, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  for (const page of [author, guest]) {
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
  }

  await author.goto('/#/login');
  await author.getByLabel('Email', { exact: true }).fill('browser@fixture.invalid');
  await author.getByLabel('Пароль', { exact: true }).fill(password);
  await author.getByRole('button', { name: /Войти/ }).click();
  await author.getByRole('heading', { name: 'Мои опросы' }).waitFor();
  await author.getByRole('link', { name: /Создать опрос/ }).first().click();
  await author.getByLabel('Название опроса').fill('Как удобнее учиться?');
  await author.locator('[name=question-title]').fill('Какой формат вы предпочитаете?');
  await author.locator('[name=option]').nth(0).fill('Онлайн');
  await author.locator('[name=option]').nth(1).fill('Очно');
  await author.getByRole('button', { name: 'Опубликовать' }).click();
  await author.getByRole('heading', { name: 'Как удобнее учиться?' }).waitFor();

  await guest.goto(author.url());
  await guest.getByRole('button', { name: /Проверить ответы/ }).click();
  assert.equal(await guest.getByRole('heading', { name: 'Проверьте ответы' }).count(), 0);
  await guest.getByLabel('Онлайн', { exact: true }).check();
  assert.ok(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await guest.getByRole('button', { name: /Проверить ответы/ }).click();
  await guest.getByRole('heading', { name: 'Проверьте ответы' }).waitFor();
  await guest.getByRole('button', { name: /Отправить ответы/ }).click();
  await guest.getByRole('heading', { name: 'Спасибо за ваше мнение!' }).waitFor();

  await author.getByRole('link', { name: 'Результаты', exact: true }).click();
  await author.getByRole('heading', { name: 'Результаты опроса' }).waitFor();
  assert.equal(await author.locator('.stat').textContent(), '1');
  const [download] = await Promise.all([author.waitForEvent('download'), author.getByRole('link', { name: 'Сводка CSV' }).click()]);
  assert.match(download.suggestedFilename(), /\.csv$/);
  let csv = '';
  for await (const chunk of await download.createReadStream()) csv += chunk.toString('utf8');
  assert.match(csv, /Онлайн/);

  await author.getByRole('link', { name: 'Все опросы', exact: true }).first().click();
  await author.getByRole('heading', { name: 'Все опросы', exact: true }).waitFor();
  await author.getByLabel('Поиск по названию').fill('УДОБНЕЕ');
  await author.getByRole('button', { name: 'Найти', exact: true }).click();
  await author.getByRole('link', { name: 'Как удобнее учиться?', exact: true }).waitFor();

  await guest.getByRole('link', { name: 'Обратная связь', exact: true }).click();
  await guest.getByRole('combobox', { name: 'Тип обращения' }).click();
  await guest.getByRole('option', { name: 'Предложение', exact: true }).click();
  await guest.getByLabel('Сообщение').fill('Добавьте подсказки к фильтрам каталога.');
  await guest.getByRole('button', { name: 'Отправить обращение' }).click();
  await guest.getByText('Спасибо. Обращение отправлено.').waitFor();
  await author.goto('/#/admin/feedback');
  await author.getByRole('combobox', { name: 'Тип обращения' }).click();
  await author.getByRole('option', { name: 'Предложение', exact: true }).click();
  await author.getByRole('button', { name: 'Показать', exact: true }).click();
  await author.getByText('Добавьте подсказки к фильтрам каталога.').waitFor();
  await author.waitForURL('**/#/admin/feedback?type=suggestion');

  await author.goto('/#/admin/analytics');
  await author.getByRole('heading', { name: 'Аналитика использования' }).waitFor();
  const activity = await (await author.request.get('/api/v1/admin/analytics')).json();
  assert.ok(activity.sessions >= 2);
  assert.ok(activity.actions.some(row => row.action === 'submit_response' && row.count === 1));
  assert.ok(activity.actions.some(row => row.action === 'send_feedback' && row.count === 1));
  assert.ok(activity.errors.some(row => row.screen === 'survey' && row.count >= 1));
  assert.deepEqual(errors, []);
  console.log('Browser smoke passed: editor, publication, anonymous questionnaire, CSV, search, feedback, analytics and mobile layout.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  await closeDatabase();
  rmSync(directory, { recursive: true, force: true });
}
