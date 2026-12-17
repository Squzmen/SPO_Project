// Survey domain: validation rules, normalized persistence and aggregated results.
import { createHash } from 'node:crypto';
import { query, one, run, transaction, dataVersion } from './store.js';
import { fail, int, bool } from './http.js';
import { defaultRating } from './db.js';

// section is a page break with a heading; it collects no answers.
export const TYPES = ['radio', 'checkbox', 'select', 'textarea', 'short', 'scale', 'rating', 'section'];
const CHOICE = ['radio', 'checkbox', 'select'];
const FORMATS = ['text', 'number', 'email', 'date'];
export const STATUSES = ['draft', 'published', 'closed'];
// anonymous — any number of answers; browser — one per browser (random cookie); account — signed-in users, one each.
export const RESPONSE_MODES = ['anonymous', 'browser', 'account'];
let categoryCache;
export const categories = () => categoryCache ??= query('SELECT id,slug,name FROM categories ORDER BY position');
export const findCategory = value => categories().find(c => c.name === value || c.slug === value);

export const clean = (value, max, label, required = true) => {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) fail(`Проверьте поле «${label}» (до ${max} символов).`);
  return value.trim();
};
// Numbers from JSON or form bodies; a decimal comma is accepted for Russian input.
const num = v => v == null || v === '' ? null : typeof v === 'number' ? v : /^\s*-?\d+([.,]\d+)?\s*$/.test(String(v)) ? Number(String(v).replace(',', '.')) : NaN;
const optional = (v, max, label) => { const s = clean(v ?? '', max, label, false); return s || null; };

export function validateMeta(body, partial = false) {
  const meta = {}, has = key => !partial || body[key] !== undefined;
  if (has('title')) { meta.title = clean(body.title, 160, 'Название'); meta.searchTitle = meta.title.toLocaleLowerCase('ru'); }
  if (has('description')) meta.description = clean(body.description ?? '', 2000, 'Описание', false);
  if (has('category')) {
    const category = findCategory(body.category); if (!category) fail('Выберите категорию.');
    meta.categoryId = category.id;
  }
  if (has('purpose')) meta.purpose = clean(body.purpose ?? '', 500, 'Цель сбора данных', false);
  if (has('responseMode')) {
    meta.responseMode = body.responseMode ?? 'anonymous';
    if (!RESPONSE_MODES.includes(meta.responseMode)) fail('Выберите, кто может отвечать: anonymous, browser или account.');
  }
  if (has('closesAt')) {
    const date = body.closesAt == null || body.closesAt === '' ? null : new Date(body.closesAt);
    if (date && Number.isNaN(date.getTime())) fail('Некорректная дата окончания приёма ответов.');
    meta.closesAt = date ? date.toISOString() : null;
  }
  if (has('maxResponses')) {
    const max = body.maxResponses == null || body.maxResponses === '' ? null : int(body.maxResponses);
    if (max !== null && (!Number.isInteger(max) || max < 1 || max > 100_000)) fail('Лимит ответов — целое число от 1 до 100 000.');
    meta.maxResponses = max;
  }
  if (has('thanksMessage')) meta.thanksMessage = clean(body.thanksMessage ?? '', 500, 'Сообщение после отправки', false);
  if (has('publicResults')) meta.publicResults = bool(body.publicResults);
  return meta;
}
// A deadline may stay in the past once reached, but a new one must be in the future.
export function checkDeadline(meta, current = null) {
  if (meta.closesAt && meta.closesAt !== current && meta.closesAt <= new Date().toISOString()) fail('Дата окончания приёма ответов должна быть в будущем.');
}

