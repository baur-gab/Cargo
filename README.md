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

## Что подключается следующим этапом
- `server/ocr.js`: сервис распознавания фото (цифры под штрих-кодом + код EXPO)
- Telegram-бот приёмщика и клиентский бот (привязка из кабинета, уведомления)
