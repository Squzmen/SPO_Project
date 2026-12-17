# Развёртывание и эксплуатация (ПЗ №7–8, №13–14)

Подготовлены локальный запуск, Docker-образ, Compose-профили для HTTPS-прокси и мониторинга, а также скрипты настройки сервера и резервного копирования. Владелец не предоставил публичный сервер, домен и облачную учётную запись, поэтому **внешнее развёртывание не выполнялось**. Ниже описано, как его выполнить и проверить.

## Выбор инфраструктуры

| Вариант | Плюсы | Минусы | Решение |
|---|---|---|---|
| Виртуальная машина без контейнеров (systemd) | Минимум слоёв | Ручная установка Node.js, нет изоляции, сложнее повторить | Запасной вариант |
| **VM + Docker Compose** | Воспроизводимый образ, изоляция, профили прокси и мониторинга, перенос между провайдерами | Нужен Docker на хосте | **Выбрано** |
| PaaS / serverless | Нет администрирования ОС | SQLite требует постоянного диска и одного экземпляра; функции без состояния не подходят | Не подходит без смены БД (см. [ARCHITECTURE.md](ARCHITECTURE.md)) |
| Kubernetes | Масштабирование, самовосстановление | Избыточно для одного процесса с SQLite | Не нужно на текущем масштабе |

Минимальная VM: 1 vCPU, 1 ГБ RAM, 10 ГБ SSD, Ubuntu 22.04/24.04 LTS. Нагрузочный замер (см. [TESTING.md](TESTING.md)) показывает больше 1000 запросов/с на чтение на одном ядре ноутбука, чего хватает с большим запасом.

## Локальное окружение

`npm start` запускает один процесс на 127.0.0.1:3000. При чистом запуске миграции создают `data/app.db` со схемой v6. Если база уже есть, перед обновлением схемы создаётся копия в `data/backups/`. Рабочий файл и копии находятся вне Git и Docker-образа. Другой порт в PowerShell задаётся через `$env:PORT='3001'`.

## Переменные окружения

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `PORT`, `HOST` | `3000`, `127.0.0.1` (в Docker `0.0.0.0`) | Адрес прослушивания |
| `DB_PATH` | `data/app.db` | Файл SQLite |
| `APP_ORIGIN` | `http://<Host>` | Разрешённый Origin для изменяющих запросов; в production — точный `https://домен` |
| `COOKIE_SECURE` | `false` | `true` — cookie только по HTTPS и заголовок HSTS |
| `CORS_ORIGINS` | пусто | Через запятую — источники, которым разрешено вызывать API с Bearer-токеном |
| `METRICS_TOKEN` / `METRICS_TOKEN_FILE` | пусто | Токен для `/api/v1/metrics`; без него метрики доступны только с localhost |
| `RATE_LIMIT_AUTH`, `RATE_LIMIT_CREATE`, `RATE_LIMIT_RESPONSES` | 15, 30, 30 | Лимиты в минуту |
| `TRUST_PROXY` | `false` | `true` (или список адресов прокси) — IP клиента берётся из последней записи `X-Forwarded-For`. Включать только когда порт приложения недоступен снаружи, иначе клиент подделает адрес |
| `DEV_LOGIN` | `off` | `on` включает панель входа и тестовые аккаунты в демобазе |
| `SIMULATED_RESET` | включено; в Compose `off` | Имитация восстановления пароля без письма — на сервере это дыра, держите выключенной |
| `ANALYTICS_ENABLED` | `off` | `on` включает сбор тестовых событий локальной аналитики |
| `LOG_PATH` | в Compose `/app/logs/app.log` | Файл структурированных логов для Filebeat, до 5 МиБ на файл и одна ротация |
| `NODE_ENV` | — | `test` отключает журнал запросов |

## Docker Compose

Перед первым запуском создайте локальный секрет метрик. Сохраните существующий файл, если он уже есть.

