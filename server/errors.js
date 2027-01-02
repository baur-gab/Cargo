// Журнал ошибок системы. Сайт, сканер и бот пишут сюда сбои; одинаковые ошибки копятся в одной строке.
// Главный администратор видит их на вкладке «Ошибки», а бот присылает новые в привязанный личный Telegram.
const crypto = require('crypto');
const express = require('express');
const { pool } = require('./db');
const { staff, roles, HttpError } = require('./auth');

const SOURCES = { site: 'Сайт', browser: 'Страница сайта', bot: 'Telegram-бот', scanner: 'Сканер фото', backup: 'Резервная копия', deploy: 'Обновление сайта' };
const cut = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };

// никогда не бросает исключений: журнал не должен ломать основную работу
async function log({ source = 'site', level = 'error', title, details = '', ctx = null, key = '' }) {
  try {
    title = cut(String(title || 'Ошибка').replace(/\s+/g, ' ').trim(), 300);
    // отпечаток: источник + текст без чисел и трек-кодов, чтобы «то же самое» не плодило строки
    const norm = (key || title).replace(/[A-Z]{0,4}\d[\dA-Z-]{3,}/gi, '#').replace(/\d+/g, '#');
    const fp = crypto.createHash('sha1').update(`${source}|${norm}`).digest('hex').slice(0, 20);
    await pool.query(
      `INSERT INTO error_log(fp,source,level,title,details,ctx) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (fp) WHERE resolved_at IS NULL
       DO UPDATE SET count=error_log.count+1, last_at=now(), title=EXCLUDED.title, details=EXCLUDED.details, ctx=EXCLUDED.ctx`,
      [fp, source, level, title, cut(details, 4000), ctx ? JSON.stringify(ctx) : null]);
  } catch (e) {
    console.error('Журнал ошибок недоступен:', e.message);
  }
}

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ошибки JavaScript со страниц сайта (присылает app.js сам)
const browserSeen = new Map();
r.post('/report', staff, wrap(async (req, res) => {
  const b = req.body || {};
  const k = `${req.user.id}|${b.message}`;
  if (Date.now() - (browserSeen.get(k) || 0) > 60e3) {
    browserSeen.set(k, Date.now());
    if (browserSeen.size > 500) browserSeen.clear();
    await log({ source: 'browser', title: cut(b.message, 300), details: `${cut(b.stack, 2500)}\n\nСтраница: ${cut(b.page, 200)}\nБраузер: ${cut(req.headers['user-agent'], 200)}`,
      ctx: { user: req.user.name, page: cut(b.page, 200) } });
  }
  res.json({ ok: true });
}));

r.use(staff, roles('owner'));

// реестр доработок: ведётся в репозитории (db/improvements.json) и пополняется с каждой доработкой
r.get('/improvements', wrap(async (req, res) => {
  const fs = require('fs'), path = require('path');
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, '../db/improvements.json'), 'utf8'));
  res.json(list.sort((a, b) => b.n - a.n));
}));

async function tgStatus() {
  const { rows } = await pool.query("SELECT key,value FROM app_settings WHERE key IN ('errors_chat_id','errors_chat_name','telegram_bot_username','dev_bot_token','dev_bot_error','dev_owner_chat','dev_bot_username')");
  const s = Object.fromEntries(rows.map((x) => [x.key, x.value]));
  return { linked: !!s.errors_chat_id, name: s.errors_chat_name || null, bot: s.telegram_bot_username || null, dev: s.dev_bot_token && s.dev_owner_chat && !s.dev_bot_error ? s.dev_bot_username || 'бот доработок' : null };
}

r.get('/', wrap(async (req, res) => {
  const resolved = req.query.resolved === '1';
  const { rows } = await pool.query(
    `SELECT id,source,level,title,details,ctx,count,first_at,last_at,notified_at,resolved_at FROM error_log
      WHERE ${resolved ? 'resolved_at IS NOT NULL' : 'resolved_at IS NULL'} ORDER BY last_at DESC LIMIT 300`);
  const open = (await pool.query('SELECT count(*)::int n FROM error_log WHERE resolved_at IS NULL')).rows[0].n;
  res.json({ rows: rows.map((x) => ({ ...x, source_name: SOURCES[x.source] || x.source })), open, telegram: await tgStatus() });
}));

