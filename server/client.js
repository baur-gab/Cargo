const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool, tx, audit, clientBotUsername } = require('./db');
const { sign, client, HttpError, checkLoginLimit, loginFailed, loginOk } = require('./auth');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

r.post('/auth/login', wrap(async (req, res) => {
  const login = String(req.body?.login || '').trim();
  checkLoginLimit('client', req, login);
  const { rows } = await pool.query('SELECT * FROM clients WHERE (code::text=$1 OR phone=$1) AND active', [login]);
  const c = rows[0];
  if (!c || !(await bcrypt.compare(String(req.body?.password || ''), c.password_hash))) {
    loginFailed('client', req, login);
    throw new HttpError(401, 'BAD_CREDENTIALS', 'Неверный код или пароль');
  }
  loginOk('client', req, login);
  res.json({ token: sign({ kind: 'client', id: c.id, code: c.code }), client: { code: c.code, name: `${c.first_name}` } });
}));

const RU_KEYS = 'ЙЦУКЕНГШЩЗФЫВАПРОЛДЯЧСМИТЬ', EN_KEYS = 'QWERTYUIOPASDFGHJKLZXCVBNM';
const HOMO = { А: 'A', В: 'B', Е: 'E', Ё: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', І: 'I', Ј: 'J' };
const normTrack = (s) => {
  let t = String(s ?? '').normalize('NFKC').toUpperCase();
  if (/[А-ЯЁІЈ]/.test(t) && /\d/.test(t)) {
    const mixed = /[A-Z]/.test(t);
    t = [...t].map((ch) => (mixed ? HOMO[ch] : EN_KEYS[RU_KEYS.indexOf(ch)]) ?? ch).join('');
  }
  return t.replace(/[^A-Z0-9-]/g, '');
};
const SELF = 'Кабинет клиента'; // imports.filename для трек-кодов, которые клиент добавил сам

// регистрация на сайте: имя, телефон, пароль → следующий свободный код EXPO (как при регистрации в боте)
const normPhone = (x) => { let d = String(x ?? '').replace(/\D/g, ''); if (d.length === 11 && (d[0] === '7' || d[0] === '8')) d = '8' + d.slice(1); else if (d.length === 10) d = '8' + d; return d; };
const regHits = new Map(); // ip -> [время] — не больше 5 регистраций в час с одного адреса
r.post('/auth/register', wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const phone = normPhone(req.body?.phone), password = String(req.body?.password || '');
  if (name.length < 2) throw new HttpError(400, 'VALIDATION', 'Укажите имя');
  if (!/^8\d{10}$/.test(phone)) throw new HttpError(400, 'VALIDATION', 'Телефон в виде 8 7XX XXX XX XX');
  if (password.length < 6) throw new HttpError(400, 'VALIDATION', 'Пароль — не короче 6 символов');
  const ip = req.ip || '', now = Date.now(), hits = (regHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (hits.length >= 5) throw new HttpError(429, 'TOO_MANY', 'Слишком много регистраций, попробуйте через час');
  const ex = (await pool.query(`SELECT code,active FROM clients WHERE right(regexp_replace(phone,'\\D','','g'),10)=$1`, [phone.slice(-10)])).rows;
  if (ex.some((x) => x.active)) throw new HttpError(409, 'PHONE_EXISTS', 'Этот номер уже зарегистрирован. Войдите по коду или телефону; если забыли пароль, нажмите «Забыли пароль?»');
  if (ex.length) throw new HttpError(409, 'PHONE_DISABLED', 'Этот номер есть в базе, но аккаунт отключён. Обратитесь к менеджеру Expo Cargo AST');
  const branch = (await pool.query('SELECT id FROM branches WHERE active ORDER BY id LIMIT 1')).rows[0]?.id || null;
  const cl = await tx(async (c) => {
    let code;
    for (;;) { // следующий свободный код: счётчик + пропуск кодов, заданных вручную или загруженных из файла
      code = Number((await c.query("UPDATE counters SET last_value=last_value+1 WHERE name='client_code' RETURNING last_value")).rows[0].last_value);
      if (!(await c.query('SELECT 1 FROM clients WHERE code=$1', [code])).rows[0]) break;
    }
    const row = (await c.query(`INSERT INTO clients(code,first_name,last_name,phone,password_hash,branch_id) VALUES ($1,$2,'',$3,$4,$5) RETURNING id,code,first_name`,
      [code, name, phone, bcrypt.hashSync(password, 10), branch])).rows[0];
    await audit(c, null, 'client.create', 'client', row.id, { code, self_registered: true, via: 'site' });
    return row;
  });
  hits.push(now); regHits.set(ip, hits);
  res.json({ token: sign({ kind: 'client', id: cl.id, code: cl.code }), client: { code: cl.code, name: cl.first_name } });
}));