function validateQuestion(q) {
  if (!q || !['text', ...TYPES].includes(q.type)) fail('Неизвестный тип вопроса.');
  const type = q.type === 'text' ? 'textarea' : q.type, title = clean(q.title, 500, type === 'section' ? 'Заголовок раздела' : 'Вопрос');
  const item = { title, type, hint: clean(q.hint ?? '', 300, 'Пояснение', false), required: type !== 'section' && bool(q.required), options: [], rating: null,
    allowOther: false, shuffle: false, minChoices: null, maxChoices: null, format: null, minValue: null, maxValue: null, minLabel: null, maxLabel: null };
  if (CHOICE.includes(type)) {
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 30) fail(`Для вопроса «${title}» нужно от 2 до 30 вариантов.`);
    // GET returns options as {id,label}; accepting both shapes lets a client send a survey back unchanged.
    item.options = q.options.map(o => clean(typeof o === 'object' && o ? o.label : o, 300, 'Вариант ответа'));
    if (new Set(item.options).size !== item.options.length) fail('Варианты ответа не должны повторяться.');
    item.allowOther = bool(q.allowOther); item.shuffle = bool(q.shuffle);
  }
  if (type === 'checkbox') {
    const total = item.options.length + (item.allowOther ? 1 : 0);
    for (const key of ['minChoices', 'maxChoices']) {
      const v = q[key] == null || q[key] === '' ? null : int(q[key]);
      if (v !== null && (!Number.isInteger(v) || v < 1 || v > total)) fail(`Число выбираемых вариантов — от 1 до ${total}.`);
      item[key] = v;
    }
    if (item.minChoices && item.maxChoices && item.minChoices > item.maxChoices) fail('Минимум выбранных вариантов не может быть больше максимума.');
  }
  if (type === 'short') {
    item.format = q.format ?? 'text';
    if (!FORMATS.includes(item.format)) fail('Формат короткого ответа: text, number, email или date.');
    if (item.format === 'number') {
      item.minValue = num(q.minValue); item.maxValue = num(q.maxValue);
      if ([item.minValue, item.maxValue].some(v => v !== null && !Number.isFinite(v))) fail('Границы числа должны быть числами.');
      if (item.minValue !== null && item.maxValue !== null && item.minValue >= item.maxValue) fail('Минимум числа должен быть меньше максимума.');
    }
  }
  if (type === 'scale') {
    item.minValue = q.minValue == null || q.minValue === '' ? 0 : int(q.minValue);
    item.maxValue = q.maxValue == null || q.maxValue === '' ? 10 : int(q.maxValue);
    if (![0, 1].includes(item.minValue) || !Number.isInteger(item.maxValue) || item.maxValue < 2 || item.maxValue > 10) fail('Шкала начинается с 0 или 1 и заканчивается числом от 2 до 10.');
    item.minLabel = optional(q.minLabel, 80, 'Подпись начала шкалы'); item.maxLabel = optional(q.maxLabel, 80, 'Подпись конца шкалы');
  }
  if (type === 'rating') {
    const config = q.rating ?? defaultRating(title);
    if (!Array.isArray(config.labels) || config.labels.length < 2 || config.labels.length > 10) fail('В шкале должно быть от 2 до 10 оценок.');
    if (!Array.isArray(config.rows) || config.rows.length < 1 || config.rows.length > 20) fail('В таблице должно быть от 1 до 20 строк-вопросов.');
    item.rating = { labels: config.labels.map(v => clean(v, 80, 'Подпись оценки')), rows: config.rows.map(v => clean(v, 300, 'Строка таблицы')) };
    if (new Set(item.rating.labels).size !== item.rating.labels.length) fail('Подписи оценок не должны повторяться.');
    if (new Set(item.rating.rows).size !== item.rating.rows.length) fail('Строки таблицы не должны повторяться.');
  }
  return item;
}

// showIf comes either as editor indexes {question, option} or, from a GET round-trip, as {questionId, optionId}.
// It may only point to an earlier choice question, so visibility can be evaluated top-down in one pass.
function resolveShowIf(raw, i, body, questions) {
  if (raw == null || raw === '') return null;
  let qi, oi;
  if (raw.questionId !== undefined) {
    qi = body.questions.findIndex(x => x && String(x.id) === String(raw.questionId));
    oi = qi >= 0 && Array.isArray(body.questions[qi].options) ? body.questions[qi].options.findIndex(o => o && typeof o === 'object' && String(o.id) === String(raw.optionId)) : -1;
  } else { qi = int(raw.question); oi = int(raw.option); }
  const q = questions[i];
  if (q.type === 'section') fail('Раздел нельзя показывать по условию — задайте условие его вопросам.');
  if (!Number.isInteger(qi) || qi < 0 || qi >= i) fail(`Условие вопроса «${q.title}» должно ссылаться на один из предыдущих вопросов.`);
  if (!CHOICE.includes(questions[qi].type)) fail(`Условие вопроса «${q.title}» можно задать только по вопросу с выбором вариантов.`);
  if (!Number.isInteger(oi) || oi < 0 || oi >= questions[qi].options.length) fail(`Выберите вариант ответа для условия вопроса «${q.title}».`);
  return { question: qi, option: oi };
}

export function validateSurvey(body) {
  const meta = validateMeta(body);
  if (!Array.isArray(body.questions) || !body.questions.length || body.questions.length > 50) fail('Добавьте от 1 до 50 вопросов и разделов.');
  const questions = body.questions.map(validateQuestion);
  if (!questions.some(q => q.type !== 'section')) fail('Добавьте хотя бы один вопрос, кроме разделов.');
  questions.forEach((q, i) => { q.showIf = resolveShowIf(body.questions[i].showIf, i, body, questions); });
  return { ...meta, questions };
}

