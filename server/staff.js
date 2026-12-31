const express = require('express');
const multer = require('multer');
const ExcelJS = require('exceljs');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool, tx, audit, clientBotUsername } = require('./db');
const { sign, staff, roles, HttpError, checkLoginLimit, loginFailed, loginOk } = require('./auth');
const fin = require('./finance');
const photos = require('./photos');
const { LABEL } = require('./tracks');
const { normPhone, fmtPhone } = require('./phone');

const r = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
// трек-код: только латиница, цифры и дефис (пробелы, невидимые символы, кавычки из Excel убираются)
// трек-код: только A-Z 0-9 -. USB-сканер при русской раскладке печатает буквы кириллицей по тем же клавишам
// (JT… → ОЕ…), поэтому строку целиком на кириллице переводим по раскладке. Если кириллица смешана с латиницей
// (скопировано из Excel), это похожие буквы: С → C, Т → T и т. д.
const { kzFix } = require('./kzlayout');
const RU_KEYS = 'ЙЦУКЕНГШЩЗФЫВАПРОЛДЯЧСМИТЬ', EN_KEYS = 'QWERTYUIOPASDFGHJKLZXCVBNM';
const HOMO = { А: 'A', В: 'B', Е: 'E', Ё: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', І: 'I', Ј: 'J' };
const normTrack = (s) => {
  let t = kzFix(String(s ?? '').normalize('NFKC')).toUpperCase();
  if (/[А-ЯЁІЈ]/.test(t) && /\d/.test(t)) { // только похожее на трек-код (с цифрами), не заголовок «Трек-код»
    const mixed = /[A-Z]/.test(t);
    t = [...t].map((ch) => (mixed ? HOMO[ch] : EN_KEYS[RU_KEYS.indexOf(ch)]) ?? ch).join('');
  }
  return t.replace(/[^A-Z0-9-]/g, '');
};
const OWNER = 'owner', BA = 'branch_admin', WH = 'warehouse';
const { clientPassword } = require('./initpw');
const genPassword = () => crypto.randomBytes(4).toString('hex');

// ---------- auth ----------
// стандартный пароль (admin123) или пароль, совпадающий с логином: войти можно только сразу сменив его
const weakPassword = (login, password) => password === 'admin123' || password.toLowerCase() === String(login).trim().toLowerCase();
r.post('/auth/login', wrap(async (req, res) => {
  const { login } = req.body || {};
  const password = String(req.body?.password || ''), newPassword = req.body?.new_password != null ? String(req.body.new_password) : null;
  checkLoginLimit('staff', req, login);
  const { rows } = await pool.query('SELECT * FROM users WHERE login=$1 AND active', [String(login || '').trim()]);
  const u = rows[0];
  if (!u || !(await bcrypt.compare(password, u.password_hash))) {
    loginFailed('staff', req, login);
    throw new HttpError(401, 'BAD_CREDENTIALS', 'Неверный логин или пароль');
  }
  loginOk('staff', req, login);
  if (weakPassword(u.login, password)) {
    if (newPassword == null) throw new HttpError(403, 'MUST_CHANGE_PASSWORD', 'Это стандартный пароль. Придумайте новый, чтобы войти');
    if (newPassword.length < 8) throw new HttpError(400, 'VALIDATION', 'Новый пароль — не короче 8 символов', { must_change: true });
    if (weakPassword(u.login, newPassword) || newPassword === password) throw new HttpError(400, 'VALIDATION', 'Новый пароль должен отличаться от старого и от логина', { must_change: true });
    await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, await bcrypt.hash(newPassword, 10)]);
    await audit(pool, u.id, 'user.update', 'user', u.id, { password: '***', forced_change: true });
  }
  res.json({ token: sign({ kind: 'staff', id: u.id, role: u.role, branch_id: u.branch_id, name: u.full_name }),
    user: { id: u.id, name: u.full_name, role: u.role, branch_id: u.branch_id } });
}));

r.use(staff);

// ветка, в рамках которой работает пользователь
function branchOf(req, explicit) {
  if (req.user.role === OWNER) return explicit ? Number(explicit) : null;
  return req.user.branch_id;
}
// пока филиал один (Expo Cargo AST): если филиал не указан, берём первый активный
async function defaultBranch() {
  return (await pool.query('SELECT id FROM branches WHERE active ORDER BY id LIMIT 1')).rows[0]?.id || null;
}
async function needBranch(req, explicit) {
  const b = branchOf(req, explicit) || await defaultBranch();
  if (!b) throw new HttpError(400, 'BRANCH_REQUIRED', 'Укажите филиал');
  return b;
}

// ---------- branches ----------
r.get('/branches', wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM branches ORDER BY id');
  res.json(rows);
}));
r.post('/branches', roles(OWNER), wrap(async (req, res) => {
  const { name, address = '' } = req.body;
  if (!name) throw new HttpError(400, 'VALIDATION', 'Укажите название филиала');
  const { rows } = await pool.query('INSERT INTO branches(name,address) VALUES ($1,$2) RETURNING *', [name, address]);
  await audit(pool, req.user.id, 'branch.create', 'branch', rows[0].id, { name });
  res.json(rows[0]);
}));
r.patch('/branches/:id', roles(OWNER), wrap(async (req, res) => {
  const { name, address, active } = req.body;
  const { rows } = await pool.query(
    'UPDATE branches SET name=COALESCE($2,name), address=COALESCE($3,address), active=COALESCE($4,active) WHERE id=$1 RETURNING *',
    [req.params.id, name, address, active]);
  await audit(pool, req.user.id, 'branch.update', 'branch', req.params.id, req.body);
  res.json(rows[0]);
}));

// ---------- users ----------
r.get('/users', roles(OWNER, BA), wrap(async (req, res) => {
  const b = branchOf(req);
  const { rows } = await pool.query(
    `SELECT u.id,u.login,u.full_name,u.role,u.branch_id,u.permissions,u.active,b.name branch
       FROM users u LEFT JOIN branches b ON b.id=u.branch_id
      WHERE ($1::int IS NULL OR u.branch_id=$1) ORDER BY u.id`, [b]);
  res.json(rows);
}));
r.post('/users', roles(OWNER, BA), wrap(async (req, res) => {
  const { login, password, full_name, role, branch_id, permissions = {} } = req.body;
  if (!login || !password || !full_name) throw new HttpError(400, 'VALIDATION', 'Заполните логин, пароль и имя');
  let role2 = role, branch2 = branch_id;
  if (req.user.role === BA) { role2 = WH; branch2 = req.user.branch_id; }
  if (![OWNER, BA, WH].includes(role2)) throw new HttpError(400, 'VALIDATION', 'Неверная роль');
  if (role2 !== OWNER && !branch2) branch2 = await defaultBranch();
  if (role2 !== OWNER && !branch2) throw new HttpError(400, 'BRANCH_REQUIRED', 'Назначьте филиал');
  try {
    const { rows } = await pool.query(
      'INSERT INTO users(login,password_hash,full_name,role,branch_id,permissions) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,login,full_name,role,branch_id',
      [login.trim(), bcrypt.hashSync(password, 10), full_name, role2, role2 === OWNER ? null : branch2, permissions]);
    await audit(pool, req.user.id, 'user.create', 'user', rows[0].id, { login, role: role2 });
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'LOGIN_TAKEN', 'Такой логин уже есть');
    throw e;
  }
}));
r.patch('/users/:id', roles(OWNER), wrap(async (req, res) => {
  const { full_name, active, permissions, password, role } = req.body;
  let { branch_id } = req.body;
  // смена роли: только главный администратор; себе роль не меняем, последнего главного администратора не убираем
  if (role != null) {
    if (![OWNER, BA, WH].includes(role)) throw new HttpError(400, 'VALIDATION', 'Неверная роль');
    if (Number(req.params.id) === req.user.id) throw new HttpError(409, 'SELF_ROLE', 'Свою роль менять нельзя');
    const u = (await pool.query('SELECT role FROM users WHERE id=$1', [req.params.id])).rows[0];
    if (!u) throw new HttpError(404, 'NOT_FOUND', 'Сотрудник не найден');
    if (u.role === OWNER && role !== OWNER) {
      const n = (await pool.query("SELECT count(*)::int n FROM users WHERE role='owner' AND active AND id<>$1", [req.params.id])).rows[0].n;
      if (!n) throw new HttpError(409, 'LAST_OWNER', 'Нельзя убрать последнего главного администратора');
    }
    if (role !== OWNER && !branch_id) branch_id = (await pool.query('SELECT branch_id FROM users WHERE id=$1', [req.params.id])).rows[0].branch_id || await defaultBranch();
    await pool.query('UPDATE users SET role=$2, branch_id=$3 WHERE id=$1', [req.params.id, role, role === OWNER ? null : branch_id]);
    // открытые сессии Telegram-бота с прежней ролью пересоздавать не нужно: бот берёт роль из базы
  }
  if (active === false && Number(req.params.id) === req.user.id) throw new HttpError(409, 'SELF_DISABLE', 'Себя отключить нельзя');
  const { rows } = await pool.query(
    `UPDATE users SET full_name=COALESCE($2,full_name), branch_id=COALESCE($3,branch_id), active=COALESCE($4,active),
       permissions=COALESCE($5,permissions), password_hash=COALESCE($6,password_hash) WHERE id=$1
     RETURNING id,login,full_name,role,branch_id,active`,
    [req.params.id, full_name, branch_id, active, permissions, password ? bcrypt.hashSync(password, 10) : null]);
  await audit(pool, req.user.id, 'user.update', 'user', req.params.id, { ...req.body, password: password ? '***' : undefined });
  res.json(rows[0]);
}));

// ---------- clients ----------
const clientSelect = `c.id,c.code,c.first_name,c.last_name,c.phone,c.active,c.created_at,c.branch_id,
  (c.telegram_chat_id IS NOT NULL) telegram, c.telegram_username, c.telegram_linked_at`;

// поиск: «EXPO208», «208», телефон в любом виде (8 775…, +7 775…), имя
r.get('/clients', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const codeQ = q.toUpperCase().replace(/^EXP[OО0]?\s*/, '');
  const code = /^\d{1,6}$/.test(codeQ) ? Number(codeQ) : null;
  let digits = q.replace(/\D/g, '');
  if (digits.length === 11 && digits[0] === '7') digits = '8' + digits.slice(1);
  if (digits.startsWith('7') && digits.length >= 4 && q.trim().startsWith('+')) digits = '8' + digits.slice(1);
  const phoneQ = digits.length >= 4 ? digits.replace(/^8/, '') : '';
  const b = req.user.role === BA ? req.user.branch_id : null;
  const limit = Math.min(Number(req.query.limit) || 50, 200), offset = Number(req.query.offset) || 0;
  const { rows } = await pool.query(
    `SELECT ${clientSelect},
        (SELECT count(*)::int FROM parcels p WHERE p.client_id=c.id AND p.status='in_transit') in_transit,
        (SELECT count(*)::int FROM parcels p WHERE p.client_id=c.id AND p.status='on_stock') on_stock,
        (SELECT count(*)::int FROM parcels p WHERE p.client_id=c.id AND p.status='issued') issued
       FROM clients c
      WHERE ($1='' OR c.code=$5 OR ($6<>'' AND regexp_replace(c.phone,'\\D','','g') LIKE '%'||$6||'%')
             OR c.first_name ILIKE '%'||$1||'%')
        AND ($2::int IS NULL OR c.branch_id=$2)
      ORDER BY (c.code=$5) DESC NULLS LAST, c.code DESC LIMIT $3 OFFSET $4`, [q, b, limit, offset, code, phoneQ]);
  res.json(rows);
}));

r.get('/clients/by-code/:code', wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT ${clientSelect} FROM clients c WHERE c.code=$1`, [Number(req.params.code) || 0]);
  if (!rows[0]) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент с таким личным кодом не найден');
  if (!rows[0].active) throw new HttpError(409, 'CLIENT_DISABLED', 'Клиент отключён');
  res.json(rows[0]);
}));

// удалённые клиенты, чей код сейчас свободен: по одной, последней записи об удалении на код
r.get('/clients/deleted', roles(OWNER, BA), wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT * FROM (
      SELECT DISTINCT ON (a.details->>'code') a.id, a.created_at, u.full_name user_name, (a.details->>'code')::int code, a.details->>'name' "name", a.details->>'phone' phone
        FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE a.action='client.delete' AND a.details->>'code' ~ '^\\d+$'
       ORDER BY a.details->>'code', a.id DESC) d
     WHERE NOT EXISTS (SELECT 1 FROM clients c WHERE c.code=d.code) ORDER BY d.id DESC LIMIT 100`);
  res.json(rows);
}));
// вернуть удалённого клиента с прежним кодом, именем и телефоном (задача №8 из бота доработок, 2026-12-24).
// Пароль — первичный (или случайный, если первичный не задан). Оплаты, взвешивания и привязка товаров не возвращаются.
r.post('/clients/restore', roles(OWNER, BA), wrap(async (req, res) => {
  const pw = await clientPassword(pool);
  const branch = await defaultBranch();
  const out = await tx(async (c) => {
    const a = (await c.query("SELECT details FROM audit_log WHERE id=$1 AND action='client.delete' FOR UPDATE", [Number(req.body?.id) || 0])).rows[0];
    const code = Number(a?.details?.code), phone = normPhone(a?.details?.phone || '');
    if (!code) throw new HttpError(404, 'NOT_FOUND', 'Запись об удалении клиента не найдена');
    if ((await c.query('SELECT 1 FROM clients WHERE code=$1', [code])).rows[0]) throw new HttpError(409, 'CODE_TAKEN', `Код EXPO${code} уже занят`);
    const same = phone ? (await c.query(`SELECT code FROM clients WHERE right(regexp_replace(phone,'\\D','','g'),10)=$1 LIMIT 1`, [phone.slice(-10)])).rows[0] : null;
    if (same) throw new HttpError(409, 'PHONE_EXISTS', `Телефон ${fmtPhone(phone)} уже записан на EXPO${same.code}: клиент зарегистрировался заново`);
    const cl = (await c.query(`INSERT INTO clients(code,first_name,last_name,phone,password_hash,branch_id,pw_temp) VALUES ($1,$2,'',$3,$4,$5,$6) RETURNING id,code,first_name,phone`,
      [code, a.details.name || '', phone ? fmtPhone(phone) : '', pw.hash, branch, pw.temp])).rows[0];
    await audit(c, req.user.id, 'client.restore', 'client', cl.id, { code, name: cl.first_name, phone: cl.phone });
    return cl;
  });
  res.json({ ...out, password: pw.plain, initial: pw.temp });
}));

