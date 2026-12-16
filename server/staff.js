const express = require('express');
const multer = require('multer');
const ExcelJS = require('exceljs');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool, tx, audit } = require('./db');
const { sign, staff, roles, HttpError } = require('./auth');

const r = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const normTrack = (s) => String(s ?? '').replace(/\s+/g, '').toUpperCase();
const OWNER = 'owner', BA = 'branch_admin', WH = 'warehouse';
const genPassword = () => crypto.randomBytes(4).toString('hex');

// ---------- auth ----------
r.post('/auth/login', wrap(async (req, res) => {
  const { login, password } = req.body || {};
  const { rows } = await pool.query('SELECT * FROM users WHERE login=$1 AND active', [String(login || '').trim()]);
  const u = rows[0];
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash))
    throw new HttpError(401, 'BAD_CREDENTIALS', 'Неверный логин или пароль');
  res.json({ token: sign({ kind: 'staff', id: u.id, role: u.role, branch_id: u.branch_id, name: u.full_name }),
    user: { id: u.id, name: u.full_name, role: u.role, branch_id: u.branch_id } });
}));

r.use(staff);

// ветка, в рамках которой работает пользователь
function branchOf(req, explicit) {
  if (req.user.role === OWNER) return explicit ? Number(explicit) : null;
  return req.user.branch_id;
}
function needBranch(req, explicit) {
  const b = branchOf(req, explicit);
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
  const { full_name, branch_id, active, permissions, password } = req.body;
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
  (c.telegram_chat_id IS NOT NULL) telegram`;

r.get('/clients', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const b = req.user.role === BA ? req.user.branch_id : null;
  const limit = Math.min(Number(req.query.limit) || 50, 200), offset = Number(req.query.offset) || 0;
  const { rows } = await pool.query(
    `SELECT ${clientSelect},
        (SELECT count(*)::int FROM parcels p WHERE p.client_id=c.id AND p.status='in_transit') in_transit,
        (SELECT count(*)::int FROM parcels p WHERE p.client_id=c.id AND p.status='on_stock') on_stock,
        (SELECT count(*)::int FROM parcels p WHERE p.client_id=c.id AND p.status='issued') issued
       FROM clients c
      WHERE ($1='' OR c.code::text=$1 OR c.phone ILIKE '%'||$1||'%' OR (c.first_name||' '||c.last_name) ILIKE '%'||$1||'%')
        AND ($2::int IS NULL OR c.branch_id=$2)
      ORDER BY c.code DESC LIMIT $3 OFFSET $4`, [q, b, limit, offset]);
  res.json(rows);
}));

r.get('/clients/by-code/:code', wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT ${clientSelect} FROM clients c WHERE c.code=$1`, [Number(req.params.code) || 0]);
  if (!rows[0]) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент с таким личным кодом не найден');
  if (!rows[0].active) throw new HttpError(409, 'CLIENT_DISABLED', 'Клиент отключён');
  res.json(rows[0]);
}));

r.get('/clients/:id', wrap(async (req, res) => {
  const c = await pool.query(`SELECT ${clientSelect} FROM clients c WHERE c.id=$1`, [req.params.id]);
  if (!c.rows[0]) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  const p = await pool.query('SELECT id,track,status,shipped_at,received_at,issued_at,branch_id FROM parcels WHERE client_id=$1 ORDER BY id DESC LIMIT 500', [req.params.id]);
  res.json({ ...c.rows[0], parcels: p.rows });
}));

