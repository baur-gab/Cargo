const express = require('express');
const path = require('path');
const { init } = require('./db');
const { HttpError } = require('./auth');
const stand = require('./stand');

const app = express();
// сайт стоит за nginx: настоящий IP посетителя берём из X-Forwarded-For, который добавляет nginx на этом же сервере
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
const PUB = path.join(__dirname, '../public');
stand.mount(app, PUB); // только на стенде разработки: плашка «СТЕНД» и запрет токенов ботов
app.use('/api/client', require('./client'));
app.use('/api/reports', require('./reports'));
app.use('/api/finance', require('./finance').router);
app.use('/api/settings', require('./settings'));
app.use('/api/photos', require('./photos').router);
app.use('/api/errors', require('./errors').router);
app.use('/api/system', require('./system').router);
app.use('/api', require('./staff'));
// главная страница — вход для клиентов (кабинет); вход для сотрудников — /admin
app.get('/', (req, res) => res.sendFile(path.join(PUB, 'cabinet.html')));
app.get(['/admin', '/admin/'], (req, res) => res.sendFile(path.join(PUB, 'index.html')));
app.get('/index.html', (req, res) => res.redirect(301, '/admin'));
app.use(express.static(PUB, { index: false }));

app.use('/api', (req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'Не найдено' }));
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
  console.error(err);
  require('./errors').log({ source: 'site', title: `${req.method} ${req.baseUrl || ''}${req.route?.path || req.path}: ${err.message}`, details: err.stack,
    ctx: { user: req.user?.name || null, url: req.originalUrl.slice(0, 200) } });
  res.status(500).json({ error: 'SERVER', message: 'Ошибка сервера' });
});

process.on('unhandledRejection', (e) => { console.error(e); require('./errors').log({ source: 'site', title: `Необработанная ошибка: ${e?.message || e}`, details: e?.stack }); });

const port = process.env.PORT || 3000;
// по умолчанию слушаем только 127.0.0.1: снаружи сайт доступен лишь через nginx (HTTPS), порт 3000 из интернета закрыт.
// Для доступа из локальной сети (например, сайт на ПК и телефоны в Wi‑Fi) задайте HOST=0.0.0.0
const host = process.env.HOST || '127.0.0.1';
init().then(() => {
  app.listen(port, host, () => console.log(`EXPO CARGO AST: http://${host === '0.0.0.0' ? 'localhost' : host}:${port} (ключ входа: ${require('./auth').SECRET_SOURCE})`));
  // «localhost» в nginx или у бота может означать ::1 — слушаем и его (тоже только внутри сервера); нет IPv6 — не страшно
  if (host === '127.0.0.1') app.listen(port, '::1').on('error', () => {});
  if (!stand.STAND) require('./backup').start(); // ежедневная резервная копия базы
  require('./system').start(); // нагрузка на сервер: точка раз в минуту
  require('./photos').start(); // автоудаление фото выданных посылок
  require('./errors').start(); // следим, что бот на связи
}).catch((e) => { console.error(e); process.exit(1); });
