# EXPO CARGO AST

Node.js 22 + Express + PostgreSQL. Фронтенд без сборки (PWA).

## Запуск
    npm install
    DATABASE_URL=postgres://user:pass@host:5432/db JWT_SECRET=<длинная-строка> ADMIN_LOGIN=admin ADMIN_PASSWORD=<пароль> node server/index.js

Схема БД создаётся автоматически при старте. Первый запуск создаёт главного администратора и филиал «Астана №1».
Клиентский кабинет: /cabinet.html. Тест логики: `node test/smoke.js` (при запущенном сервере).

## Docker
    docker compose up -d   # поднимает приложение и PostgreSQL; задайте JWT_SECRET и ADMIN_PASSWORD в .env

## Интернет-доступ
Поставьте перед приложением HTTPS (Caddy / nginx + Let's Encrypt).

## Распознавание фото накладной
Папка `scanner/` — Python-сервис (Python 3.11+): находит номер под штрих-кодом и код `EXPO` + 3 или 4 цифры (личный код клиента).
    python -m venv .venv && .venv/bin/pip install -r scanner/requirements.txt
    python scanner/service.py        # слушает http://127.0.0.1:8100
Сайт обращается к нему по адресу из `SCANNER_URL` (по умолчанию `http://127.0.0.1:8100`). Если сервис не запущен, коды вводятся вручную.

## Что подключается следующим этапом
- Telegram-бот приёмщика и клиентский бот (привязка из кабинета, уведомления)