// последний код по порядку. Начинаем от прежнего счётчика и идём вверх, пока разрыв не больше 100:
// так отдельные большие коды (например 9999 из старого файла) и старые коды, заведённые на приёмке, не сбивают подсказку
async function lastClientCode() {
  const base = Number((await pool.query("SELECT last_value FROM counters WHERE name='client_code'")).rows[0]?.last_value || 0);
  const codes = (await pool.query('SELECT code FROM clients ORDER BY code')).rows.map((x) => Number(x.code));
  let last = 0;
  for (const c of codes) { if (c > base && c - Math.max(base, last) > 100) break; last = c; }
  return last;
}
r.get('/clients/last-code', roles(OWNER, BA), wrap(async (req, res) => {
  const last = await lastClientCode();
  const c = (await pool.query('SELECT first_name,created_at FROM clients WHERE code=$1', [last])).rows[0];
  res.json({ last, next: last < 9999 ? last + 1 : null, name: c?.first_name || '', created_at: c?.created_at || null });
}));

r.get('/clients/:id', wrap(async (req, res) => {
  const c = await pool.query(`SELECT ${clientSelect} FROM clients c WHERE c.id=$1`, [req.params.id]);
  if (!c.rows[0]) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  const p = await pool.query('SELECT id,track,status,shipped_at,received_at,issued_at,branch_id FROM parcels WHERE client_id=$1 ORDER BY id DESC LIMIT 500', [req.params.id]);
  res.json({ ...c.rows[0], parcels: p.rows });
}));

r.post('/clients', roles(OWNER, BA), wrap(async (req, res) => {
  const { phone, branch_id } = req.body;
  const first_name = String(req.body.first_name ?? '').trim(); // имя необязательно (решение владельца 2026-12-20)
  if (!phone) throw new HttpError(400, 'VALIDATION', 'Заполните телефон');
  if (normPhone(phone).length !== 11) throw new HttpError(400, 'VALIDATION', 'Телефон в виде 8 7XX XXX XX XX');
  // код указывает администратор, автоматически коды не выдаются (решение владельца 2027-01-01)
  const raw = String(req.body.code ?? '').trim().toUpperCase().replace(/^EXP[OО0]?\s*/, '');
  if (!raw) throw new HttpError(400, 'VALIDATION', 'Укажите код клиента');
  if (!/^\d{1,4}$/.test(raw) || Number(raw) < 1) throw new HttpError(400, 'VALIDATION', 'Код клиента: от 1 до 4 цифр (например 208 или 1435)');
  const code = Number(raw);
  const b = branchOf(req, branch_id) || await defaultBranch();
  const pw = await clientPassword(pool);
  const client = await tx(async (c) => {
    const { rows } = await c.query(
      `INSERT INTO clients(code,first_name,last_name,phone,password_hash,branch_id,pw_temp) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (code) DO NOTHING RETURNING id,code,first_name,last_name,phone`,
      [code, first_name, '', fmtPhone(phone), pw.hash, b, pw.temp]);
    if (!rows[0]) throw new HttpError(409, 'CODE_TAKEN', `Код EXPO${code} уже занят другим клиентом`);
    await audit(c, req.user.id, 'client.create', 'client', rows[0].id, { code, manual_code: true });
    return rows[0];
  });
  res.json({ ...client, password: pw.plain, initial: pw.temp });
}));

r.patch('/clients/:id', roles(OWNER, BA), wrap(async (req, res) => {
  const { first_name, phone, active, reset_password, password, password_temp, telegram_unlink } = req.body;
  const t = (s) => (s == null ? null : String(s).trim() || null);
  if (phone != null && normPhone(phone).length < 10) throw new HttpError(400, 'VALIDATION', 'Проверьте номер телефона');
  // пароль, который сотрудник задал сам: по умолчанию постоянный, с password_temp клиент сменит его при первом входе
  const manual = password == null ? null : String(password).trim();
  if (manual != null && (manual.length < 6 || manual.length > 72 || /\s/.test(manual))) throw new HttpError(400, 'VALIDATION', 'Пароль — не короче 6 символов и без пробелов');
  const pw = manual == null && reset_password ? String(crypto.randomInt(0, 10000)).padStart(4, '0') : null; // временный, клиент сменит при входе
  const newPw = manual ?? pw;
  const before = (await pool.query('SELECT first_name,last_name,phone,active,telegram_chat_id FROM clients WHERE id=$1', [req.params.id])).rows[0];
  if (!before) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  const { rows } = await pool.query(
    `UPDATE clients SET first_name=COALESCE($2,first_name), last_name=COALESCE($3,last_name), phone=COALESCE($4,phone),
       active=COALESCE($5,active), password_hash=COALESCE($6,password_hash), pw_temp=CASE WHEN $6 IS NULL THEN pw_temp ELSE $8 END,
       telegram_chat_id=CASE WHEN $7 THEN NULL ELSE telegram_chat_id END,
       telegram_username=CASE WHEN $7 THEN NULL ELSE telegram_username END,
       telegram_linked_at=CASE WHEN $7 THEN NULL ELSE telegram_linked_at END
     WHERE id=$1 RETURNING id,code,first_name,last_name,phone,active`,
    [req.params.id, t(first_name), null, phone == null ? null : t(fmtPhone(phone)), active ?? null, newPw ? bcrypt.hashSync(newPw, 10) : null, !!telegram_unlink, manual == null || !!password_temp]);
  const changes = {};
  for (const k of ['first_name', 'phone', 'active']) if (rows[0][k] !== before[k]) changes[k] = { old: before[k], new: rows[0][k] };
  if (telegram_unlink && before.telegram_chat_id) changes.telegram = 'отвязан';
  if (newPw) changes.password = manual == null ? 'сброшен' : 'задан вручную';
  await audit(pool, req.user.id, 'client.update', 'client', req.params.id, { code: rows[0].code, ...changes });
  res.json({ ...rows[0], password: pw || undefined });
}));

// персональная ссылка на бота: клиент открывает её, нажимает «Старт» — и его Telegram привязан к коду
r.post('/clients/:id/telegram-link', roles(OWNER, BA), wrap(async (req, res) => {
  const token = crypto.randomBytes(9).toString('base64url');
  const { rows } = await pool.query('UPDATE clients SET telegram_link_token=$2 WHERE id=$1 RETURNING code', [req.params.id, token]);
  if (!rows[0]) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  const bot = await clientBotUsername();
  if (!bot) throw new HttpError(409, 'BOT_OFF', 'Telegram-бот ещё ни разу не запускался: ссылку сделать нельзя');
  await audit(pool, req.user.id, 'client.telegram_link', 'client', req.params.id, { code: rows[0].code });
  res.json({ url: `https://t.me/${bot}?start=c${token}`, bot });
}));

// удаление клиента — главный администратор и администратор филиала.
// Взвешивания, выдачи и оплаты клиента удаляются; трек-коды остаются в базе:
// те, что ещё лежат на складе, возвращаются в «В пути» без клиента, выданные остаются выданными.
r.get('/clients/:id/delete-info', roles(OWNER, BA), wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT c.code,c.first_name,c.last_name,
      (SELECT count(*)::int FROM parcels p WHERE p.client_id=c.id) parcels,
      (SELECT count(*)::int FROM parcels p WHERE p.client_id=c.id AND p.status='on_stock') on_stock,
      (SELECT count(*)::int FROM payments x WHERE x.client_id=c.id) payments
    FROM clients c WHERE c.id=$1`, [req.params.id]);
  if (!rows[0]) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  res.json(rows[0]);
}));
r.delete('/clients/:id', roles(OWNER, BA), wrap(async (req, res) => {
  const id = Number(req.params.id) || 0;
  const out = await tx(async (c) => {
    const cl = (await c.query('SELECT * FROM clients WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!cl) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
    const stock = await c.query(`UPDATE parcels SET client_id=NULL,status='in_transit',received_at=NULL,received_by=NULL,weighing_id=NULL,issue_id=NULL,
        issued_at=NULL,issued_by=NULL,tg_notified_at=NULL,reminded_days=0,photo_id=NULL WHERE client_id=$1 AND status<>'issued' RETURNING track`, [id]);
    const issued = await c.query('UPDATE parcels SET client_id=NULL,weighing_id=NULL,issue_id=NULL WHERE client_id=$1 RETURNING track', [id]);
    await c.query('DELETE FROM payments WHERE client_id=$1', [id]);
    await c.query('DELETE FROM weighing_history WHERE weighing_id IN (SELECT id FROM weighings WHERE client_id=$1)', [id]);
    await c.query('DELETE FROM weighings WHERE client_id=$1', [id]);
    await c.query('DELETE FROM issues WHERE client_id=$1', [id]);
    await c.query('DELETE FROM telegram_outbox WHERE client_id=$1', [id]);
    await c.query('DELETE FROM clients WHERE id=$1', [id]);
    const info = { code: cl.code, name: `${cl.first_name}`.trim(), phone: cl.phone, returned_to_transit: stock.rows.length, issued_unlinked: issued.rows.length };
    await audit(c, req.user.id, 'client.delete', 'client', id, info);
    return info;
  });
  res.json({ ok: true, ...out });
}));

// ---------- загрузка базы клиентов (боевой старт) ----------
// Столбцы: Код | Имя | Телефон. Столбец «Фамилия» в старых файлах пропускаем; «ФИО» берём целиком как имя.
// Заголовки ищем по названию, без заголовков — по порядку.
const HEAD = {
  code: /^(код|личный ?код|код ?клиента|code|expo)/i, first: /^(имя|first)/i, last: /^(фамилия|last)/i,
  fio: /^(фио|клиент|ф\.?и\.?о\.?|name|имя ?и ?фамилия)$/i, phone: /^(телефон|тел|номер|phone|моб)/i,
};
function parseCsv(text) {
  const sep = (text.split('\n')[0].match(/;/g) || []).length >= (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
async function readTable(file) {
  const name = (file.originalname || '').toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    let text = file.buffer.toString('utf8');
    if (text.includes('�')) text = new TextDecoder('windows-1251').decode(file.buffer); // CSV из старого Excel
    return parseCsv(text.replace(/^﻿/, ''));
  }
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(file.buffer); } catch { throw new HttpError(400, 'BAD_FILE', 'Не удалось прочитать файл. Нужен Excel (.xlsx) или CSV'); }
  const ws = wb.worksheets[0]; const out = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals = [];
    for (let i = 1; i <= Math.max(row.cellCount, 6); i++) {
      const v = row.getCell(i).value;
      vals.push(v == null ? '' : typeof v === 'object' ? String(v.text ?? v.result ?? (v.richText ? v.richText.map((x) => x.text).join('') : '')) : String(v));
    }
    out.push(vals);
  });
  return out;
}

r.post('/clients/import', roles(OWNER), upload.single('file'), wrap(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'VALIDATION', 'Прикрепите файл');
  const dry = req.body.dry === '1';
  const branch = branchOf(req, req.body.branch_id) || await defaultBranch();
  const table = (await readTable(req.file)).map((r2) => r2.map((x) => String(x ?? '').trim())).filter((r2) => r2.some(Boolean));
  if (!table.length) throw new HttpError(400, 'VALIDATION', 'Файл пустой');
  // где какие столбцы
  const col = {}; const h = table[0];
  h.forEach((x, i) => { for (const [k, re] of Object.entries(HEAD)) if (col[k] == null && re.test(x)) { col[k] = i; break; } });
  let start = 1;
  if (col.code == null || col.phone == null || (col.first == null && col.fio == null)) {
    if (/\d/.test(h[0] || '') && h.length >= 3) { // без заголовков: Код, Имя, Телефон (старый вид: Код, Имя, Фамилия, Телефон)
      start = 0;
      if (h.filter(Boolean).length >= 4) Object.assign(col, { code: 0, first: 1, phone: 3, fio: undefined });
      else Object.assign(col, { code: 0, first: 1, phone: 2, fio: undefined });
    } else throw new HttpError(400, 'BAD_HEADERS', 'Не нашёл столбцы. Нужны: Код, Имя, Телефон (первая строка — названия столбцов)');
  }
  const seenCode = new Set(), good = [], errors = [];
  for (let i = start; i < table.length; i++) {
    const row = table[i], line = i + 1;
    const codeRaw = (row[col.code] || '').toUpperCase().replace(/^EXP[OО0]?\s*/, '').replace(/\s/g, '');
    let first = col.first != null ? row[col.first] || '' : '';
    if (col.fio != null && !first) first = (row[col.fio] || '').split(/\s+/).filter(Boolean).join(' ');
    const phone = fmtPhone(row[col.phone]);
    const err = (reason) => errors.push({ row: line, code: row[col.code] || '', name: first, phone: row[col.phone] || '', reason });
    if (!/^\d{1,5}$/.test(codeRaw) || Number(codeRaw) < 1) { err('Неверный код (нужны цифры, например 208 или EXPO208)'); continue; }
    if (!first) { err('Нет имени'); continue; }
    if (normPhone(phone).length !== 11) { err('Неверный телефон'); continue; }
    const code = Number(codeRaw);
    if (seenCode.has(code)) { err('Код повторяется в файле'); continue; }
    seenCode.add(code);
    good.push({ row: line, code, first, phone });
  }
  const taken = new Set((await pool.query('SELECT code FROM clients WHERE code=ANY($1)', [good.map((g) => g.code)])).rows.map((x) => x.code));
  const fresh = good.filter((g) => { if (taken.has(g.code)) { errors.push({ row: g.row, code: g.code, name: g.first, phone: g.phone, reason: 'Такой код уже есть в базе (пропущен)' }); return false; } return true; });
  errors.sort((a, b2) => a.row - b2.row);
  const summary = { total: table.length - start, ok: fresh.length, skipped: errors.length, errors: errors.slice(0, 300), preview: fresh.slice(0, 10) };
  if (dry) return res.json({ ...summary, dry: true });
  const init = await clientPassword(pool, 4);
  await tx(async (c) => {
    for (const g of fresh) {
      await c.query('INSERT INTO clients(code,first_name,last_name,phone,password_hash,branch_id,pw_temp) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [g.code, g.first, '', g.phone, init.temp ? init.hash : bcrypt.hashSync(genPassword(), 4), branch, init.temp]);
    }
    // счётчик кодов не трогаем: новые клиенты получают следующий свободный номер после счётчика, занятые пропускаются.
    // Раньше счётчик прыгал на самый большой код из файла (например 9999 → новые с 10000).
    await audit(c, req.user.id, 'client.import', 'client', '', { file: req.file.originalname, ok: fresh.length, skipped: errors.length });
  });
  res.json(summary);
}));

// пример файла для загрузки клиентов
r.get('/clients-import-template.xlsx', roles(OWNER), wrap(async (req, res) => {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Клиенты');
  ws.columns = [{ header: 'Код', width: 10 }, { header: 'Имя', width: 22 }, { header: 'Телефон', width: 18 }];
  ws.addRow([208, 'Айгерим', '87751234567']); ws.addRow(['EXPO1435', 'Ерлан', '+7 701 765 43 21']);
  ws.getRow(1).font = { bold: true };
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent('Шаблон-клиенты.xlsx'));
  await wb.xlsx.write(res); res.end();
}));

// ---------- импорт ----------
// трек, который клиент добавил сам («Ожидается»), а в файле из Китая он записан иначе (без букв JT/YT/SF… в начале или с ними):
// товар из файла получает этого клиента и становится «В пути», а запись клиента удаляется. Только при однозначном совпадении.
const MERGE_SELF = `WITH m AS (
  SELECT s.id sid, s.client_id cid, min(x.id) xid
    FROM parcels s JOIN imports si ON si.id=s.import_id AND si.filename='Кабинет клиента'
    JOIN parcels x ON regexp_replace(x.track,'^[A-Z]{1,3}','')=regexp_replace(s.track,'^[A-Z]{1,3}','') AND x.id<>s.id
    JOIN imports xi ON xi.id=x.import_id AND xi.filename<>'Кабинет клиента'
   WHERE s.status='in_transit' AND s.client_id IS NOT NULL AND x.status='in_transit' AND x.client_id IS NULL
     AND length(regexp_replace(s.track,'^[A-Z]{1,3}',''))>=8
   GROUP BY s.id, s.client_id HAVING count(*)=1),
 u AS (UPDATE parcels x SET client_id=m.cid FROM m WHERE x.id=m.xid RETURNING x.track),
 d AS (DELETE FROM parcels s USING m WHERE s.id=m.sid RETURNING s.import_id),
 di AS (DELETE FROM imports i WHERE i.id IN (SELECT import_id FROM d) AND i.filename='Кабинет клиента')
SELECT track FROM u`;

// дата, с которой трек-коды загрузки числятся на складе в Китае: выбирает администратор, без неё — сегодня (Казахстан, UTC+5)
function importDate(v) {
  const today = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10), day = String(v || '').trim() || today;
  const at = new Date(`${day}T12:00:00+05:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) throw new HttpError(400, 'VALIDATION', 'Проверьте дату импорта');
  if (day > today) throw new HttpError(400, 'VALIDATION', 'Дата импорта не может быть в будущем');
  if (day < '2020-01-01') throw new HttpError(400, 'VALIDATION', 'Проверьте год в дате импорта');
  return { day, at: day === today ? new Date() : at };
}
r.post('/imports', roles(OWNER, BA), upload.single('file'), wrap(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'VALIDATION', 'Прикрепите Excel-файл');
  const branch = await needBranch(req, req.body.branch_id);
  const date = importDate(req.body.date);
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(req.file.buffer); } catch { throw new HttpError(400, 'BAD_FILE', 'Не удалось прочитать файл. Нужен формат .xlsx'); }
  const seen = new Set(), valid = [], errorRows = [];
  let total = 0, dups = 0;
  wb.eachSheet((ws) => ws.eachRow((row, n) => {
    const v = row.getCell(1).value;
    const raw = v && typeof v === 'object' ? (v.text ?? v.result ?? '') : v;
    const track = normTrack(raw);
    if (!track) return;
    if (n === 1 && /^[A-ZА-Я_]*(TRACK|ТРЕК|НОМЕР|NO)/.test(track) && !/\d/.test(track)) return;
    total++;
    if (!/^[A-Z0-9-]{6,40}$/.test(track)) { errorRows.push({ row: n, value: String(raw), reason: 'Неверный формат' }); return; }
    if (seen.has(track)) { dups++; errorRows.push({ row: n, value: track, reason: 'Дубль в файле' }); return; }
    seen.add(track); valid.push(track);
  }));
  const out = await tx(async (c) => {
    const imp = await c.query('INSERT INTO imports(filename,user_id,branch_id,ship_date) VALUES ($1,$2,$3,$4) RETURNING id', [req.file.originalname, req.user.id, branch, date.day]);
    const id = imp.rows[0].id;
    const ins = await c.query(
      `INSERT INTO parcels(track,import_id,branch_id,shipped_at) SELECT t,$2,$3,$4 FROM unnest($1::text[]) t ON CONFLICT (track) DO NOTHING RETURNING track`,
      [valid, id, branch, date.at]);
    const added = new Set(ins.rows.map((x) => x.track));
    // трек-коды, которые клиент заранее добавил в кабинете («Ожидается»), переходят в этот файл и становятся «В пути»
    const own = await c.query(
      `UPDATE parcels p SET import_id=$2, shipped_at=$3 FROM imports i
        WHERE i.id=p.import_id AND i.filename='Кабинет клиента' AND p.status='in_transit' AND p.track = ANY($1::text[]) RETURNING p.track`, [valid, id, date.at]);
    for (const x of own.rows) added.add(x.track);
    await c.query(MERGE_SELF);
    for (const t of valid) if (!added.has(t)) { dups++; errorRows.push({ value: t, reason: 'Уже есть в базе' }); }
    const ok = added.size, errors = errorRows.length - dups;
    await c.query('UPDATE imports SET total=$2,ok=$3,duplicates=$4,errors=$5,error_rows=$6 WHERE id=$1',
      [id, total, ok, dups, errors, JSON.stringify(errorRows.slice(0, 500))]);
    await audit(c, req.user.id, 'import.create', 'import', id, { file: req.file.originalname, ok, dups, errors, date: date.day });
    return { id, date: date.day, total, ok, duplicates: dups, errors, error_rows: errorRows.slice(0, 100) };
  });
  res.json(out);
}));

