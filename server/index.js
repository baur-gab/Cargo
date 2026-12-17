const express = require('express');
const path = require('path');
const { init } = require('./db');
const { HttpError } = require('./auth');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use('/api/client', require('./client'));
app.use('/api/reports', require('./reports'));
app.use('/api/finance', require('./finance').router);
app.use('/api/settings', require('./settings'));
app.use('/api/photos', require('./photos').router);
app.use('/api', require('./staff'));
app.use(express.static(path.join(__dirname, '../public')));

app.use('/api', (req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'Не найдено' }));
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
  console.error(err);
  res.status(500).json({ error: 'SERVER', message: 'Ошибка сервера' });
});

const port = process.env.PORT || 3000;
init().then(() => {
  app.listen(port, () => console.log(`EXPO CARGO AST: http://localhost:${port}`));
  require('./backup').start(); // ежедневная резервная копия базы
  require('./photos').start(); // автоудаление фото выданных посылок
}).catch((e) => { console.error(e); process.exit(1); });