function insertQuestions(surveyId, questions) {
  const ids = [], optionIds = [];
  questions.forEach((q, i) => {
    const qid = Number(run(`INSERT INTO questions(survey_id,title,hint,type,required,position,allow_other,shuffle,min_choices,max_choices,format,min_value,max_value,min_label,max_label)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, surveyId, q.title, q.hint, q.type, Number(q.required), i, Number(q.allowOther), Number(q.shuffle),
      q.minChoices, q.maxChoices, q.format, q.minValue, q.maxValue, q.minLabel, q.maxLabel).lastInsertRowid);
    ids.push(qid);
    optionIds.push(q.options.map((label, j) => Number(run('INSERT INTO options(question_id,label,position) VALUES(?,?,?)', qid, label, j).lastInsertRowid)));
    q.rating?.labels.forEach((label, j) => run('INSERT INTO scale_points(question_id,value,label) VALUES(?,?,?)', qid, j + 1, label));
    q.rating?.rows.forEach((label, j) => run('INSERT INTO rating_rows(question_id,label,position) VALUES(?,?,?)', qid, label, j));
  });
  // Conditions reference option ids, which exist only after every question has been inserted.
  questions.forEach((q, i) => { if (q.showIf) run('UPDATE questions SET show_if_option_id=? WHERE id=?', optionIds[q.showIf.question][q.showIf.option], ids[i]); });
}

const META_COLUMNS = { title: 'title', searchTitle: 'search_title', description: 'description', categoryId: 'category_id', purpose: 'purpose', responseMode: 'response_mode',
  closesAt: 'closes_at', maxResponses: 'max_responses', thanksMessage: 'thanks_message', publicResults: 'public_results' };
const metaValues = s => Object.keys(META_COLUMNS).map(k => k === 'publicResults' ? Number(!!s[k]) : s[k] ?? (['thanksMessage', 'purpose', 'description'].includes(k) ? '' : null));
export const createSurvey = (ownerId, s) => transaction(() => {
  const columns = Object.values(META_COLUMNS);
  const id = Number(run(`INSERT INTO surveys(owner_id,status,${columns.join(',')}) VALUES(?,'draft',${columns.map(() => '?').join(',')})`, ownerId, ...metaValues(s)).lastInsertRowid);
  insertQuestions(id, s.questions); return id;
});
export const replaceSurvey = (id, s) => transaction(() => {
  run(`UPDATE surveys SET ${Object.values(META_COLUMNS).map(c => c + '=?').join(',')},updated=CURRENT_TIMESTAMP,results_version=results_version+1 WHERE id=?`, ...metaValues(s), id);
  run('DELETE FROM questions WHERE survey_id=?', id); insertQuestions(id, s.questions);
});
export function patchSurvey(id, changes) {
  const columns = { ...META_COLUMNS, status: 'status', hiddenReason: 'hidden_reason' };
  const keys = Object.keys(changes).filter(k => columns[k]);
  if (!keys.length) fail('Укажите хотя бы одно поле: title, description, category или status.');
  run(`UPDATE surveys SET ${keys.map(k => columns[k] + '=?').join(',')},updated=CURRENT_TIMESTAMP WHERE id=?`, ...keys.map(k => k === 'publicResults' ? Number(changes[k]) : changes[k]), id);
}
export const deleteSurvey = id => run('DELETE FROM surveys WHERE id=?', id);

const SURVEY_FIELDS = `s.id,s.owner_id,s.title,s.description,s.purpose,c.name AS category,c.slug AS categorySlug,s.status,s.created,s.updated,u.name AS author,s.response_count AS responseCount,
  s.response_mode AS responseMode,s.closes_at AS closesAt,s.max_responses AS maxResponses,s.hidden_reason AS hiddenReason,s.thanks_message AS thanksMessage,s.public_results AS publicResults,u.blocked AS ownerBlocked`;
// Why a survey does not take answers right now, or null when it does.
function closedReason(s) {
  if (s.hiddenReason || s.ownerBlocked) return 'hidden';
  if (s.status !== 'published') return s.status;
  if (s.closesAt && s.closesAt <= new Date().toISOString()) return 'deadline';
  if (s.maxResponses && s.responseCount >= s.maxResponses) return 'limit';
  return null;
}
// ownerBlocked only drives visibility rules, so it is kept off the JSON representation.
function present(s) {
  const blocked = !!s.ownerBlocked; delete s.ownerBlocked;
  Object.defineProperty(s, 'ownerBlocked', { value: blocked });
  s.publicResults = !!s.publicResults;
  s.closedReason = closedReason(s); s.acceptingResponses = s.closedReason === null;
  return s;
}
const groupBy = (rows, key) => rows.reduce((map, row) => (map.get(row[key])?.push(row) ?? map.set(row[key], [row]), map), new Map());

// Four queries per survey regardless of question count; rowIds stays non-enumerable so it never reaches JSON.
export function detail(id) {
  const survey = one(`SELECT ${SURVEY_FIELDS} FROM surveys s JOIN users u ON u.id=s.owner_id JOIN categories c ON c.id=s.category_id WHERE s.id=?`, id);
  if (!survey) fail('Опрос не найден.', 404);
  present(survey);
  const optionRows = query('SELECT o.id,o.question_id,o.label FROM options o JOIN questions q ON q.id=o.question_id WHERE q.survey_id=? ORDER BY o.question_id,o.position', id);
  const options = groupBy(optionRows, 'question_id'), optionOwner = new Map(optionRows.map(o => [o.id, o.question_id]));
  const points = groupBy(query('SELECT p.question_id,p.label FROM scale_points p JOIN questions q ON q.id=p.question_id WHERE q.survey_id=? ORDER BY p.question_id,p.value', id), 'question_id');
  const rows = groupBy(query('SELECT r.id,r.question_id,r.label FROM rating_rows r JOIN questions q ON q.id=r.question_id WHERE q.survey_id=? ORDER BY r.question_id,r.position', id), 'question_id');
  survey.questions = query(`SELECT id,title,hint,type,required,position,allow_other,shuffle,min_choices,max_choices,format,min_value,max_value,min_label,max_label,show_if_option_id
    FROM questions WHERE survey_id=? ORDER BY position`, id).map(q => {
    const question = { id: q.id, title: q.title, hint: q.hint, type: q.type, required: !!q.required, position: q.position,
      options: (options.get(q.id) ?? []).map(({ id, label }) => ({ id, label })),
      rating: q.type === 'rating' ? { labels: (points.get(q.id) ?? []).map(p => p.label), rows: (rows.get(q.id) ?? []).map(r => r.label) } : null,
      allowOther: !!q.allow_other, shuffle: !!q.shuffle, minChoices: q.min_choices, maxChoices: q.max_choices, format: q.format,
      minValue: q.min_value, maxValue: q.max_value, minLabel: q.min_label, maxLabel: q.max_label,
      showIf: q.show_if_option_id ? { questionId: optionOwner.get(q.show_if_option_id), optionId: q.show_if_option_id } : null };
    Object.defineProperty(question, 'rowIds', { value: (rows.get(q.id) ?? []).map(r => r.id) });
    return question;
  });
  return survey;
}

// The public catalogue is the most requested read and the same for every visitor, so a page of it is kept until
// anything is written to the database (dataVersion) and for at most CATALOG_TTL_MS, because the list also depends
// on the clock: a survey leaves it when its deadline passes. Callers must treat the returned object as read-only.
const CATALOG_TTL_MS = 1000, CATALOG_CACHE_SIZE = 200, catalogCache = new Map();
export function listSurveys(options) {
  if (options.ownerId) return readSurveys(options);
  const { q = '', category = '', sort = 'newest', page = 1, limit = 12 } = options;
  const key = JSON.stringify([q, category, sort, page, limit]), version = dataVersion(), now = Date.now(), hit = catalogCache.get(key);
  if (hit && hit.version === version && now < hit.until) return hit.result;
  const result = readSurveys(options);
  catalogCache.delete(key); catalogCache.set(key, { version, until: now + CATALOG_TTL_MS, result });
  if (catalogCache.size > CATALOG_CACHE_SIZE) catalogCache.delete(catalogCache.keys().next().value);
  return result;
}

// The public catalogue lists only surveys that accept answers right now.
function readSurveys({ ownerId, q = '', category = '', status = '', sort = 'newest', page = 1, limit = 12 }) {
  const where = [], args = [];
  if (ownerId) { where.push('s.owner_id=?'); args.push(ownerId); if (STATUSES.includes(status)) { where.push('s.status=?'); args.push(status); } }
  else {
    where.push("s.status='published' AND s.hidden_reason IS NULL AND u.blocked=0 AND (s.closes_at IS NULL OR s.closes_at>?) AND (s.max_responses IS NULL OR s.response_count<s.max_responses)");
    args.push(new Date().toISOString());
  }
  if (category) { where.push('(c.name=? OR c.slug=?)'); args.push(category, category); }
  const search = q.trim().toLocaleLowerCase('ru');
  // search_title holds the Unicode-lowercased title, so the scan needs no per-row JS call.
  if (search) { where.push('instr(s.search_title,?)>0'); args.push(search); }
  const order = sort === 'popular' ? 's.response_count DESC,s.created DESC,s.id DESC' : sort === 'oldest' ? 's.created ASC,s.id ASC' : 's.created DESC,s.id DESC';
  const condition = `WHERE ${where.join(' AND ')}`, from = `FROM surveys s JOIN users u ON u.id=s.owner_id JOIN categories c ON c.id=s.category_id ${condition}`;
  // Counting needs the category row only when the list is filtered by category (category_id is NOT NULL with a
  // foreign key, so the join never drops a survey); without it the count reads a third fewer rows.
  const total = one(`SELECT COUNT(*) AS n FROM surveys s JOIN users u ON u.id=s.owner_id ${category ? 'JOIN categories c ON c.id=s.category_id ' : ''}${condition}`, ...args).n;
  const items = query(`SELECT ${SURVEY_FIELDS},(SELECT COUNT(*) FROM questions q WHERE q.survey_id=s.id AND q.type<>'section') AS questionCount ${from} ORDER BY ${order} LIMIT ? OFFSET ?`, ...args, limit, (page - 1) * limit).map(present);
  return { items, total, page, pages: Math.ceil(total / limit) };
}

// Choice answers: an option id (radio, select), an array of ids (checkbox), or {choices, other} when the
// respondent typed their own variant. The same shapes come back from GET /responses.
const choicesOf = value => typeof value === 'number' ? [value] : Array.isArray(value) ? value : value.choices;
function choiceValue(q, raw, bad) {
  let choices, other = null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    choices = raw.choices == null ? [] : Array.isArray(raw.choices) ? raw.choices : [raw.choices];
    if (raw.other != null && typeof raw.other !== 'string') bad('Свой вариант ответа должен быть текстом.');
    other = raw.other?.trim() || null;
  } else choices = raw == null || raw === '' ? [] : Array.isArray(raw) ? raw : [raw];
  choices = choices.filter(v => v !== '' && v != null).map(int);
  if (new Set(choices).size !== choices.length || choices.some(v => !q.options.some(o => o.id === v))) bad('Некорректный выбор вариантов.');
  if (other !== null && !q.allowOther) bad('Свой вариант ответа в этом вопросе не предусмотрен.');
  if (other !== null && other.length > 500) bad('Свой вариант ответа — до 500 символов.');
  const n = choices.length + (other ? 1 : 0);
  if (!n) return null;
  if (q.type !== 'checkbox' && n !== 1) bad('Выберите один вариант.');
  if (q.type === 'checkbox' && q.minChoices && n < q.minChoices) bad(`Выберите не меньше ${q.minChoices} вар. в вопросе «${q.title}».`);
  if (q.type === 'checkbox' && q.maxChoices && n > q.maxChoices) bad(`Выберите не больше ${q.maxChoices} вар. в вопросе «${q.title}».`);
  return other ? { choices, other } : q.type === 'checkbox' ? choices : choices[0];
}
function shortValue(q, raw, bad) {
  if (raw == null || (typeof raw === 'string' && !raw.trim())) return null;
  if (q.format === 'number') {
    const v = num(raw);
    if (!Number.isFinite(v)) bad('Введите число.');
    if (q.minValue !== null && v < q.minValue) bad(`Число должно быть не меньше ${q.minValue}.`);
    if (q.maxValue !== null && v > q.maxValue) bad(`Число должно быть не больше ${q.maxValue}.`);
    return v;
  }
  if (typeof raw !== 'string') bad('Ответ должен быть текстом.');
  const v = raw.trim();
  if (q.format === 'email' && (v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))) bad('Введите корректный email.');
  if (q.format === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(v + 'T00:00:00Z').getTime()) || new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) !== v)) bad('Введите дату в формате ГГГГ-ММ-ДД.');
  if (v.length > 300) bad('Короткий ответ — до 300 символов.');
  return v;
}
function ratingValue(q, value, bad) {
  const config = q.rating ?? defaultRating(q.title);
  // A scalar from a previously opened single-row survey remains compatible; arrays come from form bodies.
  if (typeof value === 'number' && config.rows.length === 1) value = { 0: value };
  if (Array.isArray(value)) value = Object.fromEntries(value.map((v, i) => [i, v]).filter(([, v]) => v != null && v !== ''));
  if (!value || typeof value !== 'object') bad('Выберите оценки в таблице.');
  if (Object.keys(value).some(k => !config.rows.some((_, i) => String(i) === k))) bad('Неизвестная строка таблицы.');
  const selected = {};
  config.rows.forEach((label, i) => {
    const raw = value[i];
    if (raw == null || raw === '') { if (q.required) bad(`Оцените строку «${label}».`); return; }
    const score = int(raw);
    if (!Number.isInteger(score) || score < 1 || score > config.labels.length) bad(`Некорректная оценка для строки «${label}».`);
    selected[i] = score;
  });
  return Object.keys(selected).length ? selected : null;
}

// Questions are evaluated top-down: a conditional question is visible only when its source answer contains
// the chosen option. Answers to hidden questions are dropped and their "required" flag does not apply.
export function validateAnswers(survey, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Некорректные ответы.');
  if (Object.keys(input).some(k => !survey.questions.some(q => String(q.id) === k))) fail('Неизвестный вопрос.');
  const chosen = new Map();
  return survey.questions.map(q => {
    const bad = message => fail(message, 400, { questionId: q.id });
    const visible = !q.showIf || chosen.get(q.showIf.questionId)?.includes(q.showIf.optionId);
    if (!visible || q.type === 'section') return [q.id, null];
    const raw = input[q.id];
    let value;
    if (CHOICE.includes(q.type)) value = choiceValue(q, raw, bad);
    else if (q.type === 'short') value = shortValue(q, raw, bad);
    else if (q.type === 'scale') {
      value = raw == null || raw === '' ? null : int(raw);
      if (value !== null && (!Number.isInteger(value) || value < q.minValue || value > q.maxValue)) bad(`Выберите значение от ${q.minValue} до ${q.maxValue}.`);
    } else if (q.type === 'rating') value = raw == null || raw === '' ? null : ratingValue(q, raw, bad);
    else {
      if (raw != null && typeof raw !== 'string') bad('Ответ должен быть текстом.');
      if (raw?.length > 5000) bad('Текст ответа должен быть не длиннее 5000 символов.');
      value = raw?.trim() ? raw : null;
    }
    if (value === null && q.required) bad(q.type === 'rating' ? `Оцените все строки в вопросе «${q.title}».` : `Ответьте на вопрос «${q.title}».`);
    if (CHOICE.includes(q.type)) chosen.set(q.id, value === null ? [] : choicesOf(value));
    return [q.id, value];
  });
}

export const respondentKey = (surveyId, kind, id) => createHash('sha256').update(`${surveyId}:${kind}:${id}`).digest('hex');
export const hasAnswered = (surveyId, key) => !!one('SELECT 1 FROM response_claims WHERE survey_id=? AND respondent=?', surveyId, key);
const isNumeric = q => q.type === 'scale' || (q.type === 'short' && q.format === 'number');
export const saveResponse = (survey, answers, claim = null) => transaction(() => {
  const state = one('SELECT response_count,max_responses FROM surveys WHERE id=?', survey.id);
  if (state.max_responses && state.response_count >= state.max_responses) fail('Лимит ответов исчерпан, опрос больше не принимает анкеты.', 409);
  if (claim) {
    if (hasAnswered(survey.id, claim)) fail('Вы уже ответили на этот опрос.', 409);
    run('INSERT INTO response_claims(survey_id,respondent) VALUES(?,?)', survey.id, claim);
  }
  const rid = Number(run('INSERT INTO responses(survey_id) VALUES(?)', survey.id).lastInsertRowid);
  for (const [qid, value] of answers) {
    if (value === null) continue;
    const q = survey.questions.find(q => q.id === qid), choice = CHOICE.includes(q.type);
    const text = choice ? value.other ?? null : ['textarea', 'short'].includes(q.type) && !isNumeric(q) ? value : null;
    const aid = Number(run('INSERT INTO answers(response_id,question_id,text,number) VALUES(?,?,?,?)', rid, qid, text, isNumeric(q) ? value : null).lastInsertRowid);
    if (choice) for (const id of choicesOf(value)) run('INSERT INTO answer_options(answer_id,option_id) VALUES(?,?)', aid, id);
    if (q.type === 'rating') for (const [i, score] of Object.entries(value)) run('INSERT INTO answer_scores(answer_id,row_id,value) VALUES(?,?,?)', aid, q.rowIds[i], score);
  }
  return rid;
});

const round = v => Math.round(v * 100) / 100;
// Statistics from a histogram [{value, n}] sorted by value: numeric answers are aggregated in SQL (a 0–10 scale
// over 20 000 questionnaires is 11 rows, not 20 000), and the median is found by walking the cumulative counts.
function numberStats(histogram) {
  const count = histogram.reduce((s, h) => s + h.n, 0);
  if (!count) return null;
  const at = k => { let seen = 0; for (const h of histogram) if ((seen += h.n) > k) return h.value; };
  const mid = Math.floor(count / 2);
  return { count, avg: round(histogram.reduce((s, h) => s + h.value * h.n, 0) / count), min: histogram[0].value, max: histogram.at(-1).value,
    median: count % 2 ? at(mid) : round((at(mid - 1) + at(mid)) / 2) };
}

// The version changes when questions or responses change. A separate identity is assigned at insertion,
// since SQLite can reuse IDs for surveys and questions deleted in the same second.
const RESULTS_CACHE_SIZE = 50, resultsCache = new Map();
function resultsKey(survey) {
  const { identity, version } = one('SELECT results_identity AS identity,results_version AS version FROM surveys WHERE id=?', survey.id);
  return `${identity}:${version}`;
}
export function results(survey) {
  const key = resultsKey(survey), hit = resultsCache.get(survey.id);
  if (hit?.key === key) { resultsCache.delete(survey.id); resultsCache.set(survey.id, hit); return hit.items; }
  const items = computeResults(survey);
  resultsCache.set(survey.id, { key, items });
  if (resultsCache.size > RESULTS_CACHE_SIZE) resultsCache.delete(resultsCache.keys().next().value);
  return items;
}

// Aggregation runs in SQL with GROUP BY over indexed normalized tables.
function computeResults(survey) {
  const id = survey.id;
  const answered = new Map(query('SELECT a.question_id AS id,COUNT(*) AS n FROM answers a JOIN questions q ON q.id=a.question_id WHERE q.survey_id=? GROUP BY a.question_id', id).map(r => [r.id, r.n]));
  const chosen = new Map(query('SELECT ao.option_id AS id,COUNT(*) AS n FROM answer_options ao JOIN options o ON o.id=ao.option_id JOIN questions q ON q.id=o.question_id WHERE q.survey_id=? GROUP BY ao.option_id', id).map(r => [r.id, r.n]));
  const scores = new Map(query('SELECT s.row_id,s.value,COUNT(*) AS n FROM answer_scores s JOIN rating_rows r ON r.id=s.row_id JOIN questions q ON q.id=r.question_id WHERE q.survey_id=? GROUP BY s.row_id,s.value', id).map(r => [`${r.row_id}:${r.value}`, r.n]));
  const texts = groupBy(query('SELECT a.question_id,a.text FROM answers a JOIN questions q ON q.id=a.question_id WHERE q.survey_id=? AND a.text IS NOT NULL ORDER BY a.id DESC', id), 'question_id');
  const numbers = groupBy(query('SELECT a.question_id,a.number AS value,COUNT(*) AS n FROM answers a JOIN questions q ON q.id=a.question_id WHERE q.survey_id=? AND a.number IS NOT NULL GROUP BY a.question_id,a.number ORDER BY a.question_id,a.number', id), 'question_id');
  // Short numeric answers are also listed one by one, newest first; only those questions need the raw rows.
  const shortNumbers = survey.questions.some(q => q.type === 'short' && q.format === 'number')
    ? groupBy(query("SELECT a.question_id,a.number FROM answers a JOIN questions q ON q.id=a.question_id WHERE q.survey_id=? AND q.type='short' AND a.number IS NOT NULL ORDER BY a.id DESC", id), 'question_id') : new Map();
  return survey.questions.map(q => {
    const own = (texts.get(q.id) ?? []).map(t => t.text), histogram = numbers.get(q.id) ?? [];
    const item = { ...q, answered: answered.get(q.id) ?? 0, matrix: [], counts: q.options.map(o => ({ ...o, count: chosen.get(o.id) ?? 0 })),
      texts: [], other: null, stats: null, distribution: [], nps: null,
      // A conditional question was shown exactly to the respondents who picked its source option.
      shown: q.showIf ? chosen.get(q.showIf.optionId) ?? 0 : null };
    if (q.type === 'rating') item.matrix = q.rating.rows.map((label, i) => {
      const counts = q.rating.labels.map((l, j) => ({ id: j + 1, label: l, count: scores.get(`${q.rowIds[i]}:${j + 1}`) ?? 0 }));
      return { label, answered: counts.reduce((sum, c) => sum + c.count, 0), counts };
    });
    if (CHOICE.includes(q.type) && q.allowOther) item.other = { count: own.length, texts: own };
    if (q.type === 'textarea' || (q.type === 'short' && q.format !== 'number')) item.texts = own;
    if (isNumeric(q)) { item.stats = numberStats(histogram); if (q.type === 'short') item.texts = (shortNumbers.get(q.id) ?? []).map(n => String(n.number)); }
    if (q.type === 'scale') {
      item.distribution = Array.from({ length: q.maxValue - q.minValue + 1 }, (_, k) => q.minValue + k).map(value => ({ value, count: histogram.find(h => h.value === value)?.n ?? 0 }));
      // Net Promoter Score is defined only for the classic 0–10 scale: share of 9–10 minus share of 0–6.
      const total = histogram.reduce((sum, h) => sum + h.n, 0), share = test => histogram.filter(h => test(h.value)).reduce((sum, h) => sum + h.n, 0);
      if (q.minValue === 0 && q.maxValue === 10 && total) item.nps = Math.round((share(v => v >= 9) - share(v => v <= 6)) / total * 100);
    }
    return item;
  });
}
// Results anyone may see when the author allows it: aggregates only, never free-text answers.
export function publicSummary(survey) {
  return { survey: { id: survey.id, title: survey.title, description: survey.description, author: survey.author, category: survey.category, responseCount: survey.responseCount },
    results: results(survey).filter(q => q.type !== 'section').map(q => ({ ...q, texts: [], other: q.other ? { count: q.other.count, texts: [] } : null })) };
}

export function resultsCsv(survey, items) {
  const rows = [['Вопрос', 'Строка таблицы', 'Ответ / вариант', 'Количество']];
  for (const q of items) {
    if (q.type === 'section') continue;
    for (const row of q.matrix) for (const c of row.counts) rows.push([q.title, row.label, c.label, c.count]);
    for (const o of q.counts) rows.push([q.title, '', o.label, o.count]);
    if (q.other) { rows.push([q.title, '', 'Другое (свой вариант)', q.other.count]); for (const t of q.other.texts) rows.push([q.title, '', 'Другое: ' + t, 1]); }
    for (const d of q.distribution) rows.push([q.title, '', d.value, d.count]);
    if (q.stats) rows.push([q.title, '', 'Среднее', q.stats.avg], [q.title, '', 'Медиана', q.stats.median]);
    if (q.nps !== null) rows.push([q.title, '', 'NPS', q.nps]);
    if (q.type !== 'scale') for (const t of q.texts) rows.push([q.title, '', t, 1]);
  }
  return rows;
}

// Individual questionnaires are rebuilt into the same value format that POST /responses accepts.
function hydrate(survey, responses) {
  if (!responses.length) return [];
  const ids = responses.map(r => r.id), marks = ids.map(() => '?').join(',');
  const answers = query(`SELECT id,response_id,question_id,text,number FROM answers WHERE response_id IN (${marks})`, ...ids);
  const choices = groupBy(query(`SELECT ao.answer_id,ao.option_id FROM answer_options ao JOIN answers a ON a.id=ao.answer_id JOIN options o ON o.id=ao.option_id WHERE a.response_id IN (${marks}) ORDER BY o.position`, ...ids), 'answer_id');
  const scores = groupBy(query(`SELECT s.answer_id,s.row_id,s.value FROM answer_scores s JOIN answers a ON a.id=s.answer_id WHERE a.response_id IN (${marks})`, ...ids), 'answer_id');
  const byResponse = groupBy(answers, 'response_id'), questions = new Map(survey.questions.map(q => [q.id, q]));
  return responses.map(r => {
    const values = {};
    for (const a of byResponse.get(r.id) ?? []) {
      const q = questions.get(a.question_id); if (!q) continue;
      if (CHOICE.includes(q.type)) {
        const picked = (choices.get(a.id) ?? []).map(c => c.option_id);
        values[q.id] = a.text ? { choices: picked, other: a.text } : q.type === 'checkbox' ? picked : picked[0] ?? null;
      } else if (isNumeric(q)) values[q.id] = a.number;
      else if (q.type === 'rating') values[q.id] = Object.fromEntries((scores.get(a.id) ?? []).map(s => [q.rowIds.indexOf(s.row_id), s.value]).sort((x, y) => x[0] - y[0]));
      else values[q.id] = a.text;
    }
    return { id: r.id, created: r.created, answers: values };
  });
}
export function listResponses(survey, { page = 1, limit = 20 }) {
  const total = one('SELECT COUNT(*) AS n FROM responses WHERE survey_id=?', survey.id).n;
  const items = hydrate(survey, query('SELECT id,created FROM responses WHERE survey_id=? ORDER BY id DESC LIMIT ? OFFSET ?', survey.id, limit, (page - 1) * limit));
  return { items, total, page, pages: Math.ceil(total / limit) };
}
export function getResponse(survey, rid) {
  const item = hydrate(survey, query('SELECT id,created FROM responses WHERE id=? AND survey_id=?', rid, survey.id))[0];
  if (!item) fail('Анкета не найдена.', 404);
  return item;
}
export const deleteResponse = (survey, rid) => { if (!run('DELETE FROM responses WHERE id=? AND survey_id=?', rid, survey.id).changes) fail('Анкета не найдена.', 404); };

// One row per questionnaire; a rating table expands into one column per row, sections have no column.
export function responsesCsv(survey, items) {
  const columns = survey.questions.filter(q => q.type !== 'section').flatMap(q => q.type === 'rating' ? q.rating.rows.map((row, i) => ({ q, i, title: `${q.title} — ${row}` })) : [{ q, title: q.title }]);
  const label = (q, id) => q.options.find(o => o.id === id)?.label ?? '';
  return [['Анкета', 'Дата (UTC)', ...columns.map(c => c.title)], ...items.map(r => [r.id, r.created, ...columns.map(({ q, i }) => {
    const v = r.answers[q.id]; if (v == null) return '';
    if (CHOICE.includes(q.type)) return [...choicesOf(v).map(id => label(q, id)), ...(v.other ? ['Другое: ' + v.other] : [])].join('; ');
    if (q.type === 'rating') return v[i] ? q.rating.labels[v[i] - 1] : '';
    return v;
  })])];
}

export function copySurvey(survey, ownerId) {
  const input = validateSurvey({ ...survey, title: survey.title.slice(0, 150) + ' (копия)', category: survey.categorySlug, closesAt: null });
  return createSurvey(ownerId, input);
}