// ручной ввод одного трек-кода (для тестирования): трек + необязательно код клиента EXPO.
// С кодом клиента товар сразу виден клиенту в кабинете как «Склад Китай»; на складе его всё равно нужно принять.
r.post('/imports/manual', roles(OWNER, BA), wrap(async (req, res) => {
  const track = normTrack(req.body.track);
  if (!/^[A-Z0-9-]{6,40}$/.test(track)) throw new HttpError(400, 'VALIDATION', 'Трек-код: от 6 до 40 латинских букв и цифр');
  const codeRaw = String(req.body.client_code ?? '').trim().toUpperCase().replace(/^EXP[OО0]?\s*/, '');
  const branch = await needBranch(req, req.body.branch_id);
  const date = importDate(req.body.date);
  const out = await tx(async (c) => {
    let cl = null;
    if (codeRaw) {
      cl = (await c.query('SELECT id,code,first_name,last_name,active FROM clients WHERE code=$1', [Number(codeRaw) || 0])).rows[0];
      if (!cl) throw new HttpError(404, 'CLIENT_NOT_FOUND', `Клиент EXPO${codeRaw} не найден`);
      if (!cl.active) throw new HttpError(409, 'CLIENT_DISABLED', 'Клиент отключён');
    }
    const ex = (await c.query(`SELECT p.id,p.client_id,p.status,i.filename FROM parcels p LEFT JOIN imports i ON i.id=p.import_id WHERE p.track=$1`, [track])).rows[0];
    const self = ex && ex.filename === 'Кабинет клиента' && ex.status === 'in_transit'; // клиент добавил сам → переходит в «В пути»
    if (ex && !self) throw new HttpError(409, 'TRACK_EXISTS', `Трек-код ${track} уже есть в базе`);
    const imp = (await c.query(`INSERT INTO imports(filename,user_id,branch_id,total,ok,ship_date) VALUES ('Ручной ввод',$1,$2,1,1,$3) RETURNING id`, [req.user.id, branch, date.day])).rows[0];
    if (self) await c.query('UPDATE parcels SET import_id=$2, shipped_at=$4, client_id=COALESCE($3, client_id) WHERE id=$1', [ex.id, imp.id, cl?.id || null, date.at]);
    else await c.query('INSERT INTO parcels(track,import_id,branch_id,client_id,shipped_at) VALUES ($1,$2,$3,$4,$5)', [track, imp.id, branch, cl?.id || null, date.at]);
    await c.query(MERGE_SELF);
    await audit(c, req.user.id, 'import.manual', 'parcel', track, { client_code: cl?.code || null, date: date.day });
    return { track, date: date.day, client_code: cl?.code || null, client_name: cl ? `${cl.first_name}` : null };
  });
  res.json(out);
}));

r.get('/imports', roles(OWNER, BA), wrap(async (req, res) => {
  const b = branchOf(req);
  const { rows } = await pool.query(
    `SELECT i.*, to_char(i.ship_date,'YYYY-MM-DD') ship_date, u.full_name user_name, br.name branch,
       (SELECT count(*)::int FROM parcels p WHERE p.import_id=i.id AND p.status='in_transit' AND p.received_at IS NULL) removable
       FROM imports i LEFT JOIN users u ON u.id=i.user_id LEFT JOIN branches br ON br.id=i.branch_id
      WHERE ($1::int IS NULL OR i.branch_id=$1) ORDER BY i.id DESC LIMIT 100`, [b]);
  res.json(rows.map(({ error_rows, ...x }) => x));
}));

// удаляет только непринятые треки: принятые товары защищены
r.delete('/imports/:id/parcels', roles(OWNER, BA), wrap(async (req, res) => {
  const b = branchOf(req);
  const { rows } = await pool.query(
    `DELETE FROM parcels WHERE import_id=$1 AND status='in_transit' AND received_at IS NULL AND ($2::int IS NULL OR branch_id=$2) RETURNING id`,
    [req.params.id, b]);
  const kept = await pool.query('SELECT count(*)::int n FROM parcels WHERE import_id=$1', [req.params.id]);
  await audit(pool, req.user.id, 'import.delete_parcels', 'import', req.params.id, { deleted: rows.length, protected: kept.rows[0].n });
  res.json({ deleted: rows.length, protected: kept.rows[0].n });
}));

// ---------- треки ----------
// список треков: поиск по трек-коду или коду клиента (208 / EXPO208), фильтр по статусу.
// Отдаёт страницу строк и общее количество найденного (заголовок X-Total-Count и /parcels/count).
const PARCEL_STATUS = { in_transit: 'В пути', on_stock: 'На складе', issued: 'Выдано' };
function parcelFilter(req) {
  const q = normTrack(req.query.q), status = PARCEL_STATUS[req.query.status] ? req.query.status : null;
  const codeQ = q.replace(/^EXP[OО0]?/, '');
  const b = branchOf(req, req.query.branch_id);
  // период: по дате приёмки (по умолчанию), отправки или выдачи; даты — по времени Казахстана (UTC+5)
  const col = { received: 'p.received_at', shipped: 'p.shipped_at', issued: 'p.issued_at' }[req.query.date_by] || 'p.received_at';
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  const local = `((${col} AT TIME ZONE 'UTC') + interval '5 hours')::date`;
  return { where: `($1='' OR p.track LIKE '%'||$1||'%' OR ($2<>'' AND c.code::text=$2)) AND ($3::text IS NULL OR p.status=$3) AND ($4::int IS NULL OR p.branch_id=$4)
        AND ($5::date IS NULL OR ${local} >= $5::date) AND ($6::date IS NULL OR ${local} <= $6::date)`,
    params: [q, /^\d{1,5}$/.test(codeQ) ? String(Number(codeQ)) : '', status, b, day(req.query.from), day(req.query.to)] };
}
const PARCEL_FROM = `FROM parcels p LEFT JOIN clients c ON c.id=p.client_id LEFT JOIN branches br ON br.id=p.branch_id
       LEFT JOIN weighings w ON w.id=p.weighing_id`;
const PARCEL_COLS = `p.id,p.track,p.status,p.shipped_at,p.received_at,p.issued_at,p.branch_id,br.name branch,c.code client_code,c.first_name client_name,c.phone client_phone,
            p.weighing_id,p.photo_id,w.weight_kg,w.mode weighing_mode`;

r.get('/parcels', wrap(async (req, res) => {
  const f = parcelFilter(req);
  const limit = Math.min(Number(req.query.limit) || 50, 500), offset = Math.max(0, Number(req.query.offset) || 0);
  const [{ rows }, cnt] = await Promise.all([
    pool.query(`SELECT ${PARCEL_COLS} ${PARCEL_FROM} WHERE ${f.where} ORDER BY p.id DESC LIMIT ${limit} OFFSET ${offset}`, f.params),
    pool.query(`SELECT count(*)::int n ${PARCEL_FROM} WHERE ${f.where}`, f.params),
  ]);
  res.setHeader('X-Total-Count', String(cnt.rows[0].n));
  res.json(rows);
}));
r.get('/parcels/count', wrap(async (req, res) => {
  const f = parcelFilter(req);
  res.json({ total: (await pool.query(`SELECT count(*)::int n ${PARCEL_FROM} WHERE ${f.where}`, f.params)).rows[0].n });
}));

