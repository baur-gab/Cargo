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

module.exports = r;
