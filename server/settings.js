// Автоматизация: напоминания клиентам, вечерний отчёт владельцу, резервные копии. Только главный администратор.
const express = require('express');
const { pool, audit } = require('./db');
const { staff, roles, HttpError } = require('./auth');
const backup = require('./backup');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const DEFAULTS = { reminders_enabled: '1', reminder_days: '3,7,14', report_enabled: '1', report_time: '21:00', backup_keep: '30', receive_require_import: '0', receive_auto_create: '1' };

async function getAll() {
  const { rows } = await pool.query('SELECT key,value FROM app_settings');
  return { ...DEFAULTS, ...Object.fromEntries(rows.map((x) => [x.key, x.value])) };
}

// вкладка «Telegram» — главный администратор и администратор филиала; копии базы и приёмка — только главный
r.use(staff, roles('owner', 'branch_admin'));
const ownerOnly = (req) => { if (req.user.role !== 'owner') throw new HttpError(403, 'FORBIDDEN', 'Это может менять только главный администратор'); };

r.get('/auto', wrap(async (req, res) => {
  const s = await getAll();
  const owners = (await pool.query(
    `SELECT u.full_name, s.linked_at FROM staff_telegram s JOIN users u ON u.id=s.user_id WHERE u.role='branch_admin' AND u.active ORDER BY s.linked_at`)).rows;
  const linked = (await pool.query('SELECT count(*)::int n FROM clients WHERE telegram_chat_id IS NOT NULL AND active')).rows[0].n;
  res.json({
    reminders_enabled: s.reminders_enabled === '1', reminder_days: s.reminder_days, report_enabled: s.report_enabled === '1', report_time: s.report_time,
    receive_require_import: s.receive_require_import === '1', receive_auto_create: s.receive_auto_create === '1',
    report_last: s.report_last || null, backup_keep: Number(s.backup_keep), backup_last: s.backup_last || null, backup_error: s.backup_error || null,
    bot: s.telegram_bot_username || null, bot_alive: !!s.telegram_bot_seen && Date.now() - new Date(s.telegram_bot_seen) < 3 * 60e3,
    client_bot: s.telegram_client_token ? (s.telegram_client_bot_username || null) : null,
    client_bot_alive: !!s.telegram_client_token && !!s.telegram_client_bot_seen && Date.now() - new Date(s.telegram_client_bot_seen) < 3 * 60e3,
    report_bot: s.report_bot_token ? (s.report_bot_username || null) : null,
    report_chat: s.report_bot_token && s.report_chat_id ? (s.report_chat_name || 'подключён') : null,
    owners, clients_linked: linked, backups: backup.list().slice(0, 10), backup_dir: backup.DIR,
  });
}));