```bash
node -e "require('fs').writeFileSync('deploy/metrics_token',require('crypto').randomBytes(32).toString('base64url'),{flag:'wx'})"
docker compose up -d --build --wait
docker compose --profile monitoring --profile logging up -d --wait
```

Приложение открывается на `http://localhost:3000`, Prometheus на `http://localhost:9090`, Kibana на `http://localhost:5601`. При занятых портах задайте `APP_PORT`, `PROMETHEUS_PORT` или `KIBANA_PORT`. Elasticsearch и Filebeat доступны внутри сети Compose. Node Exporter показывает CPU, память и нагрузку Linux-окружения Docker. На Docker Desktop это показатели Linux-VM.

В Kibana в **Stack Management → Data Views** создайте представление `filebeat-*` с временным полем `@timestamp`. В **Discover** используйте фильтры `opros.requestId : "<UUID>"` и `opros.event : "app_started" or opros.event : "app_stopped"`. Включение профиля `logging` загружает Elasticsearch, Kibana и Filebeat. [Filebeat в Docker](https://www.elastic.co/docs/reference/beats/filebeat/running-on-docker)

Команда `npm run test:docker` собирает образ и проверяет старт, повторный запуск и восстановление в отдельном Compose-проекте. Для проверки сбора метрик, правил оповещения и поиска в Kibana запустите её с `VERIFY_OBSERVABILITY=1`.

Как защищён контейнер приложения:

- работает от пользователя `node` с файловой системой только для чтения (`read_only`, `/tmp` в tmpfs);
- все capabilities сброшены, `no-new-privileges`;
- данные лежат в томе `survey-data`;
- есть healthcheck по `/api/v1/health`, `restart: unless-stopped` и мягкая остановка: SIGTERM дожидается завершения запросов, `stop_grace_period: 15s`;
- журнал ротируется: 3 файла по 10 МБ.

Метрики проходят только внутри сети Docker: Caddy отвечает 404 на `/api/v1/metrics`.

## Настройка публичного сервера

Скрипт [deploy/setup-server.sh](../deploy/setup-server.sh) идемпотентно выполняет шаги из ТЗ:

```bash
DOMAIN=survey.example.com ADMIN_IP=203.0.113.10 REPO_URL=https://github.com/<владелец>/<репозиторий>.git sudo -E bash setup-server.sh
```

1. **ОС и обновления:** `apt upgrade`, `unattended-upgrades` для автоматических обновлений безопасности.
2. **Зависимости:** Docker Engine и Compose из официального репозитория Docker.
3. **Пользователь и права:** отдельный пользователь `opros` без пароля в группе docker; каталог `/opt/opros` с правами 750; `.env` с правами 600.
4. **Брандмауэр (ufw):** входящие запрещены, кроме 80/443 и SSH (только с `ADMIN_IP`, если он задан). Порт 3000 открыт только на 127.0.0.1.
5. **SSH:** вход только по ключам, root без пароля; fail2ban.
6. **Секреты:** `deploy/metrics_token`, `.env` с `APP_ORIGIN=https://DOMAIN` и `COOKIE_SECURE=true`.
7. **Резервные копии:** cron ежедневно в 03:30 запускает [deploy/backup.sh](../deploy/backup.sh).

Затем от имени `opros` поднимаются все профили: `docker compose --profile proxy --profile monitoring up -d --build`. **SSL:** Caddy сам выпускает и продлевает сертификат Let's Encrypt, перенаправляет HTTP на HTTPS и добавляет HSTS ([deploy/Caddyfile](../deploy/Caddyfile)). Для этого A-запись домена должна указывать на сервер.

## Проверка после деплоя

```bash
BASE_URL=https://survey.example.com npm run test:smoke                  # только чтение
BASE_URL=https://survey.example.com SMOKE_WRITE=1 npm run test:smoke    # полный цикл с временным аккаунтом
```

[tests/smoke.js](../tests/smoke.js) проверяет:

- health и версию схемы;
- заголовки безопасности и HSTS;
- `openapi.json`;
- категории в JSON, XML и CSV;
- каталог с `Link` и `X-Total-Count`;
- опрос и ответ 304 по ETag;
- ошибки 404, 405, 410, 401 в формате problem+json;
- блокировку чужого Origin.

С `SMOKE_WRITE=1` скрипт дополнительно регистрирует временный аккаунт, создаёт и публикует опрос, отправляет анонимную анкету, выпускает токен, читает им результаты и удаляет аккаунт со всеми данными. Код выхода 1 означает, что какая-то проверка не прошла. Тот же скрипт подходит для CI после выкладки.

## Мониторинг

| Что | Где | Реакция |
|---|---|---|
| Доступность приложения и БД | `/api/v1/health` (503 при ошибке БД); Docker healthcheck каждые 30 с; `docker compose ps` | `restart` перезапускает упавший процесс; статус unhealthy виден в `ps` |
| Метрики | `/api/v1/metrics`: запросы, статусы, длительность, CPU и память процесса, SQLite и размер БД. Node Exporter: CPU, память и нагрузка ОС | Prometheus хранит 15 дней, интерфейс на `127.0.0.1:9090` |
| Оповещения | [deploy/alerts.yml](../deploy/alerts.yml): приложение недоступно > 2 мин, 5xx > 3/мин, < 95% запросов быстрее 500 мс, всплеск 429 (подбор паролей, спам), БД > 1 ГБ | Состояние оповещений видно в Prometheus. Получателей (Alertmanager, Telegram, почта) задаёт владелец |
| Журнал приложения | `docker compose logs -f app` и профиль `logging`: JSON-события жизненного цикла, запросов, ошибок БД/API и безопасности | Поля `opros.requestId`, `opros.event`, `opros.route`, `opros.status` доступны для фильтрации в Kibana |
| Журнал безопасности | Профиль → «Журнал безопасности»; `GET /users/me/events` | Пользователь видит входы, неудачные попытки, блокировку, токены |
| Внешняя проверка | Любой uptime-сервис на `https://домен/api/v1/health` раз в минуту | Ловит недоступность всего сервера, которую внутренний Prometheus не увидит |

Метрики и журнал не содержат тел запросов, query-строк, cookie, токенов и IP.

## Резервные копии и восстановление

`deploy/backup.sh` создаёт снимок работающей БД через `VACUUM INTO`, открывает полученную копию для `integrity_check` и `foreign_key_check`, затем сохраняет её в `./backups` на хосте. Копии старше 14 дней удаляются.

Команды для локального восстановления в новый файл:

```bash
node tools/database-backup.js backup data/app.db data/snapshot.db
node tools/database-backup.js verify data/snapshot.db
node tools/database-backup.js restore data/snapshot.db data/restored.db
DB_PATH=data/restored.db PORT=3001 npm start
```

Запуск приложения из восстановленной копии в отдельном контейнере и томе проверяет `npm run test:docker`. Утилита восстановления требует свободный целевой путь, чтобы сохранить исходную рабочую БД.

## Обновление

1. `npm test` локально.
2. `bash deploy/backup.sh`.
3. `git pull && docker compose up -d --build`.
4. `npm run test:smoke`.

Миграции схемы выполняются автоматически при запуске; перед перестройкой таблиц приложение само сохраняет копию в томе (`/app/data/backups`). Откат: остановить, вернуть копию, запустить предыдущий образ.

## Ограничения

- Один процесс и SQLite: горизонтальное масштабирование не предусмотрено. Лимиты частоты считаются в памяти процесса.
- За Caddy приложение видит IP прокси. Скрипт настройки сервера записывает `TRUST_PROXY=true` в `.env`, и лимиты считаются по реальному адресу клиента из `X-Forwarded-For`. Caddy перезаписывает этот заголовок, а порт 3000 открыт только на 127.0.0.1, поэтому подделать адрес нельзя.
- Серверные действия приведены для справки. Критерии и результаты текущего локального этапа приведены в [TESTING.md](TESTING.md).
