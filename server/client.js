const express = require('express');
const bcrypt = require('bcryptjs');
const { pool } = require('./db');
const { sign, client, HttpError } = require('./auth');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

r.post('/auth/login', wrap(async (req, res) => {
  const login = String(req.body?.login || '').trim();
  const { rows } = await pool.query('SELECT * FROM clients WHERE (code::text=$1 OR phone=$1) AND active', [login]);
  const c = rows[0];
  if (!c || !bcrypt.compareSync(String(req.body?.password || ''), c.password_hash)) throw new HttpError(401, 'BAD_CREDENTIALS', 'Неверный код или пароль');
  res.json({ token: sign({ kind: 'client', id: c.id, code: c.code }), client: { code: c.code, name: `${c.first_name} ${c.last_name}` } });
}));

r.use(client);

// клиент видит только свои данные; веса, цены и финансы не отдаются
r.get('/me', wrap(async (req, res) => {
  const c = (await pool.query('SELECT code,first_name,last_name,phone,(telegram_chat_id IS NOT NULL) telegram FROM clients WHERE id=$1', [req.user.id])).rows[0];
  const s = (await pool.query(`SELECT count(*) FILTER (WHERE status='in_transit')::int in_transit, count(*) FILTER (WHERE status='on_stock')::int on_stock,
    count(*) FILTER (WHERE status='issued')::int issued FROM parcels WHERE client_id=$1`, [req.user.id])).rows[0];
  res.json({ ...c, ...s });
}));
r.get('/parcels', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.track,p.status,p.shipped_at,p.received_at,b.name branch FROM parcels p LEFT JOIN branches b ON b.id=p.branch_id WHERE p.client_id=$1 ORDER BY p.id DESC LIMIT 500`, [req.user.id]);
  res.json(rows);
}));
r.get('/arrivals', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT received_at::date AS day, count(*)::int items, array_agg(track ORDER BY id) tracks FROM parcels WHERE client_id=$1 AND received_at IS NOT NULL GROUP BY 1 ORDER BY 1 DESC`, [req.user.id]);
  res.json(rows);
}));

module.exports = r;