// для страницы входа: в каком боте клиент может получить новый пароль
r.get('/bot', wrap(async (req, res) => res.json({ bot: await clientBotUsername() })));

r.use(client);

// клиент видит только свои данные; веса, цены и финансы не отдаются
r.get('/me', wrap(async (req, res) => {
  const c = (await pool.query('SELECT code,first_name,last_name,phone,(telegram_chat_id IS NOT NULL) telegram,telegram_username,telegram_linked_at FROM clients WHERE id=$1', [req.user.id])).rows[0];
  // 4 статуса для клиента: «Ожидается» — трек добавил сам клиент, «В пути» — пришёл файлом из Китая, «На складе», «Выдан»
  const s = (await pool.query(`SELECT count(*) FILTER (WHERE p.status='in_transit' AND i.filename=$2)::int expected,
    count(*) FILTER (WHERE p.status='in_transit' AND i.filename IS DISTINCT FROM $2)::int in_transit, count(*) FILTER (WHERE p.status='on_stock')::int on_stock,
    count(*) FILTER (WHERE p.status='issued')::int issued FROM parcels p LEFT JOIN imports i ON i.id=p.import_id WHERE p.client_id=$1`, [req.user.id, SELF])).rows[0];
  const cab = Object.fromEntries((await pool.query("SELECT key,value FROM app_settings WHERE key LIKE 'cab\\_%'")).rows.map((x) => [x.key.slice(4), x.value]));
  res.json({ ...c, ...s, cab, bot: await clientBotUsername() });
}));
// «Отзывы и предложения»: клиент пишет на сайте (или в боте) и видит ответы администратора
r.get('/feedback', wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT id,text,created_at,source,answer,answered_at FROM client_feedback WHERE client_id=$1 ORDER BY id DESC LIMIT 100`, [req.user.id]);
  res.json(rows);
}));
r.post('/feedback', wrap(async (req, res) => {
  const text = String(req.body?.text || '').trim();
  if (text.length < 3) throw new HttpError(400, 'VALIDATION', 'Напишите отзыв или предложение');
  const n = (await pool.query(`SELECT count(*)::int n FROM client_feedback WHERE client_id=$1 AND created_at > now() - interval '1 day'`, [req.user.id])).rows[0].n;
  if (n >= 10) throw new HttpError(429, 'TOO_MANY', 'Сегодня уже отправлено 10 сообщений. Попробуйте завтра');
  const f = (await pool.query(`INSERT INTO client_feedback(client_id,text,source) VALUES ($1,$2,'cabinet') RETURNING id,text,created_at,source,answer,answered_at`, [req.user.id, text.slice(0, 3500)])).rows[0];
  res.json(f);
}));
r.get('/parcels', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.track,p.status,p.shipped_at,p.received_at,p.issued_at,(i.filename=$2 AND p.status='in_transit') self
       FROM parcels p LEFT JOIN imports i ON i.id=p.import_id WHERE p.client_id=$1
      ORDER BY (p.status='on_stock') DESC, (p.status='in_transit') DESC, p.id DESC LIMIT 500`, [req.user.id, SELF]);
  res.json(rows);
}));
// заказы клиента по месяцам за год: сколько пришло на склад и сколько получено
r.get('/monthly', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `WITH m AS (SELECT generate_series(date_trunc('month', now() - interval '11 months'), date_trunc('month', now()), interval '1 month') AS mon)
     SELECT to_char(m.mon,'YYYY-MM') AS month,
       (SELECT count(*)::int FROM parcels p WHERE p.client_id=$1 AND date_trunc('month', p.received_at)=m.mon) AS received,
       (SELECT count(*)::int FROM parcels p WHERE p.client_id=$1 AND date_trunc('month', p.issued_at)=m.mon) AS issued
     FROM m ORDER BY m.mon`, [req.user.id]);
  const c = (await pool.query('SELECT created_at, (SELECT min(received_at) FROM parcels WHERE client_id=$1) first FROM clients WHERE id=$1', [req.user.id])).rows[0];
  const since = [c?.created_at, c?.first].filter(Boolean).sort((a, b) => a - b)[0] || null;
  res.json({ months: rows, since });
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

