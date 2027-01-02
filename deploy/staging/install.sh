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
mkdir -p $BASE/state/www $CONF /var/www/expo-staging-acme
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

# nginx: вход на стенд по секретной ссылке (cookie). Обычный пароль nginx не подходит: сайт сам использует заголовок Authorization.
N=/etc/nginx/sites-available/expo-cargo-staging
site() { # $1 = tls|http
  echo "map \$cookie_expo_stand \$expo_stand_ok { default 0; \"$GATE_KEY\" 1; }"
  echo "server { listen 80; server_name $DOMAIN; location /.well-known/acme-challenge/ { root /var/www/expo-staging-acme; } location / { return 301 https://\$host\$request_uri; } }"
  [ "$1" = tls ] || return 0
  cat <<X
server {
  listen 443 ssl;
  server_name $DOMAIN;
  ssl_certificate ${CERT_DIR:-/etc/letsencrypt/live/$DOMAIN}/fullchain.pem;
  ssl_certificate_key ${CERT_DIR:-/etc/letsencrypt/live/$DOMAIN}/privkey.pem;
  access_log off;
  client_max_body_size 30m;
  add_header X-Robots-Tag "noindex, nofollow" always;
  location = /deploy-status.json { root $BASE/state/www; default_type application/json; add_header Cache-Control no-store always; }
  location = /open/$GATE_KEY {
    add_header Set-Cookie "expo_stand=$GATE_KEY; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax" always;
    add_header Cache-Control no-store always;
    return 302 /admin;
  }
  location / {
    if (\$expo_stand_ok = 0) { return 403; }
    proxy_pass http://127.0.0.1:$PORT;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 150s;
  }
}
X
}
apply() { # при ошибке nginx возвращаем прежнее, чтобы не задеть прод
  cp -a $N $N.bak 2>/dev/null || true
  (umask 077; site "$1" > $N); ln -sfn $N /etc/nginx/sites-enabled/expo-cargo-staging
  if nginx -t 2>/tmp/expo-staging-nginx.log; then systemctl reload nginx; rm -f $N.bak; return 0; fi
  cat /tmp/expo-staging-nginx.log
  if [ -f $N.bak ]; then mv $N.bak $N; else rm -f /etc/nginx/sites-enabled/expo-cargo-staging $N; fi
  echo "nginx не принял настройку стенда, прежняя возвращена"; return 1
}
CERT=${CERT_DIR:-/etc/letsencrypt/live/$DOMAIN}
if [ ! -f "$CERT/fullchain.pem" ]; then
  apply http
  if ! certbot certonly --webroot -w /var/www/expo-staging-acme -d "$DOMAIN" -n --agree-tos --deploy-hook "systemctl reload nginx"; then
    echo "Сертификат не получен. Проверьте DNS: A-запись $DOMAIN должна вести на этот сервер. Потом запустите install.sh ещё раз."; exit 1
  fi
fi
apply tls
echo
echo "Стенд готов:   https://$DOMAIN"
echo "Вход на стенд: https://$DOMAIN/open/$GATE_KEY"
echo "Сотрудник:     admin / $STAND_PASSWORD  (клиент: любой код, тот же пароль)"
echo "Статус:        https://$DOMAIN/deploy-status.json"