r.post('/clients', wrap(async (req, res) => {
  const { first_name, last_name, phone, branch_id } = req.body;
  if (!first_name || !last_name || !phone) throw new HttpError(400, 'VALIDATION', 'Заполните имя, фамилию и телефон');
  // код вручную (временно, для тестов): только главный администратор, 3–4 цифры как в EXPO-коде
  const manualRaw = String(req.body.code ?? '').trim().toUpperCase().replace(/^EXP[OО0]?\s*/, '');
  let manual = null;
  if (manualRaw) {
    if (req.user.role !== OWNER) throw new HttpError(403, 'FORBIDDEN', 'Задавать код вручную может только главный администратор');
    if (!/^\d{1,4}$/.test(manualRaw) || Number(manualRaw) < 1) throw new HttpError(400, 'VALIDATION', 'Личный код: от 1 до 4 цифр (например 208 или 1435)');
    manual = Number(manualRaw);
  }
  const b = branchOf(req, branch_id) || null;
  const password = genPassword();
  const client = await tx(async (c) => {
    let code;
    if (manual) {
      if ((await c.query('SELECT 1 FROM clients WHERE code=$1', [manual])).rows[0]) throw new HttpError(409, 'CODE_TAKEN', `Личный код ${manual} уже занят другим клиентом`);
      code = manual;
    } else {
      // UPDATE блокирует строку счётчика до конца транзакции — два администратора не получат один код.
      // Коды, занятые вручную, пропускаем.
      for (;;) {
        const n = await c.query("UPDATE counters SET last_value=last_value+1 WHERE name='client_code' RETURNING last_value");
        code = Number(n.rows[0].last_value);
        if (!(await c.query('SELECT 1 FROM clients WHERE code=$1', [code])).rows[0]) break;
      }
    }
    const { rows } = await c.query(
      'INSERT INTO clients(code,first_name,last_name,phone,password_hash,branch_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,code,first_name,last_name,phone',
      [code, first_name.trim(), last_name.trim(), phone.trim(), bcrypt.hashSync(password, 10), b]);
    await audit(c, req.user.id, 'client.create', 'client', rows[0].id, { code, manual_code: !!manual });
    return rows[0];
  });
  res.json({ ...client, password });
}));

r.patch('/clients/:id', roles(OWNER, BA), wrap(async (req, res) => {
  const { first_name, last_name, phone, active, reset_password } = req.body;
  const pw = reset_password ? genPassword() : null;
  const { rows } = await pool.query(
    `UPDATE clients SET first_name=COALESCE($2,first_name), last_name=COALESCE($3,last_name), phone=COALESCE($4,phone),
       active=COALESCE($5,active), password_hash=COALESCE($6,password_hash) WHERE id=$1 RETURNING id,code,first_name,last_name,phone,active`,
    [req.params.id, first_name, last_name, phone, active, pw ? bcrypt.hashSync(pw, 10) : null]);
  await audit(pool, req.user.id, 'client.update', 'client', req.params.id, { ...req.body });
  res.json({ ...rows[0], password: pw || undefined });
}));

// ---------- импорт ----------
r.post('/imports', roles(OWNER, BA), upload.single('file'), wrap(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'VALIDATION', 'Прикрепите Excel-файл');
  const branch = needBranch(req, req.body.branch_id);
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
    const imp = await c.query('INSERT INTO imports(filename,user_id,branch_id) VALUES ($1,$2,$3) RETURNING id', [req.file.originalname, req.user.id, branch]);
    const id = imp.rows[0].id;
    const ins = await c.query(
      `INSERT INTO parcels(track,import_id,branch_id) SELECT t,$2,$3 FROM unnest($1::text[]) t ON CONFLICT (track) DO NOTHING RETURNING track`,
      [valid, id, branch]);
    const added = new Set(ins.rows.map((x) => x.track));
    for (const t of valid) if (!added.has(t)) { dups++; errorRows.push({ value: t, reason: 'Уже есть в базе' }); }
    const ok = added.size, errors = errorRows.length - dups;
    await c.query('UPDATE imports SET total=$2,ok=$3,duplicates=$4,errors=$5,error_rows=$6 WHERE id=$1',
      [id, total, ok, dups, errors, JSON.stringify(errorRows.slice(0, 500))]);
    await audit(c, req.user.id, 'import.create', 'import', id, { file: req.file.originalname, ok, dups, errors });
    return { id, total, ok, duplicates: dups, errors, error_rows: errorRows.slice(0, 100) };
  });
  res.json(out);
}));

r.get('/imports', roles(OWNER, BA), wrap(async (req, res) => {
  const b = branchOf(req);
  const { rows } = await pool.query(
    `SELECT i.*, u.full_name user_name, br.name branch,
       (SELECT count(*)::int FROM parcels p WHERE p.import_id=i.id AND p.status='in_transit' AND p.client_id IS NULL) removable
       FROM imports i LEFT JOIN users u ON u.id=i.user_id LEFT JOIN branches br ON br.id=i.branch_id
      WHERE ($1::int IS NULL OR i.branch_id=$1) ORDER BY i.id DESC LIMIT 100`, [b]);
  res.json(rows.map(({ error_rows, ...x }) => x));
}));

