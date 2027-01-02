#!/usr/bin/env bash
# Установка демо для показа потенциальным покупателям системы. Запуск на сервере от root, можно повторять:
#   bash deploy/demo/install.sh
# Отдельные пользователь, папка, база и порт. К базе прода демо не обращается: данные выдуманы (server/demo-seed.js).
# Код берётся из main, то есть то, что уже работает на проде; обновляется раз в сутки ночью.
set -euo pipefail
umask 022
DOMAIN=${DOMAIN:-demo.expo-cargoast.kz}
REPO=${REPO:-https://github.com/baur-gab/cargo.git}
BRANCH=${BRANCH:-main}
PORT=${DEMO_PORT:-3200}
BASE=/opt/expo-cargo-demo
CONF=/etc/expo-cargo-demo
SRC=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo "Нужен root"; exit 1; }
for c in node npm git psql nginx curl openssl runuser; do command -v $c >/dev/null || { echo "Не найдена программа: $c"; exit 1; }; done
if ss -ltnH "sport = :$PORT" | grep -q . && ! systemctl is-active -q expo-cargo-demo.service; then echo "Порт $PORT занят"; exit 1; fi

id expo-demo >/dev/null 2>&1 || useradd --system --home-dir $BASE/home --shell /usr/sbin/nologin expo-demo
mkdir -p $BASE $CONF; chmod 700 $CONF
install -d -o expo-demo -g expo-demo -m 750 $BASE/home
as() { runuser -u expo-demo -- env HOME=$BASE/home "$@"; }

if [ ! -f $CONF/env ]; then
  (umask 077; cat > $CONF/env <<X
DB_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
GATE_KEY=$(openssl rand -hex 8)
X
  )
fi
. $CONF/env
(umask 077; echo "BRANCH=$BRANCH PORT=$PORT" > $CONF/install.conf
 cat > $CONF/service.env <<X
APP_ENV=demo
HOST=127.0.0.1
PORT=$PORT
DATABASE_URL=postgres://cargo_demo:$DB_PASSWORD@127.0.0.1:5432/cargo_demo
JWT_SECRET=$JWT_SECRET
ADMIN_PASSWORD=$(openssl rand -hex 16)
PHOTO_DIR=$BASE/home/photos
SCANNER_URL=${SCANNER_URL:-http://127.0.0.1:8100}
X
)
(cd / && runuser -u postgres -- psql -qX -v ON_ERROR_STOP=1 -v pw="$DB_PASSWORD") <<'X'
SELECT 'CREATE ROLE cargo_demo LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='cargo_demo') \gexec
ALTER ROLE cargo_demo LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 20 PASSWORD :'pw';
SELECT 'CREATE DATABASE cargo_demo OWNER cargo_demo' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='cargo_demo') \gexec
X

if [ ! -d $BASE/app/.git ]; then
  install -d -o expo-demo -g expo-demo $BASE/app
  as git clone -q --branch "$BRANCH" "$REPO" $BASE/app
fi
[ -f $BASE/app/server/demo.js ] || { echo "В ветке $BRANCH ещё нет демо-версии"; exit 1; }
(cd $BASE/app && as npm ci --omit=dev --no-audit --no-fund --loglevel=error)
install -m 755 "$SRC/update.sh" /usr/local/sbin/expo-demo-update

cat > /etc/systemd/system/expo-cargo-demo.service <<X
[Unit]
Description=EXPO CARGO: демо для показа
After=network.target postgresql.service
[Service]
User=expo-demo
WorkingDirectory=$BASE/app
EnvironmentFile=$CONF/service.env
ExecStart=$(command -v node) server/index.js
Restart=on-failure
RestartSec=5
MemoryMax=500M
CPUWeight=20
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=$BASE/home $BASE/app
ProtectHome=yes
PrivateTmp=yes
[Install]
WantedBy=multi-user.target
X
cat > /etc/systemd/system/expo-cargo-demo-update.service <<X
[Unit]
Description=EXPO CARGO: обновить демо до версии прода
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/expo-demo-update
Nice=10
CPUWeight=20
X
cat > /etc/systemd/system/expo-cargo-demo-update.timer <<X
[Unit]
Description=EXPO CARGO: обновлять демо каждую ночь
[Timer]
OnCalendar=*-*-* 05:00:00 Asia/Almaty
Persistent=true
[Install]
WantedBy=timers.target
X
systemctl daemon-reload
systemctl enable -q expo-cargo-demo.service
systemctl restart expo-cargo-demo.service
systemctl enable -q --now expo-cargo-demo-update.timer
/usr/local/sbin/expo-demo-update check || { echo "Демо не запустилось: journalctl -u expo-cargo-demo.service"; exit 1; }

. "$SRC/../lib-nginx.sh"
publish_site expo-cargo-demo "$DOMAIN" "$PORT" "$GATE_KEY" /demo
echo
echo "Демо готово. Ссылка для показа: https://$DOMAIN/open/$GATE_KEY"
