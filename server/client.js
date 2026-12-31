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
  const ph = normPhone(login); // телефон можно ввести в любом виде: 8 7XX…, +7 7XX…, 7XX…
  const { rows } = await pool.query(`SELECT * FROM clients WHERE active AND (code::text=$1 OR ($2<>'' AND right(regexp_replace(phone,'\\D','','g'),10)=$2))
    ORDER BY (code::text=$1) DESC, id LIMIT 1`, [login.replace(/^EXP[OО0]?\s*/i, ''), /^8\d{10}$/.test(ph) ? ph.slice(-10) : '']);
  const c = rows[0];
  if (!c || !(await bcrypt.compare(String(req.body?.password || ''), c.password_hash))) {
    loginFailed('client', req, login);
    throw new HttpError(401, 'BAD_CREDENTIALS', 'Неверный код или пароль');
  }
  loginOk('client', req, login);
  res.json({ token: sign({ kind: 'client', id: c.id, code: c.code }), client: { code: c.code, name: `${c.first_name}` }, pw_temp: !!c.pw_temp });
}));

const { normTrack, SELF, LABEL, setLabel, addClientTrack, clientHistory, STAGE, labelKey } = require('./tracks');

// саморегистрации нет: клиента с кодом заводит администратор (решение владельца 2027-01-01).
// Ответ нужен страницам, открытым до обновления
const { normPhone } = require('./phone');
r.post('/auth/register', (req, res, next) => next(new HttpError(403, 'REGISTRATION_CLOSED', 'Личный код EXPO выдаёт администратор. Позвоните в техподдержку')));

// для страницы входа: в каком боте клиент может получить новый пароль
r.get('/bot', wrap(async (req, res) => res.json({ bot: await clientBotUsername() })));

r.use(client);

// клиент видит только свои данные; веса, цены и финансы не отдаются
r.get('/me', wrap(async (req, res) => {
  const c = (await pool.query('SELECT code,first_name,last_name,phone,pw_temp,theme,lang,(telegram_chat_id IS NOT NULL) telegram,telegram_username,telegram_linked_at FROM clients WHERE id=$1', [req.user.id])).rows[0];
  // 4 статуса для клиента (решение владельца 2027-01-01): «В ожидании» → «Склад Китай» → «Склад Астана» → «Выдан», см. STAGE в tracks.js
  const s = (await pool.query(`SELECT count(*) FILTER (WHERE stage='waiting')::int waiting, count(*) FILTER (WHERE stage='in_transit')::int in_transit,
    count(*) FILTER (WHERE stage='on_stock')::int on_stock, count(*) FILTER (WHERE stage='issued')::int issued
    FROM (SELECT ${STAGE} FROM parcels p LEFT JOIN imports i ON i.id=p.import_id WHERE p.client_id=$1) x`, [req.user.id])).rows[0];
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
    `SELECT p.track, p.status, ${STAGE}, (i.filename=$2 AND p.status='in_transit') self, ${LABEL}
       FROM parcels p LEFT JOIN imports i ON i.id=p.import_id WHERE p.client_id=$1
      ORDER BY (p.status='on_stock') DESC, (p.status='in_transit') DESC, (i.filename IS DISTINCT FROM $2) DESC, p.id DESC LIMIT 500`, [req.user.id, SELF]);
  res.json(rows);
}));
// история за 3 месяца: только выданные посылки
r.get('/history', wrap(async (req, res) => res.json(await clientHistory([req.user.id], 300))));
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

