// OpenAPI 3.1 description assembled from the route table, so documentation cannot miss an endpoint.
import { STATUS_CODES } from 'node:http';
import { responseExamples, requestBodies, exampleRequest } from './api-examples.js';
import { actions, devices, feedbackTypes, screens } from './engagement.js';

const ref = name => ({ $ref: `#/components/schemas/${name}` });
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const integer = (description, extra = {}) => ({ type: 'integer', description, ...extra });
const page = name => ({ type: 'object', required: ['items', 'total', 'page', 'pages'], properties: { items: { type: 'array', items: ref(name) }, total: integer('Всего элементов'), page: integer('Текущая страница'), pages: integer('Всего страниц') } });
const list = name => ({ type: 'object', properties: { items: { type: 'array', items: ref(name) }, total: { type: 'integer' } } });
const queryParam = (name, description, schema = { type: 'string' }) => ({ name, in: 'query', description, schema });

const schemas = {
  Problem: { type: 'object', description: 'Ошибка в формате RFC 9457 (application/problem+json)', properties: { type: str('Всегда about:blank'), title: str('Текст статуса HTTP'), status: integer('Код HTTP'), detail: str('Сообщение для пользователя'), instance: str('Путь запроса'), requestId: str('Идентификатор запроса для поиска в журнале'), code: str('Машинный код ошибки (если есть)'), questionId: integer('Вопрос, к которому относится ошибка проверки ответа') } },
  User: { type: 'object', properties: { id: integer('ID'), name: str('Имя'), email: str('Email', { format: 'email' }), role: { enum: ['user', 'admin'] } } },
  AdminUser: { allOf: [ref('User'), { type: 'object', properties: { blocked: { type: 'boolean' }, created: { type: ['string', 'null'] }, surveys: { type: 'integer' } } }] },
  Session: { type: 'object', properties: { user: { oneOf: [ref('User'), { type: 'null' }] }, via: { enum: ['session', 'token', null], description: 'Способ аутентификации' } } },
  Category: { type: 'object', properties: { id: integer('ID'), slug: str('Код'), name: str('Название') } },
  SurveySummary: { type: 'object', properties: { id: integer('ID'), owner_id: integer('ID автора'), title: str('Название'), description: str('Описание'), category: str('Название категории'), categorySlug: str('Код категории'), status: { enum: ['draft', 'published', 'closed'] }, created: str('Создан, UTC'), updated: str('Изменён, UTC'), author: str('Имя автора'), questionCount: integer('Вопросов'), responseCount: integer('Анкет'),
    purpose: str('Цель сбора данных (показывается участникам)'), responseMode: { enum: ['anonymous', 'browser', 'account'], description: 'anonymous — без ограничений; browser — один ответ с браузера; account — только вошедшие, один ответ на аккаунт' },
    closesAt: { type: ['string', 'null'], format: 'date-time', description: 'Окончание приёма ответов' }, maxResponses: { type: ['integer', 'null'], description: 'Лимит анкет' },
    hiddenReason: { type: ['string', 'null'], description: 'Причина скрытия модератором (видят автор и администратор)' },
    thanksMessage: str('Сообщение после отправки'), publicResults: { type: 'boolean' }, acceptingResponses: { type: 'boolean' }, closedReason: { enum: [null, 'draft', 'closed', 'deadline', 'limit', 'hidden'] } } },
  Question: { type: 'object', properties: { id: integer('ID'), title: str('Текст вопроса или заголовок раздела'), hint: str('Пояснение под вопросом'), type: ref('QuestionType'), required: { type: 'boolean' }, position: integer('Порядок с 0'),
    options: { type: 'array', items: { type: 'object', properties: { id: integer('ID варианта'), label: str('Текст варианта') } } }, rating: { oneOf: [ref('RatingConfig'), { type: 'null' }] },
    allowOther: { type: 'boolean', description: 'Вариант «Другое» со своим ответом' }, shuffle: { type: 'boolean', description: 'Перемешивать варианты для каждого участника' },
    minChoices: { type: ['integer', 'null'] }, maxChoices: { type: ['integer', 'null'] }, format: { enum: [null, 'text', 'number', 'email', 'date'] },
    minValue: { type: ['number', 'null'] }, maxValue: { type: ['number', 'null'] }, minLabel: { type: ['string', 'null'] }, maxLabel: { type: ['string', 'null'] },
    showIf: { type: ['object', 'null'], description: 'Показывать, только если в предыдущем вопросе выбран вариант', properties: { questionId: { type: 'integer' }, optionId: { type: 'integer' } } } } },
  QuestionType: { enum: ['radio', 'checkbox', 'select', 'textarea', 'short', 'scale', 'rating', 'section'], description: 'radio — один вариант; checkbox — несколько; select — выпадающий список; textarea — развёрнутый ответ; short — короткий ответ с форматом; scale — шкала 0/1…N; rating — таблица оценок; section — раздел (новая страница), без ответа' },
  RatingConfig: { type: 'object', required: ['labels', 'rows'], properties: { labels: { type: 'array', minItems: 2, maxItems: 10, items: { type: 'string', maxLength: 80 }, description: 'Подписи столбцов шкалы' }, rows: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', maxLength: 300 }, description: 'Строки-вопросы' } } },
  Survey: { allOf: [ref('SurveySummary'), { type: 'object', properties: { questions: { type: 'array', items: ref('Question') },
    viewer: { type: 'object', description: 'Только в GET /surveys/{id}', properties: { answered: { type: 'boolean', description: 'Текущий участник уже ответил (режимы browser и account)' }, needsLogin: { type: 'boolean' } } } } }] },
  QuestionInput: { type: 'object', required: ['title', 'type'], properties: { title: str('Текст вопроса', { maxLength: 500 }), hint: str('Пояснение', { maxLength: 300 }), type: ref('QuestionType'), required: { type: 'boolean' },
    options: { type: 'array', minItems: 2, maxItems: 30, items: { type: 'string', maxLength: 300 }, description: 'Для radio, checkbox, select' }, rating: ref('RatingConfig'),
    allowOther: { type: 'boolean' }, shuffle: { type: 'boolean' }, minChoices: { type: 'integer', minimum: 1, description: 'Только checkbox' }, maxChoices: { type: 'integer', minimum: 1, description: 'Только checkbox' },
    format: { enum: ['text', 'number', 'email', 'date'], default: 'text', description: 'Только short' }, minValue: { type: 'number', description: 'short/number — нижняя граница; scale — 0 или 1 (по умолчанию 0)' },
    maxValue: { type: 'number', description: 'short/number — верхняя граница; scale — 2…10 (по умолчанию 10)' }, minLabel: { type: 'string', maxLength: 80, description: 'scale — подпись начала' }, maxLabel: { type: 'string', maxLength: 80, description: 'scale — подпись конца' },
    showIf: { type: 'object', description: 'Индексы {question, option} предыдущего вопроса с выбором и его варианта, либо {questionId, optionId} как в GET', properties: { question: { type: 'integer' }, option: { type: 'integer' } } } } },
  SurveyInput: { type: 'object', required: ['title', 'category', 'questions'], properties: { title: str('Название', { maxLength: 160 }), description: str('Описание', { maxLength: 2000 }), category: str('Название или код категории'), questions: { type: 'array', minItems: 1, maxItems: 50, items: ref('QuestionInput') },
    purpose: str('Цель сбора данных', { maxLength: 500 }), responseMode: { enum: ['anonymous', 'browser', 'account'], default: 'anonymous' },
    closesAt: { type: ['string', 'null'], format: 'date-time', description: 'В будущем' }, maxResponses: { type: ['integer', 'null'], minimum: 1, maximum: 100000 },
    thanksMessage: str('Сообщение участнику после отправки', { maxLength: 500 }), publicResults: { type: 'boolean', description: 'Открыть сводку без текстовых ответов всем' } },
    example: { title: 'Как вы учитесь?', description: 'Расскажите о своих привычках', category: 'education', questions: [{ title: 'Какой формат удобнее?', type: 'radio', required: true, options: ['Онлайн', 'Очно'] }, { title: 'Оцените опыт', type: 'rating', required: true, rating: { labels: ['Плохо', 'Нормально', 'Отлично'], rows: ['Содержание', 'Практика'] } }] } },
  SurveyPatch: { type: 'object', minProperties: 1, properties: { status: { enum: ['draft', 'published', 'closed'] }, title: { type: 'string', maxLength: 160 }, description: { type: 'string', maxLength: 2000 }, category: { type: 'string' },
    purpose: { type: 'string', maxLength: 500 }, responseMode: { enum: ['anonymous', 'browser', 'account'] }, closesAt: { type: ['string', 'null'], format: 'date-time' }, maxResponses: { type: ['integer', 'null'] } }, example: { status: 'published', closesAt: '2026-12-31T20:59:00.000Z', maxResponses: 100 } },
  AnswersInput: { type: 'object', required: ['answers'], properties: { answers: { type: 'object', description: 'Ключ — ID вопроса. radio/select: ID варианта; checkbox: массив ID; со своим вариантом — {choices:[ID], other:"текст"}; textarea: строка до 5000; short: строка до 300 или число (format=number); scale: целое в границах шкалы; rating: {индекс строки: номер столбца от 1}. Ответы на скрытые условием вопросы и разделы игнорируются.', additionalProperties: true } },
    example: { answers: { 1: 2, 2: [3, 4], 3: 'Больше практики', 4: { 0: 3, 1: 2 }, 5: { choices: [], other: 'Свой вариант' }, 6: 9 } } },
  ResponseItem: { type: 'object', properties: { id: integer('ID анкеты'), created: str('Дата, UTC'), answers: { type: 'object', additionalProperties: true, description: 'Ответы в том же формате, что и при отправке' } } },
  QuestionResult: { allOf: [ref('Question'), { type: 'object', properties: { answered: integer('Анкет с ответом'), counts: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, label: { type: 'string' }, count: { type: 'integer' } } } }, matrix: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, answered: { type: 'integer' }, counts: { type: 'array', items: { type: 'object' } } } } }, texts: { type: 'array', items: { type: 'string' } },
    other: { type: ['object', 'null'], properties: { count: { type: 'integer' }, texts: { type: 'array', items: { type: 'string' } } } },
    stats: { type: ['object', 'null'], description: 'Для чисел и шкал', properties: { count: { type: 'integer' }, avg: { type: 'number' }, median: { type: 'number' }, min: { type: 'number' }, max: { type: 'number' } } },
    distribution: { type: 'array', items: { type: 'object', properties: { value: { type: 'integer' }, count: { type: 'integer' } } } },
    nps: { type: ['integer', 'null'], description: 'Net Promoter Score для шкалы 0–10' }, shown: { type: ['integer', 'null'], description: 'Сколько анкет видели вопрос с условием' } } }] },
  Results: { type: 'object', properties: { survey: ref('Survey'), results: { type: 'array', items: ref('QuestionResult') } } },
  Token: { type: 'object', properties: { id: integer('ID'), name: str('Название'), prefix: str('Первые символы для опознания'), scopes: { type: 'array', items: { enum: ['surveys:read', 'surveys:write', 'results:read'] } }, created: str('Создан', { format: 'date-time' }), expires: str('Истекает', { format: 'date-time' }), lastUsed: { type: ['string', 'null'], format: 'date-time' }, expired: { type: 'boolean' }, token: str('Значение токена — только в ответе на создание') } },
  Event: { type: 'object', properties: { id: { type: 'integer' }, event: { enum: ['register', 'login', 'login_failed', 'account_locked', 'logout', 'profile_updated', 'password_changed', 'token_created', 'token_revoked', 'survey_deleted', 'password_reset', 'account_blocked', 'account_unblocked', 'role_changed', 'survey_hidden', 'survey_unhidden', 'survey_deleted_by_admin', 'admin_action'] }, detail: { type: ['string', 'null'] }, created: { type: 'string' } } },
  Feedback: { type: 'object', properties: { id: integer('ID обращения'), type: { enum: feedbackTypes }, message: str('Текст обращения'), created: str('Дата, UTC') } },
};