// выгрузка в Excel — все найденные треки с текущими фильтрами (без ограничения на страницу)
r.get('/parcels/export.xlsx', wrap(async (req, res) => {
  const f = parcelFilter(req);
  const { rows } = await pool.query(`SELECT ${PARCEL_COLS} ${PARCEL_FROM} WHERE ${f.where} ORDER BY p.id DESC LIMIT 100000`, f.params);
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Трек-коды');
  ws.columns = [
    { header: 'Трек-код', key: 'track', width: 24 }, { header: 'Статус', key: 'status', width: 12 },
    { header: 'Код клиента', key: 'code', width: 13 }, { header: 'Имя', key: 'name', width: 20 }, { header: 'Телефон', key: 'phone', width: 15 },
    { header: 'Отправлен', key: 'shipped', width: 12, style: { numFmt: 'dd.mm.yyyy' } },
    { header: 'Принят', key: 'received', width: 17, style: { numFmt: 'dd.mm.yyyy hh:mm' } },
    { header: 'Выдан', key: 'issued', width: 17, style: { numFmt: 'dd.mm.yyyy hh:mm' } },
    { header: 'Вес, кг', key: 'weight', width: 10 }, { header: 'Взвешивание', key: 'wmode', width: 14 },
  ];
  // даты в Excel — по времени Казахстана (UTC+5), иначе Excel покажет UTC
  const local = (d) => (d ? new Date(new Date(d).getTime() + 5 * 3600e3) : null);
  for (const p of rows) ws.addRow({ track: p.track, status: PARCEL_STATUS[p.status] || p.status, code: p.client_code ? 'EXPO' + p.client_code : '',
    name: p.client_name || '', phone: p.client_phone || '', shipped: local(p.shipped_at), received: local(p.received_at), issued: local(p.issued_at),
    weight: p.weight_kg != null ? Number(p.weight_kg) : null, wmode: p.weighing_id ? (p.weighing_mode === 'single' ? 'отдельно' : 'общим весом') : '' });
  ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }]; ws.autoFilter = { from: 'A1', to: 'J1' };
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent('Трек-коды.xlsx'));
  await wb.xlsx.write(res); res.end();
}));

r.get('/parcels/:track/history', wrap(async (req, res) => {
  const t = normTrack(req.params.track);
  const p = await pool.query('SELECT id FROM parcels WHERE track=$1', [t]);
  if (!p.rows[0]) throw new HttpError(404, 'TRACK_NOT_FOUND', 'Трек-код не найден');
  const { rows } = await pool.query(
    `SELECT a.created_at, a.action, a.details, u.full_name user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
      WHERE a.entity='parcel' AND a.entity_id=$1 ORDER BY a.id`, [t]);
  res.json(rows);
}));

// исправление ошибочной операции — только главный администратор
r.post('/parcels/:track/correct', roles(OWNER), wrap(async (req, res) => {
  const t = normTrack(req.params.track);
  const { status, unlink, reason = '' } = req.body;
  const out = await tx(async (c) => {
    const p = (await c.query('SELECT * FROM parcels WHERE track=$1 FOR UPDATE', [t])).rows[0];
    if (!p) throw new HttpError(404, 'TRACK_NOT_FOUND', 'Трек-код не найден');
    if (unlink) await c.query(`UPDATE parcels SET client_id=NULL,status='in_transit',received_at=NULL,received_by=NULL,weighing_id=NULL,issue_id=NULL,issued_at=NULL,issued_by=NULL,photo_id=NULL WHERE id=$1`, [p.id]);
    else if (['in_transit', 'on_stock', 'issued'].includes(status)) await c.query('UPDATE parcels SET status=$2 WHERE id=$1', [p.id, status]);
    else throw new HttpError(400, 'VALIDATION', 'Нечего исправлять');
    await audit(c, req.user.id, 'parcel.correct', 'parcel', t, { before: { status: p.status, client_id: p.client_id }, unlink: !!unlink, status, reason });
    return { ok: true };
  });
  res.json(out);
}));

// ---------- приёмка ----------
r.post('/receive', roles(OWNER, BA, WH), wrap(async (req, res) => {
  const track = normTrack(req.body.track);
  // принимаем и «208», и «EXPO208» / «EXP0208» (как напечатано на упаковке)
  const code = Number(String(req.body.client_code ?? '').trim().toUpperCase().replace(/^EXP[OО0]?\s*/, ''));
  const branch = await needBranch(req, req.body.branch_id);
  if (!track) throw new HttpError(400, 'VALIDATION', 'Введите трек-код');
  const out = await tx(async (c) => {
    let p = (await c.query('SELECT * FROM parcels WHERE track=$1 FOR UPDATE', [track])).rows[0];
    // проверка «трек есть в Импорте отправлений» — включается в «Настройки» (receive_require_import=1).
    // Пока она выключена, неизвестный трек заводится в базу прямо при приёмке.
    let noImport = false;
    if (!p) {
      const need = (await c.query("SELECT value FROM app_settings WHERE key='receive_require_import'")).rows[0]?.value === '1';
      if (need) throw new HttpError(404, 'TRACK_NOT_FOUND', 'Трек-код отсутствует в базе. Проверьте импорт из Китая');
      if (!/^[A-Z0-9-]{6,40}$/.test(track)) throw new HttpError(400, 'VALIDATION', 'Проверьте трек-код');
      p = (await c.query(`INSERT INTO parcels(track,status) VALUES ($1,'in_transit') ON CONFLICT (track) DO NOTHING RETURNING *`, [track])).rows[0]
        || (await c.query('SELECT * FROM parcels WHERE track=$1 FOR UPDATE', [track])).rows[0];
      noImport = true;
    }
    let cl = (await c.query('SELECT id,code,first_name,last_name,active FROM clients WHERE code=$1', [code])).rows[0];
    // первый скан: кода EXPO ещё нет в базе, но на наклейке есть телефон — создаём клиента сразу
    const autoPhone = normPhone(req.body.phone);
    let created = false;
    if (!cl && req.body.auto_create && code >= 1 && code <= 9999 && await autoCreateOn(c)) {
      const pw = await clientPassword(c, 8);
      cl = (await c.query(`INSERT INTO clients(code,first_name,last_name,phone,password_hash,branch_id,pw_temp) VALUES ($1,'','',$2,$3,$4,$5)
        ON CONFLICT (code) DO NOTHING RETURNING id,code,first_name,last_name,active`, [code, autoPhone.length === 11 ? fmtPhone(autoPhone) : '', pw.hash, branch, pw.temp])).rows[0]
        || (await c.query('SELECT id,code,first_name,last_name,active FROM clients WHERE code=$1', [code])).rows[0];
      created = true;
      await audit(c, req.user.id, 'client.create', 'client', cl.id, { code, manual_code: true, auto_created: true, phone: autoPhone.length === 11 ? fmtPhone(autoPhone) : '' });
    }
    if (!cl) throw new HttpError(404, 'CLIENT_NOT_FOUND', `Клиента EXPO${code || ''} нет в базе. ${NO_CLIENT_HINT}`);
    if (!cl.active) throw new HttpError(409, 'CLIENT_DISABLED', 'Клиент отключён');
    if (p.status !== 'in_transit') {
      const owner = p.client_id ? (await c.query('SELECT code FROM clients WHERE id=$1', [p.client_id])).rows[0] : null;
      throw new HttpError(409, p.client_id === cl.id ? 'DUPLICATE_SCAN' : 'ALREADY_LINKED',
        p.client_id === cl.id ? 'Этот товар уже принят для этого клиента' : `Трек уже привязан к клиенту ${owner?.code}`,
        { status: p.status, owner_code: owner?.code });
    }
    await c.query(`UPDATE parcels SET status='on_stock',client_id=$2,branch_id=$3,received_at=now(),received_by=$4 WHERE id=$1`, [p.id, cl.id, branch, req.user.id]);
    await photos.link(c, Number(req.body.photo_id) || null, p.id, track);
    await audit(c, req.user.id, 'parcel.receive', 'parcel', track, { client_code: cl.code, branch_id: branch, ...(noImport ? { no_import: true } : {}) });
    const notified = await notifyReceived(c, req, p.id);
    const br = (await c.query('SELECT name FROM branches WHERE id=$1', [branch])).rows[0];
    return { track, notified, client_code: cl.code, client_name: cl.first_name || 'без имени', client_created: created, status: 'on_stock', branch: br.name };
  });
  res.json(out);
}));

// сводка принятых посылок по клиентам — для сообщения в группу WhatsApp
r.get('/receive/summary', wrap(async (req, res) => {
  const since = new Date(req.query.since || Date.now() - 24 * 3600e3);
  if (Number.isNaN(since.getTime())) throw new HttpError(400, 'VALIDATION', 'Неверная дата');
  const until = req.query.until ? new Date(req.query.until) : null; // необязательный конец периода (для рассылки за выбранный день)
  if (until && Number.isNaN(until.getTime())) throw new HttpError(400, 'VALIDATION', 'Неверная дата');
  const branch = branchOf(req, req.query.branch_id);
  const { rows } = await pool.query(
    `SELECT c.code, count(*)::int n FROM parcels p JOIN clients c ON c.id=p.client_id
      WHERE p.received_at >= $1 AND ($3::timestamptz IS NULL OR p.received_at < $3) AND ($2::int IS NULL OR p.branch_id=$2) GROUP BY c.code ORDER BY c.code`, [since, branch, until]);
  const br = branch ? (await pool.query('SELECT name FROM branches WHERE id=$1', [branch])).rows[0] : null;
  res.json({ since, branch: br?.name || null, clients: rows, parcels: rows.reduce((s, x) => s + x.n, 0) });
}));

// ---------- персональная рассылка в Telegram ----------
// mode=new: товары на складе, о которых клиенту ещё не писали; mode=since: принятые после даты (и ещё лежащие на складе)
async function notifyRows(req) {
  const src = { ...req.query, ...req.body };
  const branch = branchOf(req, src.branch_id);
  const since = src.mode === 'since' ? new Date(src.since || Date.now() - 24 * 3600e3) : null;
  if (since && Number.isNaN(since.getTime())) throw new HttpError(400, 'VALIDATION', 'Неверная дата');
  const { rows } = await pool.query(
    `SELECT c.id,c.code,c.first_name,c.last_name,c.phone,c.telegram_chat_id,c.telegram_username,
            array_agg(p.track ORDER BY p.received_at) tracks, array_agg(p.id) ids, min(br.name) branch
       FROM parcels p JOIN clients c ON c.id=p.client_id LEFT JOIN branches br ON br.id=p.branch_id
      WHERE p.status='on_stock' AND c.active AND ($1::int IS NULL OR p.branch_id=$1)
        AND (CASE WHEN $2::timestamptz IS NULL THEN p.tg_notified_at IS NULL ELSE p.received_at >= $2 END)
      GROUP BY c.id ORDER BY c.code`, [branch, since]);
  const br = branch ? (await pool.query('SELECT name FROM branches WHERE id=$1', [branch])).rows[0] : null;
  return { rows, branch: br?.name || null };
}
const DEFAULT_TG = 'Здравствуйте, {имя}!\n📦 На склад в Астане{филиал} пришли ваши товары: {кол} шт.\nВаш код: {код}\n\nТрек-коды:\n{треки}\n\nЖдём вас за получением!';
function fillTemplate(tpl, c, branch) {
  const tr = c.tracks.length > 40 ? [...c.tracks.slice(0, 40), `…и ещё ${c.tracks.length - 40}`] : c.tracks;
  const map = { '{имя}': c.first_name, '{фамилия}': '', '{код}': 'EXPO' + c.code, '{кол}': String(c.tracks.length),
    '{треки}': tr.join('\n'), '{филиал}': branch || c.branch ? ' · ' + (branch || c.branch) : '' };
  return String(tpl || DEFAULT_TG).replace(/\{(имя|фамилия|код|кол|треки|филиал)\}/g, (m) => map[m]).slice(0, 4000);
}
// товар принят на склад в Астане — клиенту сразу личное сообщение в его боте (решение владельца 2027-01-01), без общей рассылки.
// Кладём в ту же очередь, бот отправляет её каждые 3 секунды. Нет Telegram — остаётся в списке «ещё не сообщали»
async function notifyReceived(c, req, parcelId) {
  const p = (await c.query(`SELECT p.id,p.track,p.client_id,c.code,c.first_name,c.telegram_chat_id,${LABEL},
      (SELECT count(*)::int FROM parcels x WHERE x.client_id=p.client_id AND x.status='on_stock') n
    FROM parcels p JOIN clients c ON c.id=p.client_id WHERE p.id=$1`, [parcelId])).rows[0];
  if (!p || !p.telegram_chat_id) return false;
  const text = `Здравствуйте${p.first_name ? ', ' + p.first_name : ''}!\n📦 Ваша посылка принята на склад в Астане.\n\n${p.label ? `${p.label}\n` : ''}Трек-код: ${p.track}\nВаш код: EXPO${p.code}\n\n${p.n > 1 ? `Всего на складе вас ждёт посылок: ${p.n}. ` : ''}Ждём вас за получением!`;
  await c.query('INSERT INTO telegram_outbox(batch_id,client_id,chat_id,text,user_id) VALUES ($1,$2,$3,$4,$5)', ['receive-' + p.id, p.client_id, p.telegram_chat_id, text, req.user.id]);
  await c.query('UPDATE parcels SET tg_notified_at=now() WHERE id=$1', [p.id]);
  return true;
}
async function botAlive() {
  const { rows } = await pool.query("SELECT key,value FROM app_settings WHERE key IN ('telegram_bot_username','telegram_bot_seen')");
  const s = Object.fromEntries(rows.map((x) => [x.key, x.value]));
  return { bot: s.telegram_bot_username || null, alive: !!s.telegram_bot_seen && Date.now() - new Date(s.telegram_bot_seen) < 3 * 60e3 };
}

