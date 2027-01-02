# EXPO CARGO AST

Node.js 22 + Express + PostgreSQL. Фронтенд без сборки (PWA).

## Запуск
    npm install
    DATABASE_URL=postgres://user:pass@host:5432/db JWT_SECRET=<длинная-строка> ADMIN_LOGIN=admin ADMIN_PASSWORD=<пароль> node server/index.js

Схема БД создаётся автоматически при старте. Сайт слушает только 127.0.0.1 (снаружи — через nginx); для доступа из локальной сети задайте `HOST=0.0.0.0`.
Если `JWT_SECRET` не задан, ключ создаётся сам в `data/jwt-secret` (общий для сайта и бота). Стандартный пароль admin123 при первом входе нужно сменить. Первый запуск создаёт главного администратора и филиал «Астана №1».
Клиентский кабинет: /cabinet.html. Тест логики: `node test/smoke.js` (при запущенном сервере).

## Docker
    docker compose up -d   # поднимает приложение и PostgreSQL; задайте JWT_SECRET и ADMIN_PASSWORD в .env

## Интернет-доступ
Поставьте перед приложением HTTPS (Caddy / nginx + Let's Encrypt).

## Стенд разработки
Обновления сначала идут на стенд (ветка `staging`), потом на прод (`main`): порядок в `CLAUDE.md`. Установка стенда на сервер прода (от root, можно повторять):
    bash deploy/staging/install.sh
Нужна DNS-запись A `staging` на этот сервер. Копия базы обезличивается (`deploy/staging/anonymize.sql`) и обновляется раз в неделю или командой `expo-staging-refresh`.

## Демо для показа
    bash deploy/demo/install.sh
Отдельный сайт с выдуманными данными (DNS-запись A `demo`). Локально: `APP_ENV=demo DATABASE_URL=postgres://…/cargo_demo node server/index.js`, страница `/demo`.

## Распознавание фото накладной
Папка `scanner/` — Python-сервис (Python 3.11+): находит номер под штрих-кодом и код `EXPO` + 3 или 4 цифры (личный код клиента).
    python -m venv .venv && .venv/bin/pip install -r scanner/requirements.txt
    python scanner/service.py        # слушает http://127.0.0.1:8100
Сайт обращается к нему по адресу из `SCANNER_URL` (по умолчанию `http://127.0.0.1:8100`). Если сервис не запущен, коды вводятся вручную.

## Telegram-бот приёмки (для сотрудников)
`bot/telegram.js` — бот на long polling, публичный адрес не нужен. Сотрудник входит логином и паролем сайта и присылает фото накладной; бот показывает трек-код, код клиента EXPO, сверку телефона и кнопку «Принять». Работает через API сайта (`/api/ocr/recognize`, `/api/receive`); отключённый на сайте сотрудник теряет доступ к боту.
    TELEGRAM_TOKEN=<токен от @BotFather> SITE_URL=http://127.0.0.1:3000 DATABASE_URL=... JWT_SECRET=<как у сайта> node bot/telegram.js
Токен можно хранить в файле и передать путь в `TELEGRAM_TOKEN_FILE` (`bot/set-token.ps1` сохраняет его туда). Токен в репозиторий не коммитится.

## Что подключается следующим этапом
- Клиентский бот (привязка из кабинета, уведомления)