r.post('/:id/resolve', wrap(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) throw new HttpError(400, 'VALIDATION', 'Неверный номер');
  await pool.query('UPDATE error_log SET resolved_at=now() WHERE id=$1 AND resolved_at IS NULL', [req.params.id]);
  res.json({ ok: true });
}));
r.post('/resolve-all', wrap(async (req, res) => {
  const { rowCount } = await pool.query('UPDATE error_log SET resolved_at=now() WHERE resolved_at IS NULL');
  res.json({ ok: true, n: rowCount });
}));
r.delete('/resolved', wrap(async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM error_log WHERE resolved_at IS NOT NULL');
  res.json({ ok: true, n: rowCount });
}));

// привязка личного Telegram: одноразовая ссылка на бот сотрудников, действует сутки
r.post('/telegram', wrap(async (req, res) => {
  const st = await tgStatus();
  if (!st.bot) throw new HttpError(409, 'NO_BOT', 'Telegram-бот ещё не запущен');
  const token = crypto.randomBytes(9).toString('base64url');
  await pool.query("INSERT INTO app_settings(key,value) VALUES ('errors_link_token',$1) ON CONFLICT (key) DO UPDATE SET value=$1", [`${token}|${Date.now()}`]);
  res.json({ url: `https://t.me/${st.bot}?start=e${token}` });
}));
r.delete('/telegram', wrap(async (req, res) => {
  await pool.query("DELETE FROM app_settings WHERE key IN ('errors_chat_id','errors_chat_name','errors_link_token')");
  res.json({ ok: true });
}));
r.post('/test', wrap(async (req, res) => {
  await log({ source: 'site', level: 'warn', title: 'Проверка уведомлений: это тестовая запись, её можно отклонить', details: `Создана вручную на вкладке «Ошибки» (${req.user.name})`, key: `test-${Date.now()}` });
  res.json({ ok: true });
}));

// обновление с GitHub не выкатилось: сервер пишет итог в deploy-status.json. Обычная выкатка занимает 1–2 минуты,
// поэтому жалуемся, только если один и тот же статус, отличный от ok, держится дольше 10 минут
const DEPLOY_URL = process.env.DEPLOY_STATUS_URL ?? (require('./stand').STAND ? '' : 'https://expo-cargoast.kz/deploy-status.json');
const DEPLOY_WAIT = Number(process.env.DEPLOY_WAIT_MS) || 10 * 60e3;
let badDeploy = null;
async function checkDeploy() {
  const res = await fetch(`${DEPLOY_URL}?t=${Date.now()}`, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) return;
  const d = await res.json();
  if (!d.state || d.state === 'ok') { badDeploy = null; return; }
  const k = `${d.commit}|${d.state}`;
  if (badDeploy?.k !== k) badDeploy = { k, at: Date.now() };
  if (badDeploy.sent || Date.now() - badDeploy.at < DEPLOY_WAIT) return;
  badDeploy.sent = true;
  await log({ source: 'deploy', title: `Обновление сайта не выкатилось: ${cut(d.subject || d.commit, 150)}`, key: `deploy ${d.commit}`,
    details: `Статус: ${d.state}, шаг: ${d.step || '—'}\nКоммит: ${d.commit}\nВремя: ${d.at || '—'}` });
}

// бот перестал отмечаться больше 5 минут — записываем (уведомление придёт, когда бот снова заработает)
function start() {
  const t = setInterval(async () => {
    try {
      const seen = (await pool.query("SELECT value FROM app_settings WHERE key='telegram_bot_seen'")).rows[0]?.value;
      if (seen && Date.now() - new Date(seen) > 5 * 60e3 && Date.now() - new Date(seen) < 6 * 60e3) {
        await log({ source: 'bot', title: 'Telegram-бот не отвечает больше 5 минут', details: `Последний раз был на связи: ${new Date(seen).toISOString()}` });
      }
    } catch {}
  }, 60e3);
  t.unref();
  if (DEPLOY_URL) setInterval(() => checkDeploy().catch(() => {}), 2 * 60e3).unref();
}

module.exports = { checkDeploy, log, router: r, start, SOURCES };