r.get('/notify/telegram/preview', roles(OWNER, BA, WH), wrap(async (req, res) => {
  const { rows, branch } = await notifyRows(req);
  const clients = rows.map((c) => ({ code: c.code, name: `${c.first_name}`.trim(), phone: c.phone, n: c.tracks.length, telegram: !!c.telegram_chat_id, username: c.telegram_username }));
  res.json({ branch, clients, template: DEFAULT_TG, sample: rows[0] ? fillTemplate(req.query.template, rows[0], branch) : '', ...(await botAlive()) });
}));

r.post('/notify/telegram', roles(OWNER, BA, WH), wrap(async (req, res) => {
  const { rows, branch } = await notifyRows(req);
  const withTg = rows.filter((c) => c.telegram_chat_id);
  if (!withTg.length) throw new HttpError(409, 'NOBODY', 'Некому отправить: у этих клиентов не привязан Telegram');
  const batch = crypto.randomBytes(6).toString('hex');
  await tx(async (c) => {
    for (const cl of withTg) {
      await c.query('INSERT INTO telegram_outbox(batch_id,client_id,chat_id,text,user_id) VALUES ($1,$2,$3,$4,$5)',
        [batch, cl.id, cl.telegram_chat_id, fillTemplate(req.body.template, cl, branch), req.user.id]);
      await c.query('UPDATE parcels SET tg_notified_at=now() WHERE id=ANY($1)', [cl.ids]);
    }
    await audit(c, req.user.id, 'telegram.mailing', 'batch', batch, { clients: withTg.length, without_tg: rows.length - withTg.length });
  });
  res.json({ batch, queued: withTg.length, without_tg: rows.length - withTg.length, ...(await botAlive()) });
}));