// клиент сам добавляет трек-код заранее (сайт и клиентский бот): товар виден как «В ожидании» (или сразу «Склад Китай», если он уже в импорте) и при приёмке сразу привязан к нему
r.post('/tracks', wrap(async (req, res) => {
  const out = await addClientTrack(req.user.id, req.user.code, req.body?.track);
  if (String(req.body?.label || '').trim()) out.label = await setLabel(req.user.id, out.track, req.body.label);
  res.json(out);
}));
// клиент называет свою посылку («кроссовки»); пустое название убирает его, трек-номер не меняется
r.post('/tracks/label', wrap(async (req, res) => {
  const track = normTrack(req.body?.track);
  if (!(await pool.query('SELECT 1 FROM parcels WHERE track=$1 AND client_id=$2', [track, req.user.id])).rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Этого трек-кода нет в вашем списке');
  res.json({ ok: true, label: await setLabel(req.user.id, track, req.body?.label) });
}));
r.post('/tracks/delete', wrap(async (req, res) => {
  const track = normTrack(req.body?.track);
  const p = (await pool.query(`SELECT p.id,p.import_id FROM parcels p JOIN imports i ON i.id=p.import_id
    WHERE p.track=$1 AND p.client_id=$2 AND i.filename=$3 AND p.status='in_transit'`, [track, req.user.id, SELF])).rows[0];
  if (!p) throw new HttpError(404, 'NOT_FOUND', 'Удалить можно только свой трек-код, который ещё не пришёл на склад');
  await tx(async (c) => {
    await c.query('DELETE FROM parcels WHERE id=$1', [p.id]);
    await c.query('DELETE FROM imports WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM parcels WHERE import_id=$1)', [p.import_id]);
    await c.query('DELETE FROM track_added WHERE client_id=$1 AND key=$2', [req.user.id, labelKey(track)]);
    await audit(c, null, 'client.track_delete', 'parcel', track, { code: req.user.code });
  });
  await setLabel(req.user.id, track, '');
  res.json({ ok: true });
}));

// тема сайта клиента (светлая/тёмная), сохраняется в профиле
r.post('/theme', wrap(async (req, res) => {
  const theme = String(req.body?.theme || '');
  if (!['light', 'dark'].includes(theme)) throw new HttpError(400, 'VALIDATION', 'Тема: light или dark');
  await pool.query('UPDATE clients SET theme=$2 WHERE id=$1', [req.user.id, theme]);
  res.json({ ok: true, theme });
}));

// язык кабинета клиента (русский/казахский), сохраняется в профиле
r.post('/lang', wrap(async (req, res) => {
  const lang = String(req.body?.lang || '');
  if (!['ru', 'kk'].includes(lang)) throw new HttpError(400, 'VALIDATION', 'Язык: ru или kk');
  await pool.query('UPDATE clients SET lang=$2 WHERE id=$1', [req.user.id, lang]);
  res.json({ ok: true, lang });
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
  await pool.query('UPDATE clients SET password_hash=$2, pw_temp=false WHERE id=$1', [req.user.id, bcrypt.hashSync(nw, 10)]);
  await audit(pool, null, 'client.password_self', 'client', req.user.id, { code: req.user.code });
  res.json({ ok: true });
}));
// вход по временному паролю из бота (4 цифры): кабинет сразу просит придумать свой, старый вводить не нужно
r.post('/password/set', wrap(async (req, res) => {
  const nw = String(req.body?.password || ''), again = String(req.body?.password2 ?? nw);
  const c = (await pool.query('SELECT pw_temp FROM clients WHERE id=$1', [req.user.id])).rows[0];
  if (!c?.pw_temp) throw new HttpError(409, 'NOT_TEMP', 'Пароль уже задан. Сменить его можно в профиле');
  if (nw.length < 6) throw new HttpError(400, 'VALIDATION', 'Пароль — не короче 6 символов');
  if (nw !== again) throw new HttpError(400, 'VALIDATION', 'Пароли не совпадают');
  await pool.query('UPDATE clients SET password_hash=$2, pw_temp=false WHERE id=$1', [req.user.id, bcrypt.hashSync(nw, 10)]);
  await audit(pool, null, 'client.password_self', 'client', req.user.id, { code: req.user.code, after_temp: true });
  res.json({ ok: true });
}));

module.exports = r;
