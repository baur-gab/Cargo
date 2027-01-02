#!/usr/bin/env bash
# Установка стенда разработки рядом с продом. Запуск на сервере от root, можно повторять:
#   bash deploy/staging/install.sh
# Прод не меняется: отдельные пользователь, папка, база, порт и сайт nginx. У прода только читается база (pg_dump).
set -euo pipefail
umask 022
DOMAIN=${DOMAIN:-staging.expo-cargoast.kz}
REPO=${REPO:-https://github.com/baur-gab/cargo.git}
PORT=${STAND_PORT:-3100}
BASE=/opt/expo-cargo-staging
CONF=/etc/expo-cargo-staging
SRC=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo "Нужен root"; exit 1; }
for c in node npm git psql nginx curl openssl runuser; do command -v $c >/dev/null || { echo "Не найдена программа: $c"; exit 1; }; done
pg() { (cd / && runuser -u postgres -- "$@"); }

# база прода: единственная база с таблицей parcels, кроме баз стенда
if [ -z "${PROD_DB:-}" ]; then
  found=()
  for d in $(pg psql -XAtc "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate AND datname !~ '^cargo_staging'"); do
    [ "$(pg psql -XAtd "$d" -c "SELECT to_regclass('public.parcels') IS NOT NULL")" = t ] && found+=("$d")
  done
  [ ${#found[@]} = 1 ] || { echo "Не понятно, какая база у прода (${found[*]:-нет}). Укажите: PROD_DB=имя bash $0"; exit 1; }
  PROD_DB=${found[0]}
fi
if ss -ltnH "sport = :$PORT" | grep -q . && ! systemctl is-active -q expo-cargo-staging.service; then echo "Порт $PORT занят"; exit 1; fi

id expo-staging >/dev/null 2>&1 || useradd --system --home-dir $BASE/home --shell /usr/sbin/nologin expo-staging
mkdir -p $BASE/state/www $CONF
install -d -o expo-staging -g expo-staging -m 750 $BASE/home
chmod 700 $CONF

# секреты стенда создаются один раз
if [ ! -f $CONF/env ]; then
  (umask 077; cat > $CONF/env <<X
APP_ENV=staging
HOST=127.0.0.1
PORT=$PORT
DB_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
STAND_PASSWORD=$(openssl rand -hex 6)
GATE_KEY=$(openssl rand -hex 16)
X
  )
fi
. $CONF/env
(umask 077; echo "PROD_DB=$PROD_DB" > $CONF/install.conf
 cat > $CONF/service.env <<X
APP_ENV=staging
HOST=127.0.0.1
PORT=$PORT
DATABASE_URL=postgres://cargo_staging:$DB_PASSWORD@127.0.0.1:5432/cargo_staging
JWT_SECRET=$JWT_SECRET
PHOTO_DIR=$BASE/home/photos
SCANNER_URL=${SCANNER_URL:-http://127.0.0.1:8100}
X
)

# база
pg psql -qX -v ON_ERROR_STOP=1 -v pw="$DB_PASSWORD" <<'X'
SELECT 'CREATE ROLE cargo_staging LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='cargo_staging') \gexec
ALTER ROLE cargo_staging LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 30 PASSWORD :'pw';
SELECT 'CREATE DATABASE cargo_staging OWNER cargo_staging' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='cargo_staging') \gexec
SELECT 'CREATE DATABASE cargo_staging_test OWNER cargo_staging' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='cargo_staging_test') \gexec
X

# код: app — сам стенд, build — песочница для тестов
for d in app build; do
  if [ ! -d $BASE/$d/.git ]; then
    install -d -o expo-staging -g expo-staging $BASE/$d
    runuser -u expo-staging -- env HOME=$BASE/home git clone -q --branch staging "$REPO" $BASE/$d
  fi
done
(cd $BASE/app && runuser -u expo-staging -- env HOME=$BASE/home npm ci --omit=dev --no-audit --no-fund --loglevel=error)

install -m 755 "$SRC/deploy.sh" /usr/local/sbin/expo-staging-deploy
install -m 755 "$SRC/refresh-db.sh" /usr/local/sbin/expo-staging-refresh

cat > /etc/systemd/system/expo-cargo-staging.service <<X
[Unit]
Description=EXPO CARGO: стенд разработки
After=network.target postgresql.service
[Service]
User=expo-staging
WorkingDirectory=$BASE/app
EnvironmentFile=$CONF/service.env
ExecStart=$(command -v node) server/index.js
Restart=on-failure
RestartSec=5
MemoryMax=600M
CPUWeight=20
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=$BASE/home $BASE/app
ProtectHome=yes
PrivateTmp=yes
[Install]
WantedBy=multi-user.target
X
cat > /etc/systemd/system/expo-cargo-staging-deploy.service <<X
[Unit]
Description=EXPO CARGO: выкатка ветки staging на стенд
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/expo-staging-deploy
TimeoutStartSec=20min
Nice=10
CPUWeight=20
MemoryMax=1G
X
cat > /etc/systemd/system/expo-cargo-staging-deploy.timer <<X
[Unit]
Description=EXPO CARGO: проверять ветку staging каждые 2 минуты
[Timer]
OnBootSec=3min
OnUnitInactiveSec=2min
[Install]
WantedBy=timers.target
X
cat > /etc/systemd/system/expo-cargo-staging-refresh.service <<X
[Unit]
Description=EXPO CARGO: свежая обезличенная копия базы для стенда
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/expo-staging-refresh
Nice=10
X
cat > /etc/systemd/system/expo-cargo-staging-refresh.timer <<X
[Unit]
Description=EXPO CARGO: обновлять базу стенда раз в неделю
[Timer]
OnCalendar=Mon *-*-* 04:30:00 Asia/Almaty
Persistent=true
[Install]
WantedBy=timers.target
X
systemctl daemon-reload
/usr/local/sbin/expo-staging-refresh
systemctl enable -q --now expo-cargo-staging.service expo-cargo-staging-deploy.timer expo-cargo-staging-refresh.timer

. "$SRC/../lib-nginx.sh"
publish_site expo-cargo-staging "$DOMAIN" "$PORT" "$GATE_KEY" /admin $BASE/state/www
echo
echo "Стенд готов:   https://$DOMAIN"
echo "Вход на стенд: https://$DOMAIN/open/$GATE_KEY"
echo "Сотрудник:     admin / $STAND_PASSWORD  (клиент: любой код, тот же пароль)"
echo "Статус:        https://$DOMAIN/deploy-status.json"