r.get('/notify/telegram/batch/:id', roles(OWNER, BA, WH), wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT o.status,o.error,c.code,c.first_name,c.last_name FROM telegram_outbox o LEFT JOIN clients c ON c.id=o.client_id WHERE o.batch_id=$1 ORDER BY o.id`, [req.params.id]);
  const n = (s) => rows.filter((x) => x.status === s).length;
  res.json({ total: rows.length, sent: n('sent'), failed: n('failed'), pending: n('pending'),
    errors: rows.filter((x) => x.status === 'failed').map((x) => ({ code: x.code, name: `${x.first_name}`.trim(), error: x.error })) });
}));

// OCR: точка подключения сервиса распознавания фото (следующий этап)
r.post('/ocr/recognize', upload.single('image'), wrap(async (req, res) => {
  const ocr = require('./ocr');
  const t0 = Date.now();
  const out = await ocr.recognize(req.file);
  const t1 = Date.now();
  // фото сохраняем, чтобы привязать к посылкам при приёмке (удалится само после выдачи)
  // фото с выдачи не храним — только фото приёмки
  out.photo_id = req.body?.purpose === 'issue' ? null : await photos.save(req.file, req.user.id, req.body?.source === 'bot' ? 'bot' : 'site');
  // сверка телефона с накладной и телефона клиента с этим кодом EXPO;
  // если код не распознан (или его нет в базе), клиента ищем по телефону с наклейки
  const bestIdx = out.ok ? Math.max(0, (out.rows || []).findIndex((x) => x.track === out.track && x.client_code === out.client_code)) : -1;
  for (const row of out.rows || []) { Object.assign(row, await phoneCheck(row)); Object.assign(row, await trackCheck(row)); }
  // сколько занял каждый этап: видно в журнале сервера и в архиве фото (manifest, поле ocr.timing)
  out.timing = { ocr_ms: t1 - t0, db_ms: Date.now() - t1 };
  require('./system').ocrTiming(out.timing);
  console.log(`Распознавание фото №${out.photo_id || '—'}: сканер ${out.timing.ocr_ms} мс, сверка с базой ${out.timing.db_ms} мс`);
  if (!out.ok) require('./errors').log({ source: 'scanner', level: out.error === 'NOTHING_FOUND' ? 'warn' : 'error',
    title: out.error === 'NOTHING_FOUND' ? 'Фото не распознано: не найдено ни штрих-кода, ни кода EXPO' : `Сканер: ${out.message}`,
    details: `${out.error}${out.detail ? ': ' + out.detail : ''}\nФото №${out.photo_id || '—'} (${req.body?.source === 'bot' ? 'бот' : 'сайт'}${req.body?.purpose === 'issue' ? ', выдача' : ''}), сотрудник ${req.user.name}`,
    ctx: { photo_id: out.photo_id, user: req.user.name } });
  delete out.detail;
  if (out.ok) {
    const best = out.rows[bestIdx] || out.rows[0];
    Object.assign(out, { client_code: best.client_code, phone: best.phone, phone_check: best.phone_check, phone_text: best.phone_text });
  }
  if (out.photo_id) photos.saveOcr(out.photo_id, out);
  res.json(out);
}));

// автосоздание клиента при приёмке, если его нет в базе — «Настройки» (receive_auto_create, по умолчанию включено)
const autoCreateOn = async (c = pool) => (await c.query("SELECT value FROM app_settings WHERE key='receive_auto_create'")).rows[0]?.value === '1';
const NO_CLIENT_HINT = 'Создайте клиента на сайте в «Клиенты» и примите товар снова';

// 8 775 123 45 67, +7 775..., 7775... -> 87751234567
// активные клиенты с этим телефоном (сравниваем последние 10 цифр)
async function clientsByPhone(phone) {
  const d = normPhone(phone);
  if (d.length !== 11) return [];
  return (await pool.query(`SELECT code,first_name,phone FROM clients WHERE active AND right(regexp_replace(phone, '\\D', '', 'g'), 10)=$1 ORDER BY code LIMIT 5`, [d.slice(-10)])).rows;
}
const nm = (c) => c.first_name || 'без имени';
// есть ли трек уже в базе — чтобы сразу предупредить о повторной приёмке, ещё до нажатия «Принять».
// Сканер иногда читает трек без букв в начале (JT…, YT…): тогда ищем трек, который отличается только этими буквами.
const ST_RU = { on_stock: 'на складе', issued: 'выдан' };
async function trackCheck(row) {
  const t = normTrack(row.track);
  if (!t) return {};
  const q = `SELECT p.track,p.status,p.received_at,c.code FROM parcels p LEFT JOIN clients c ON c.id=p.client_id WHERE `;
  let { rows } = await pool.query(q + 'p.track=$1', [t]);
  // по индексу parcels_track_digits_idx: трек, который отличается только буквами в начале
  if (!rows.length && /^[0-9]{10,}$/.test(t)) rows = (await pool.query(q + `regexp_replace(p.track, '^[A-Z]{1,3}', '')=$1 AND p.track<>$1 ORDER BY p.id LIMIT 1`, [t])).rows;
  // и трек, у которого сканер не прочитал первые цифры (7469428750036 вместо 777469428750036): совпадение по концу номера
  if (!rows.length && /^[0-9]{10,}$/.test(t)) rows = (await pool.query(q + `reverse(p.track) LIKE reverse($1) || '%' AND p.track<>$1 ORDER BY p.id LIMIT 1`, [t])).rows;
  // …или не прочитал последние цифры (465931105691 вместо 465931105691082): совпадение по началу номера
  if (!rows.length && /^[0-9]{10,}$/.test(t)) rows = (await pool.query(q + `p.track LIKE $1 || '%' AND p.track<>$1 ORDER BY p.id LIMIT 1`, [t])).rows;
  const p = rows[0];
  if (!p) return {};
  const fixed = p.track !== t ? { track: p.track, track_read: t } : {};
  if (p.status === 'in_transit') return fixed;
  const when = p.received_at ? new Date(p.received_at).toLocaleDateString('ru-RU', { timeZone: 'Asia/Almaty' }) : '';
  return { ...fixed, already: { status: p.status, owner_code: p.code, received_at: p.received_at },
    already_text: `Трек ${p.track} уже принят${when ? ' ' + when : ''}${p.code != null ? ` на клиента EXPO${p.code}` : ''}, сейчас ${ST_RU[p.status] || p.status}. Повторно принимать не нужно` };
}

async function phoneCheck(row) {
  const ph = row.phone ? normPhone(row.phone) : '';
  if (!row.client_code) {
    if (!ph) return { phone_check: 'no_code', phone_text: '' };
    const by = await clientsByPhone(ph);
    if (by.length === 1) return { client_code: String(by[0].code), code_from: 'phone', phone_check: 'by_phone', client_name: nm(by[0]),
      phone_text: `Код клиента не распознан, клиент найден по телефону ${ph}: EXPO${by[0].code} (${nm(by[0])})` };
    if (by.length > 1) return { phone_check: 'phone_many', candidates: by.map((c) => ({ code: c.code, name: nm(c) })),
      phone_text: `Код клиента не распознан. Телефон ${fmtPhone(ph)} есть у нескольких клиентов: ${by.map((c) => `EXPO${c.code}`).join(', ')}` };
    return { phone_check: 'unknown', phone_text: `Код клиента не распознан, телефона ${fmtPhone(ph)} нет в базе` };
  }
  const cl = (await pool.query('SELECT code,first_name,last_name,phone FROM clients WHERE code=$1', [Number(row.client_code)])).rows[0];
  if (!cl && !(await autoCreateOn())) {
    const by = ph.length === 11 ? await clientsByPhone(ph) : [];
    if (by.length) return { client_code: String(by[0].code), code_read: row.client_code, code_from: 'phone', phone_check: 'by_phone', client_name: nm(by[0]), no_create: true,
      candidates: by.length > 1 ? by.map((c) => ({ code: c.code, name: nm(c) })) : undefined,
      phone_text: `Клиента EXPO${row.client_code} нет в базе, но телефон ${fmtPhone(ph)} есть у клиента EXPO${by[0].code} (${nm(by[0])}). Возможно, код прочитан неверно` };
    return { phone_check: 'no_client', phone_text: `Клиента EXPO${row.client_code} нет в базе. ${NO_CLIENT_HINT}` };
  }
  if (!cl) {
    // телефона на наклейке нет — приёмка всё равно по коду: новый клиент создаётся без телефона
    if (ph.length !== 11) return { phone_check: 'new_client', phone_text: `Клиента EXPO${row.client_code} нет в базе — при приёмке он будет создан автоматически (без телефона, его можно добавить на сайте)` };
    const by = await clientsByPhone(ph);
    // кода нет в базе, но телефон уже есть у клиента: скорее всего код прочитан неверно
    if (by.length) return { client_code: String(by[0].code), code_read: row.client_code, code_from: 'phone', phone_check: 'by_phone', client_name: nm(by[0]),
      candidates: by.length > 1 ? by.map((c) => ({ code: c.code, name: nm(c) })) : undefined,
      phone_text: `Клиента EXPO${row.client_code} нет в базе, но телефон ${fmtPhone(ph)} есть у клиента EXPO${by[0].code} (${nm(by[0])}). Возможно, код прочитан неверно` };
    return { phone_check: 'new_client', phone_text: `Клиента EXPO${row.client_code} нет в базе — при приёмке он будет создан автоматически с телефоном ${ph}` };
  }
  const who = cl.first_name || 'без имени';
  if (!row.phone) return { phone_check: 'no_phone', client_name: who, phone_text: `Клиент EXPO${cl.code}: ${who}. Телефона на фото нет, приёмка по коду${cl.phone ? ` (телефон в базе: ${cl.phone})` : ''}` };
  const a = ph, b = normPhone(cl.phone);
  const diff = a.length === b.length ? [...a].filter((ch, i) => ch !== b[i]).length : 99;
  if (diff === 0) return { phone_check: 'match', client_name: who, phone_text: `Телефон совпадает: ${cl.phone} (${who})` };
  if (diff === 1) return { phone_check: 'close', client_name: who, phone_text: `Телефон почти совпадает (1 цифра отличается, возможно плохо прочитано): на накладной ${fmtPhone(a)}, у клиента ${cl.phone} (${who})` };
  const other = (await clientsByPhone(a)).filter((c) => c.code !== cl.code);
  return { phone_check: 'mismatch', client_name: who, candidates: other.length ? other.map((c) => ({ code: c.code, name: nm(c) })) : undefined,
    phone_text: `ТЕЛЕФОН НЕ СОВПАДАЕТ: на накладной ${fmtPhone(a)}, у клиента ${cl.code} ${cl.phone} (${who}).${other.length ? ` Этот телефон у клиента ${other.map((c) => `EXPO${c.code}`).join(', ')}.` : ''} Проверьте код клиента` };
}

// поиск клиента по телефону — для приёмки, когда код не распознан
r.get('/clients/by-phone/:phone', wrap(async (req, res) => {
  const ph = normPhone(req.params.phone);
  if (ph.length !== 11) throw new HttpError(400, 'VALIDATION', 'Введите телефон полностью, например 87011234567');
  res.json({ phone: ph, clients: (await clientsByPhone(ph)).map((c) => ({ code: c.code, name: nm(c), phone: c.phone })) });
}));

// ---------- взвешивание ----------
r.get('/weighing/client/:code', wrap(async (req, res) => {
  const cl = (await pool.query('SELECT id,code,first_name,last_name FROM clients WHERE code=$1', [Number(req.params.code) || 0])).rows[0];
  if (!cl) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  const b = branchOf(req, req.query.branch_id);
  const parcels = await pool.query(
    `SELECT id,track,received_at,weighing_id FROM parcels WHERE client_id=$1 AND status='on_stock' AND ($2::int IS NULL OR branch_id=$2) ORDER BY received_at,id`, [cl.id, b]);
  const w = await pool.query(
    `SELECT w.id,w.group_id,w.mode,w.items_count,w.weight_kg,w.amount,w.price_per_kg,w.created_at,u.full_name user_name FROM weighings w LEFT JOIN users u ON u.id=w.user_id
      WHERE w.client_id=$1 ORDER BY w.id DESC LIMIT 200`, [cl.id]);
  const tt = await fin.getTiers(), tariff = tt.tariff;
  const groups = {};
  for (const x of w.rows) {
    x.amount = x.amount != null ? Number(x.amount) : tariff ? Math.round(Number(x.weight_kg) * tariff) : null;
    const g = (groups[x.group_id || x.id] ??= { group_id: x.group_id || x.id, items: 0, weighings: 0, total_kg: 0, amount: 0, date: x.created_at });
    g.items += x.items_count; g.weighings++; g.total_kg = +(g.total_kg + Number(x.weight_kg)).toFixed(3); g.amount += x.amount || 0;
  }
  res.json({ client: cl, unweighed: parcels.rows.filter((p) => !p.weighing_id), parcels: parcels.rows, weighings: w.rows, groups: Object.values(groups), tariff, tier_kg: tt.tier_kg, tier_rate: tt.tier_rate, debt: await fin.clientDue(pool, cl.id) });
}));

async function weigh(req, mode) {
  const weight = Number(String(req.body.weight).replace(',', '.'));
  if (!(weight > 0) || weight > 5000) throw new HttpError(400, 'VALIDATION', 'Введите корректный вес в кг');
  const ids = mode === 'single' ? [Number(req.body.parcel_id)] : (req.body.parcel_ids || []).map(Number);
  if (!ids.length) throw new HttpError(400, 'VALIDATION', 'Выберите товары');
  return tx(async (c) => {
    const ps = (await c.query('SELECT * FROM parcels WHERE id=ANY($1) FOR UPDATE', [ids])).rows;
    if (ps.length !== ids.length) throw new HttpError(404, 'TRACK_NOT_FOUND', 'Часть товаров не найдена');
    const clientId = ps[0].client_id;
    if (ps.some((p) => p.client_id !== clientId || p.status !== 'on_stock')) throw new HttpError(409, 'INVALID', 'Товары должны быть на складе и принадлежать одному клиенту');
    if (ps.some((p) => p.weighing_id)) throw new HttpError(409, 'ALREADY_WEIGHED', 'Часть товаров уже взвешена');
    const branch = ps[0].branch_id;
    const tt = await fin.getTiers(c), tariff = tt.tariff, rate = fin.rateFor(weight, tt); // от порога (например, 30 кг) — другой тариф
    const w = (await c.query(
      'INSERT INTO weighings(client_id,branch_id,group_id,mode,items_count,weight_kg,user_id,price_per_kg,amount) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',
      [clientId, branch, mode === 'batch' ? req.body.group_id || null : null, mode, ids.length, weight, req.user.id, rate || null, rate ? Math.round(weight * rate) : null])).rows[0];
    if (mode === 'batch' && !w.group_id) await c.query('UPDATE weighings SET group_id=id WHERE id=$1', [w.id]);
    await c.query('UPDATE parcels SET weighing_id=$2 WHERE id=ANY($1)', [ids, w.id]);
    const rt = await fin.retier(c, clientId, [w.id]); // порог — по общему весу всех взвешенных и ещё не выданных товаров клиента
    if (rt) w.amount = (await c.query('SELECT amount FROM weighings WHERE id=$1', [w.id])).rows[0].amount;
    for (const p of ps) await audit(c, req.user.id, 'parcel.weigh', 'parcel', p.track, { weighing_id: w.id, weight_kg: weight, mode });
    const gid = w.group_id || w.id;
    const tot = (await c.query('SELECT count(*)::int n, sum(items_count)::int items, sum(weight_kg) kg, sum(COALESCE(amount,round(weight_kg*$2))) amt FROM weighings WHERE COALESCE(group_id,id)=$1', [mode === 'batch' ? (w.group_id || w.id) : w.id, tariff])).rows[0];
    return { weighing_id: w.id, group_id: mode === 'batch' ? (w.group_id || w.id) : w.id, weighings: tot.n, items: tot.items, total_kg: Number(tot.kg),
      amount: Number(w.amount || 0), total_amount: Math.round(Number(tot.amt || 0)), tariff, rate: rt ? rt.rate : rate, tier_total_kg: rt?.total_kg, debt: await fin.clientDue(c, clientId) };
  });
}
r.post('/weighing/single', roles(OWNER, BA, WH), wrap(async (req, res) => res.json(await weigh(req, 'single'))));
r.post('/weighing/batch', roles(OWNER, BA, WH), wrap(async (req, res) => res.json(await weigh(req, 'batch'))));

// правка веса: старое значение сохраняется в истории
r.patch('/weighing/:id', roles(OWNER, BA, WH), wrap(async (req, res) => {
  const weight = Number(String(req.body.weight).replace(',', '.'));
  if (!(weight > 0)) throw new HttpError(400, 'VALIDATION', 'Введите корректный вес');
  const out = await tx(async (c) => {
    const w = (await c.query('SELECT * FROM weighings WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
    if (!w) throw new HttpError(404, 'NOT_FOUND', 'Взвешивание не найдено');
    await c.query('INSERT INTO weighing_history(weighing_id,old_weight,new_weight,reason,user_id) VALUES ($1,$2,$3,$4,$5)', [w.id, w.weight_kg, weight, req.body.reason || '', req.user.id]);
    const tt = await fin.getTiers(c);
    const rate = tt.tier_kg ? fin.rateFor(weight, tt) : (Number(w.price_per_kg) || tt.tariff); // с порогом цена зависит от нового веса
    await c.query('UPDATE weighings SET weight_kg=$2, amount=$3, price_per_kg=$4 WHERE id=$1', [w.id, weight, rate ? Math.round(weight * rate) : null, rate || null]);
    await fin.retier(c, w.client_id, [w.id]);
    await audit(c, req.user.id, 'weighing.correct', 'weighing', w.id, { old: Number(w.weight_kg), new: weight, old_rate: Number(w.price_per_kg) || null, old_amount: w.amount != null ? Number(w.amount) : null });
    return { id: w.id, weight_kg: weight };
  });
  res.json(out);
}));
r.get('/weighing/:id/history', wrap(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT h.*,u.full_name user_name FROM weighing_history h LEFT JOIN users u ON u.id=h.user_id WHERE weighing_id=$1 ORDER BY h.id', [req.params.id]);
  res.json(rows);
}));

// ---------- выдача ----------
r.get('/issue/client', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const codeQ = q.toUpperCase().replace(/^EXP[OО0]?\s*/, '');
  const ph = normPhone(q);
  const cl = (await pool.query(`SELECT id,code,first_name,last_name,phone,active FROM clients
     WHERE code::text=$1 OR phone=$2 OR ($3<>'' AND right(regexp_replace(phone,'\\D','','g'),10)=$3) ORDER BY (code::text=$1) DESC LIMIT 1`,
    [codeQ, q, ph.length === 11 ? ph.slice(-10) : ''])).rows[0];
  if (!cl) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  const b = branchOf(req, req.query.branch_id);
  const parcels = await pool.query(
    `SELECT p.id,p.track,p.received_at,p.weighing_id,w.weight_kg::float wkg,COALESCE(w.amount,round(w.weight_kg*$3))::float wamt,
        (w.weight_kg/NULLIF((SELECT count(*) FROM parcels x WHERE x.weighing_id=w.id),0))::float kgs,
        (COALESCE(w.amount,round(w.weight_kg*$3))/NULLIF((SELECT count(*) FROM parcels x WHERE x.weighing_id=w.id),0))::float share FROM parcels p LEFT JOIN weighings w ON w.id=p.weighing_id
      WHERE p.client_id=$1 AND p.status='on_stock' AND ($2::int IS NULL OR p.branch_id=$2) ORDER BY p.received_at,p.id`, [cl.id, b, await fin.getTariff()]);
  // share — доля посылки в сумме её взвешивания; debt — к оплате за всё взвешенное на складе (прошлых долгов нет)
  res.json({ client: cl, parcels: parcels.rows, expected: parcels.rows.length, ...(await fin.getTiers()), debt: Math.round(parcels.rows.reduce((s, p) => s + (p.share || 0), 0)), methods: fin.METHODS, bag_price: fin.BAG_PRICE });
}));

// владелец определяется по сохранённой привязке, личный код вводить не нужно
r.post('/issue/scan', roles(OWNER, BA, WH), wrap(async (req, res) => {
  const track = normTrack(req.body.track);
  const cur = Number(req.body.client_id) || null;
  // сравниваем без учёта лишних символов; если такой трек есть у открытого клиента — он и берётся
  const p = (await pool.query(`SELECT p.id,p.track,p.status,p.branch_id,p.client_id,c.code owner_code FROM parcels p LEFT JOIN clients c ON c.id=p.client_id
      WHERE p.track=$1 OR upper(regexp_replace(p.track,'[^A-Za-z0-9-]','','g'))=$1
      ORDER BY (p.client_id IS NOT DISTINCT FROM $2::int AND p.status='on_stock') DESC, (p.track=$1) DESC LIMIT 1`, [track, cur])).rows[0];
  if (!p) throw new HttpError(404, 'TRACK_NOT_FOUND', `Трек-код ${track} отсутствует в базе`);
  const out = { track: p.track, typed: track, owner_code: p.owner_code, status: p.status, foreign: !!(cur && p.client_id !== cur) };
  if (!p.client_id) throw new HttpError(409, 'NOT_RECEIVED', 'Товар не принят на склад', out);
  if (p.status === 'issued') throw new HttpError(409, 'ALREADY_ISSUED', 'Товар уже выдан', out);
  if (p.status !== 'on_stock') throw new HttpError(409, 'NOT_ON_STOCK', 'Товар не на складе', out);
  if (out.foreign) throw new HttpError(409, 'FOREIGN', `Трек ${p.track} записан на клиента EXPO${p.owner_code}, не на этого клиента`, out);
  res.json(out);
}));

// перенести товар на складе на другого клиента (например, при приёмке код клиента прочитали неверно).
// Главный администратор и администратор филиала; причина пишется в историю.
r.post('/parcels/:track/reassign', roles(OWNER, BA), wrap(async (req, res) => {
  const t = normTrack(req.params.track);
  const out = await tx(async (c) => {
    const p = (await c.query(`SELECT * FROM parcels WHERE track=$1 OR upper(regexp_replace(track,'[^A-Za-z0-9-]','','g'))=$1 ORDER BY (track=$1) DESC LIMIT 1 FOR UPDATE`, [t])).rows[0];
    if (!p) throw new HttpError(404, 'TRACK_NOT_FOUND', 'Трек-код не найден');
    if (p.status === 'issued') throw new HttpError(409, 'NOT_ON_STOCK', 'Товар уже выдан клиенту, сменить клиента нельзя');
    // клиент по id (страница выдачи) или по личному коду («Все трек-коды»)
    const code = req.body.client_code != null ? Number(String(req.body.client_code).replace(/^\s*EXP[OО0]?\s*/i, '').trim()) : null;
    if (code != null && !Number.isInteger(code)) throw new HttpError(400, 'VALIDATION', 'Введите код клиента цифрами, например 22 или EXPO22');
    const to = (await c.query(code != null ? 'SELECT id,code FROM clients WHERE code=$1 AND active' : 'SELECT id,code FROM clients WHERE id=$1 AND active', [code ?? Number(req.body.client_id)])).rows[0];
    if (!to) throw new HttpError(404, 'CLIENT_NOT_FOUND', code != null ? `Клиента EXPO${code} нет в базе` : 'Клиент не найден');
    if (to.id === p.client_id) return { ok: true, track: p.track, client_code: to.code };
    const from = p.client_id ? (await c.query('SELECT code FROM clients WHERE id=$1', [p.client_id])).rows[0] : null;
    if (p.weighing_id) throw new HttpError(409, 'WEIGHED', 'Товар уже взвешен на прежнего клиента. Сначала исправьте взвешивание');
    await c.query('UPDATE parcels SET client_id=$2 WHERE id=$1', [p.id, to.id]);
    await audit(c, req.user.id, 'parcel.reassign', 'parcel', p.track, { from_code: from?.code ?? null, to_code: to.code, reason: String(req.body.reason || '').slice(0, 300) });
    return { ok: true, track: p.track, client_code: to.code, from_code: from?.code ?? null };
  });
  res.json(out);
}));

// удалить ненужный или ошибочный трек («Все трек-коды»). Главный администратор и администратор филиала.
// Взвешенные и выданные товары не удаляем: на них уже начислены деньги или они у клиента.
r.delete('/parcels/:track', roles(OWNER, BA), wrap(async (req, res) => {
  const t = normTrack(req.params.track);
  const out = await tx(async (c) => {
    const p = (await c.query('SELECT p.*, c.code FROM parcels p LEFT JOIN clients c ON c.id=p.client_id WHERE p.track=$1 FOR UPDATE OF p', [t])).rows[0];
    if (!p) throw new HttpError(404, 'TRACK_NOT_FOUND', 'Трек-код не найден');
    if (p.status === 'issued') throw new HttpError(409, 'ISSUED', 'Товар уже выдан клиенту, удалить нельзя');
    if (p.weighing_id) throw new HttpError(409, 'WEIGHED', 'Товар уже взвешен. Сначала исправьте взвешивание');
    await c.query('DELETE FROM parcels WHERE id=$1', [p.id]);
    await audit(c, req.user.id, 'parcel.delete', 'parcel', p.track, { status: p.status, client_code: p.code ?? null, reason: String(req.body?.reason || '').slice(0, 300) });
    return { deleted: true, track: p.track };
  });
  res.json(out);
}));

// товары взвесили заранее, а при выдаче вес поправили: weight — новый общий вес выдаваемых товаров.
// Делится по их взвешиваниям пропорционально прежнему весу. Если часть взвешивания не в этой выдаче (осталась на складе или выдана раньше),
// выдаваемые товары отделяются в своё взвешивание: вес и сумма остальных не меняются.
async function correctIssued(c, req, ps, weight) {
  const tt = await fin.getTiers(c), ids = [...new Set(ps.map((p) => p.weighing_id))].sort((a, b) => a - b), ws = [];
  for (const id of ids) {
    let w = (await c.query('SELECT * FROM weighings WHERE id=$1 FOR UPDATE', [id])).rows[0];
    const n = (await c.query('SELECT count(*)::int n FROM parcels WHERE weighing_id=$1', [id])).rows[0].n, here = ps.filter((p) => p.weighing_id === id);
    const full = Number(w.weight_kg), amt = w.amount != null ? Number(w.amount) : null;
    if (here.length < n) {
      const part = Math.max(0.001, +(full * here.length / n).toFixed(3)), pAmt = amt != null ? Math.round(amt * here.length / n) : null;
      const nw = (await c.query(`INSERT INTO weighings(client_id,branch_id,mode,items_count,weight_kg,user_id,price_per_kg,amount,created_at) VALUES ($1,$2,'batch',$3,$4,$5,$6,$7,$8) RETURNING *`,
        [w.client_id, w.branch_id, here.length, part, w.user_id, w.price_per_kg, pAmt, w.created_at])).rows[0];
      await c.query('UPDATE weighings SET group_id=id WHERE id=$1', [nw.id]);
      await c.query('UPDATE weighings SET items_count=$2, weight_kg=GREATEST(0.001,weight_kg-$3), amount=amount-$4 WHERE id=$1', [id, n - here.length, part, pAmt || 0]);
      await c.query('UPDATE parcels SET weighing_id=$2 WHERE id=ANY($1)', [here.map((p) => p.id), nw.id]);
      // отмена взвешивания в «Истории операций» ищет его по номеру
      await c.query(`UPDATE audit_log SET details=jsonb_set(details,'{weighing_id}',to_jsonb($3::int)) WHERE action='parcel.weigh' AND entity_id=ANY($1) AND details->>'weighing_id'=$2::text`, [here.map((p) => p.track), String(id), nw.id]);
      w = nw;
    }
    ws.push(w);
  }
  const kgOf = (w) => Number(w.weight_kg), amtOf = (w) => (w.amount != null ? Number(w.amount) : Math.round(kgOf(w) * tt.tariff));
  const was = ws.reduce((s, w) => s + kgOf(w), 0), wasAmt = ws.reduce((s, w) => s + amtOf(w), 0);
  // с порогом цена зависит от нового общего веса; без порога остаётся цена, по которой взвешивали
  const rate = tt.tier_kg ? fin.rateFor(weight, tt) : 0, total = rate ? Math.round(weight * rate) : Math.round(wasAmt * weight / was);
  let kgLeft = weight, amtLeft = total;
  for (const [i, w] of ws.entries()) {
    const last = i === ws.length - 1, k = kgOf(w) / was;
    const nk = last ? Math.max(0.001, +kgLeft.toFixed(3)) : Math.max(0.001, +(weight * k).toFixed(3)), na = last ? amtLeft : Math.round(total * (rate || !wasAmt ? k : amtOf(w) / wasAmt));
    kgLeft -= nk; amtLeft -= na;
    await c.query('INSERT INTO weighing_history(weighing_id,old_weight,new_weight,reason,user_id) VALUES ($1,$2,$3,$4,$5)', [w.id, w.weight_kg, nk, 'при выдаче', req.user.id]);
    await c.query('UPDATE weighings SET weight_kg=$2, amount=$3, price_per_kg=$4 WHERE id=$1', [w.id, nk, total ? Math.max(0, na) : null, rate || w.price_per_kg]);
    await audit(c, req.user.id, 'weighing.correct', 'weighing', w.id, { old: kgOf(w), new: nk, old_rate: Number(w.price_per_kg) || null, old_amount: w.amount != null ? Number(w.amount) : null, at_issue: true });
  }
  return { weight_kg: weight, items: ps.length, amount: total, corrected: true };
}

r.post('/issue/complete', roles(OWNER, BA, WH), wrap(async (req, res) => {
  const clientId = Number(req.body.client_id);
  const tracks = [...new Set((req.body.tracks || []).map(normTrack))];
  const out = await tx(async (c) => {
    const b = branchOf(req, req.body.branch_id);
    const ps = (await c.query(
      `SELECT * FROM parcels WHERE client_id=$1 AND status='on_stock' AND ($2::int IS NULL OR branch_id=$2) FOR UPDATE`, [clientId, b])).rows;
    if (!ps.length) throw new HttpError(409, 'NOTHING', 'Нет товаров к выдаче');
    const set = new Set(tracks);
    const missing = ps.filter((p) => !set.has(normTrack(p.track)));
    if (tracks.some((t) => !ps.find((p) => normTrack(p.track) === t))) throw new HttpError(409, 'FOREIGN', 'В списке есть товары, которые нельзя выдать этому клиенту');
    let overrideBy = null;
    if (missing.length) {
      // выдать не всё могут главный администратор и администратор филиала; кладовщик — с их логином и паролем
      if (req.user.role === OWNER || req.user.role === BA) overrideBy = req.user.id;
      else if (req.body.override?.login) {
        checkLoginLimit('staff', req, req.body.override.login); // пароль администратора здесь тоже нельзя подбирать
        const u = (await c.query("SELECT * FROM users WHERE login=$1 AND role IN ('owner','branch_admin') AND active", [req.body.override.login])).rows[0];
        if (!u || !(await bcrypt.compare(String(req.body.override.password || ''), u.password_hash))) {
          loginFailed('staff', req, req.body.override.login);
          throw new HttpError(403, 'OVERRIDE_DENIED', 'Неверный логин или пароль администратора');
        }
        overrideBy = u.id;
      } else throw new HttpError(409, 'MISSING', `Не отсканировано: ${missing.length}. Нужно разрешение администратора`, { missing: missing.map((p) => p.track) });
    }
    const issuedPs = ps.filter((p) => set.has(normTrack(p.track)));
    const branch = ps[0].branch_id;
    const iss = (await c.query('INSERT INTO issues(client_id,branch_id,user_id,expected,scanned,override_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [clientId, branch, req.user.id, ps.length, issuedPs.length, overrideBy])).rows[0];
    await c.query(`UPDATE parcels SET status='issued',issue_id=$2,issued_at=now(),issued_by=$3 WHERE id=ANY($1)`, [issuedPs.map((p) => p.id), iss.id, req.user.id]);
    for (const p of issuedPs) await audit(c, req.user.id, 'parcel.issue', 'parcel', p.track, { issue_id: iss.id });
    // вес при выдаче (необязательно): общий вес выдаваемых товаров, которые ещё не взвешивали — как взвешивание партией
    let weighed = null;
    const wRaw = String(req.body.weight ?? '').replace(',', '.').trim();
    if (wRaw) {
      const weight = Number(wRaw);
      if (!(weight > 0) || weight > 5000) throw new HttpError(400, 'VALIDATION', 'Введите корректный вес в кг');
      const un = issuedPs.filter((p) => !p.weighing_id);
      if (!un.length) throw new HttpError(409, 'ALREADY_WEIGHED', 'Эти товары уже взвешены. Очистите поле «Вес»');
      const rate = fin.rateFor(weight, await fin.getTiers(c)); // от порога (например, 30 кг) — другой тариф
      const w = (await c.query(
        `INSERT INTO weighings(client_id,branch_id,mode,items_count,weight_kg,user_id,price_per_kg,amount) VALUES ($1,$2,'batch',$3,$4,$5,$6,$7) RETURNING *`,
        [clientId, branch, un.length, weight, req.user.id, rate || null, rate ? Math.round(weight * rate) : null])).rows[0];
      await c.query('UPDATE weighings SET group_id=id WHERE id=$1', [w.id]);
      await c.query('UPDATE parcels SET weighing_id=$2 WHERE id=ANY($1)', [un.map((p) => p.id), w.id]);
      // порог — по общему весу этой выдачи: новый вес + уже взвешенные товары, которые выдаются сейчас
      if (await fin.retier(c, clientId, [w.id, ...issuedPs.map((p) => p.weighing_id)], false)) w.amount = (await c.query('SELECT amount FROM weighings WHERE id=$1', [w.id])).rows[0].amount;
      for (const p of un) await audit(c, req.user.id, 'parcel.weigh', 'parcel', p.track, { weighing_id: w.id, weight_kg: weight, mode: 'batch', at_issue: true });
      weighed = { weight_kg: weight, items: un.length, amount: Number(w.amount || 0) };
    }
    // вес уже был (взвесили заранее), при выдаче его поправили
    const cRaw = String(req.body.weight_fix ?? '').replace(',', '.').trim();
    if (cRaw) {
      const weight = Number(cRaw);
      if (!(weight > 0) || weight > 5000) throw new HttpError(400, 'VALIDATION', 'Введите корректный вес в кг');
      if (wRaw || issuedPs.some((p) => !p.weighing_id)) throw new HttpError(409, 'NOT_WEIGHED', 'Не все товары взвешены заранее. Откройте клиента заново и введите вес');
      weighed = await correctIssued(c, req, issuedPs, weight);
    }
    // пакеты при выдаче: каждый +BAG_PRICE ₸ к начислению клиента
    const bags = Math.max(0, Math.min(99, Math.floor(Number(req.body.bags) || 0)));
    if (bags) await c.query('UPDATE issues SET bags=$2, bag_fee=$3 WHERE id=$1', [iss.id, bags, bags * fin.BAG_PRICE]);
    // оплата при выдаче (необязательно)
    if (Number(req.body.payment?.amount) > 0) await fin.addPayment(c, req, { client_id: clientId, amount: req.body.payment.amount, method: req.body.payment.method, issue_id: iss.id, branch_id: branch });
    // скидка при выдаче (например, за наличные): приняли меньше, чем к оплате за эту выдачу. Не больше этой разницы.
    let discount = 0;
    if (Number(req.body.discount) > 0) {
      const d = await issueDoc(c, iss.id);
      discount = Math.min(Math.round(Number(req.body.discount)), Math.max(0, d.due - d.paid));
      if (discount > 0) await fin.addPayment(c, req, { client_id: clientId, amount: discount, comment: 'скидка при выдаче', issue_id: iss.id, branch_id: branch }, true);
    }
    await audit(c, req.user.id, 'issue.complete', 'client', clientId, { issue_id: iss.id, expected: ps.length, scanned: issuedPs.length, override_by: overrideBy, ...(bags ? { bags, bag_fee: bags * fin.BAG_PRICE } : {}) });
    return { issue_id: iss.id, issued: issuedPs.length, left: missing.length, weighed, discount, bags, debt: 0 };
  });
  photos.cleanup().catch((e) => console.error('Очистка фото:', e.message)); // фото выданных посылок больше не нужны
  res.json(out);
}));

// ---------- «Отзывы и предложения» клиентов (из кабинета и бота): просмотр и ответ ----------
r.get('/feedback', roles(OWNER, BA), wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT f.id,f.text,f.created_at,f.source,f.answer,f.answered_at,c.code,c.first_name,c.phone,u.full_name answered_name
       FROM client_feedback f LEFT JOIN clients c ON c.id=f.client_id LEFT JOIN users u ON u.id=f.answered_by ORDER BY (f.answer IS NULL) DESC, f.id DESC LIMIT 300`);
  res.json({ items: rows, waiting: rows.filter((x) => !x.answer).length });
}));
r.post('/feedback/:id/answer', roles(OWNER, BA), wrap(async (req, res) => {
  const text = String(req.body.text || '').trim().slice(0, 3500);
  if (text.length < 2) throw new HttpError(400, 'VALIDATION', 'Напишите ответ');
  const out = await tx(async (c) => {
    const f = (await c.query(`SELECT f.*,c.telegram_chat_id FROM client_feedback f LEFT JOIN clients c ON c.id=f.client_id WHERE f.id=$1 FOR UPDATE OF f`, [Number(req.params.id)])).rows[0];
    if (!f) throw new HttpError(404, 'NOT_FOUND', 'Сообщение не найдено');
    await c.query('UPDATE client_feedback SET answer=$2,answered_at=now(),answered_by=$3 WHERE id=$1', [f.id, text, req.user.id]);
    await audit(c, req.user.id, 'feedback.answer', 'client', f.client_id, { feedback_id: f.id, old: f.answer || null });
    // ответ дублируется клиенту в Telegram, если он подключён
    let tg = false;
    if (f.telegram_chat_id) {
      const quote = f.text.length > 300 ? f.text.slice(0, 300) + '…' : f.text;
      await c.query('INSERT INTO telegram_outbox(batch_id,client_id,chat_id,text,user_id) VALUES ($1,$2,$3,$4,$5)',
        ['feedback-' + f.id + '-' + Date.now(), f.client_id, f.telegram_chat_id, `💬 Ответ на ваше сообщение:\n«${quote}»\n\n${text}`, req.user.id]);
      tg = true;
    }
    return { ok: true, telegram: tg };
  });
  res.json(out);
}));