// удаляет только непринятые треки: принятые товары защищены
r.delete('/imports/:id/parcels', roles(OWNER, BA), wrap(async (req, res) => {
  const b = branchOf(req);
  const { rows } = await pool.query(
    `DELETE FROM parcels WHERE import_id=$1 AND status='in_transit' AND client_id IS NULL AND ($2::int IS NULL OR branch_id=$2) RETURNING id`,
    [req.params.id, b]);
  const kept = await pool.query('SELECT count(*)::int n FROM parcels WHERE import_id=$1', [req.params.id]);
  await audit(pool, req.user.id, 'import.delete_parcels', 'import', req.params.id, { deleted: rows.length, protected: kept.rows[0].n });
  res.json({ deleted: rows.length, protected: kept.rows[0].n });
}));

// ---------- треки ----------
r.get('/parcels', wrap(async (req, res) => {
  const q = normTrack(req.query.q), status = req.query.status || null;
  const b = branchOf(req, req.query.branch_id);
  const limit = Math.min(Number(req.query.limit) || 50, 200), offset = Number(req.query.offset) || 0;
  const { rows } = await pool.query(
    `SELECT p.id,p.track,p.status,p.shipped_at,p.received_at,p.issued_at,p.branch_id,br.name branch,c.code client_code,p.weighing_id,
            w.weight_kg
       FROM parcels p LEFT JOIN clients c ON c.id=p.client_id LEFT JOIN branches br ON br.id=p.branch_id
       LEFT JOIN weighings w ON w.id=p.weighing_id
      WHERE ($1='' OR p.track LIKE '%'||$1||'%' OR c.code::text=$1) AND ($2::text IS NULL OR p.status=$2) AND ($3::int IS NULL OR p.branch_id=$3)
      ORDER BY p.id DESC LIMIT $4 OFFSET $5`, [q, status, b, limit, offset]);
  res.json(rows);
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
    if (unlink) await c.query(`UPDATE parcels SET client_id=NULL,status='in_transit',received_at=NULL,received_by=NULL,weighing_id=NULL,issue_id=NULL,issued_at=NULL,issued_by=NULL WHERE id=$1`, [p.id]);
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
  const branch = needBranch(req, req.body.branch_id);
  if (!track) throw new HttpError(400, 'VALIDATION', 'Введите трек-код');
  const out = await tx(async (c) => {
    const p = (await c.query('SELECT * FROM parcels WHERE track=$1 FOR UPDATE', [track])).rows[0];
    if (!p) throw new HttpError(404, 'TRACK_NOT_FOUND', 'Трек-код отсутствует в базе. Проверьте импорт из Китая');
    const cl = (await c.query('SELECT id,code,first_name,last_name,active FROM clients WHERE code=$1', [code])).rows[0];
    if (!cl) throw new HttpError(404, 'CLIENT_NOT_FOUND', `Личный код ${code || ''} не найден`);
    if (!cl.active) throw new HttpError(409, 'CLIENT_DISABLED', 'Клиент отключён');
    if (p.status !== 'in_transit') {
      const owner = p.client_id ? (await c.query('SELECT code FROM clients WHERE id=$1', [p.client_id])).rows[0] : null;
      throw new HttpError(409, p.client_id === cl.id ? 'DUPLICATE_SCAN' : 'ALREADY_LINKED',
        p.client_id === cl.id ? 'Этот товар уже принят для этого клиента' : `Трек уже привязан к клиенту ${owner?.code}`,
        { status: p.status, owner_code: owner?.code });
    }
    await c.query(`UPDATE parcels SET status='on_stock',client_id=$2,branch_id=$3,received_at=now(),received_by=$4 WHERE id=$1`, [p.id, cl.id, branch, req.user.id]);
    await audit(c, req.user.id, 'parcel.receive', 'parcel', track, { client_code: cl.code, branch_id: branch });
    const br = (await c.query('SELECT name FROM branches WHERE id=$1', [branch])).rows[0];
    return { track, client_code: cl.code, client_name: `${cl.first_name} ${cl.last_name}`, status: 'on_stock', branch: br.name };
  });
  res.json(out);
}));

