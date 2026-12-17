#!/usr/bin/env bash
# Первичная настройка чистого Ubuntu 22.04/24.04 под «Опросник». Запуск от root:
#   DOMAIN=survey.example.com ADMIN_IP=203.0.113.10 REPO_URL=https://github.com/<you>/<repo>.git bash setup-server.sh
# Скрипт идемпотентен: повторный запуск не ломает уже настроенный сервер.
set -euo pipefail
: "${DOMAIN:?Укажите DOMAIN — домен с A-записью на этот сервер}"
APP_USER=${APP_USER:-opros}
APP_DIR=${APP_DIR:-/opt/opros}

echo "== Обновление системы и автоматические обновления безопасности"
apt-get update -y && apt-get upgrade -y
apt-get install -y ca-certificates curl git ufw unattended-upgrades fail2ban
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "== Docker Engine и Compose из официального репозитория"
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -y && apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi

echo "== Отдельный пользователь без пароля, только для приложения"
id "$APP_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$APP_USER"
usermod -aG docker "$APP_USER"
mkdir -p "$APP_DIR" && chown "$APP_USER:$APP_USER" "$APP_DIR" && chmod 750 "$APP_DIR"
if [ -n "${REPO_URL:-}" ] && [ ! -d "$APP_DIR/.git" ]; then sudo -u "$APP_USER" git clone "$REPO_URL" "$APP_DIR"; fi

echo "== Брандмауэр: SSH (ограничить адресом администратора, если задан), HTTP, HTTPS"
ufw default deny incoming
ufw default allow outgoing
if [ -n "${ADMIN_IP:-}" ]; then ufw allow from "$ADMIN_IP" to any port 22 proto tcp; else ufw allow OpenSSH; fi
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

echo "== SSH: только ключи, без входа root по паролю"
sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/; s/^#\?PermitRootLogin .*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
systemctl reload ssh || systemctl reload sshd
systemctl enable --now fail2ban

echo "== Секрет метрик и переменные окружения"
cd "$APP_DIR"
# 644 lets the non-root users inside the app and Prometheus containers read the mounted secret;
# the 750 project directory keeps it away from other host users.
if [ -d deploy ] && [ ! -f deploy/metrics_token ]; then
  head -c 32 /dev/urandom | base64 | tr -d '/+=' > deploy/metrics_token && chmod 644 deploy/metrics_token && chown "$APP_USER" deploy/metrics_token
fi
if [ ! -f .env ]; then
  printf 'DOMAIN=%s\nAPP_ORIGIN=https://%s\nCOOKIE_SECURE=true\nTRUST_PROXY=true\n' "$DOMAIN" "$DOMAIN" > .env && chown "$APP_USER" .env && chmod 600 .env
fi

echo "== Ежедневная резервная копия в 03:30"
cat > /etc/cron.d/opros-backup <<CRON
30 3 * * * $APP_USER cd $APP_DIR && bash deploy/backup.sh >> /var/log/opros-backup.log 2>&1
CRON
touch /var/log/opros-backup.log && chown "$APP_USER" /var/log/opros-backup.log

cat <<DONE

Сервер подготовлен. Дальше от имени $APP_USER:
  sudo -iu $APP_USER
  cd $APP_DIR && docker compose --profile proxy --profile monitoring up -d --build
  docker compose ps                                   # app — healthy, proxy и prometheus — running
  docker run --rm --network host -v "\$PWD/tests:/t:ro" -e BASE_URL=https://$DOMAIN node:24-bookworm-slim node /t/smoke.js
Без REPO_URL склонируйте репозиторий в $APP_DIR вручную и запустите скрипт ещё раз — он создаст секрет метрик.
DONE