// ---------- документы приёма и выдачи (открываются из «Истории операций») ----------
// смотреть — все сотрудники; менять — главный администратор и администратор филиала. Каждое изменение — отдельная строка истории.
r.get('/docs/parcel/:track', wrap(async (req, res) => {
  const p = (await pool.query(
    `SELECT p.id,p.track,p.status,p.received_at,p.issued_at,p.issue_id,p.photo_id,p.weighing_id,ru.full_name received_by_name,iu.full_name issued_by_name,
        c.id client_id,c.code client_code,c.first_name client_name,
        w.weight_kg::float w_kg,w.amount::float w_amount,w.price_per_kg::float w_rate,w.items_count w_items,w.mode w_mode,w.created_at w_at
       FROM parcels p LEFT JOIN users ru ON ru.id=p.received_by LEFT JOIN users iu ON iu.id=p.issued_by LEFT JOIN clients c ON c.id=p.client_id
       LEFT JOIN weighings w ON w.id=p.weighing_id WHERE p.track=$1`, [normTrack(req.params.track)])).rows[0];
  if (!p) throw new HttpError(404, 'NOT_FOUND', 'Трек не найден (возможно, удалён)');
  res.json({ ...p, can_edit: [OWNER, BA].includes(req.user.role) });
}));
r.patch('/docs/parcel/:track', roles(OWNER, BA), wrap(async (req, res) => {
  const old = normTrack(req.params.track), nt = normTrack(req.body.track);
  if (!nt || nt.length < 5) throw new HttpError(400, 'VALIDATION', 'Введите трек-код');
  const out = await tx(async (c) => {
    const p = (await c.query('SELECT id,track FROM parcels WHERE track=$1 FOR UPDATE', [old])).rows[0];
    if (!p) throw new HttpError(404, 'NOT_FOUND', 'Трек не найден');
    if (nt === p.track) return { track: nt };
    if ((await c.query('SELECT 1 FROM parcels WHERE track=$1', [nt])).rows[0]) throw new HttpError(409, 'DUPLICATE', `Трек ${nt} уже есть в базе`);
    await c.query('UPDATE parcels SET track=$2 WHERE id=$1', [p.id, nt]);
    await c.query(`UPDATE audit_log SET entity_id=$2 WHERE entity='parcel' AND entity_id=$1`, [p.track, nt]); // история товара остаётся при нём
    await audit(c, req.user.id, 'parcel.rename', 'parcel', nt, { old: p.track, new: nt });
    return { track: nt };
  });
  res.json(out);
}));

