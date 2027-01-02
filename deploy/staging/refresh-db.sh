#!/usr/bin/env bash
# Свежая обезличенная копия базы прода для стенда. Прод только читается (pg_dump).
# Запуск на сервере от root: expo-staging-refresh (раз в неделю запускается сам).
set -euo pipefail
umask 077
. /etc/expo-cargo-staging/env
. /etc/expo-cargo-staging/install.conf
NEW=cargo_staging_new
exec 9>/run/lock/expo-cargo-staging.lock
flock -w 900 9 || { echo "Стенд занят выкаткой"; exit 1; }
pg() { runuser -u postgres -- "$@"; }

[ -n "$PROD_DB" ] && [[ "$PROD_DB" != cargo_staging* ]] || { echo "Неверная PROD_DB"; exit 1; }
cd /
pg dropdb --if-exists --force "$NEW"
pg createdb -O cargo_staging "$NEW"
trap 'pg dropdb --if-exists --force "$NEW"' EXIT
# данные журналов, очередей и чатов не выгружаем совсем
pg pg_dump -Fc --no-owner --no-privileges \
   --exclude-table-data=public.audit_log --exclude-table-data=public.error_log --exclude-table-data=public.dev_tasks \
   --exclude-table-data=public.telegram_outbox --exclude-table-data=public.staff_telegram --exclude-table-data=public.client_feedback \
   "$PROD_DB" | pg pg_restore --no-owner --no-privileges --exit-on-error --role=cargo_staging -d "$NEW"
HASH=$(cd /opt/expo-cargo-staging/app && STAND_PASSWORD="$STAND_PASSWORD" node -e "console.log(require('bcryptjs').hashSync(process.env.STAND_PASSWORD,10))")
PGOPTIONS='-c client_min_messages=warning' pg psql -q -X -v ON_ERROR_STOP=1 -v pwhash="$HASH" -1 -d "$NEW" -f - < /opt/expo-cargo-staging/app/deploy/staging/anonymize.sql
# старые версии строк с настоящими данными физически убираем из файлов базы
pg vacuumdb -q --full --analyze "$NEW"

systemctl stop expo-cargo-staging.service 2>/dev/null || true
pg dropdb --if-exists --force cargo_staging
pg psql -q -X -v ON_ERROR_STOP=1 -c "ALTER DATABASE $NEW RENAME TO cargo_staging"
trap - EXIT
systemctl start expo-cargo-staging.service
echo "База стенда обновлена: обезличенная копия $PROD_DB"
