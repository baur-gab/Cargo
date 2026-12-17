// Автоматизация: напоминания клиентам, вечерний отчёт владельцу, резервные копии. Только главный администратор.
const express = require('express');
const { pool, audit } = require('./db');
const { staff, roles, HttpError } = require('./auth');
const backup = require('./backup');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const DEFAULTS = { reminders_enabled: '1', reminder_days: '3,7,14', report_enabled: '1', report_time: '21:00', backup_keep: '30' };

async function getAll() {
  const { rows } = await pool.query('SELECT key,value FROM app_settings');
  return { ...DEFAULTS, ...Object.fromEntries(rows.map((x) => [x.key, x.value])) };
}

r.use(staff, roles('owner'));

r.get('/auto', wrap(async (req, res) => {
  const s = await getAll();
  const owners = (await pool.query(
    `SELECT u.full_name, s.linked_at FROM staff_telegram s JOIN users u ON u.id=s.user_id WHERE u.role='branch_admin' AND u.active ORDER BY s.linked_at`)).rows;
  const linked = (await pool.query('SELECT count(*)::int n FROM clients WHERE telegram_chat_id IS NOT NULL AND active')).rows[0].n;
  res.json({
    reminders_enabled: s.reminders_enabled === '1', reminder_days: s.reminder_days, report_enabled: s.report_enabled === '1', report_time: s.report_time,
    report_last: s.report_last || null, backup_keep: Number(s.backup_keep), backup_last: s.backup_last || null, backup_error: s.backup_error || null,
    bot: s.telegram_bot_username || null, bot_alive: !!s.telegram_bot_seen && Date.now() - new Date(s.telegram_bot_seen) < 3 * 60e3,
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
  if (b.report_enabled != null) set.report_enabled = b.report_enabled ? '1' : '0';
  if (b.report_time != null) {
    const m = String(b.report_time).match(/^(\d{1,2})[:.](\d{2})$/);
    if (!m || +m[1] > 23 || +m[2] > 59) throw new HttpError(400, 'VALIDATION', 'Время в виде 21:00');
    set.report_time = `${m[1].padStart(2, '0')}:${m[2]}`;
  }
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
  try { res.json({ name: await backup.make('manual') }); } catch (e) { throw new HttpError(500, 'BACKUP', 'Копия не сделана: ' + e.message); }
}));

// для бота: вечерний отчёт «прислать сейчас»
r.post('/report-now', wrap(async (req, res) => {
  await pool.query("INSERT INTO app_settings(key,value) VALUES ('report_request','1') ON CONFLICT (key) DO UPDATE SET value='1'");
  res.json({ ok: true });
}));

module.exports = r;