function body(schema, example, jsonOnly = false) {
  const model = typeof schema === 'string' ? ref(schema) : schema;
  return { required: true, content: {
    'application/json': { schema: model, ...(example ? { example } : {}) },
    ...(jsonOnly ? {} : { 'application/x-www-form-urlencoded': { schema: model } }),
  } };
}
const credentials = { type: 'object', required: ['email', 'password'], properties: { email: { type: 'string', format: 'email' }, password: { type: 'string', minLength: 8, maxLength: 128 } } };
const paging = [queryParam('page', 'Номер страницы с 1', { type: 'integer', minimum: 1, default: 1 })];
const counted = (field, values) => ({ type: 'array', items: { type: 'object', properties: { [field]: { enum: values }, count: integer('Количество') } } });
const enabled = { type: 'boolean' };

// Request bodies, parameters and success responses per endpoint; errors are added generically.
const details = {
  'GET /': { ok: { schema: { type: 'object' } } },
  'GET /health': { ok: { schema: { type: 'object', properties: { status: { enum: ['ok', 'error'] }, version: { type: 'string' }, schemaVersion: { type: 'integer' }, uptime: { type: 'integer' }, checks: { type: 'object' } } } }, extra: { 503: 'БД недоступна' } },
  'GET /openapi.json': { ok: { schema: { type: 'object' } } },
  'GET /metrics': { ok: { text: 'Текст в формате Prometheus 0.0.4' }, security: [{ metricsToken: [] }], note: 'Если METRICS_TOKEN не задан, доступ только с localhost.' },
  'GET /categories': { ok: { schema: list('Category') } },
  'GET /analytics/config': { ok: { schema: { type: 'object', properties: { enabled } } } },
  'POST /analytics/events': {
    body: body({ type: 'object', required: ['session', 'device', 'duration', 'kind', 'screen'], properties: {
      session: str('Случайный UUID сеанса', { format: 'uuid' }), device: { enum: devices },
      duration: integer('Активное время, секунды', { minimum: 0, maximum: 43200 }),
      kind: { enum: ['view', 'action', 'error', 'heartbeat'] }, screen: { enum: screens }, action: { enum: actions },
    } }, { session: '2ae75227-19da-4338-9981-ef02702b493a', device: 'desktop', duration: 1, kind: 'view', screen: 'catalog' }, true),
    ok: { status: 204 }, extra: { 403: 'Недопустимый источник', 404: 'Сбор отключён', 429: 'Превышена частота отправки' },
  },
  'POST /feedback': {
    body: body({ type: 'object', required: ['type', 'message'], properties: { type: { enum: feedbackTypes }, message: str('Сообщение', { minLength: 10, maxLength: 2000 }) } },
      { type: 'suggestion', message: 'Добавьте фильтр по дате.' }, true),
    ok: { status: 201, schema: { type: 'object', properties: { id: integer('ID обращения') } } },
    extra: { 403: 'Недопустимый источник', 429: 'Превышена частота отправки' },
  },
  'GET /admin/feedback': { params: [queryParam('type', 'Тип обращения', { enum: feedbackTypes }), ...paging,
    queryParam('limit', 'Размер страницы', { type: 'integer', minimum: 1, maximum: 100, default: 20 })],
    ok: { schema: page('Feedback'), headers: ['Link', 'X-Total-Count'] }, extra: { 400: 'Неизвестный тип обращения' } },
  'GET /admin/analytics': { params: [queryParam('days', 'Период, дней', { type: 'integer', minimum: 1, maximum: 30, default: 7 })],
    ok: { schema: { type: 'object', properties: { enabled, days: integer('Период'), sessions: integer('Сеансы'), avgDuration: integer('Среднее активное время в секундах'),
      devices: counted('device', devices), screens: counted('screen', screens), actions: counted('action', actions), errors: counted('screen', screens) } } },
    extra: { 400: 'Недопустимый период' } },
  'GET /session': { ok: { schema: ref('Session') } },
  'POST /session': { body: body(credentials, { email: 'you@example.com', password: 'надёжная-фраза-42' }), ok: { status: 201, schema: ref('Session') }, extra: { 401: 'Неверный email или пароль', 429: 'Лимит запросов или временная блокировка после 5 ошибок' } },
  'DELETE /session': { ok: { status: 204 } },
  'POST /users': { body: body({ ...credentials, required: ['name', 'email', 'password'], properties: { name: { type: 'string', maxLength: 80 }, ...credentials.properties } }), ok: { status: 201, schema: ref('Session') }, extra: { 409: 'Email уже зарегистрирован' } },
  'POST /password-resets': { body: body({ type: 'object', required: ['email', 'newPassword', 'repeatPassword'], properties: { email: { type: 'string', format: 'email' }, newPassword: { type: 'string', minLength: 8, maxLength: 128 }, repeatPassword: { type: 'string' } } }), ok: { status: 204 }, extra: { 404: 'Аккаунт не найден или восстановление отключено (SIMULATED_RESET=off)' }, note: 'Учебная имитация: письмо не отправляется, владение email не проверяется. Все сессии аккаунта завершаются.' },
  'GET /admin/stats': { ok: { schema: { type: 'object', properties: { users: { type: 'integer' }, admins: { type: 'integer' }, blocked: { type: 'integer' }, surveys: { type: 'integer' }, hidden: { type: 'integer' }, responses: { type: 'integer' } } } } },
  'GET /admin/users': { params: [queryParam('q', 'Подстрока имени или email'), ...paging, queryParam('limit', 'Размер страницы', { type: 'integer', minimum: 1, maximum: 100, default: 20 })], ok: { schema: page('AdminUser'), headers: ['Link', 'X-Total-Count'] } },
  'PATCH /admin/users/{userId}': { body: body({ type: 'object', properties: { role: { enum: ['user', 'admin'] }, blocked: { type: 'boolean' } } }, { blocked: true }), ok: { schema: ref('AdminUser') }, extra: { 409: 'Изменение себя или блокировка администратора' }, note: 'Блокировка завершает сессии; опросы пользователя скрываются из каталога, токены перестают работать.' },
  'GET /admin/surveys': { params: [queryParam('q', 'Подстрока названия'), queryParam('filter', 'hidden — только скрытые', { enum: ['hidden'] }), ...paging], ok: { schema: { type: 'object' }, headers: ['Link', 'X-Total-Count'] } },
  'PATCH /admin/surveys/{id}': { body: body({ type: 'object', properties: { hiddenReason: { type: ['string', 'null'], maxLength: 300, description: 'Текст — скрыть; null или пустая строка — вернуть' } } }, { hiddenReason: 'Реклама' }), ok: { schema: ref('Survey') } },
  'GET /users/me': { ok: { schema: { allOf: [ref('User'), { type: 'object', properties: { stats: { type: 'object', properties: { surveys: { type: 'integer' }, responses: { type: 'integer' } } } } }] } } },
  'PATCH /users/me': { body: body({ type: 'object', required: ['name'], properties: { name: { type: 'string', maxLength: 80 } } }), ok: { schema: ref('User') } },
  'DELETE /users/me': { body: body({ type: 'object', required: ['password'], properties: { password: { type: 'string' } } }), ok: { status: 204 } },
  'PUT /users/me/password': { body: body({ type: 'object', required: ['currentPassword', 'newPassword'], properties: { currentPassword: { type: 'string' }, newPassword: { type: 'string', minLength: 8, maxLength: 128 } } }), ok: { status: 204 }, note: 'Остальные сессии пользователя завершаются.' },
  'GET /users/me/tokens': { ok: { schema: list('Token') } },
  'POST /users/me/tokens': { body: body({ type: 'object', required: ['name', 'scopes'], properties: { name: { type: 'string', maxLength: 80 }, scopes: { type: 'array', items: { enum: ['surveys:read', 'surveys:write', 'results:read'] } }, days: { type: 'integer', minimum: 1, maximum: 365, default: 90 } } }, { name: 'Скрипт выгрузки', scopes: ['surveys:read', 'results:read'], days: 30 }), ok: { status: 201, schema: ref('Token') } },
  'DELETE /users/me/tokens/{tokenId}': { ok: { status: 204 } },
  'GET /users/me/events': { ok: { schema: list('Event') } },
  'GET /surveys': { params: [queryParam('q', 'Подстрока названия без учёта регистра'), queryParam('category', 'Название или код категории'), queryParam('sort', 'Порядок', { enum: ['newest', 'oldest', 'popular'], default: 'newest' }), queryParam('owner', 'me — опросы текущего пользователя во всех статусах (право surveys:read)', { enum: ['me'] }), queryParam('status', 'Фильтр статуса вместе с owner=me', { enum: ['draft', 'published', 'closed'] }), ...paging, queryParam('limit', 'Размер страницы', { type: 'integer', minimum: 1, maximum: 100, default: 12 })], ok: { schema: page('SurveySummary'), headers: ['Link', 'X-Total-Count'] } },
  'POST /surveys': { body: body('SurveyInput'), ok: { status: 201, schema: ref('Survey'), headers: ['Location'] } },
  'GET /surveys/{id}': { ok: { schema: ref('Survey'), headers: ['ETag'] }, note: 'Черновик виден только автору; для остальных — 404. Поддерживается If-None-Match.' },
  'PUT /surveys/{id}': { body: body('SurveyInput'), ok: { schema: ref('Survey') }, ifMatch: true, extra: { 409: 'У опроса уже есть ответы' } },
  'PATCH /surveys/{id}': { body: body('SurveyPatch'), ok: { schema: ref('Survey') }, ifMatch: true, note: 'Разрешено и после получения ответов: вопросы при этом не меняются.' },
  'DELETE /surveys/{id}': { ok: { status: 204 }, ifMatch: true },
  'GET /surveys/{id}/questions': { ok: { schema: list('Question') } },
  'POST /surveys/{id}/copies': { ok: { status: 201, schema: ref('Survey'), headers: ['Location'] }, note: 'Копировать можно свой опрос или любой опубликованный/закрытый как шаблон.' },
  'GET /surveys/{id}/responses': { params: [...paging, queryParam('limit', 'Размер страницы; для CSV по умолчанию выгружаются все анкеты', { type: 'integer', minimum: 1, maximum: 100, default: 20 })], ok: { schema: page('ResponseItem'), headers: ['Link', 'X-Total-Count'] } },
  'POST /surveys/{id}/responses': { body: body('AnswersInput'), ok: { status: 201, schema: { type: 'object', properties: { id: { type: 'integer' }, surveyId: { type: 'integer' } } }, headers: ['Location'] }, extra: { 401: 'Режим account: нужен вход', 409: 'Опрос не принимает ответы (закрыт, срок истёк, лимит) или вы уже ответили', 429: 'Больше 30 анкет в минуту с одного адреса' }, note: 'В режиме browser сервер выставляет cookie respondent со случайным значением. Отметка «уже ответил» хранится отдельно от анкет и не связана с ними.' },
  'GET /surveys/{id}/responses/{responseId}': { ok: { schema: ref('ResponseItem') } },
  'DELETE /surveys/{id}/responses/{responseId}': { ok: { status: 204 } },
  'GET /surveys/{id}/results': { ok: { schema: ref('Results') } },
  'GET /surveys/{id}/summary': { ok: { schema: ref('Results') }, extra: { 403: 'Автор не открыл результаты' }, note: 'Доступна всем, если у опроса publicResults=true; иначе только автору. Текстовые ответы и свои варианты не включаются.' },
};

