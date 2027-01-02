#!/usr/bin/env bash
# Ночное обновление демо до версии прода; не заработало — возвращаем прежнюю. «check» — только проверка.
set -uo pipefail
. /etc/expo-cargo-demo/install.conf
BASE=/opt/expo-cargo-demo; cd $BASE/app || exit 1
as() { runuser -u expo-demo -- env HOME=$BASE/home "$@"; }
works() {
  for _ in $(seq 30); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/icon.svg" 2>/dev/null && break; sleep 1; done
  curl -fsS -m 60 -X POST -H 'content-type: application/json' -d '{"role":"owner"}' "http://127.0.0.1:$PORT/api/demo/login" 2>/dev/null | grep -q '"token"'
}
[ "${1:-}" = check ] && { works; exit; }
put() { as git reset -q --hard "$1" && as npm ci --omit=dev --no-audit --no-fund --loglevel=error && systemctl restart expo-cargo-demo.service && works; }
prev=$(as git rev-parse HEAD)
as git fetch -q --force origin "$BRANCH:refs/remotes/origin/$BRANCH" || exit 1
next=$(as git rev-parse "refs/remotes/origin/$BRANCH")
[ "$prev" = "$next" ] && exit 0
put "$next" && { echo "Демо обновлено: $next"; exit 0; }
echo "Версия $next не заработала, возвращаю $prev"; put "$prev"; exit 1