// сводка принятых посылок по клиентам — для сообщения в группу WhatsApp
r.get('/receive/summary', wrap(async (req, res) => {
  const since = new Date(req.query.since || Date.now() - 24 * 3600e3);
  if (Number.isNaN(since.getTime())) throw new HttpError(400, 'VALIDATION', 'Неверная дата');
  const branch = branchOf(req, req.query.branch_id);
  const { rows } = await pool.query(
    `SELECT c.code, count(*)::int n FROM parcels p JOIN clients c ON c.id=p.client_id
      WHERE p.received_at >= $1 AND ($2::int IS NULL OR p.branch_id=$2) GROUP BY c.code ORDER BY c.code`, [since, branch]);
  const br = branch ? (await pool.query('SELECT name FROM branches WHERE id=$1', [branch])).rows[0] : null;
  res.json({ since, branch: br?.name || null, clients: rows, parcels: rows.reduce((s, x) => s + x.n, 0) });
}));

// OCR: точка подключения сервиса распознавания фото (следующий этап)
r.post('/ocr/recognize', upload.single('image'), wrap(async (req, res) => {
  const ocr = require('./ocr');
  const out = await ocr.recognize(req.file);
  // сверка телефона с накладной и телефона клиента с этим кодом EXPO
  for (const row of out.rows || []) Object.assign(row, await phoneCheck(row));
  if (out.ok) {
    const best = out.rows.find((x) => x.track === out.track && x.client_code === out.client_code) || out.rows[0];
    Object.assign(out, { phone: best.phone, phone_check: best.phone_check, phone_text: best.phone_text });
  }
  res.json(out);
}));

// 8 775 123 45 67, +7 775..., 7775... -> 87751234567
const normPhone = (s) => { let d = String(s ?? '').replace(/\D/g, ''); if (d.length === 11 && d[0] === '7') d = '8' + d.slice(1); if (d.length === 10) d = '8' + d; return d; };
async function phoneCheck(row) {
  if (!row.client_code) return { phone_check: 'no_code', phone_text: '' };
  const cl = (await pool.query('SELECT code,first_name,last_name,phone FROM clients WHERE code=$1', [Number(row.client_code)])).rows[0];
  if (!cl) return { phone_check: 'no_client', phone_text: `Клиента с кодом ${row.client_code} нет в базе` };
  const who = `${cl.first_name} ${cl.last_name}`;
  if (!row.phone) return { phone_check: 'no_phone', client_name: who, phone_text: `Клиент ${cl.code}: ${who}. Телефон на фото не прочитан, сверьте вручную: ${cl.phone}` };
  const a = normPhone(row.phone), b = normPhone(cl.phone);
  const diff = a.length === b.length ? [...a].filter((ch, i) => ch !== b[i]).length : 99;
  if (diff === 0) return { phone_check: 'match', client_name: who, phone_text: `Телефон совпадает: ${cl.phone} (${who})` };
  if (diff === 1) return { phone_check: 'close', client_name: who, phone_text: `Телефон почти совпадает (1 цифра отличается, возможно плохо прочитано): на накладной ${a}, у клиента ${cl.phone} (${who})` };
  return { phone_check: 'mismatch', client_name: who, phone_text: `ТЕЛЕФОН НЕ СОВПАДАЕТ: на накладной ${a}, у клиента ${cl.code} ${cl.phone} (${who}). Проверьте код клиента` };
}