r.put('/auto', wrap(async (req, res) => {
  const b = req.body || {}, set = {};
  if (b.reminders_enabled != null) set.reminders_enabled = b.reminders_enabled ? '1' : '0';
  if (b.reminder_days != null) {
    const days = [...new Set(String(b.reminder_days).split(/[^\d]+/).filter(Boolean).map(Number).filter((n) => n >= 1 && n <= 365))].sort((a, z) => a - z);
    if (!days.length) throw new HttpError(400, 'VALIDATION', 'Укажите дни через запятую, например 3, 7, 14');
    set.reminder_days = days.join(',');
  }
  if (b.receive_require_import != null) set.receive_require_import = b.receive_require_import ? '1' : '0';
  if (b.receive_auto_create != null) set.receive_auto_create = b.receive_auto_create ? '1' : '0';
  if (b.report_enabled != null) set.report_enabled = b.report_enabled ? '1' : '0';
  if (b.report_time != null) {
    const m = String(b.report_time).match(/^(\d{1,2})[:.](\d{2})$/);
    if (!m || +m[1] > 23 || +m[2] > 59) throw new HttpError(400, 'VALIDATION', 'Время в виде 21:00');
    set.report_time = `${m[1].padStart(2, '0')}:${m[2]}`;
  }
  if ((b.backup_keep != null || b.receive_require_import != null || b.receive_auto_create != null) && req.user.role !== 'owner') ownerOnly(req);
  if (b.backup_keep != null) {
    const n = Number(b.backup_keep);
    if (!(n >= 3 && n <= 365)) throw new HttpError(400, 'VALIDATION', 'Хранить можно от 3 до 365 копий');
    set.backup_keep = String(Math.round(n));
  }
  for (const [k, v] of Object.entries(set)) await pool.query('INSERT INTO app_settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [k, v]);
  await audit(pool, req.user.id, 'settings.update', 'settings', 'auto', set);
  res.json({ ok: true });
}));

r.post('/backup-now', wrap(async (req, res) => {
  ownerOnly(req);
  try { res.json({ name: await backup.make('manual') }); } catch (e) { throw new HttpError(500, 'BACKUP', 'Копия не сделана: ' + e.message); }
}));

// для бота: вечерний отчёт «прислать сейчас»
r.post('/report-now', wrap(async (req, res) => {
  await pool.query("INSERT INTO app_settings(key,value) VALUES ('report_request','1') ON CONFLICT (key) DO UPDATE SET value='1'");
  res.json({ ok: true });
}));

// отдельный бот для клиентов: токен от @BotFather хранится только на сервере и целиком назад не показывается.
// Основной бот (сотрудники) сам запускает клиентского, как только токен сохранён.
const TG_API = (process.env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/+$/, '');
const mask = (t) => (t ? t.split(':')[0] + ':••••••' + t.slice(-4) : null);
const put = (k, v) => pool.query('INSERT INTO app_settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [k, v]);

r.get('/client-bot', wrap(async (req, res) => {
  const s = await getAll();
  const t = s.telegram_client_token || null;
  res.json({
    set: !!t, token: mask(t), bot: t ? s.telegram_client_bot_username || null : null,
    alive: !!t && !!s.telegram_client_bot_seen && Date.now() - new Date(s.telegram_client_bot_seen) < 3 * 60e3,
    error: t ? s.telegram_client_bot_error || null : null, main_bot: s.telegram_bot_username || null,
  });
}));

r.put('/client-bot', wrap(async (req, res) => {
  const token = String(req.body?.token || '').trim();
  if (!/^\d{5,15}:[A-Za-z0-9_-]{30,60}$/.test(token)) throw new HttpError(400, 'VALIDATION', 'Это не похоже на токен. Он выглядит так: 1234567890:AAH…, скопируйте его из @BotFather целиком');
  const s = await getAll();
  let me;
  try {
    const r2 = await fetch(`${TG_API}/bot${token}/getMe`, { signal: AbortSignal.timeout(10000) });
    me = await r2.json();
  } catch (e) { throw new HttpError(502, 'TG', 'Не удалось связаться с Telegram, попробуйте ещё раз'); }
  if (!me?.ok) throw new HttpError(400, 'VALIDATION', 'Telegram не принял этот токен. Проверьте, что скопировали его полностью');
  if (s.telegram_bot_username && me.result.username === s.telegram_bot_username) throw new HttpError(400, 'VALIDATION', 'Это бот для сотрудников. Для клиентов нужен отдельный новый бот');
  await put('telegram_client_token', token);
  await put('telegram_client_bot_username', me.result.username);
  await pool.query("DELETE FROM app_settings WHERE key IN ('telegram_client_bot_error','telegram_client_bot_seen')");
  await audit(pool, req.user.id, 'settings.client_bot', 'settings', 'client_bot', { bot: me.result.username });
  res.json({ ok: true, bot: me.result.username });
}));

r.delete('/client-bot', wrap(async (req, res) => {
  await pool.query("DELETE FROM app_settings WHERE key IN ('telegram_client_token','telegram_client_bot_username','telegram_client_bot_error','telegram_client_bot_seen')");
  await audit(pool, req.user.id, 'settings.client_bot_off', 'settings', 'client_bot', {});
  res.json({ ok: true });
}));

// отдельный бот только для вечернего отчёта: токен хранится на сервере (маскируется при чтении),
// получатель подключается по одноразовой ссылке. Пока бот не задан или получатель не подключён — отчёт идёт как раньше через бот сотрудников.
const crypto = require('crypto');
r.get('/report-bot', wrap(async (req, res) => {
  const s = await getAll();
  const t = s.report_bot_token || null;
  const [tok, at] = String(s.report_link_token || '').split('|');
  res.json({
    set: !!t, token: mask(t), bot: t ? s.report_bot_username || null : null,
    chat: t && s.report_chat_id ? (s.report_chat_name || 'подключён') : null,
    link: t && tok && Date.now() - Number(at) < 24 * 3600e3 ? `https://t.me/${s.report_bot_username}?start=r${tok}` : null,
    error: t ? s.report_bot_error || null : null,
  });
}));

r.put('/report-bot', wrap(async (req, res) => {
  const token = String(req.body?.token || '').trim();
  if (!/^\d{5,15}:[A-Za-z0-9_-]{30,60}$/.test(token)) throw new HttpError(400, 'VALIDATION', 'Это не похоже на токен. Он выглядит так: 1234567890:AAH…, скопируйте его из @BotFather целиком');
  const s = await getAll();
  let me;
  try {
    const r2 = await fetch(`${TG_API}/bot${token}/getMe`, { signal: AbortSignal.timeout(10000) });
    me = await r2.json();
  } catch (e) { throw new HttpError(502, 'TG', 'Не удалось связаться с Telegram, попробуйте ещё раз'); }
  if (!me?.ok) throw new HttpError(400, 'VALIDATION', 'Telegram не принял этот токен. Проверьте, что скопировали его полностью');
  const u = me.result.username;
  if (s.telegram_bot_username && u === s.telegram_bot_username) throw new HttpError(400, 'VALIDATION', 'Это бот для сотрудников. Для отчёта нужен отдельный новый бот');
  if (s.telegram_client_token && u === s.telegram_client_bot_username) throw new HttpError(400, 'VALIDATION', 'Это бот для клиентов. Для отчёта нужен отдельный новый бот');
  const same = s.report_bot_token && s.report_bot_username === u;
  await put('report_bot_token', token);
  await put('report_bot_username', u);
  // другой бот — прежний получатель к нему не подключён
  await pool.query(`DELETE FROM app_settings WHERE key IN ('report_bot_error','report_bot_offset'${same ? '' : ",'report_chat_id','report_chat_name'"})`);
  await audit(pool, req.user.id, 'settings.report_bot', 'settings', 'report_bot', { bot: u });
  res.json({ ok: true, bot: u });
}));

r.delete('/report-bot', wrap(async (req, res) => {
  await pool.query("DELETE FROM app_settings WHERE key IN ('report_bot_token','report_bot_username','report_bot_error','report_bot_offset','report_chat_id','report_chat_name','report_link_token')");
  await audit(pool, req.user.id, 'settings.report_bot_off', 'settings', 'report_bot', {});
  res.json({ ok: true });
}));

// одноразовая ссылка для получателя отчёта, действует сутки
r.post('/report-bot/link', wrap(async (req, res) => {
  const s = await getAll();
  if (!s.report_bot_token) throw new HttpError(409, 'NO_BOT', 'Сначала сохраните токен бота для отчётов');
  const tok = crypto.randomBytes(9).toString('base64url');
  await put('report_link_token', `${tok}|${Date.now()}`);
  res.json({ url: `https://t.me/${s.report_bot_username}?start=r${tok}` });
}));

r.delete('/report-bot/chat', wrap(async (req, res) => {
  await pool.query("DELETE FROM app_settings WHERE key IN ('report_chat_id','report_chat_name')");
  res.json({ ok: true });
}));

// бот доработок: тестировщик пишет баги и идеи, владелец подтверждает, подтверждённые уходят в приватный репозиторий GitHub.
// Только главный администратор. Токены хранятся в базе, наружу отдаются только замаскированными.
const devTesters = (s) => { try { return JSON.parse(s.dev_testers || '[]'); } catch { return []; } };
r.get('/dev-bot', wrap(async (req, res) => {
  ownerOnly(req);
  const s = await getAll();
  const t = s.dev_bot_token || null;
  const tasks = (await pool.query("SELECT id,author_name,left(text,200) AS text,cardinality(photos)::int AS photos,status,issue_url,created_at FROM dev_tasks ORDER BY id DESC LIMIT 20")).rows;
  res.json({
    set: !!t, token: mask(t), bot: t ? s.dev_bot_username || null : null, error: t ? s.dev_bot_error || null : null,
    owner: s.dev_owner_chat ? s.dev_owner_name || 'подключён' : null, testers: devTesters(s).map((x) => ({ chat: String(x.chat), name: x.name })),
    gh_repo: s.dev_gh_repo || null, gh_token: s.dev_gh_token ? '••••' + s.dev_gh_token.slice(-4) : null, tasks,
  });
}));
r.put('/dev-bot', wrap(async (req, res) => {
  ownerOnly(req);
  const token = String(req.body?.token || '').trim();
  if (!/^\d{5,15}:[A-Za-z0-9_-]{30,60}$/.test(token)) throw new HttpError(400, 'VALIDATION', 'Это не похоже на токен. Он выглядит так: 1234567890:AAH…, скопируйте его из @BotFather целиком');
  const s = await getAll();
  let me;
  try { me = await (await fetch(`${TG_API}/bot${token}/getMe`, { signal: AbortSignal.timeout(10000) })).json(); }
  catch { throw new HttpError(502, 'TG', 'Не удалось связаться с Telegram, попробуйте ещё раз'); }
  if (!me?.ok) throw new HttpError(400, 'VALIDATION', 'Telegram не принял этот токен. Проверьте, что скопировали его полностью');
  const u = me.result.username;
  for (const [k, name] of [['telegram_bot_username', 'бот для сотрудников'], ['telegram_client_bot_username', 'бот для клиентов'], ['report_bot_username', 'бот для отчёта']]) {
    if (s[k] && s[k] === u) throw new HttpError(400, 'VALIDATION', `Это ${name}. Для доработок нужен отдельный новый бот`);
  }
  const same = s.dev_bot_token && s.dev_bot_username === u;
  await put('dev_bot_token', token);
  await put('dev_bot_username', u);
  await pool.query(`DELETE FROM app_settings WHERE key IN ('dev_bot_error','dev_bot_offset'${same ? '' : ",'dev_owner_chat','dev_owner_name','dev_testers'"})`);
  await audit(pool, req.user.id, 'settings.dev_bot', 'settings', 'dev_bot', { bot: u });
  res.json({ ok: true, bot: u });
}));
r.delete('/dev-bot', wrap(async (req, res) => {
  ownerOnly(req);
  await pool.query("DELETE FROM app_settings WHERE key IN ('dev_bot_token','dev_bot_username','dev_bot_error','dev_bot_offset','dev_owner_chat','dev_owner_name','dev_testers','dev_link_owner','dev_link_tester')");
  await audit(pool, req.user.id, 'settings.dev_bot_off', 'settings', 'dev_bot', {});
  res.json({ ok: true });
}));
// одноразовая ссылка: o — владелец (подтверждает задачи), t — тестировщик. Действует сутки.
r.post('/dev-bot/link', wrap(async (req, res) => {
  ownerOnly(req);
  const s = await getAll();
  if (!s.dev_bot_token) throw new HttpError(409, 'NO_BOT', 'Сначала сохраните токен бота доработок');
  const role = req.body?.role === 'owner' ? 'o' : 't';
  const tok = crypto.randomBytes(9).toString('base64url');
  await put(role === 'o' ? 'dev_link_owner' : 'dev_link_tester', `${tok}|${Date.now()}`);
  res.json({ url: `https://t.me/${s.dev_bot_username}?start=${role}${tok}` });
}));
r.delete('/dev-bot/tester/:chat', wrap(async (req, res) => {
  ownerOnly(req);
  const s = await getAll();
  await put('dev_testers', JSON.stringify(devTesters(s).filter((x) => String(x.chat) !== String(req.params.chat))));
  res.json({ ok: true });
}));
// приватный репозиторий для подтверждённых задач: owner/name + токен с правом Issues и Contents (чтение и запись) только на этот репозиторий
r.put('/dev-bot/github', wrap(async (req, res) => {
  ownerOnly(req);
  const repo = String(req.body?.repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$|\/+$/g, '');
  const token = String(req.body?.token || '').trim() || (await getAll()).dev_gh_token;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new HttpError(400, 'VALIDATION', 'Укажите репозиторий так: имя-владельца/имя-репозитория');
  if (!token || token.length < 20) throw new HttpError(400, 'VALIDATION', 'Вставьте токен GitHub');
  let j;
  try {
    const r2 = await fetch(`https://api.github.com/repos/${repo}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'expo-cargo-devbot' }, signal: AbortSignal.timeout(10000) });
    j = await r2.json(); if (!r2.ok) throw new HttpError(400, 'VALIDATION', r2.status === 404 ? 'Репозиторий не найден или токен не даёт к нему доступ' : `GitHub не принял токен (${r2.status})`);
  } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(502, 'GH', 'Не удалось связаться с GitHub, попробуйте ещё раз'); }
  if (!j.private) throw new HttpError(400, 'VALIDATION', 'Репозиторий публичный. Для задач нужен приватный: в баг-репортах бывают телефоны клиентов');
  await put('dev_gh_repo', repo);
  await put('dev_gh_token', token);
  await audit(pool, req.user.id, 'settings.dev_github', 'settings', 'dev_bot', { repo });
  res.json({ ok: true, repo });
}));
r.delete('/dev-bot/github', wrap(async (req, res) => {
  ownerOnly(req);
  await pool.query("DELETE FROM app_settings WHERE key IN ('dev_gh_repo','dev_gh_token')");
  res.json({ ok: true });
}));

// первичный пароль для клиентов, которых заводят сотрудники (хранится только хеш; только главный администратор)
const { KEY: INIT_PW } = require('./initpw');
const bcryptjs = require('bcryptjs');
r.get('/initial-password', wrap(async (req, res) => {
  res.json({ set: !!(await getAll())[INIT_PW] });
}));
r.put('/initial-password', wrap(async (req, res) => {
  ownerOnly(req);
  const p = String(req.body?.password || '');
  if (!p) { await pool.query('DELETE FROM app_settings WHERE key=$1', [INIT_PW]); await audit(pool, req.user.id, 'settings.initial_password_off', 'settings', 'initial_password', {}); return res.json({ ok: true, set: false }); }
  if (p.length < 6) throw new HttpError(400, 'VALIDATION', 'Первичный пароль — не короче 6 символов');
  await put(INIT_PW, bcryptjs.hashSync(p, 10));
  await audit(pool, req.user.id, 'settings.initial_password', 'settings', 'initial_password', {});
  res.json({ ok: true, set: true });
}));

// данные для личного кабинета клиента: адрес склада в Китае, адрес/телефон/часы склада в Астане. Пустое поле — блок в кабинете скрыт.
const CAB_KEYS = { china_address: 3000, wh_address: 300, wh_phone: 60, wh_hours: 120, wh_map: 500 };
r.get('/cabinet', wrap(async (req, res) => {
  const s = await getAll();
  res.json(Object.fromEntries(Object.keys(CAB_KEYS).map((k) => [k, s['cab_' + k] || ''])));
}));
r.put('/cabinet', wrap(async (req, res) => {
  ownerOnly(req);
  const b = req.body || {}, set = {};
  for (const [k, max] of Object.entries(CAB_KEYS)) if (b[k] != null) set[k] = String(b[k]).trim().slice(0, max);
  if (set.wh_map && !/^https:\/\//i.test(set.wh_map)) throw new HttpError(400, 'VALIDATION', 'Ссылка на карту должна начинаться с https://');
  for (const [k, v] of Object.entries(set)) {
    if (v) await put('cab_' + k, v); else await pool.query('DELETE FROM app_settings WHERE key=$1', ['cab_' + k]);
  }
  await audit(pool, req.user.id, 'settings.cabinet', 'settings', 'cabinet', { fields: Object.keys(set) });
  res.json({ ok: true });
}));

module.exports = r;
