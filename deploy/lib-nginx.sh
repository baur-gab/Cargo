#!/usr/bin/env bash
# Общее для стендов: сайт nginx с HTTPS и входом по секретной ссылке (cookie). Подключается из install.sh.
# Обычный пароль nginx не подходит: сайт сам использует заголовок Authorization.
# publish_site ИМЯ ДОМЕН ПОРТ КЛЮЧ СТРАНИЦА_ПОСЛЕ_ВХОДА [ПАПКА_СО_СТАТУСОМ]
publish_site() {
  local name=$1 domain=$2 port=$3 key=$4 landing=$5 status=${6:-} N=/etc/nginx/sites-available/$1 L=/etc/nginx/sites-enabled/$1
  local cert=${CERT_DIR:-/etc/letsencrypt/live/$2} acme=/var/www/stand-acme v=${1//-/_}
  mkdir -p $acme
  site() { # tls|http
    echo "map \$cookie_$v \$${v}_ok { default 0; \"$key\" 1; }"
    echo "server { listen 80; server_name $domain; location /.well-known/acme-challenge/ { root $acme; } location / { return 301 https://\$host\$request_uri; } }"
    [ "$1" = tls ] || return 0
    cat <<X
server {
  listen 443 ssl;
  server_name $domain;
  ssl_certificate $cert/fullchain.pem;
  ssl_certificate_key $cert/privkey.pem;
  access_log off;
  client_max_body_size 30m;
  add_header X-Robots-Tag "noindex, nofollow" always;
X
    [ -z "$status" ] || echo "  location = /deploy-status.json { root $status; default_type application/json; add_header Cache-Control no-store always; }"
    cat <<X
  location = /open/$key {
    add_header Set-Cookie "$v=$key; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax" always;
    add_header Cache-Control no-store always;
    return 302 $landing;
  }
  location / {
    if (\$${v}_ok = 0) { return 403; }
    proxy_pass http://127.0.0.1:$port;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 150s;
  }
}
X
  }
  apply() { # при ошибке nginx возвращаем прежнее, чтобы не задеть прод
    local log; log=$(mktemp)
    cp -a $N $N.bak 2>/dev/null || true
    (umask 077; site "$1" > $N); ln -sfn $N $L
    if nginx -t 2>"$log"; then systemctl reload nginx; rm -f $N.bak "$log"; return 0; fi
    cat "$log"; rm -f "$log"
    if [ -f $N.bak ]; then mv $N.bak $N; else rm -f $L $N; fi
    echo "nginx не принял настройку стенда, прежняя возвращена"; return 1
  }
  if [ ! -f "$cert/fullchain.pem" ]; then
    apply http || return 1
    if ! certbot certonly --webroot -w $acme -d "$domain" -n --agree-tos --deploy-hook "systemctl reload nginx"; then
      echo "Сертификат не получен. Проверьте DNS: A-запись $domain должна вести на этот сервер. Потом запустите установку ещё раз."; return 1
    fi
  fi
  apply tls
}