// ---------- взвешивание ----------
r.get('/weighing/client/:code', wrap(async (req, res) => {
  const cl = (await pool.query('SELECT id,code,first_name,last_name FROM clients WHERE code=$1', [Number(req.params.code) || 0])).rows[0];
  if (!cl) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  const b = branchOf(req, req.query.branch_id);
  const parcels = await pool.query(
    `SELECT id,track,received_at,weighing_id FROM parcels WHERE client_id=$1 AND status='on_stock' AND ($2::int IS NULL OR branch_id=$2) ORDER BY received_at,id`, [cl.id, b]);
  const w = await pool.query(
    `SELECT w.id,w.group_id,w.mode,w.items_count,w.weight_kg,w.created_at,u.full_name user_name FROM weighings w LEFT JOIN users u ON u.id=w.user_id
      WHERE w.client_id=$1 ORDER BY w.id DESC LIMIT 200`, [cl.id]);
  const groups = {};
  for (const x of w.rows) {
    const g = (groups[x.group_id || x.id] ??= { group_id: x.group_id || x.id, items: 0, weighings: 0, total_kg: 0, date: x.created_at });
    g.items += x.items_count; g.weighings++; g.total_kg = +(g.total_kg + Number(x.weight_kg)).toFixed(3);
  }
  res.json({ client: cl, unweighed: parcels.rows.filter((p) => !p.weighing_id), parcels: parcels.rows, weighings: w.rows, groups: Object.values(groups) });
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
    const w = (await c.query(
      'INSERT INTO weighings(client_id,branch_id,group_id,mode,items_count,weight_kg,user_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [clientId, branch, mode === 'batch' ? req.body.group_id || null : null, mode, ids.length, weight, req.user.id])).rows[0];
    if (mode === 'batch' && !w.group_id) await c.query('UPDATE weighings SET group_id=id WHERE id=$1', [w.id]);
    await c.query('UPDATE parcels SET weighing_id=$2 WHERE id=ANY($1)', [ids, w.id]);
    for (const p of ps) await audit(c, req.user.id, 'parcel.weigh', 'parcel', p.track, { weighing_id: w.id, weight_kg: weight, mode });
    const gid = w.group_id || w.id;
    const tot = (await c.query('SELECT count(*)::int n, sum(items_count)::int items, sum(weight_kg) kg FROM weighings WHERE COALESCE(group_id,id)=$1', [mode === 'batch' ? (w.group_id || w.id) : w.id])).rows[0];
    return { weighing_id: w.id, group_id: mode === 'batch' ? (w.group_id || w.id) : w.id, weighings: tot.n, items: tot.items, total_kg: Number(tot.kg) };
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
    await c.query('UPDATE weighings SET weight_kg=$2 WHERE id=$1', [w.id, weight]);
    await audit(c, req.user.id, 'weighing.correct', 'weighing', w.id, { old: Number(w.weight_kg), new: weight });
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
  const cl = (await pool.query(`SELECT id,code,first_name,last_name,phone,active FROM clients WHERE code::text=$1 OR phone=$1 LIMIT 1`, [q])).rows[0];
  if (!cl) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  const b = branchOf(req, req.query.branch_id);
  const parcels = await pool.query(
    `SELECT id,track,received_at FROM parcels WHERE client_id=$1 AND status='on_stock' AND ($2::int IS NULL OR branch_id=$2) ORDER BY received_at,id`, [cl.id, b]);
  res.json({ client: cl, parcels: parcels.rows, expected: parcels.rows.length });
}));

// владелец определяется по сохранённой привязке, личный код вводить не нужно
r.post('/issue/scan', roles(OWNER, BA, WH), wrap(async (req, res) => {
  const track = normTrack(req.body.track);
  const p = (await pool.query(`SELECT p.id,p.track,p.status,p.branch_id,p.client_id,c.code owner_code FROM parcels p LEFT JOIN clients c ON c.id=p.client_id WHERE p.track=$1`, [track])).rows[0];
  if (!p) throw new HttpError(404, 'TRACK_NOT_FOUND', 'Трек-код отсутствует в базе');
  const cur = Number(req.body.client_id) || null;
  const out = { track, owner_code: p.owner_code, status: p.status, foreign: !!(cur && p.client_id !== cur) };
  if (!p.client_id) throw new HttpError(409, 'NOT_RECEIVED', 'Товар не принят на склад', out);
  if (p.status === 'issued') throw new HttpError(409, 'ALREADY_ISSUED', 'Товар уже выдан', out);
  if (p.status !== 'on_stock') throw new HttpError(409, 'NOT_ON_STOCK', 'Товар не на складе', out);
  if (out.foreign) throw new HttpError(409, 'FOREIGN', `Товар клиента ${p.owner_code}, не этого клиента`, out);
  res.json(out);
}));

r.post('/issue/complete', roles(OWNER, BA, WH), wrap(async (req, res) => {
  const clientId = Number(req.body.client_id);
  const tracks = [...new Set((req.body.tracks || []).map(normTrack))];
  const out = await tx(async (c) => {
    const b = branchOf(req, req.body.branch_id);
    const ps = (await c.query(
      `SELECT * FROM parcels WHERE client_id=$1 AND status='on_stock' AND ($2::int IS NULL OR branch_id=$2) FOR UPDATE`, [clientId, b])).rows;
    if (!ps.length) throw new HttpError(409, 'NOTHING', 'Нет товаров к выдаче');
    const set = new Set(tracks);
    const missing = ps.filter((p) => !set.has(p.track));
    if (tracks.some((t) => !ps.find((p) => p.track === t))) throw new HttpError(409, 'FOREIGN', 'В списке есть товары, которые нельзя выдать этому клиенту');
    let overrideBy = null;
    if (missing.length) {
      if (req.user.role === OWNER) overrideBy = req.user.id;
      else if (req.body.override?.login) {
        const u = (await c.query("SELECT * FROM users WHERE login=$1 AND role='owner' AND active", [req.body.override.login])).rows[0];
        if (!u || !bcrypt.compareSync(String(req.body.override.password || ''), u.password_hash))
          throw new HttpError(403, 'OVERRIDE_DENIED', 'Неверные данные главного администратора');
        overrideBy = u.id;
      } else throw new HttpError(409, 'MISSING', `Не отсканировано: ${missing.length}. Нужно разрешение главного администратора`, { missing: missing.map((p) => p.track) });
    }
    const issuedPs = ps.filter((p) => set.has(p.track));
    const branch = ps[0].branch_id;
    const iss = (await c.query('INSERT INTO issues(client_id,branch_id,user_id,expected,scanned,override_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [clientId, branch, req.user.id, ps.length, issuedPs.length, overrideBy])).rows[0];
    await c.query(`UPDATE parcels SET status='issued',issue_id=$2,issued_at=now(),issued_by=$3 WHERE id=ANY($1)`, [issuedPs.map((p) => p.id), iss.id, req.user.id]);
    for (const p of issuedPs) await audit(c, req.user.id, 'parcel.issue', 'parcel', p.track, { issue_id: iss.id });
    await audit(c, req.user.id, 'issue.complete', 'client', clientId, { issue_id: iss.id, expected: ps.length, scanned: issuedPs.length, override_by: overrideBy });
    return { issue_id: iss.id, issued: issuedPs.length, left: missing.length };
  });
  res.json(out);
}));

// ---------- журнал ----------
r.get('/audit', roles(OWNER, BA), wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const { rows } = await pool.query(
    `SELECT a.id,a.created_at,a.action,a.entity,a.entity_id,a.details,u.full_name user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
      WHERE ($1='' OR a.entity_id ILIKE '%'||$1||'%' OR a.action ILIKE '%'||$1||'%') ORDER BY a.id DESC LIMIT 200`, [q]);
  res.json(rows);
}));

// ---------- обзор ----------
r.get('/stats/overview', wrap(async (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const b = branchOf(req, req.query.branch_id);
  const [counts, code, branches, series, recent, delta] = await Promise.all([
    pool.query(`SELECT count(*)::int total,
        count(*) FILTER (WHERE status='in_transit')::int in_transit,
        count(*) FILTER (WHERE status='on_stock')::int on_stock,
        count(*) FILTER (WHERE status='issued')::int issued FROM parcels WHERE ($1::int IS NULL OR branch_id=$1)`, [b]),
    pool.query(`SELECT (SELECT last_value FROM counters WHERE name='client_code') last_code, (SELECT count(*)::int FROM clients) clients`),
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
  const last = Number(code.rows[0].last_code);
  res.json({
    ...counts.rows[0], clients: code.rows[0].clients, last_code: last, next_code: last + 1,
    branches: branches.rows, series: series.rows, recent: recent.rows, days,
    deltas: { clients: pct(d.c_now, d.c_prev), in_transit: pct(d.t_now, d.t_prev), on_stock: pct(d.s_now, d.s_prev), issued: pct(d.i_now, d.i_prev) },
  });
}));

module.exports = r;
