const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool, audit, clientBotUsername } = require('./db');
const { sign, client, HttpError } = require('./auth');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

r.post('/auth/login', wrap(async (req, res) => {
  const login = String(req.body?.login || '').trim();
  const { rows } = await pool.query('SELECT * FROM clients WHERE (code::text=$1 OR phone=$1) AND active', [login]);
  const c = rows[0];
  if (!c || !bcrypt.compareSync(String(req.body?.password || ''), c.password_hash)) throw new HttpError(401, 'BAD_CREDENTIALS', 'Неверный код или пароль');
  res.json({ token: sign({ kind: 'client', id: c.id, code: c.code }), client: { code: c.code, name: `${c.first_name}` } });
}));

// для страницы входа: в каком боте клиент может получить новый пароль
r.get('/bot', wrap(async (req, res) => res.json({ bot: await clientBotUsername() })));

r.use(client);

// клиент видит только свои данные; веса, цены и финансы не отдаются
r.get('/me', wrap(async (req, res) => {
  const c = (await pool.query('SELECT code,first_name,last_name,phone,(telegram_chat_id IS NOT NULL) telegram,telegram_username,telegram_linked_at FROM clients WHERE id=$1', [req.user.id])).rows[0];
  const s = (await pool.query(`SELECT count(*) FILTER (WHERE status='in_transit')::int in_transit, count(*) FILTER (WHERE status='on_stock')::int on_stock,
    count(*) FILTER (WHERE status='issued')::int issued FROM parcels WHERE client_id=$1`, [req.user.id])).rows[0];
  res.json({ ...c, ...s });
}));
r.get('/parcels', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.track,p.status,p.shipped_at,p.received_at FROM parcels p WHERE p.client_id=$1 ORDER BY p.id DESC LIMIT 500`, [req.user.id]);
  res.json(rows);
}));
r.get('/arrivals', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT received_at::date AS day, count(*)::int items, array_agg(track ORDER BY id) tracks FROM parcels WHERE client_id=$1 AND received_at IS NOT NULL GROUP BY 1 ORDER BY 1 DESC`, [req.user.id]);
  res.json(rows);
}));

// клиент сам подключает свой Telegram: одноразовая ссылка на бота, по «Старт» бот привязывает чат к этому коду
r.post('/telegram-link', wrap(async (req, res) => {
  const bot = await clientBotUsername();
  if (!bot) throw new HttpError(409, 'BOT_OFF', 'Telegram-бот сейчас недоступен. Попробуйте позже');
  const token = crypto.randomBytes(9).toString('base64url');
  await pool.query('UPDATE clients SET telegram_link_token=$2 WHERE id=$1', [req.user.id, token]);
  await audit(pool, null, 'client.telegram_link_self', 'client', req.user.id, { code: req.user.code });
  res.json({ url: `https://t.me/${bot}?start=c${token}`, bot });
}));
r.post('/telegram-unlink', wrap(async (req, res) => {
  await pool.query('UPDATE clients SET telegram_chat_id=NULL,telegram_username=NULL,telegram_linked_at=NULL,telegram_link_token=NULL WHERE id=$1', [req.user.id]);
  await audit(pool, null, 'client.telegram_unlink_self', 'client', req.user.id, { code: req.user.code });
  res.json({ ok: true });
}));

// клиент сам меняет пароль в кабинете
r.post('/password', wrap(async (req, res) => {
  const old = String(req.body?.old || ''), nw = String(req.body?.password || '');
  const c = (await pool.query('SELECT password_hash FROM clients WHERE id=$1', [req.user.id])).rows[0];
  if (!c || !bcrypt.compareSync(old, c.password_hash)) throw new HttpError(400, 'VALIDATION', 'Текущий пароль неверный');
  if (nw.length < 6) throw new HttpError(400, 'VALIDATION', 'Новый пароль — не короче 6 символов');
  await pool.query('UPDATE clients SET password_hash=$2 WHERE id=$1', [req.user.id, bcrypt.hashSync(nw, 10)]);
  await audit(pool, null, 'client.password_self', 'client', req.user.id, { code: req.user.code });
  res.json({ ok: true });
}));

module.exports = r;
