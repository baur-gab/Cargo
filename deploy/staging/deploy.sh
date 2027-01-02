#!/usr/bin/env bash
# Выкатка ветки staging на стенд. Запускает systemd каждые 2 минуты от root; всё из репозитория
# (npm, тесты, сайт) выполняется от отдельного пользователя expo-staging, у которого нет доступа к проду.
# Порядок: тесты на пустой базе → обновление стенда → проверка страниц на копии прода. Не прошло — стенд остаётся на прежней версии.
# Этот файл установлен в /usr/local/sbin: правка в репозитории вступает в силу после повторного install.sh.
set -uo pipefail
. /etc/expo-cargo-staging/env
. /etc/expo-cargo-staging/install.conf
BASE=/opt/expo-cargo-staging
STATE=$BASE/state
LOG=/var/log/expo-cargo-staging-deploy.log
TEST_PORT=3101
exec 9>/run/lock/expo-cargo-staging.lock
flock -n 9 || exit 0
cd "$BASE"
as() { runuser -u expo-staging -- env -i HOME="$BASE/home" PATH="$PATH" LANG=C.UTF-8 "$@"; }

target=$(as git -C build ls-remote origin refs/heads/staging | cut -f1)
[ -n "$target" ] || exit 0
[ "$target" = "$(cat "$STATE/last" 2>/dev/null)" ] && exit 0
prev=$(as git -C app rev-parse HEAD)
OUT=$(mktemp); stop_test() { [ -n "${TPID:-}" ] && kill "$TPID" 2>/dev/null && wait "$TPID" 2>/dev/null; TPID=""; }
trap 'stop_test; rm -f "$OUT"' EXIT
subject=""; tree=""

status() { # state step
  STATE_="$1" STEP="$2" COMMIT="$target" TREE="$tree" SUBJECT="$subject" OUT="$OUT" node -e '
    const e = process.env, log = require("fs").readFileSync(e.OUT, "utf8").trim().split("\n").slice(-25).join("\n");
    console.log(JSON.stringify({ state: e.STATE_, step: e.STEP, commit: e.COMMIT, tree: e.TREE, subject: e.SUBJECT, at: new Date().toISOString(), log: log.slice(-4000) }));
  ' > "$STATE/www/deploy-status.json.tmp" && chmod 644 "$STATE/www/deploy-status.json.tmp" && mv "$STATE/www/deploy-status.json.tmp" "$STATE/www/deploy-status.json"
}
fail() { echo "$(date -Is) $target НЕ ПРОШЛО: $1" >> "$LOG"; cat "$OUT" >> "$LOG"; status failed "$1"; echo "$target" > "$STATE/last"; exit 1; }
update() { # папка коммит
  as git -C "$1" cat-file -e "$2^{commit}" 2>/dev/null || as git -C "$1" fetch -q --force origin staging:refs/remotes/origin/staging || return 1
  as git -C "$1" reset -q --hard "$2" && as git -C "$1" clean -fdq -e node_modules -e data || return 1
  local sum; sum=$(sha256sum "$1/package-lock.json" | cut -d' ' -f1)
  [ "$sum" = "$(cat "$STATE/npm-$1" 2>/dev/null)" ] && return 0
  (cd "$1" && as npm ci --omit=dev --no-audit --no-fund --loglevel=error) && echo "$sum" > "$STATE/npm-$1"
}
wait_up() { for _ in $(seq 30); do curl -fsS -o /dev/null "http://127.0.0.1:$1/icon.svg" 2>/dev/null && return 0; sleep 1; done; return 1; }

as git -C build fetch -q --force origin staging:refs/remotes/origin/staging >>"$OUT" 2>&1 || exit 0   # нет сети — попробуем через 2 минуты
target=$(as git -C build rev-parse refs/remotes/origin/staging)
subject=$(as git -C build log -1 --format=%s "$target"); tree=$(as git -C build rev-parse "$target^{tree}")
status testing tests

# 1. тесты на пустой базе
update build "$target" >>"$OUT" 2>&1 || fail "установка пакетов"
PGPASSWORD="$DB_PASSWORD" psql -q -X -h 127.0.0.1 -U cargo_staging cargo_staging_test -v ON_ERROR_STOP=1 \
  -c 'SET client_min_messages=warning' -c 'DROP SCHEMA public CASCADE' -c 'CREATE SCHEMA public' >>"$OUT" 2>&1 || fail "очистка тестовой базы"
(cd build && exec runuser -u expo-staging -- env -i HOME="$BASE/home" PATH="$PATH" LANG=C.UTF-8 APP_ENV=staging PORT=$TEST_PORT \
  DATABASE_URL="postgres://cargo_staging:$DB_PASSWORD@127.0.0.1:5432/cargo_staging_test" JWT_SECRET="$JWT_SECRET" \
  PHOTO_DIR="$BASE/home/test-photos" node server/index.js) >>"$OUT" 2>&1 9>&- &
TPID=$!
wait_up $TEST_PORT || fail "запуск на пустой базе"
(cd build && as SMOKE_URL="http://127.0.0.1:$TEST_PORT" timeout 300 node test/smoke.js) >>"$OUT" 2>&1 || fail "автотест"
stop_test

# 2. стенд с копией прода
status testing "обновление стенда"
back() { update app "$prev" >>"$OUT" 2>&1; systemctl restart expo-cargo-staging.service; fail "$1"; }
update app "$target" >>"$OUT" 2>&1 || back "обновление стенда"
systemctl restart expo-cargo-staging.service
if ! wait_up "$PORT"; then journalctl -u expo-cargo-staging.service -n 30 --no-pager -o cat >>"$OUT"; back "запуск на копии прода"; fi
(cd app && as STAND_URL="http://127.0.0.1:$PORT" STAND_PASSWORD="$STAND_PASSWORD" timeout 120 node deploy/staging/check.js) >>"$OUT" 2>&1 || back "проверка страниц на копии прода"

echo "$target" > "$STATE/last"
echo "$(date -Is) $target ok: $subject" >> "$LOG"
status ok done
