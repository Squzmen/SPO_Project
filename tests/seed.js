// Fills a separate database with synthetic data for load testing:
// DB_PATH=/tmp/load.db SURVEYS=2000 RESPONSES=10 node tests/seed.js
// Refuses to touch the working database data/app.db.
import { resolve } from 'node:path';
if (!process.env.DB_PATH || resolve(process.env.DB_PATH) === resolve('data/app.db')) throw new Error('Set DB_PATH to a separate database file.');
process.env.NODE_ENV = 'test';
const { db, run, transaction } = await import('../src/store.js');
const { validateSurvey, createSurvey, detail, saveResponse, validateAnswers } = await import('../src/surveys.js');
const surveys = Number(process.env.SURVEYS || 2000), perSurvey = Number(process.env.RESPONSES || 10);
const owner = Number(run("INSERT INTO users(name,email,password) VALUES('Нагрузка',?,'x:x')", `seed-${Date.now()}@example.invalid`).lastInsertRowid);
const topics = ['Учёба', 'Работа', 'Спорт', 'Кино', 'Музыка', 'Город', 'Еда', 'Путешествия'];
const started = Date.now();
transaction(() => {
  for (let i = 0; i < surveys; i++) {
    const id = createSurvey(owner, validateSurvey({ title: `Опрос ${topics[i % topics.length]} №${i}`, category: ['education', 'technology', 'lifestyle', 'work', 'entertainment', 'other'][i % 6], questions: [
      { title: 'Выбор', type: 'radio', required: true, options: ['Да', 'Нет', 'Не знаю'] },
      { title: 'Несколько', type: 'checkbox', options: ['А', 'Б', 'В'] },
      { title: 'Комментарий', type: 'textarea' },
      { title: 'Оценки', type: 'rating', required: true, rating: { labels: ['1', '2', '3', '4', '5'], rows: ['Удобство', 'Скорость'] } }] }));
    run("UPDATE surveys SET status='published' WHERE id=?", id);
    const s = detail(id), [radio, check, text, rating] = s.questions;
    for (let j = 0; j < perSurvey; j++) saveResponse(s, validateAnswers(s, { [radio.id]: radio.options[j % 3].id, [check.id]: [check.options[j % 3].id], [text.id]: 'Ответ ' + j, [rating.id]: { 0: 1 + j % 5, 1: 1 + (j * 3) % 5 } }));
  }
});
// BIG=20000 adds one survey with every answer kind and that many questionnaires: results, exports and response pages
// are measured on it (title «Нагрузка: большой опрос»).
const big = Number(process.env.BIG || 0);
if (big) transaction(() => {
  const id = createSurvey(owner, validateSurvey({ title: 'Нагрузка: большой опрос', category: 'other', questions: [
    { title: 'Кто вы?', type: 'radio', required: true, options: ['Студент', 'Преподаватель', 'Выпускник'], allowOther: true },
    { title: 'Что используете?', type: 'checkbox', options: ['Сайт', 'Приложение', 'Почта', 'Чат'] },
    { title: 'Оцените', type: 'scale', minValue: 0, maxValue: 10 },
    { title: 'Сколько часов?', type: 'short', format: 'number', minValue: 0, maxValue: 100 },
    { title: 'Оценки', type: 'rating', rating: { labels: ['1', '2', '3', '4', '5'], rows: ['Удобство', 'Скорость', 'Понятность'] } },
    { title: 'Комментарий', type: 'textarea' }] }));
  run("UPDATE surveys SET status='published' WHERE id=?", id);
  const s = detail(id), [who, uses, scale, hours, rating, text] = s.questions;
  for (let j = 0; j < big; j++) saveResponse(s, validateAnswers(s, {
    [who.id]: j % 7 === 0 ? { choices: [], other: 'Аспирант ' + (j % 13) } : who.options[j % 3].id, [uses.id]: [uses.options[j % 4].id, uses.options[(j + 1) % 4].id],
    [scale.id]: j % 11, [hours.id]: j % 40, [rating.id]: { 0: 1 + j % 5, 1: 1 + (j * 3) % 5, 2: 1 + (j * 7) % 5 }, [text.id]: j % 3 ? '' : 'Отзыв номер ' + j }));
  console.log(`Большой опрос #${id}: ${big} анкет`);
});
console.log(`Создано опросов: ${surveys}, анкет: ${surveys * perSurvey} за ${((Date.now() - started) / 1000).toFixed(1)} с`);
db.close();
