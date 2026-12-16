// Telegram-бот приёмки товаров для сотрудников склада.
// Работает через long polling (публичный адрес не нужен). Всю работу делает сайт:
// бот вызывает те же API, что и страница «Приёмка» (/api/ocr/recognize, /api/receive).
// Доступ: сотрудник входит в бот логином и паролем сайта; отключённый на сайте сотрудник теряет доступ.
//
// Настройки (переменные окружения):
//   TELEGRAM_TOKEN или TELEGRAM_TOKEN_FILE — токен от @BotFather (файл не хранится в репозитории)
//   SITE_URL     — адрес сайта, по умолчанию http://127.0.0.1:3000
//   DATABASE_URL, JWT_SECRET — те же, что у сайта
const fs = require('fs');
const crypto = require('crypto');
const { pool } = require('../server/db');
const { sign } = require('../server/auth');

const readToken = () => {
  if (process.env.TELEGRAM_TOKEN) return process.env.TELEGRAM_TOKEN.trim();
  const f = process.env.TELEGRAM_TOKEN_FILE;
  return f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8').replace(/^﻿/, '').trim() : '';
};
const TOKEN = readToken();
const SITE = (process.env.SITE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const API = (process.env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/+$/, '');
const TG = `${API}/bot${TOKEN}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ROLE = { owner: 'главный администратор', branch_admin: 'администратор филиала', warehouse: 'кладовщик' };

// ---------- Telegram ----------
async function tg(method, body = {}) {
  const res = await fetch(`${TG}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(70000),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.ok) { const e = new Error(j.description || `Telegram ${method}: ${res.status}`); e.code = j.error_code; throw e; }
  return j.result;
}
const send = (chat, text, extra = {}) => tg('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
const kb = (rows) => ({ reply_markup: { inline_keyboard: rows } });

async function download(fileId) {
  const f = await tg('getFile', { file_id: fileId });
  const res = await fetch(`${API}/file/bot${TOKEN}/${f.file_path}`, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error('Не удалось скачать фото из Telegram');
  return Buffer.from(await res.arrayBuffer());
}

// ---------- сайт ----------
async function site(link, method, path, body, isForm) {
  const token = sign({ kind: 'staff', id: link.user_id, role: link.role, branch_id: link.u_branch, name: link.full_name });
  const headers = { authorization: `Bearer ${token}` };
  if (!isForm) headers['content-type'] = 'application/json';
  const res = await fetch(`${SITE}/api${path}`, {
    method, headers, body: isForm ? body : body && JSON.stringify(body), signal: AbortSignal.timeout(150000),
  });
  const j = await res.json().catch(() => ({ message: 'Сайт не ответил' }));
  if (!res.ok) { const e = new Error(j.message || 'Ошибка сайта'); e.error = j.error; throw e; }
  return j;
}

// ---------- кто пишет ----------
async function getLink(chat) {
  const { rows } = await pool.query(
    `SELECT s.chat_id,s.user_id,s.branch_id,u.login,u.full_name,u.role,u.branch_id u_branch,u.active,b.name branch
       FROM staff_telegram s JOIN users u ON u.id=s.user_id
       LEFT JOIN branches b ON b.id=COALESCE(u.branch_id,s.branch_id) WHERE s.chat_id=$1`, [chat]);
  const l = rows[0];
  if (l && !l.active) { await pool.query('DELETE FROM staff_telegram WHERE chat_id=$1', [chat]); return null; }
  if (l && l.role !== 'owner') l.branch_id = l.u_branch; // кладовщик и админ филиала работают в своём филиале
  return l || null;
}

const loginState = new Map(); // chat -> { step: 'login'|'password', login }
const attempts = new Map();   // chat -> { n, until }

async function askLogin(chat) {
  loginState.set(chat, { step: 'login' });
  await send(chat, 'Бот приёмки EXPO CARGO только для сотрудников.\n\nВведите ваш <b>логин</b> от сайта:');
}

async function handleLogin(msg, st) {
  const chat = msg.chat.id, text = (msg.text || '').trim();
  const a = attempts.get(chat);
  if (a && a.until > Date.now()) return send(chat, 'Слишком много неудачных попыток. Попробуйте через 15 минут.');
  if (st.step === 'login') {
    if (!text || text.startsWith('/')) return askLogin(chat);
    loginState.set(chat, { step: 'password', login: text });
    return send(chat, 'Теперь введите <b>пароль</b> (сообщение с паролем я сразу удалю):');
  }
  tg('deleteMessage', { chat_id: chat, message_id: msg.message_id }).catch(() => {});
  loginState.delete(chat);
  const res = await fetch(`${SITE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: st.login, password: text }),
  }).catch(() => null);
  if (!res) return send(chat, 'Сайт не отвечает. Проверьте, что программа EXPO CARGO запущена, и нажмите /start.');
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const n = (a?.n || 0) + 1;
    attempts.set(chat, { n: n >= 5 ? 0 : n, until: n >= 5 ? Date.now() + 15 * 60000 : 0 });
    await send(chat, 'Неверный логин или пароль.');
    return askLogin(chat);
  }
  attempts.delete(chat);
  await pool.query(
    `INSERT INTO staff_telegram(chat_id,user_id) VALUES ($1,$2) ON CONFLICT (chat_id) DO UPDATE SET user_id=$2, branch_id=NULL, linked_at=now()`,
    [chat, j.user.id]);
  await pool.query('INSERT INTO audit_log(user_id,action,entity,entity_id,details) VALUES ($1,$2,$3,$4,$5)',
    [j.user.id, 'telegram.login', 'user', String(j.user.id), { chat_id: chat, username: msg.from?.username || '' }]);
  const link = await getLink(chat);
  await send(chat, `Готово, ${esc(link.full_name)} (${ROLE[link.role] || link.role}).`);
  if (!link.branch_id) return askBranch(chat);
  return help(chat, link);
}

async function askBranch(chat) {
  const { rows } = await pool.query('SELECT id,name FROM branches WHERE active ORDER BY id');
  if (!rows.length) return send(chat, 'На сайте нет ни одного филиала. Создайте филиал и нажмите /branch.');
  await send(chat, 'Выберите филиал, куда принимаете товары:', kb(rows.map((b) => [{ text: b.name, callback_data: `b:${b.id}` }])));
}

const help = (chat, link) => send(chat,
  `Склад: <b>${esc(link.branch || '—')}</b>\n\n` +
  '📷 Пришлите <b>фото накладной</b>: я найду трек-код, код клиента EXPO и сверю телефон. Приёмку подтверждаете кнопкой.\n' +
  '⌨️ Или напишите вручную: <code>трек-код код-клиента</code>, например <code>YT1234567890 686</code>\n\n' +
  (link.role === 'owner' ? '/branch — сменить филиал\n' : '') + '/logout — выйти из бота');

// ---------- приёмка ----------
const pending = new Map(); // id -> { chat, track, code, t }
function offer(chat, track, code) {
  const id = crypto.randomBytes(5).toString('hex');
  pending.set(id, { chat, track, code, t: Date.now() });
  for (const [k, v] of pending) if (Date.now() - v.t > 6 * 3600e3) pending.delete(k);
  return id;
}
const PHONE_ICON = { match: '🟢', close: '🟡', no_phone: '🟡', mismatch: '🔴', no_client: '🔴', no_code: '⚪' };

async function handlePhoto(msg, link, fileId) {
  const chat = msg.chat.id;
  const wait = await send(chat, '⏳ Распознаю фото…');
  let r;
  try {
    const buf = await download(fileId);
    const fd = new FormData();
    fd.append('image', new Blob([buf], { type: 'image/jpeg' }), 'photo.jpg');
    r = await site(link, 'POST', '/ocr/recognize', fd, true);
  } catch (e) {
    return tg('editMessageText', { chat_id: chat, message_id: wait.message_id, text: `⚠️ ${e.message}` });
  }
  if (!r.ok) {
    return tg('editMessageText', { chat_id: chat, message_id: wait.message_id, parse_mode: 'HTML',
      text: `⚠️ ${esc(r.message)}\n\nМожно ввести вручную: <code>трек-код код-клиента</code>` });
  }
  const rows = r.rows.slice(0, 6), buttons = [];
  const parts = rows.map((x, i) => {
    const n = rows.length > 1 ? `<b>${i + 1}.</b> ` : '';
    const lines = [
      `${n}Трек-код: <code>${esc(x.track || 'не найден')}</code>`,
      `Код клиента: <b>${x.client_code ? `EXPO${esc(x.client_code)}` : 'не найден'}</b>${x.expo && x.client_code ? ` <i>(на фото: ${esc(x.expo)})</i>` : ''}`,
      `${PHONE_ICON[x.phone_check] || '⚪'} ${esc(x.phone_text || 'Телефон не проверен')}`,
    ];
    if (x.status !== 'ok') lines.push('⚠️ Распознано неуверенно, сверьте с наклейкой');
    if (x.track && x.client_code) {
      buttons.push([{ text: `✅ Принять${rows.length > 1 ? ` №${i + 1}` : ''}: ${x.track} → EXPO${x.client_code}`, callback_data: `r:${offer(chat, x.track, x.client_code)}` }]);
    } else lines.push('Не хватает данных: введите вручную <code>трек-код код-клиента</code>');
    return lines.join('\n');
  });
  const head = rows.length > 1 ? `На фото несколько накладных (${r.rows.length}):\n\n` : '';
  await tg('editMessageText', { chat_id: chat, message_id: wait.message_id, parse_mode: 'HTML',
    text: head + parts.join('\n\n') + (buttons.length ? '\n\nПроверьте и нажмите «Принять».' : ''), ...kb(buttons) });
}

async function handleManual(msg, link, track, codeRaw) {
  const chat = msg.chat.id, code = String(Number(codeRaw));
  let who = '';
  try { const c = await site(link, 'GET', `/clients/by-code/${code}`); who = `${c.first_name} ${c.last_name}, тел. ${c.phone}`; }
  catch (e) { return send(chat, `🔴 ${esc(e.message)}`); }
  await send(chat, `Трек-код: <code>${esc(track)}</code>\nКлиент: <b>EXPO${esc(code)}</b> — ${esc(who)}`,
    kb([[{ text: `✅ Принять: ${track} → EXPO${code}`, callback_data: `r:${offer(chat, track, code)}` }]]));
}

async function handleCallback(q) {
  const chat = q.message?.chat?.id, data = q.data || '';
  const answer = (text) => tg('answerCallbackQuery', { callback_query_id: q.id, text }).catch(() => {});
  const link = chat && await getLink(chat);
  if (!link) { await answer('Нужно войти'); return askLogin(chat); }

  if (data.startsWith('b:')) {
    if (link.role !== 'owner') return answer('Филиал задаётся на сайте');
    const b = (await pool.query('SELECT id,name FROM branches WHERE id=$1 AND active', [Number(data.slice(2))])).rows[0];
    if (!b) return answer('Филиал не найден');
    await pool.query('UPDATE staff_telegram SET branch_id=$2 WHERE chat_id=$1', [chat, b.id]);
    await answer(`Филиал: ${b.name}`);
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    return help(chat, { ...link, branch: b.name });
  }

  if (data.startsWith('r:')) {
    const p = pending.get(data.slice(2));
    if (!p || p.chat !== chat) return answer('Кнопка устарела, пришлите фото ещё раз');
    if (!link.branch_id) { await answer('Сначала выберите филиал'); return askBranch(chat); }
    let text;
    try {
      const r = await site(link, 'POST', '/receive', { track: p.track, client_code: p.code, branch_id: link.branch_id });
      pending.delete(data.slice(2));
      text = `✅ Принято: <code>${esc(r.track)}</code> → клиент EXPO${esc(r.client_code)} (${esc(r.client_name)}) · ${esc(r.branch)}`;
      await answer('Принято');
    } catch (e) {
      if (e.error === 'DUPLICATE_SCAN') pending.delete(data.slice(2));
      text = `${e.error === 'DUPLICATE_SCAN' ? '🟡' : '🔴'} <code>${esc(p.track)}</code>: ${esc(e.message)}`;
      await answer(e.error === 'DUPLICATE_SCAN' ? 'Уже принят' : 'Ошибка');
    }
    // убираем нажатую кнопку, остальные (если на фото несколько накладных) оставляем
    const rest = (q.message.reply_markup?.inline_keyboard || []).filter((row) => row[0]?.callback_data !== data);
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: rest } }).catch(() => {});
    return send(chat, text, { reply_to_message_id: q.message.message_id });
  }
  return answer('');
}

async function handleMessage(msg) {
  if (msg.chat?.type !== 'private') return; // только личные чаты
  const chat = msg.chat.id, text = (msg.text || '').trim();
  const st = loginState.get(chat);
  if (st && !/^\/(start|cancel)/.test(text)) return handleLogin(msg, st);

  const link = await getLink(chat);
  if (!link) return askLogin(chat);
  if (text === '/logout') {
    await pool.query('DELETE FROM staff_telegram WHERE chat_id=$1', [chat]);
    return send(chat, 'Вы вышли. Чтобы войти снова, нажмите /start.');
  }
  if (text === '/branch') return link.role === 'owner' ? askBranch(chat) : send(chat, `Ваш филиал: ${esc(link.branch || '—')}. Он задаётся на сайте.`);
  if (!link.branch_id) return askBranch(chat);

  const photo = msg.photo?.length ? msg.photo[msg.photo.length - 1].file_id
    : msg.document && /^image\//.test(msg.document.mime_type || '') ? msg.document.file_id : null;
  if (photo) return handlePhoto(msg, link, photo);

  const m = text.match(/^(\S{4,40})\s+(?:EXP[OО0]?\s*)?(\d{1,4})$/i);
  if (m) return handleManual(msg, link, m[1].toUpperCase(), m[2]);
  return help(chat, link);
}

// ---------- запуск ----------
async function main() {
  if (!TOKEN) {
    console.log('Токен бота не задан: Telegram-бот выключен. Запустите set-telegram-token.cmd и перезапустите программу.');
    return;
  }
  // второй экземпляр бота на этом компьютере не запускаем
  await new Promise((ok) => require('net').createServer().on('error', () => {
    console.log('Telegram-бот уже запущен в другом окне.'); process.exit(0);
  }).listen(Number(process.env.BOT_LOCK_PORT || 8101), '127.0.0.1', ok));
  // ждём, пока сайт поднимется (он же создаёт таблицы в базе)
  for (;;) {
    try { await fetch(`${SITE}/api/ping`); break; } catch { await sleep(2000); }
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS staff_telegram (chat_id bigint PRIMARY KEY,
    user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE, branch_id int REFERENCES branches(id), linked_at timestamptz NOT NULL DEFAULT now())`);
  const me = await tg('getMe');
  await tg('setMyCommands', { commands: [
    { command: 'start', description: 'Войти / помощь' },
    { command: 'branch', description: 'Сменить филиал (главный администратор)' },
    { command: 'logout', description: 'Выйти из бота' },
  ] }).catch(() => {});
  console.log(`Telegram-бот @${me.username} запущен. Сайт: ${SITE}`);

  let offset = 0;
  const queues = new Map();
  for (;;) {
    let updates;
    try {
      updates = await tg('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] });
    } catch (e) {
      if (e.code === 409) console.log('Этот бот уже запущен в другом окне или на другом компьютере. Жду 30 секунд…');
      else if (e.code === 401) { console.log('Токен бота неверный. Запустите set-telegram-token.cmd заново.'); process.exit(1); }
      else console.log('Нет связи с Telegram:', e.message);
      await sleep(e.code === 409 ? 30000 : 5000);
      continue;
    }
    for (const u of updates) {
      offset = u.update_id + 1;
      const chat = u.message?.chat?.id || u.callback_query?.message?.chat?.id;
      if (!chat) continue;
      // сообщения одного чата по очереди, разные сотрудники не ждут друг друга
      const run = async () => {
        try {
          if (u.message) await handleMessage(u.message);
          else await handleCallback(u.callback_query);
        } catch (e) {
          console.error(e);
          send(chat, '⚠️ Что-то пошло не так. Попробуйте ещё раз.').catch(() => {});
        }
      };
      const next = (queues.get(chat) || Promise.resolve()).then(run);
      queues.set(chat, next);
      next.then(() => { if (queues.get(chat) === next) queues.delete(chat); });
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