async function issueDoc(q, id) {
  const iss = (await q.query(
    `SELECT i.id,i.created_at,i.expected,i.scanned,i.bags,i.bag_fee::float bag_fee,i.client_id,c.code client_code,c.first_name client_name,u.full_name user_name,o.full_name override_name
       FROM issues i JOIN clients c ON c.id=i.client_id LEFT JOIN users u ON u.id=i.user_id LEFT JOIN users o ON o.id=i.override_by WHERE i.id=$1`, [id])).rows[0];
  if (!iss) throw new HttpError(404, 'NOT_FOUND', 'Выдача не найдена (возможно, отменена)');
  const parcels = (await q.query(`SELECT p.track,p.weighing_id FROM parcels p WHERE p.issue_id=$1 ORDER BY p.track`, [id])).rows;
  // взвешивания выданных товаров; сумма за выдачу — их доля по числу выданных товаров
  const weighings = (await q.query(
    `SELECT w.id,w.weight_kg::float weight_kg,COALESCE(w.amount,0)::float amount,w.price_per_kg::float rate,w.created_at,
        (SELECT count(*)::int FROM parcels x WHERE x.weighing_id=w.id) n, (SELECT count(*)::int FROM parcels x WHERE x.weighing_id=w.id AND x.issue_id=$1) here
       FROM weighings w WHERE w.id IN (SELECT weighing_id FROM parcels WHERE issue_id=$1) ORDER BY w.id`, [id])).rows;
  const payments = (await q.query('SELECT id,amount::float amount,method,created_at FROM payments WHERE issue_id=$1 ORDER BY id', [id])).rows;
  const due = Math.round(weighings.reduce((s, w) => s + (w.n ? (w.amount * w.here) / w.n : 0), 0) + (iss.bag_fee || 0));
  const paid = payments.filter((x) => x.method !== 'discount').reduce((s, x) => s + x.amount, 0);
  const discount = payments.filter((x) => x.method === 'discount').reduce((s, x) => s + x.amount, 0);
  const method = payments.find((x) => x.method !== 'discount')?.method || 'cash';
  return { ...iss, parcels, weighings, payments, due, paid: Math.round(paid), discount: Math.round(discount), method };
}
r.get('/docs/issue/:id', wrap(async (req, res) => {
  res.json({ ...(await issueDoc(pool, Number(req.params.id))), methods: fin.METHODS, can_edit: [OWNER, BA].includes(req.user.role) });
}));
// изменить оплату и скидку выдачи: старые строки оплаты этой выдачи заменяются новыми (для отмены старые сохраняются в истории)
r.put('/docs/issue/:id/payment', roles(OWNER, BA), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const num = (v) => Math.round(Number(String(v ?? '').replace(',', '.').replace(/\s/g, '')) || 0);
  const amount = num(req.body.amount), discount = num(req.body.discount);
  if (amount < 0 || discount < 0 || amount > 1e9 || discount > 1e9) throw new HttpError(400, 'VALIDATION', 'Проверьте суммы');
  const method = fin.METHODS[req.body.method] ? req.body.method : 'cash';
  const out = await tx(async (c) => {
    const iss = (await c.query('SELECT * FROM issues WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!iss) throw new HttpError(404, 'NOT_FOUND', 'Выдача не найдена');
    const old = (await c.query('DELETE FROM payments WHERE issue_id=$1 RETURNING *', [id])).rows;
    const ins = async (a, m, comment) => (await c.query('INSERT INTO payments(client_id,branch_id,amount,method,comment,issue_id,user_id,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
      [iss.client_id, iss.branch_id, a, m, comment, id, req.user.id, old[0]?.created_at || iss.created_at])).rows[0].id;
    const ids = [];
    if (amount > 0) ids.push(await ins(amount, method, 'изменено в документе выдачи'));
    if (discount > 0) ids.push(await ins(discount, 'discount', 'скидка при выдаче'));
    const sum = (m) => Math.round(old.filter((x) => (m ? x.method === 'discount' : x.method !== 'discount')).reduce((s, x) => s + Number(x.amount), 0));
    await audit(c, req.user.id, 'issue.edit', 'client', iss.client_id, { issue_id: id, old_paid: sum(false), old_discount: sum(true), paid: amount, discount, method, new_ids: ids,
      old_rows: old.map((x) => ({ id: x.id, amount: Number(x.amount), method: x.method, comment: x.comment, user_id: x.user_id, created_at: x.created_at })) });
    return issueDoc(c, id);
  });
  res.json(out);
}));
// вернуть один товар из выдачи на склад
r.post('/docs/issue/:id/return', roles(OWNER, BA), wrap(async (req, res) => {
  const id = Number(req.params.id), t = normTrack(req.body.track);
  const out = await tx(async (c) => {
    const p = (await c.query(`SELECT * FROM parcels WHERE track=$1 AND issue_id=$2 FOR UPDATE`, [t, id])).rows[0];
    if (!p) throw new HttpError(404, 'NOT_FOUND', 'Этого товара нет в выдаче');
    await c.query(`UPDATE parcels SET status='on_stock', issue_id=NULL, issued_at=NULL, issued_by=NULL WHERE id=$1`, [p.id]);
    await c.query('UPDATE issues SET scanned=GREATEST(0,scanned-1) WHERE id=$1', [id]);
    await audit(c, req.user.id, 'issue.return', 'parcel', p.track, { issue_id: id, issued_at: p.issued_at, issued_by: p.issued_by, client_code: (await c.query('SELECT code FROM clients WHERE id=$1', [p.client_id])).rows[0]?.code });
    return issueDoc(c, id);
  });
  res.json(out);
}));

// ---------- журнал ----------
// поиск в журнале по-русски: «выдача», «оплата», «клиент»… → коды действий
const AUDIT_WORDS = {
  'приём': ['parcel.receive'], 'прием': ['parcel.receive'], 'выдач': ['parcel.issue', 'issue.complete'], 'взвеш': ['parcel.weigh', 'weighing.correct'], 'вес': ['parcel.weigh', 'weighing.correct'],
  'оплат': ['finance.payment', 'finance.payment_cancel'], 'тариф': ['finance.tariff'], 'клиент': ['client.create', 'client.update', 'client.delete', 'client.restore', 'client.import'],
  'восст': ['client.restore'],
  'удал': ['client.delete', 'parcel.delete', 'import.delete_parcels', 'photo.delete', 'finance.payment_cancel'], 'сотрудник': ['user.create', 'user.update', 'telegram.login'],
  'импорт': ['import.create', 'import.manual', 'import.delete_parcels', 'client.import'], 'telegram': ['settings.client_bot', 'settings.client_bot_off', 'client.telegram_link', 'client.telegram_link_self', 'client.telegram_unlink_self', 'client.telegram_linked', 'telegram.login', 'telegram.mailing'],
  'рассыл': ['telegram.mailing'], 'копи': ['backup.create'], 'настрой': ['settings.update', 'settings.client_bot', 'settings.client_bot_off'], 'фото': ['photo.delete'], 'исправ': ['parcel.correct', 'weighing.correct', 'parcel.reassign'], 'перен': ['parcel.reassign'], 'документ': ['issue.edit', 'issue.return', 'parcel.rename'], 'скидк': ['finance.discount'],
};
const actionsByWord = (q) => { const l = q.toLowerCase(); return l.length < 3 ? [] : Object.entries(AUDIT_WORDS).filter(([k]) => k.startsWith(l) || l.startsWith(k)).flatMap(([, v]) => v); };
r.get('/audit', roles(OWNER, BA), wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const { rows } = await pool.query(
    `SELECT a.id,a.created_at,a.action,a.entity,a.entity_id,a.details,u.full_name user_name,
        c.code client_code, c.first_name client_name,
        tu.full_name target_name, tu.login target_login, tu.role target_role,
        im.filename import_file, wc.code weighing_client
       FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
       LEFT JOIN clients c ON a.entity='client' AND c.id=(CASE WHEN a.entity_id ~ '^[0-9]{1,9}$' THEN a.entity_id::int END)
       LEFT JOIN users tu ON a.entity='user' AND tu.id=(CASE WHEN a.entity_id ~ '^[0-9]{1,9}$' THEN a.entity_id::int END)
       LEFT JOIN imports im ON a.entity='import' AND im.id=(CASE WHEN a.entity_id ~ '^[0-9]{1,9}$' THEN a.entity_id::int END)
       LEFT JOIN weighings w ON a.entity='weighing' AND w.id=(CASE WHEN a.entity_id ~ '^[0-9]{1,9}$' THEN a.entity_id::int END)
       LEFT JOIN clients wc ON wc.id=w.client_id
      WHERE ($1='' OR a.entity_id ILIKE '%'||$1||'%' OR a.action ILIKE '%'||$1||'%' OR a.details::text ILIKE '%'||$1||'%'
             OR u.full_name ILIKE '%'||$1||'%' OR c.code::text=regexp_replace(upper($1),'^EXP[OО0]?\\s*','')
             OR c.first_name ILIKE '%'||$1||'%' OR a.action=ANY($2))
      ORDER BY a.id DESC LIMIT 300`, [q, actionsByWord(q)]);
  res.json(rows);
}));

// отмена операций из «Истории операций» (главный администратор)
require('./undo')(r, { pool, tx, roles, wrap });

// ---------- обзор ----------
r.get('/stats/overview', wrap(async (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const b = branchOf(req, req.query.branch_id);
  const [counts, code, branches, series, recent, delta] = await Promise.all([
    pool.query(`SELECT count(*)::int total,
        count(*) FILTER (WHERE status='in_transit')::int in_transit,
        count(*) FILTER (WHERE status='on_stock')::int on_stock,
        count(*) FILTER (WHERE status='issued')::int issued,
        count(*) FILTER (WHERE status='in_transit' AND import_id IN (SELECT id FROM imports WHERE filename='Кабинет клиента'))::int expected,
        count(*) FILTER (WHERE status='on_stock' AND received_at < now() - interval '14 days')::int stale14,
        count(*) FILTER (WHERE status='on_stock' AND weighing_id IS NULL)::int unweighed,
        count(DISTINCT client_id) FILTER (WHERE status='on_stock')::int clients_waiting,
        count(*) FILTER (WHERE received_at >= current_date)::int recv_today,
        count(*) FILTER (WHERE issued_at >= current_date)::int iss_today
        FROM parcels WHERE ($1::int IS NULL OR branch_id=$1)`, [b]),
    pool.query(`SELECT (SELECT count(*)::int FROM clients) clients`),
    pool.query(`SELECT br.id,br.name,
        count(p.*) FILTER (WHERE p.status='in_transit')::int in_transit,
        count(p.*) FILTER (WHERE p.status='on_stock')::int on_stock,
        count(p.*) FILTER (WHERE p.status='issued')::int issued,
        count(p.*)::int total
        FROM branches br LEFT JOIN parcels p ON p.branch_id=br.id WHERE br.active AND ($1::int IS NULL OR br.id=$1) GROUP BY br.id ORDER BY br.id`, [b]),
    pool.query(`SELECT d::date AS day,
        (SELECT count(*)::int FROM parcels WHERE received_at::date=d::date AND ($2::int IS NULL OR branch_id=$2)) received,
        (SELECT count(*)::int FROM parcels WHERE issued_at::date=d::date AND ($2::int IS NULL OR branch_id=$2)) issued
        FROM generate_series(current_date-($1::int-1), current_date, '1 day') d ORDER BY d`, [days, b]),
    pool.query(`SELECT a.created_at,a.action,a.entity_id,a.details,u.full_name user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
        WHERE a.action IN ('import.create','parcel.receive','parcel.weigh','parcel.issue','client.create') ORDER BY a.id DESC LIMIT 8`),
    pool.query(`SELECT
        (SELECT count(*)::int FROM clients WHERE created_at>=now()-make_interval(days => $1::int)) c_now,
        (SELECT count(*)::int FROM clients WHERE created_at>=now()-make_interval(days => $1::int*2) AND created_at<now()-make_interval(days => $1::int)) c_prev,
        (SELECT count(*)::int FROM parcels WHERE shipped_at>=now()-make_interval(days => $1::int)) t_now,
        (SELECT count(*)::int FROM parcels WHERE shipped_at>=now()-make_interval(days => $1::int*2) AND shipped_at<now()-make_interval(days => $1::int)) t_prev,
        (SELECT count(*)::int FROM parcels WHERE received_at>=now()-make_interval(days => $1::int)) s_now,
        (SELECT count(*)::int FROM parcels WHERE received_at>=now()-make_interval(days => $1::int*2) AND received_at<now()-make_interval(days => $1::int)) s_prev,
        (SELECT count(*)::int FROM parcels WHERE issued_at>=now()-make_interval(days => $1::int)) i_now,
        (SELECT count(*)::int FROM parcels WHERE issued_at>=now()-make_interval(days => $1::int*2) AND issued_at<now()-make_interval(days => $1::int)) i_prev`, [days]),
  ]);
  const d = delta.rows[0];
  const pct = (a, p) => (p === 0 ? (a > 0 ? 100 : 0) : Math.round(((a - p) / p) * 100));
  res.json({
    ...counts.rows[0], clients: code.rows[0].clients, last_code: await lastClientCode(),
    branches: branches.rows, series: series.rows, recent: recent.rows, days,
    deltas: { clients: pct(d.c_now, d.c_prev), in_transit: pct(d.t_now, d.t_prev), on_stock: pct(d.s_now, d.s_prev), issued: pct(d.i_now, d.i_prev) },
  });
}));

module.exports = r;