// клиент сам добавляет трек-код заранее: товар виден как «В пути» и при приёмке сразу привязан к нему
r.post('/tracks', wrap(async (req, res) => {
  const track = normTrack(req.body?.track);
  if (!/^[A-Z0-9-]{6,40}$/.test(track)) throw new HttpError(400, 'VALIDATION', 'Трек-код: от 6 до 40 латинских букв и цифр');
  const n = (await pool.query(`SELECT count(*)::int n FROM parcels p JOIN imports i ON i.id=p.import_id WHERE p.client_id=$1 AND i.filename=$2 AND p.status='in_transit'`, [req.user.id, SELF])).rows[0].n;
  if (n >= 200) throw new HttpError(409, 'LIMIT', 'Слишком много ожидаемых трек-кодов. Дождитесь, пока часть придёт на склад');
  // трек уже пришёл в файле из Китая (точно так же или без/с буквами в начале) и ещё ничей — клиент забирает его, статус «В пути»
  const key = track.replace(/^[A-Z]{1,3}/, '');
  const china = key.length >= 8 ? (await pool.query(
    `SELECT p.id,p.track FROM parcels p JOIN imports i ON i.id=p.import_id WHERE i.filename<>$2 AND p.client_id IS NULL AND p.status='in_transit'
       AND (p.track=$1 OR regexp_replace(p.track,'^[A-Z]{1,3}','')=$3)`, [track, SELF, key])).rows : [];
  if (china.length === 1) {
    await tx(async (c) => {
      await c.query('UPDATE parcels SET client_id=$2 WHERE id=$1 AND client_id IS NULL', [china[0].id, req.user.id]);
      await audit(c, null, 'client.track_add', 'parcel', china[0].track, { code: req.user.code, claimed: true });
    });
    return res.json({ ok: true, track: china[0].track, in_transit: true });
  }
  const ex = (await pool.query('SELECT client_id FROM parcels WHERE track=$1', [track])).rows[0];
  if (ex) throw new HttpError(409, 'TRACK_EXISTS', ex.client_id === req.user.id ? 'Этот трек-код уже есть в вашем списке' : 'Этот трек-код уже есть в базе. Если это ваш товар, напишите менеджеру');
  const branch = (await pool.query('SELECT id FROM branches WHERE active ORDER BY id LIMIT 1')).rows[0]?.id || null;
  await tx(async (c) => {
    const imp = (await c.query('INSERT INTO imports(filename,user_id,branch_id,total,ok) VALUES ($1,NULL,$2,1,1) RETURNING id', [SELF, branch])).rows[0];
    await c.query('INSERT INTO parcels(track,import_id,branch_id,client_id) VALUES ($1,$2,$3,$4)', [track, imp.id, branch, req.user.id]);
    await audit(c, null, 'client.track_add', 'parcel', track, { code: req.user.code });
  });
  res.json({ ok: true, track });
}));
r.post('/tracks/delete', wrap(async (req, res) => {
  const track = normTrack(req.body?.track);
  const p = (await pool.query(`SELECT p.id,p.import_id FROM parcels p JOIN imports i ON i.id=p.import_id
    WHERE p.track=$1 AND p.client_id=$2 AND i.filename=$3 AND p.status='in_transit'`, [track, req.user.id, SELF])).rows[0];
  if (!p) throw new HttpError(404, 'NOT_FOUND', 'Удалить можно только свой трек-код, который ещё не пришёл на склад');
  await tx(async (c) => {
    await c.query('DELETE FROM parcels WHERE id=$1', [p.id]);
    await c.query('DELETE FROM imports WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM parcels WHERE import_id=$1)', [p.import_id]);
    await audit(c, null, 'client.track_delete', 'parcel', track, { code: req.user.code });
  });
  res.json({ ok: true });
}));

// клиент сам указывает имя
r.post('/name', wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (name.length < 2) throw new HttpError(400, 'VALIDATION', 'Укажите имя');
  await pool.query('UPDATE clients SET first_name=$2 WHERE id=$1', [req.user.id, name]);
  await audit(pool, null, 'client.name_self', 'client', req.user.id, { code: req.user.code, name });
  res.json({ ok: true, name });
}));

// клиент сам меняет пароль в кабинете
r.post('/password', wrap(async (req, res) => {
  const old = String(req.body?.old || ''), nw = String(req.body?.password || '');
  const c = (await pool.query('SELECT password_hash FROM clients WHERE id=$1', [req.user.id])).rows[0];
  if (!c || !(await bcrypt.compare(old, c.password_hash))) throw new HttpError(400, 'VALIDATION', 'Текущий пароль неверный');
  if (nw.length < 6) throw new HttpError(400, 'VALIDATION', 'Новый пароль — не короче 6 символов');
  await pool.query('UPDATE clients SET password_hash=$2 WHERE id=$1', [req.user.id, bcrypt.hashSync(nw, 10)]);
  await audit(pool, null, 'client.password_self', 'client', req.user.id, { code: req.user.code });
  res.json({ ok: true });
}));

module.exports = r;