const headerDocs = { Location: 'URL созданного ресурса', ETag: 'Версия представления для If-None-Match / If-Match', Link: 'Ссылки first/prev/next/last (RFC 8288)', 'X-Total-Count': 'Всего элементов' };
const mediaFor = (formats, schema, example) => Object.fromEntries(formats.map(format => [
  { json: 'application/json', xml: 'application/xml', csv: 'text/csv' }[format],
  format === 'csv' ? { schema: { type: 'string' } } : { schema, ...(format === 'json' ? { example } : {}) },
]));
const problemResponse = (status, description) => ({ description, content: { 'application/problem+json': { schema: ref('Problem'),
  example: { type: 'about:blank', title: STATUS_CODES[status], status, detail: description, requestId: '4e39e059-9531-413d-9424-afd420be29ae' } } } });

export function openapi(routes) {
  const paths = {};
  for (const r of routes) {
    const path = r.path.replace(/:(\w+)/g, '{$1}'), d = details[`${r.method} ${path}`] ?? {};
    const parameters = [...[...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'integer' } })), ...(d.params ?? [])];
    if (r.formats.length > 1) parameters.push(queryParam('format', 'Формат ответа вместо заголовка Accept', { enum: r.formats }));
    if (d.ifMatch) parameters.push({ name: 'If-Match', in: 'header', description: 'ETag из GET; при несовпадении — 412', schema: { type: 'string' } });
    const status = d.ok?.status ?? 200;
    const responses = { [status]: status === 204 ? { description: 'Выполнено, тела нет' } : {
      description: 'Успешно', ...(d.ok?.text ? { content: { 'text/plain': { schema: { type: 'string' }, example: responseExamples[r.handler] } } }
        : { content: mediaFor(r.formats, d.ok?.schema ?? { type: 'object' }, responseExamples[r.handler]) }),
      ...(d.ok?.headers ? { headers: Object.fromEntries(d.ok.headers.map(h => [h, { description: headerDocs[h], schema: { type: 'string' } }])) } : {}) } };
    const errors = { 500: 'Внутренняя ошибка сервера' };
    if (d.body) Object.assign(errors, { 400: 'Некорректные данные', 413: 'Слишком большое тело', 415: 'Неподдерживаемый Content-Type' });
    if (r.auth) errors[401] = 'Нужна аутентификация';
    if ((r.auth && r.auth !== 'user') || !['GET', 'HEAD'].includes(r.method)) errors[403] = 'Недостаточно прав или недопустимый источник запроса';
    if (parameters.some(param => param.in === 'path')) errors[404] = 'Ресурс не найден';
    if (d.ifMatch) errors[412] = 'ETag не совпадает: ресурс изменился';
    if (r.formats.length) errors[406] = 'Запрошенный формат недоступен';
    if (r.method === 'GET' && !d.ok?.text) responses[304] = { description: 'Ресурс не изменился, тела нет' };
    for (const [code, description] of Object.entries({ ...errors, ...d.extra })) responses[code] = problemResponse(Number(code), description);
    const security = d.security ?? (['session', 'admin'].includes(r.auth) ? [{ cookieSession: [] }] : r.auth === 'user' ? [{ cookieSession: [] }, { bearerToken: [] }] : r.auth ? [{ cookieSession: [] }, { bearerToken: [r.auth] }] : [{}, { cookieSession: [] }, { bearerToken: [] }]);
    const json = d.body?.content['application/json'];
    const inputSchema = json?.schema.$ref ? schemas[json.schema.$ref.split('/').at(-1)] : json?.schema;
    const payload = requestBodies[r.handler] ?? json?.example ?? inputSchema?.example;
    const requestBody = d.body && { ...d.body, content: { ...d.body.content, 'application/json': { ...json, example: payload } } };
    (paths[path] ??= {})[r.method.toLowerCase()] = {
      tags: [r.tag], summary: r.summary, operationId: r.handler, ...(d.note ? { description: d.note } : {}),
      ...(parameters.length ? { parameters } : {}), ...(requestBody ? { requestBody } : {}), responses, security,
      'x-request-example': exampleRequest(r, path, parameters, payload),
      'x-auth': r.auth ?? 'public', 'x-formats': r.formats,
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Опросник API', version: '1.0.0', description: 'REST API монолитного приложения «Опросник». Ответы — JSON (по умолчанию), XML или CSV через Accept или ?format=. Тела запросов — JSON или application/x-www-form-urlencoded (вложенность через квадратные скобки). Ошибки — RFC 9457.' },
    servers: [{ url: '/api/v1' }],
    tags: [...new Set(routes.map(r => r.tag))].map(name => ({ name })),
    paths,
    components: {
      schemas,
      securitySchemes: {
        cookieSession: { type: 'apiKey', in: 'cookie', name: 'session', description: 'HttpOnly cookie после POST /session или POST /users. Изменяющие запросы требуют JSON или совпадающий Origin.' },
        bearerToken: { type: 'http', scheme: 'bearer', description: 'Токен opr_… из POST /users/me/tokens с правами surveys:read, surveys:write, results:read.' },
        metricsToken: { type: 'http', scheme: 'bearer', description: 'Значение переменной окружения METRICS_TOKEN.' },
      },
    },
  };
}
