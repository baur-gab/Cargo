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
const errors = require('../server/errors');

const readToken = () => {
  if (process.env.TELEGRAM_TOKEN) return process.env.TELEGRAM_TOKEN.trim();
  const f = process.env.TELEGRAM_TOKEN_FILE;
  return f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8').replace(/^﻿/, '').trim() : '';
};
const TOKEN = readToken();
// Режим: main — бот сотрудников (и клиентов, пока отдельного клиентского бота нет); client — отдельный бот только для клиентов.
// Клиентского бота запускает основной бот сам, когда главный администратор вводит его токен на сайте.
const MODE = process.env.BOT_MODE === 'client' ? 'client' : 'main';
const KEY = MODE === 'client' ? 'telegram_client_bot' : 'telegram_bot';
const SITE = (process.env.SITE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const API = (process.env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/+$/, '');
const TG = `${API}/bot${TOKEN}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const STAFF_CMDS = [
  { command: 'start', description: 'Помощь' },
  { command: 'receive', description: 'Режим приёмки' },
  { command: 'issue', description: 'Режим выдачи' },
  { command: 'clientpass', description: 'Задать пароль клиенту (администратор)' },
  { command: 'logout', description: 'Выйти из бота' },
];
const ROLE = { owner: 'главный администратор', branch_admin: 'администратор филиала', warehouse: 'кладовщик' };

// ---------- Telegram ----------
async function tg(method, body = {}) {
  const res = await fetch(`${TG}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(70000),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.ok) { const e = new Error(j.description || `Telegram ${method}: ${res.status}`); e.code = j.error_code; e.retry = j.parameters?.retry_after; throw e; }
  return j.result;
}
const send = (chat, text, extra = {}) => tg('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
const kb = (rows) => ({ reply_markup: { inline_keyboard: rows } });

async function download(fileId) {
  const f = await tg('getFile', { file_id: fileId });
  const res = await fetch(`${API}/file/bot${TOKEN}/${f.file_path}`, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error('Не удалось скачать файл из Telegram');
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
  await send(chat, 'Бот приёмки Expo Cargo AST только для сотрудников.\n\nВведите ваш <b>логин</b> от сайта:');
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
  if (!res) return send(chat, 'Сайт не отвечает. Проверьте, что программа Expo Cargo AST запущена, и нажмите /start.');
  const j = await res.json().catch(() => ({}));
  if (!res.ok && (j.error === 'MUST_CHANGE_PASSWORD' || j.error === 'TOO_MANY_ATTEMPTS')) {
    await send(chat, j.error === 'MUST_CHANGE_PASSWORD'
      ? `У вас стандартный пароль. Сначала войдите на сайте ${esc(CABINET)}admin и придумайте новый, потом войдите здесь с новым паролем.`
      : esc(j.message || 'Слишком много попыток. Попробуйте позже.'));
    return askLogin(chat);
  }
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
  await tg('setMyCommands', { commands: STAFF_CMDS, scope: { type: 'chat', chat_id: chat } }).catch(() => {});
  await send(chat, `Готово, ${esc(link.full_name)} (${ROLE[link.role] || link.role}).`, { reply_markup: { remove_keyboard: true } });
  if (!link.branch_id) return askBranch(chat);
  return help(chat, link);
}

async function askBranch(chat) {
  const { rows } = await pool.query('SELECT id,name FROM branches WHERE active ORDER BY id');
  if (!rows.length) return send(chat, 'На сайте нет ни одного филиала. Создайте филиал и нажмите /branch.');
  if (rows.length === 1) { // филиал пока один — выбираем его сами
    await pool.query('UPDATE staff_telegram SET branch_id=$2 WHERE chat_id=$1', [chat, rows[0].id]);
    return help(chat, await getLink(chat));
  }
  await send(chat, 'Выберите филиал, куда принимаете товары:', kb(rows.map((b) => [{ text: b.name, callback_data: `b:${b.id}` }])));
}

const help = (chat, link) => send(chat,
  `Филиал: <b>${esc(link.branch || '—')}</b>\n\n` +
  '📷 Пришлите <b>фото накладной</b>: я найду трек-код, код клиента EXPO и сверю телефон. Приёмку подтверждаете кнопкой.\n' +
  '⌨️ Или напишите вручную: <code>трек-код код-клиента</code>, например <code>YT1234567890 686</code>\n\n' +
  '📤 Чтобы выдать товары клиенту, нажмите кнопку <b>«📤 Выдача»</b> внизу.\n' +
  (canImport(link) ? `📄 Файл из Китая: нажмите <b>«${IMPORT_BTN}»</b> и пришлите .xlsx — трек-коды загрузятся как «В пути».\n🔑 Задать пароль клиенту: кнопка <b>«${CPW_BTN}»</b>.\n` : '') + '\n' +
  '/logout — выйти из бота', staffKb(link));

// ---------- файл из Китая (как «Импорт отправлений» на сайте) ----------
const isExcel = (d) => d && (/\.xlsx?$/i.test(d.file_name || '') || /spreadsheetml|ms-excel/.test(d.mime_type || ''));
async function handleImportFile(msg, link) {
  const chat = msg.chat.id, d = msg.document;
  if (!['owner', 'branch_admin'].includes(link.role)) return send(chat, '⚠️ Загружать файл из Китая может главный администратор или администратор филиала.');
  if (/\.xls$/i.test(d.file_name || '')) return send(chat, '⚠️ Это старый формат .xls. Откройте файл в Excel и сохраните как <b>.xlsx</b>, потом пришлите снова.');
  if (d.file_size > 20 * 1024 * 1024) return send(chat, '⚠️ Файл больше 20 МБ, Telegram не даёт его скачать. Загрузите его на сайте в «Импорт отправлений».');
  const wait = await send(chat, `⏳ Загружаю файл «${esc(d.file_name || 'файл')}»…`);
  try {
    const fd = new FormData();
    fd.append('file', new Blob([await download(d.file_id)]), d.file_name || 'china.xlsx');
    if (link.branch_id) fd.append('branch_id', String(link.branch_id));
    const r = await site(link, 'POST', '/imports', fd, true);
    if (mode.get(chat) === 'import') mode.set(chat, 'receive'); // файл загружен — снова режим приёмки
    const bad = (r.error_rows || []).filter((x) => x.reason !== 'Уже есть в базе').slice(0, 5);
    return tg('editMessageText', { chat_id: chat, message_id: wait.message_id, parse_mode: 'HTML',
      text: `✅ <b>Файл из Китая загружен</b>: «${esc(d.file_name || 'файл')}»\n\n` +
        `Строк с трек-кодами: <b>${r.total}</b>\nДобавлено «В пути»: <b>${r.ok}</b>` +
        (r.duplicates ? `\nУже были в базе или повторы: ${r.duplicates}` : '') +
        (r.errors ? `\nОшибок: ${r.errors}${bad.length ? '\n' + bad.map((x) => `   • ${x.row ? 'строка ' + x.row + ': ' : ''}${esc(x.value)} — ${esc(x.reason)}`).join('\n') : ''}` : '') +
        `\n\nТрек-коды, которые клиенты добавили сами, теперь «В пути». Отменить загрузку можно на сайте в «Импорт отправлений».` });
  } catch (e) {
    return tg('editMessageText', { chat_id: chat, message_id: wait.message_id, text: `⚠️ Файл не загружен: ${e.message}` });
  }
}

// ---------- приёмка ----------
const pending = new Map(); // id -> { chat, track, code, photo, phone, t }
function offer(chat, track, code, photo = null, phone = null, create = !!phone) {
  const id = crypto.randomBytes(5).toString('hex');
  pending.set(id, { chat, track, code, photo, phone, create, t: Date.now() });
  for (const [k, v] of pending) if (Date.now() - v.t > 6 * 3600e3) pending.delete(k);
  return id;
}
// приёмка одного товара; используется и кнопкой «Принять», и автоприёмом после распознавания
async function receiveOne(link, p) {
  try {
    const r = await site(link, 'POST', '/receive', { track: p.track, client_code: p.code, branch_id: link.branch_id, photo_id: p.photo || undefined, phone: p.phone || undefined, auto_create: !!p.create });
    return { ok: true, text: `✅ Принято: <code>${esc(r.track)}</code> → клиент EXPO${esc(r.client_code)} (${esc(r.client_name)}) · ${esc(r.branch)}${r.client_created ? `\n🆕 Клиент создан автоматически по коду${p.phone ? ' и телефону' : ''} с наклейки. ${p.phone ? 'Имя' : 'Имя и телефон'} можно добавить на сайте.` : ''}` };
  } catch (e) {
    return { ok: false, error: e.error, text: `${e.error === 'DUPLICATE_SCAN' ? '🟡' : '🔴'} <code>${esc(p.track)}</code>: ${esc(e.message)}` };
  }
}
// принимаем сразу, без кнопки, всегда, когда есть трек и клиент (по коду, по телефону или новый) и трек не повтор.
// Кнопки остаются, только когда принять нельзя (нет кода/клиента, трек уже принят, телефон у нескольких клиентов)
// или когда телефон с наклейки принадлежит ДРУГОМУ клиенту из базы — тогда код, скорее всего, прочитан неверно.
const autoOk = (x) => !!x.client_code && !['no_client', 'unknown', 'no_code', 'phone_many'].includes(x.phone_check)
  && !(x.phone_check === 'mismatch' && (x.candidates || []).length);

const PHONE_ICON = { new_client: '🆕', match: '🟢', close: '🟡', no_phone: '🟡', by_phone: '🟡', phone_many: '🟡', mismatch: '🔴', no_client: '🔴', unknown: '🔴', no_code: '⚪' };

const autoCreate = async () => (await pool.query("SELECT value FROM app_settings WHERE key='receive_auto_create'")).rows[0]?.value === '1';
const NO_CLIENT = 'Создайте клиента на сайте в «Клиенты» и примите товар снова.';

async function handlePhoto(msg, link, fileId) {
  const chat = msg.chat.id;
  const wait = await send(chat, '⏳ Распознаю фото…');
  let r;
  try {
    const buf = await download(fileId);
    const fd = new FormData();
    fd.append('image', new Blob([buf], { type: 'image/jpeg' }), 'photo.jpg');
    fd.append('source', 'bot');
    r = await site(link, 'POST', '/ocr/recognize', fd, true);
  } catch (e) {
    return tg('editMessageText', { chat_id: chat, message_id: wait.message_id, text: `⚠️ ${e.message}` });
  }
  if (!r.ok) {
    return tg('editMessageText', { chat_id: chat, message_id: wait.message_id, parse_mode: 'HTML',
      text: `⚠️ ${esc(r.message)}\n\nМожно ввести вручную: <code>трек-код код-клиента</code>` });
  }
  const rows = r.rows.slice(0, 6), buttons = [];
  const many = rows.length > 1;
  const parts = [];
  for (const [i, x] of rows.entries()) parts.push(await (async () => {
    const n = many ? `<b>${i + 1}.</b> ` : '', nn = many ? ` №${i + 1}` : '';
    const fromPhone = x.code_from === 'phone';
    const lines = [
      `${n}Трек-код: <code>${esc(x.track || 'не найден')}</code>`,
      `Код клиента: <b>${x.client_code ? `EXPO${esc(x.client_code)}` : 'не найден'}</b>${fromPhone ? ' <i>(найден по телефону)</i>' : x.expo && x.client_code ? ` <i>(на фото: ${esc(x.expo)})</i>` : ''}`,
      `${PHONE_ICON[x.phone_check] || '⚪'} ${esc(x.phone_text || 'Телефон не проверен')}`,
    ];
    if (x.status !== 'ok') lines.push('⚠️ Распознано неуверенно, сверьте с наклейкой');
    if (!x.track) { lines.push('Трек-код не найден: введите вручную <code>трек-код код-клиента</code>'); return lines.join('\n'); }
    if (x.track_read) lines.push(`ℹ️ На фото прочитано <code>${esc(x.track_read)}</code>, в базе этот трек записан как <code>${esc(x.track)}</code>`);
    if (x.already) { lines.push(`🔴 <b>${esc(x.already_text)}</b>`); return lines.join('\n'); }
    const isNew = x.phone_check === 'new_client', phoneNew = isNew ? x.phone || null : null;
    // принимаем сразу, если всё распознано уверенно (кнопку нажимать не нужно)
    // на фото несколько «накладных», а эта распознана неуверенно — скорее всего это не трек (телефон, номер заказа): не принимаем сама
    if (autoOk(x) && !(many && x.status !== 'ok')) {
      const res = await receiveOne(link, { track: x.track, code: x.client_code, photo: r.photo_id, phone: phoneNew, create: isNew });
      if (res.ok) { lines.push(res.text); return lines.join('\n'); }
      lines.push(res.text);
      if (res.error === 'DUPLICATE_SCAN') return lines.join('\n');
    }
    if (x.client_code && x.phone_check !== 'no_client') {
      buttons.push([{ text: `✅ Принять${nn}: ${x.track} → EXPO${x.client_code}`, callback_data: `r:${offer(chat, x.track, x.client_code, r.photo_id, phoneNew, isNew)}` }]);
    }
    // другие клиенты с этим телефоном — можно принять на них одним нажатием
    for (const c of x.candidates || []) {
      if (String(c.code) === String(x.client_code)) continue;
      buttons.push([{ text: `👤 Принять${nn} → EXPO${c.code} (${c.name})`.slice(0, 60), callback_data: `r:${offer(chat, x.track, String(c.code), r.photo_id)}` }]);
    }
    // код с фото есть, но в базе нет, а телефон принадлежит другому клиенту — можно всё же завести нового
    if (fromPhone && x.code_read && !x.no_create) {
      buttons.push([{ text: `🆕 Новый клиент EXPO${x.code_read}${nn}`, callback_data: `r:${offer(chat, x.track, x.code_read, r.photo_id, x.phone)}` }]);
    }
    // клиент не найден уверенно — даём ввести код или телефон вручную
    if (!['match', 'close', 'no_phone', 'by_phone'].includes(x.phone_check) && !(isNew && x.phone)) {
      const ctx = offer(chat, x.track, ['no_client', 'new_client'].includes(x.phone_check) ? x.client_code : x.code_read || null, r.photo_id, x.phone || null);
      buttons.push([{ text: `⌨️ Ввести код клиента${nn}`, callback_data: `k:${ctx}` }, { text: `📞 Ввести телефон${nn}`, callback_data: `p:${ctx}` }]);
      if (!x.client_code) lines.push('Клиент не найден: введите код клиента или номер телефона кнопками ниже.');
    }
    return lines.join('\n');
  })());
  const head = many ? `На фото несколько накладных (${r.rows.length}):\n\n` : '';
  await tg('editMessageText', { chat_id: chat, message_id: wait.message_id, parse_mode: 'HTML',
    text: head + parts.join('\n\n') + (buttons.length ? '\n\nПроверьте и нажмите кнопку.' : ''), ...kb(buttons) });
}

// ручной ввод кода клиента или телефона для трека с фото, когда клиент не распознан
const asking = new Map(); // chat -> { id, kind: 'code'|'phone' }
async function askInput(q, chat, kind, id) {
  const p = pending.get(id);
  if (!p || p.chat !== chat) return send(chat, 'Кнопка устарела, пришлите фото ещё раз');
  asking.set(chat, { id, kind });
  return send(chat, kind === 'code'
    ? `Трек <code>${esc(p.track)}</code>.\nНапишите <b>код клиента</b>, например <code>208</code> или <code>EXPO208</code>:`
    : `Трек <code>${esc(p.track)}</code>.\nНапишите <b>номер телефона</b> клиента, например <code>87011234567</code>:`,
  { reply_markup: { force_reply: true, input_field_placeholder: kind === 'code' ? 'EXPO208' : '87011234567' } });
}
async function handleInput(msg, link, a, text) {
  const chat = msg.chat.id, p = pending.get(a.id);
  asking.delete(chat);
  if (!p) return send(chat, 'Данные устарели, пришлите фото ещё раз');
  const again = (kind) => [{ text: kind === 'code' ? '⌨️ Ввести код клиента' : '📞 Ввести телефон', callback_data: `${kind === 'code' ? 'k' : 'p'}:${a.id}` }];
  const canCreate = await autoCreate();
  const accept = (code, c, phone = null) => [{ text: `✅ Принять: ${p.track} → EXPO${code}${c ? ` (${c})` : ''}`.slice(0, 60), callback_data: `r:${offer(chat, p.track, String(code), p.photo, phone)}` }];
  if (a.kind === 'code') {
    const m = text.trim().toUpperCase().match(/^(?:EXP[OО0]?\s*)?(\d{1,4})$/);
    if (!m || !Number(m[1])) { asking.set(chat, a); return send(chat, 'Напишите код цифрами, например <code>208</code>'); }
    const code = String(Number(m[1]));
    try {
      const c = await site(link, 'GET', `/clients/by-code/${code}`);
      return send(chat, `Трек-код: <code>${esc(p.track)}</code>\nКлиент: <b>EXPO${code}</b> — ${esc(c.first_name || 'без имени')}, тел. ${esc(c.phone)}`, kb([accept(code, c.first_name)]));
    } catch (e) {
      if (e.error !== 'CLIENT_NOT_FOUND') return send(chat, `🔴 ${esc(e.message)}`);
    }
    p.code = code;
    if (!canCreate) return send(chat, `Клиента EXPO${code} нет в базе. ${NO_CLIENT}`, kb([again('code'), again('phone')]));
    if (normPhone(p.phone).length === 11) {
      return send(chat, `Клиента EXPO${code} нет в базе. Создать его с телефоном ${esc(fmtPhone(p.phone))} и принять товар?`,
        kb([[{ text: `🆕 Создать EXPO${code} и принять`, callback_data: `r:${offer(chat, p.track, code, p.photo, normPhone(p.phone))}` }], again('phone'), again('code')]));
    }
    return send(chat, `Клиента EXPO${code} нет в базе. Можно создать его без телефона (телефон добавите потом на сайте) или сначала ввести телефон.`,
      kb([[{ text: `🆕 Создать EXPO${code} без телефона и принять`, callback_data: `r:${offer(chat, p.track, code, p.photo, null, true)}` }], again('phone'), again('code')]));
  }
  const ph = normPhone(text);
  if (ph.length !== 11) { asking.set(chat, a); return send(chat, 'Напишите телефон полностью, например <code>87011234567</code>'); }
  let r;
  try { r = await site(link, 'GET', `/clients/by-phone/${ph}`); } catch (e) { return send(chat, `🔴 ${esc(e.message)}`); }
  p.phone = ph;
  if (r.clients.length) {
    return send(chat, `Трек-код: <code>${esc(p.track)}</code>\nТелефон ${esc(fmtPhone(ph))}: ${r.clients.map((c) => `EXPO${c.code} — ${esc(c.name)}`).join(', ')}`,
      kb(r.clients.map((c) => accept(c.code, c.name))));
  }
  if (!canCreate) return send(chat, `Телефона ${esc(fmtPhone(ph))} нет в базе. ${NO_CLIENT}`, kb([again('code'), again('phone')]));
  if (p.code) {
    return send(chat, `Телефона ${esc(fmtPhone(ph))} нет в базе. Создать клиента EXPO${esc(p.code)} с этим телефоном и принять товар?`,
      kb([[{ text: `🆕 Создать EXPO${p.code} и принять`, callback_data: `r:${offer(chat, p.track, p.code, p.photo, ph)}` }], again('code')]));
  }
  return send(chat, `Телефона ${esc(fmtPhone(ph))} нет в базе. Введите код клиента: если его тоже нет в базе, клиент будет создан с этим телефоном.`, kb([again('code'), again('phone')]));
}

async function handleManual(msg, link, track, codeRaw) {
  const chat = msg.chat.id, code = String(Number(codeRaw));
  let who = '';
  try { const c = await site(link, 'GET', `/clients/by-code/${code}`); who = `${c.first_name}, тел. ${c.phone}`; }
  catch (e) { return send(chat, `🔴 ${esc(e.message)}`); }
  await send(chat, `Трек-код: <code>${esc(track)}</code>\nКлиент: <b>EXPO${esc(code)}</b> — ${esc(who)}`,
    kb([[{ text: `✅ Принять: ${track} → EXPO${code}`, callback_data: `r:${offer(chat, track, code)}` }]]));
}


// ---------- выдача ----------
// Режим выдачи: сотрудник нажимает «📤 Выдача», открывает клиента (код EXPO, телефон или трек любого его товара),
// затем сканирует товары — фото наклейки или трек-код текстом. Когда всё отмечено, нажимает «Выдать».
const IMPORT_BTN = '📄 Загрузка треков из Китая';
const canImport = (link) => ['owner', 'branch_admin'].includes(link?.role);
// кнопка загрузки файла из Китая — только главному админу и админу филиала
const staffKb = (link) => ({ reply_markup: { keyboard: [[{ text: '📥 Приёмка' }, { text: '📤 Выдача' }], ...(canImport(link) ? [[{ text: IMPORT_BTN }], [{ text: CPW_BTN }]] : [])], resize_keyboard: true, is_persistent: true } });
// «Пароль клиента»: администратор присылает код клиента, затем пароль. Сообщение с паролем бот сразу удаляет
const CPW_BTN = '🔑 Пароль клиента';
const cpwState = new Map(); // chat -> { client, t } (client пустой — ждём код или телефон)
async function clientPassword(msg, link, st, text) {
  const chat = msg.chat.id;
  if (!st.client) {
    let r;
    try { r = await site(link, 'GET', '/issue/client?q=' + encodeURIComponent(text)); }
    catch (e) { return send(chat, `🔴 ${esc(e.message)}. Пришлите код (EXPO208) или телефон клиента ещё раз. Отменить: /cancel`); }
    cpwState.set(chat, { client: r.client, t: Date.now() });
    return send(chat, `Клиент <b>EXPO${r.client.code}</b> ${esc(r.client.first_name)}${r.client.phone ? ` · ${esc(r.client.phone)}` : ''}\n\nПришлите новый пароль: от 6 символов, без пробелов. Сообщение с паролем я сразу удалю. Старый пароль перестанет работать.\nОтменить: /cancel`);
  }
  await tg('deleteMessage', { chat_id: chat, message_id: msg.message_id }).catch(() => {});
  try { await site(link, 'PATCH', '/clients/' + st.client.id, { password: text }); }
  catch (e) { return send(chat, `🔴 ${esc(e.message)}. Пришлите другой пароль или отмените: /cancel`); }
  cpwState.delete(chat);
  return send(chat, `✅ Пароль для <b>EXPO${st.client.code}</b> задан.\nВход: ${CABINET}\nЛогин: код <b>${st.client.code}</b>${st.client.phone ? ` или телефон ${esc(st.client.phone)}` : ''}.${/[а-яёәіңғүұқөһ]/i.test(text) ? '\n⚠️ В пароле есть русские или казахские буквы: клиент должен вводить его в той же раскладке.' : ''}`, staffKb(link));
}
const mode = new Map();   // chat -> 'receive' | 'issue'
const issues = new Map(); // chat -> { client, parcels, done:Set, share:Map(трек → ₸), methods, t }
const tenge0 = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU').replace(/ /g, ' ') + ' ₸';

async function issueOpen(chat, link, q, silent = false) {
  const r = await site(link, 'GET', '/issue/client?q=' + encodeURIComponent(q));
  if (!r.parcels.length) { issues.delete(chat); return send(chat, `Клиент EXPO${r.client.code} ${esc(r.client.first_name)}: на складе нет товаров к выдаче.`); }
  issues.set(chat, { client: r.client, parcels: r.parcels.map((p) => p.track), done: new Set(), share: new Map(r.parcels.map((p) => [p.track, p.share || 0])), methods: r.methods, t: Date.now() });
  return silent ? null : issueStatus(chat, link);
}
// к оплате — только за отмеченные товары этой выдачи
const issueDue = (st) => Math.round([...st.done].reduce((s, t) => s + (st.share.get(t) || 0), 0));
async function issueStatus(chat, link, note = '') {
  const st = issues.get(chat);
  if (!st) return send(chat, '📤 <b>Выдача.</b> Пришлите код клиента (EXPO208), телефон или фото/трек-код любого его товара.');
  const left = st.parcels.filter((t) => !st.done.has(t));
  const all = left.length === 0, due = issueDue(st);
  const lines = st.parcels.map((t) => `${st.done.has(t) ? '✅' : '⬜️'} <code>${esc(t)}</code>`);
  const text = (note ? note + '\n\n' : '') +
    `📤 <b>Выдача: EXPO${st.client.code}</b> ${esc(st.client.first_name)}\n` +
    `Отсканировано: <b>${st.done.size} из ${st.parcels.length}</b>\n\n${lines.slice(0, 40).join('\n')}${lines.length > 40 ? `\n…и ещё ${lines.length - 40}` : ''}\n\n` +
    (due > 0 ? `💰 К оплате: <b>${tenge0(due)}</b>\n` : '') +
    (all ? 'Все товары найдены — можно выдавать.' : 'Сканируйте остальные: фото наклейки или трек-код текстом.');
  const btn = [];
  const canPartial = ['owner', 'branch_admin'].includes(link.role);
  if (st.done.size && (all || canPartial)) {
    const n = st.done.size;
    if (due > 0) {
      btn.push([{ text: `💵 Оплачено наличными ${tenge0(due)} — выдать ${n}`, callback_data: 'i:cash' }]);
      btn.push([{ text: `💳 Оплачено Kaspi ${tenge0(due)} — выдать ${n}`, callback_data: 'i:kaspi' }]);
      btn.push([{ text: `Выдать ${n} без оплаты`, callback_data: 'i:none' }]);
    } else btn.push([{ text: `✅ Выдать ${n} шт.`, callback_data: 'i:none' }]);
  }
  btn.push([{ text: '✖️ Отменить выдачу', callback_data: 'i:cancel' }]);
  return send(chat, text + (!all && st.done.size && !canPartial ? '\n\nВыдать не всё может только администратор (главный или филиала).' : ''), kb(btn));
}
// отметить трек-код; если клиент ещё не открыт — открыть владельца этого товара
async function issueScan(chat, link, track) {
  let st = issues.get(chat);
  try {
    const r = await site(link, 'POST', '/issue/scan', { track, client_id: st?.client.id });
    if (!st) { await issueOpen(chat, link, String(r.owner_code), true); st = issues.get(chat); if (!st) return `Клиент EXPO${r.owner_code}: нет товаров к выдаче`; }
    if (st.done.has(r.track)) return `🟡 <code>${esc(r.track)}</code> уже отмечен`;
    st.done.add(r.track);
    return `✅ <code>${esc(r.track)}</code> найден`;
  } catch (e) {
    return `🔴 <code>${esc(track)}</code>: ${esc(e.message)}`;
  }
}
async function issuePhoto(msg, link, fileId) {
  const chat = msg.chat.id;
  const wait = await send(chat, '⏳ Распознаю наклейку…');
  let r;
  try {
    const fd = new FormData();
    fd.append('image', new Blob([await download(fileId)], { type: 'image/jpeg' }), 'photo.jpg');
    fd.append('source', 'bot'); fd.append('purpose', 'issue');
    r = await site(link, 'POST', '/ocr/recognize', fd, true);
  } catch (e) { return tg('editMessageText', { chat_id: chat, message_id: wait.message_id, text: `⚠️ ${e.message}` }); }
  await tg('deleteMessage', { chat_id: chat, message_id: wait.message_id }).catch(() => {});
  if (!r.ok) return send(chat, `⚠️ ${esc(r.message)}\nМожно прислать трек-код текстом.`);
  const notes = [];
  if (!issues.get(chat)) {
    const first = r.rows.find((x) => x.client_code);
    if (first) { try { await issueOpen(chat, link, first.client_code, true); } catch (e) { notes.push(`🔴 EXPO${esc(first.client_code)}: ${esc(e.message)}`); } }
  }
  for (const x of r.rows) if (x.track) notes.push(await issueScan(chat, link, x.track));
  if (!issues.get(chat)) return send(chat, notes.join('\n') || 'На фото не найден трек-код.');
  return issueStatus(chat, link, notes.join('\n'));
}
async function issueText(msg, link, text) {
  const chat = msg.chat.id;
  const t = text.replace(/\s+/g, '');
  if (/^(EXP[OО0]?)?\d{1,5}$/i.test(t) || /^((\+?7|8)\d{10}|7\d{9})$/.test(t)) {
    try { return await issueOpen(chat, link, t); } catch (e) { return send(chat, `🔴 ${esc(e.message)}`); }
  }
  if (/^[A-Za-z0-9-]{6,40}$/.test(t)) {
    const note = await issueScan(chat, link, t.toUpperCase());
    if (!issues.get(chat)) return send(chat, note);
    return issueStatus(chat, link, note);
  }
  return issueStatus(chat, link);
}
async function issueFinish(q, link, how) {
  const chat = q.message.chat.id;
  const st = issues.get(chat);
  if (!st) return send(chat, 'Выдача уже завершена или отменена.');
  const pay = how === 'cash' || how === 'kaspi' ? { amount: issueDue(st), method: how } : undefined;
  try {
    const r = await site(link, 'POST', '/issue/complete', { client_id: st.client.id, tracks: [...st.done], payment: pay });
    issues.delete(chat);
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    return send(chat, `✅ Выдано клиенту EXPO${st.client.code}: <b>${r.issued}</b> шт.${r.left ? `, оставлено на складе: ${r.left}` : ''}` +
      `${pay ? `\n💵 Оплата ${tenge0(pay.amount)} записана` : ''}\n\nСледующий клиент: пришлите код, телефон или фото наклейки.`);
  } catch (e) { return send(chat, `🔴 ${esc(e.message)}`); }
}

// ---------- клиенты ----------
// Клиент привязывает Telegram одним из двух способов (оба безопасны — чужой код так не «присвоить»):
//  1) кнопка «Поделиться номером»: Telegram сам передаёт номер, привязанный к аккаунту, ищем клиента с этим номером;
//  2) персональная ссылка t.me/<бот>?start=c<токен>, которую сотрудник делает на сайте в карточке клиента.
const { normPhone, fmtPhone } = require('../server/phone');
const CONTACT_KB = { reply_markup: { keyboard: [[{ text: '📱 Поделиться номером', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } };
const FB_BTN = '💡 Оставить предложение по улучшению';
const PW_BTN = '🔑 Пароль от кабинета';
const SUPPORT = '8 775 687 91 97';
// временный пароль — 4 цифры; после входа кабинет сразу просит придумать свой (clients.pw_temp)
const tempPassword = () => String(crypto.randomInt(0, 10000)).padStart(4, '0');
const CABINET = (process.env.PUBLIC_URL || 'https://expo-cargoast.kz').replace(/\/+$/, '') + '/';
const TR_BTN = '🔎 Ввести трек-номер';
const CLIENT_KB = { reply_markup: { keyboard: [[{ text: '📦 Мои посылки' }, { text: '🕘 История' }], [{ text: TR_BTN }, { text: PW_BTN }], [{ text: FB_BTN }]], resize_keyboard: true } };
const trState = new Map(); // chat -> время нажатия «Ввести трек-номер»: следующее сообщение — трек-код
const tracks = require('../server/tracks');
const ST_RU = { in_transit: '🚚 В пути', on_stock: '🏬 Склад Астана', issued: '✅ Выдан' };
// клиент присылает трек-номер: если товар уже есть — показываем статус, иначе добавляем к его коду («В пути», как в кабинете)
async function clientTrack(chat, mine, raw) {
  const track = tracks.normTrack(raw);
  if (!/^[A-Z0-9-]{6,40}$/.test(track)) return send(chat, 'Трек-номер — это от 6 до 40 латинских букв и цифр, например JT1234567890123. Отправьте его ещё раз.', CLIENT_KB);
  const key = track.replace(/^[A-Z]{1,3}/, '');
  const ids = mine.map((c) => c.id);
  const own = (await pool.query(`SELECT p.track,p.status,p.received_at,p.issued_at,c.code,${tracks.LABEL} FROM parcels p JOIN clients c ON c.id=p.client_id
     WHERE p.client_id=ANY($1) AND (p.track=$2 OR ($3<>'' AND length($3)>=8 AND regexp_replace(p.track,'^[A-Z]{1,3}','')=$3)) ORDER BY p.id DESC LIMIT 1`, [ids, track, key])).rows[0];
  if (own) {
    const when = own.status === 'on_stock' && own.received_at ? ` с ${new Date(own.received_at).toLocaleDateString('ru-RU')}` : own.status === 'issued' && own.issued_at ? ` ${new Date(own.issued_at).toLocaleDateString('ru-RU')}` : '';
    return send(chat, `📦 ${own.label ? `<b>${esc(own.label)}</b>\n` : ''}<code>${esc(own.track)}</code> (EXPO${own.code})\nСтатус: <b>${ST_RU[own.status] || own.status}</b>${when}${own.status === 'on_stock' ? '\n\nМожно забирать!' : ''}`, CLIENT_KB);
  }
  try {
    const r = await tracks.addClientTrack(mine[0].id, mine[0].code, track);
    return send(chat, `✅ Трек-номер <code>${esc(r.track)}</code> добавлен к коду <b>EXPO${mine[0].code}</b>. Статус: <b>🚚 В пути</b>.\nКогда товар придёт на склад в Астане, я сразу напишу.`, CLIENT_KB);
  } catch (e) {
    if (e.status && e.status < 500) return send(chat, esc(e.message), CLIENT_KB);
    throw e;
  }
}
const fbState = new Map(); // chat -> время нажатия «Оставить предложение»: следующее сообщение клиента — это предложение
const fin = require('../server/finance');
const tenge = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU').replace(/ /g, ' ') + ' ₸';
const dmy = (d) => new Date(d).toLocaleDateString('ru-RU');

async function clientDueText(mine) {
  const lines = [];
  let total = 0;
  for (const c of mine) {
    const due = await fin.clientDue(pool, c.id); total += due;
    lines.push(`<b>EXPO${c.code}</b>: ${due > 0 ? `<b>к оплате ${tenge(due)}</b>` : 'сейчас к оплате ничего нет'}`);
  }
  const t = await fin.getTariff();
  return `💰 ${total > 0 ? `К оплате: <b>${tenge(total)}</b>` : 'Сейчас к оплате ничего нет'}\n\n${lines.join('\n')}${t ? `\n\nТариф: ${tenge(t)} за 1 кг. Оплатить можно при получении товара.` : ''}`;
}
async function clientHistoryText(mine) {
  const rows = await tracks.clientHistory(mine.map((c) => c.id));
  if (!rows.length) return 'За последние 3 месяца выданных посылок нет.';
  return `🕘 Выданные посылки за последние 3 месяца:\n\n${rows.map((x) => `${dmy(x.at)} · ✅ ${x.label ? `${esc(x.label)} · ` : ''}<code>${esc(x.track)}</code>`).join('\n')}`;
}
// «Мои посылки»: сначала то, что уже ждёт на складе, потом то, что в пути
async function clientParcelsText(mine) {
  const { rows } = await pool.query(
    `SELECT p.track,p.status,p.received_at,b.name branch,${tracks.LABEL} FROM parcels p LEFT JOIN branches b ON b.id=p.branch_id
      WHERE p.client_id=ANY($1) AND p.status IN ('on_stock','in_transit') ORDER BY p.received_at, p.id`, [mine.map((c) => c.id)]);
  if (!rows.length) return 'Сейчас посылок в пути и на складе в Астане нет. Как только товар придёт на склад, я напишу.';
  const nm = (p) => (p.label ? `${esc(p.label)} · ` : ''); // название, которое клиент дал посылке в кабинете
  const block = (title, list, line) => (list.length ? `${title}: <b>${list.length} шт.</b>\n${list.slice(0, 50).map(line).join('\n')}${list.length > 50 ? `\n…и ещё ${list.length - 50}` : ''}` : `${title}: нет`);
  return [
    block('🏬 Склад Астана', rows.filter((p) => p.status === 'on_stock'), (p) => `${nm(p)}<code>${esc(p.track)}</code> · ${dmy(p.received_at)}${p.branch ? ' · ' + esc(p.branch) : ''}`),
    block('🚚 В пути', rows.filter((p) => p.status === 'in_transit'), (p) => `${nm(p)}<code>${esc(p.track)}</code>`),
  ].join('\n\n');
}

async function clientsOf(chat) {
  return (await pool.query('SELECT id,code,first_name,last_name FROM clients WHERE telegram_chat_id=$1 AND active ORDER BY code', [chat])).rows;
}
async function linkClients(msg, ids, how) {
  const chat = msg.chat.id;
  const { rows } = await pool.query(
    `UPDATE clients SET telegram_chat_id=$2, telegram_username=$3, telegram_linked_at=now(), telegram_link_token=NULL, telegram_bot=$4
      WHERE id=ANY($1) RETURNING id,code,first_name`, [ids, chat, msg.from?.username || null, MODE]);
  for (const c of rows) {
    await pool.query('INSERT INTO audit_log(user_id,action,entity,entity_id,details) VALUES (NULL,$1,$2,$3,$4)',
      ['client.telegram_linked', 'client', String(c.id), { code: c.code, how, chat_id: chat, username: msg.from?.username || '' }]);
  }
  const codes = rows.map((c) => `<b>EXPO${c.code}</b>`).join(', ');
  await send(chat, `✅ Готово${rows[0].first_name ? ', ' + esc(rows[0].first_name) : ''}! Telegram подключён к коду ${codes}.\n\nКогда ваши товары придут на склад, я пришлю сюда сообщение.`, CLIENT_KB);
}
// ---------- самостоятельная регистрация клиента ----------
// Номер берём только из кнопки «Поделиться номером» (его подтверждает Telegram), имя клиент пишет сам.
const regState = new Map(); // chat -> { step: 'ask'|'first'|'last'|'branch'|'confirm', phone, first, last, branch, t }
const nameOk = (s) => /^[\p{L}][\p{L}' .-]{0,39}$/u.test(s);
const cap = (s) => s.trim().replace(/\s+/g, ' ').replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

async function regAskConfirm(chat, st) {
  st.step = 'confirm';
  const br = st.branch ? (await pool.query('SELECT name FROM branches WHERE id=$1', [st.branch])).rows[0]?.name : null;
  return send(chat, `Проверьте:\n\nИмя: <b>${esc(st.first)}</b>\nТелефон: <b>${esc(fmtPhone(st.phone))}</b>${br ? `\nФилиал: <b>${esc(br)}</b>` : ''}`,
    kb([[{ text: '✅ Всё верно, получить код', callback_data: 'reg:ok' }], [{ text: '✏️ Исправить', callback_data: 'reg:go' }]]));
}
async function regInput(msg, st) {
  const chat = msg.chat.id, text = (msg.text || '').trim();
  if (st.step === 'first') {
    if (!nameOk(text)) return send(chat, 'Напишите только буквами, например: <b>Айгерим</b>');
    st[st.step] = cap(text);
    const brs = (await pool.query('SELECT id,name FROM branches WHERE active ORDER BY id')).rows;
    if (brs.length > 1) { st.step = 'branch'; return send(chat, 'Где вам удобнее забирать товары?', kb(brs.map((b) => [{ text: b.name, callback_data: `regb:${b.id}` }]))); }
    st.branch = brs[0]?.id || null;
    return regAskConfirm(chat, st);
  }
  return send(chat, 'Нажмите одну из кнопок выше.');
}
async function regCreate(q, st) {
  const chat = q.message.chat.id;
  // тот же номер могли зарегистрировать на сайте, пока клиент заполнял имя: тогда просто привязываем
  const ex = (await pool.query(`SELECT id FROM clients WHERE active AND right(regexp_replace(phone,'\\D','','g'),10)=$1`, [st.phone.slice(-10)])).rows;
  regState.delete(chat);
  if (ex.length) return linkClients({ chat: { id: chat }, from: q.from }, ex.map((x) => x.id), 'phone');
  const password = tempPassword();
  const bcrypt = require('bcryptjs');
  const c = await pool.connect();
  let cl;
  try {
    await c.query('BEGIN');
    let code;
    for (;;) { // следующий свободный код: счётчик + пропуск кодов, заданных вручную или загруженных из файла
      code = Number((await c.query("UPDATE counters SET last_value=last_value+1 WHERE name='client_code' RETURNING last_value")).rows[0].last_value);
      if (!(await c.query('SELECT 1 FROM clients WHERE code=$1', [code])).rows[0]) break;
    }
    cl = (await c.query(
      `INSERT INTO clients(code,first_name,last_name,phone,password_hash,branch_id,telegram_chat_id,telegram_username,telegram_linked_at,telegram_bot,pw_temp)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now(),$9,true) RETURNING id,code`,
      [code, st.first, '', fmtPhone(st.phone), bcrypt.hashSync(password, 10), st.branch, chat, q.from?.username || null, MODE])).rows[0];
    await c.query('INSERT INTO audit_log(user_id,action,entity,entity_id,details) VALUES (NULL,$1,$2,$3,$4)',
      ['client.create', 'client', String(cl.id), { code, self_registered: true, chat_id: chat, username: q.from?.username || '' }]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  const site = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  return send(chat, `🎉 Готово, ${esc(st.first)}! Вы зарегистрированы в Expo Cargo AST.\n\nВаш личный код: <b>EXPO${cl.code}</b>\n\n` +
    `Пишите этот код на каждой посылке вместе с вашим номером телефона. Когда товары придут на склад, я сразу сообщу сюда.\n\n` +
    `Временный пароль от личного кабинета: <code>${password}</code>${site ? ` (вход: ${site}/)` : ''}. После входа сайт попросит придумать свой пароль.`, CLIENT_KB);
}
async function regCallback(q, data) {
  const chat = q.message.chat.id;
  const answer = (text) => tg('answerCallbackQuery', { callback_query_id: q.id, text }).catch(() => {});
  const st = regState.get(chat);
  await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
  if (!st || Date.now() - st.t > 3600e3) { regState.delete(chat); await answer('Начните заново'); return clientWelcome(chat); }
  if (data === 'reg:old') {
    st.step = 'ask'; await answer(''); // номер помним: из этого сообщения можно сразу зарегистрироваться
    return send(chat, `Кода EXPO с номером ${esc(fmtPhone(st.phone))} у нас сейчас нет.\n\n`
      + `• Если код записан на другой номер, позвоните в техподдержку <b>${SUPPORT}</b> и назовите код: вам пришлют ссылку для подключения.\n`
      + '• Если ваш код удалили, техподдержка восстановит его, или зарегистрируйтесь заново и получите новый код.',
      kb([[{ text: '✅ Зарегистрироваться', callback_data: 'reg:go' }]]));
  }
  if (data === 'reg:go') { st.step = 'first'; await answer(''); return send(chat, 'Напишите ваше <b>имя</b>:'); }
  if (data.startsWith('regb:') && st.step === 'branch') {
    const b = (await pool.query('SELECT id FROM branches WHERE id=$1 AND active', [Number(data.slice(5))])).rows[0];
    if (!b) return answer('Филиал не найден');
    st.branch = b.id; await answer(''); return regAskConfirm(chat, st);
  }
  if (data === 'reg:ok' && st.step === 'confirm') { await answer('Регистрирую…'); return regCreate(q, st); }
  return answer('');
}

async function clientWelcome(chat) {
  await send(chat, 'Здравствуйте! Это бот <b>Expo Cargo AST</b>.\n\nНажмите кнопку <b>«📱 Поделиться номером»</b> внизу.\n• Если вы уже наш клиент, я подключу уведомления о ваших товарах.\n• Если нет, зарегистрирую вас и сразу выдам личный код EXPO.', CONTACT_KB);
  if (MODE === 'main') await send(chat, 'Если вы сотрудник склада, нажмите сюда:', kb([[{ text: '👷 Я сотрудник', callback_data: 'staff' }]]));
}
async function handleClient(msg) {
  const chat = msg.chat.id, text = (msg.text || '').trim();
  const start = text.match(/^\/start\s+c([A-Za-z0-9_-]{6,})$/);
  if (start) {
    const c = (await pool.query('SELECT id FROM clients WHERE telegram_link_token=$1 AND active', [start[1]])).rows[0];
    if (!c) return send(chat, 'Ссылка устарела или уже использована. Попросите у менеджера новую или нажмите «📱 Поделиться номером».', CONTACT_KB);
    return linkClients(msg, [c.id], 'link');
  }
  if (msg.contact) {
    // только свой номер: визитку чужого контакта (в т.ч. без Telegram-аккаунта, у неё нет user_id) не принимаем —
    // иначе можно привязать чужой код и сменить пароль от его кабинета
    if (!msg.contact.user_id || msg.contact.user_id !== msg.from?.id) return send(chat, 'Нужно отправить свой номер: нажмите кнопку «📱 Поделиться номером».', CONTACT_KB);
    const ph = normPhone(msg.contact.phone_number);
    const all = (await pool.query(`SELECT id,phone,active FROM clients WHERE right(regexp_replace(phone,'\\D','','g'),10)=$1`, [ph.slice(-10)])).rows;
    const rows = all.filter((x) => x.active);
    if (!rows.length && all.length) return send(chat, 'Ваш номер есть в базе, но аккаунт отключён. Обратитесь к менеджеру Expo Cargo AST.', { reply_markup: { remove_keyboard: true } });
    if (!rows.length) {
      regState.set(chat, { step: 'ask', phone: ph, t: Date.now() });
      await send(chat, `Номер ${esc(fmtPhone(ph))} не найден среди клиентов Expo Cargo AST.`, { reply_markup: { remove_keyboard: true } });
      return send(chat, 'Хотите зарегистрироваться и сразу получить личный код EXPO?\n\nЕсли вы уже клиент, но давали другой номер, нажмите «Я уже клиент».',
        kb([[{ text: '✅ Зарегистрироваться', callback_data: 'reg:go' }], [{ text: 'Я уже клиент', callback_data: 'reg:old' }]]));
    }
    return linkClients(msg, rows.map((x) => x.id), 'phone');
  }
  const rs = regState.get(chat);
  if (rs && rs.step !== 'ask' && text && !text.startsWith('/')) return regInput(msg, rs);
  const mine = await clientsOf(chat);
  if (!mine.length) return clientWelcome(chat);
  const fb = fbState.get(chat);
  if (fb && !text.startsWith('/') && text !== FB_BTN) {
    fbState.delete(chat);
    if (Date.now() - fb < 3600e3 && text) {
      if (/^отмен/i.test(text)) return send(chat, 'Хорошо, отменили.', CLIENT_KB);
      await pool.query('INSERT INTO client_feedback(client_id,chat_id,text) VALUES ($1,$2,$3)', [mine[0].id, chat, text.slice(0, 3500)]);
      return send(chat, '🙏 Спасибо! Предложение передано руководству Expo Cargo AST.', CLIENT_KB);
    }
  }
  const tr = trState.get(chat);
  if (tr && text && !text.startsWith('/') && text !== TR_BTN && !/^(📦|🕘|🔑|💡)/.test(text)) {
    trState.delete(chat);
    if (/^отмен/i.test(text)) return send(chat, 'Хорошо, отменили.', CLIENT_KB);
    if (Date.now() - tr < 3600e3) return clientTrack(chat, mine, text);
  }
  if (text === TR_BTN || /^\/track/i.test(text)) {
    trState.set(chat, Date.now());
    return send(chat, '🔎 Отправьте трек-номер посылки (например JT1234567890123).\n\nЕсли товар уже у нас, я покажу статус. Если ещё нет, добавлю его к вашему коду, и вы получите сообщение, когда он придёт на склад в Астане.');
  }
  // трек-номер можно прислать и без кнопки: одно «слово» из латиницы и цифр, минимум 8 цифр
  if (/^[A-Za-zА-Яа-я]{0,3}\d{8,}[A-Za-z0-9-]*$/.test(text.replace(/\s/g, ''))) return clientTrack(chat, mine, text);
  if (/посылк|товар|\/my/i.test(text)) return send(chat, await clientParcelsText(mine), CLIENT_KB);
  if (/истори|\/history/i.test(text)) return send(chat, await clientHistoryText(mine), CLIENT_KB);
  if (text === PW_BTN || /парол|\/password/i.test(text)) {
    const rows = mine.map((c) => [{ text: `🔑 Новый пароль для EXPO${c.code}`, callback_data: `pw:${c.id}` }]);
    return send(chat, `Сброс пароля от личного кабинета ${CABINET}\n\nНажмите кнопку — я пришлю новый пароль, старый перестанет работать.`, kb(rows));
  }
  if (text === FB_BTN || /предложени|\/idea/i.test(text)) {
    fbState.set(chat, Date.now());
    return send(chat, '💡 Напишите одним сообщением, что можно улучшить в работе Expo Cargo AST. Мы читаем каждое предложение.\n\nПередумали — напишите «отмена».', { reply_markup: { remove_keyboard: true } });
  }
  return send(chat, `Ваш код: ${mine.map((c) => `<b>EXPO${c.code}</b>`).join(', ')}. Уведомления о товарах приходят сюда автоматически.\n\n📦 Мои посылки — что в пути и что ждёт вас на складе в Астане\n🔎 Ввести трек-номер — узнать статус или добавить посылку\n🕘 История — выданные посылки за 3 месяца\n🔑 Пароль от кабинета — если забыли пароль от сайта\n💡 Предложение — напишите, что улучшить`, CLIENT_KB)
    // в боте сотрудников Telegram сотрудника может быть привязан и к своему коду клиента — даём войти как сотрудник
    .then((m) => (MODE === 'main' ? send(chat, 'Вы сотрудник? Войдите, чтобы принимать и выдавать товары (или отправьте /staff):', kb([[{ text: '👷 Войти как сотрудник', callback_data: 'staff' }]])) : m));
}

// ---------- рассылка клиентам: сайт кладёт сообщения в очередь, бот отправляет ----------
async function setSetting(key, value) {
  await pool.query('INSERT INTO app_settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [key, value]);
}
async function outboxLoop() {
  for (;;) {
    try {
      await setSetting(KEY + '_seen', new Date().toISOString());
      // каждый бот пишет только своим клиентам: подключённым через него
      const { rows } = await pool.query(`SELECT o.id,o.chat_id,o.text,o.client_id FROM telegram_outbox o LEFT JOIN clients c ON c.id=o.client_id
        WHERE o.status='pending' AND ((COALESCE(c.telegram_bot,'main')='client') = $1
          -- клиентского бота отключили: основной бот пробует сам, чтобы сообщения не висели в очереди вечно
          OR (NOT $1 AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key='telegram_client_token')))
        ORDER BY o.id LIMIT 25`, [MODE === 'client']);
      for (const m of rows) {
        try {
          await tg('sendMessage', { chat_id: m.chat_id, text: m.text, disable_web_page_preview: true });
          await pool.query("UPDATE telegram_outbox SET status='sent', sent_at=now() WHERE id=$1", [m.id]);
        } catch (e) {
          if (e.code === 429) { await sleep((e.retry || 5) * 1000); break; } // слишком часто: подождём и продолжим
          const blocked = e.code === 403 || /chat not found|user is deactivated/i.test(e.message);
          const why = e.code === 403 ? 'Клиент остановил или заблокировал бота' : /chat not found/i.test(e.message) ? 'Чат не найден' : e.message;
          await pool.query("UPDATE telegram_outbox SET status='failed', error=$2 WHERE id=$1", [m.id, why]);
          // клиент ушёл из бота — снимаем привязку, на сайте он станет «не привязан»
          if (blocked && m.client_id) await pool.query('UPDATE clients SET telegram_chat_id=NULL, telegram_linked_at=NULL WHERE id=$1 AND telegram_chat_id=$2', [m.client_id, m.chat_id]);
        }
        await sleep(60); // не больше ~15 сообщений в секунду
      }
      if (rows.length) continue;
    } catch (e) { console.error('Рассылка:', e.message); }
    await sleep(3000);
  }
}

// ---------- автоматические напоминания и вечерний отчёт ----------
async function settings() {
  const { rows } = await pool.query('SELECT key,value FROM app_settings');
  return { reminders_enabled: '1', reminder_days: '3,7,14', report_enabled: '1', report_time: '21:00', ...Object.fromEntries(rows.map((x) => [x.key, x.value])) };
}
const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// товар лежит на складе 3, 7, 14 дней (дни настраиваются на сайте) — клиенту одно сообщение на каждый порог.
// Пишем только днём (10:00–20:00), чтобы не будить людей.
async function remindersTick(s, force = false) {
  if (s.reminders_enabled !== '1') return 0;
  const h = new Date().getHours();
  if (!force && !process.env.REMIND_ANY_HOUR && (h < 10 || h >= 20)) return 0;
  const days = String(s.reminder_days).split(',').map(Number).filter((n) => n > 0).sort((a, b) => a - b);
  if (!days.length) return 0;
  const { rows } = await pool.query(
    `SELECT p.id, p.track, p.reminded_days, p.received_at, extract(epoch from now()-p.received_at)/86400 age,
            c.id client_id, c.code, c.first_name, c.telegram_chat_id, b.name branch
       FROM parcels p JOIN clients c ON c.id=p.client_id LEFT JOIN branches b ON b.id=p.branch_id
      WHERE p.status='on_stock' AND c.active AND c.telegram_chat_id IS NOT NULL AND p.received_at IS NOT NULL
      ORDER BY p.received_at`);
  const due = new Map();
  for (const p of rows) {
    const level = days.filter((d) => p.age >= d).pop() || 0;
    if (level > p.reminded_days) {
      const g = due.get(p.client_id) || { ...p, level: 0, ids: [] };
      g.ids.push(p.id); g.level = Math.max(g.level, level); due.set(p.client_id, g);
    }
  }
  for (const g of due.values()) {
    const all = rows.filter((p) => p.client_id === g.client_id);
    const oldest = Math.floor(Math.max(...all.map((p) => p.age)));
    const toPay = await fin.clientDue(pool, g.client_id);
    const tr = all.slice(0, 30).map((p) => p.track).join('\n') + (all.length > 30 ? `\n…и ещё ${all.length - 30}` : '');
    const text = `Здравствуйте${g.first_name ? ', ' + g.first_name : ''}!\n⏰ Напоминаем: на складе в Астане${g.branch ? ' · ' + g.branch : ''} вас ждут товары — ${all.length} шт., самый давний лежит ${oldest} дн.\n\nТрек-коды:\n${tr}\n\n${toPay > 0 ? `💰 К оплате: ${tenge(toPay)}\n` : ''}Ваш код: EXPO${g.code}. Пожалуйста, заберите товар.`;
    await pool.query('INSERT INTO telegram_outbox(batch_id,client_id,chat_id,text) VALUES ($1,$2,$3,$4)', [`remind-${localDate()}`, g.client_id, g.telegram_chat_id, text]);
    await pool.query('UPDATE parcels SET reminded_days=$2 WHERE id=ANY($1)', [all.map((p) => p.id), g.level]);
  }
  if (due.size) console.log(`Напоминания клиентам: ${due.size}`);
  return due.size;
}

async function reportText() {
  const today = (await pool.query(`WITH ${fin.ISSUED_CHARGES(1)} SELECT
      (SELECT COALESCE(sum(kg),0)::float FROM chg WHERE at>=current_date) kg,
      (SELECT COALESCE(sum(amt),0)::float FROM chg WHERE at>=current_date) charged`, [await fin.getTariff()])).rows[0];
  const rows = (await pool.query(`SELECT method, sum(amount)::float s, count(*)::int n FROM payments WHERE created_at>=current_date GROUP BY method ORDER BY 2 DESC`)).rows;
  const disc = rows.find((x) => x.method === 'discount'), pays = rows.filter((x) => x.method !== 'discount'); // скидки — не полученные деньги
  const paid = pays.reduce((a, x) => a + x.s, 0);
  const m = fin.METHODS;
  return `📊 <b>Финансовый отчёт Expo Cargo AST за ${dmy(new Date())}</b>\n\n` +
    `⚖️ Взвешено при выдаче: <b>${today.kg.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}</b> кг на ${tenge(today.charged)}\n` +
    `💳 Получено денег: <b>${tenge(paid)}</b>${pays.length ? '\n' + pays.map((x) => `   • ${m[x.method] || x.method}: ${tenge(x.s)}`).join('\n') : ''}\n` +
    (disc ? `🏷 Скидки: <b>${tenge(disc.s)}</b> (${disc.n})\n` : '');
}
async function reportTick(s) {
  const now = new Date(), [hh, mm] = String(s.report_time || '21:00').split(':').map(Number);
  const asked = s.report_request === '1';
  const due = s.report_enabled === '1' && s.report_last !== localDate() && now.getHours() * 60 + now.getMinutes() >= hh * 60 + mm;
  if (!asked && !due) return;
  if (asked) await pool.query("DELETE FROM app_settings WHERE key='report_request'");
  // финансовый отчёт идёт только через отдельный бот для отчёта (бот сотрудников его больше не шлёт)
  if (!s.report_bot_token || !s.report_chat_id) return;
  try { await rbot(s.report_bot_token, 'sendMessage', { chat_id: Number(s.report_chat_id), text: await reportText(), parse_mode: 'HTML', disable_web_page_preview: true }); }
  catch (e) {
    console.error('Отчёт (бот отчётов):', e.message);
    if (e.code === 403) await pool.query("DELETE FROM app_settings WHERE key IN ('report_chat_id','report_chat_name')"); // получатель остановил бота
    if (e.code === 401) await setSetting('report_bot_error', 'Telegram не принял токен бота для отчётов');
    return;
  }
  if (due) await setSetting('report_last', localDate());
}

// ---------- отдельный бот для отчёта ----------
// Его токен главный администратор вводит на сайте. Бот сотрудников сам опрашивает его: ловит подключение получателя
// по одноразовой ссылке (/start r<код>) и отвечает остальным, что это бот только для отчётов.
async function rbot(token, method, body = {}) {
  const res = await fetch(`${API}/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.ok) { const e = new Error(j.description || `Telegram ${method}: ${res.status}`); e.code = j.error_code; throw e; }
  return j.result;
}
async function reportBotTick() {
  const s = await settings();
  const token = s.report_bot_token;
  if (!token || s.report_bot_error) return;
  let ups;
  try { ups = await rbot(token, 'getUpdates', { offset: Number(s.report_bot_offset || 0), timeout: 0, allowed_updates: ['message'] }); }
  catch (e) {
    if (e.code === 401) await setSetting('report_bot_error', 'Telegram не принял токен бота для отчётов');
    else if (e.code !== 409) console.error('Бот отчётов:', e.message);
    return;
  }
  for (const u of ups) {
    await setSetting('report_bot_offset', String(u.update_id + 1));
    const msg = u.message;
    if (!msg?.chat || msg.chat.type !== 'private') continue;
    const chat = msg.chat.id, text = (msg.text || '').trim();
    const reply = (t) => rbot(token, 'sendMessage', { chat_id: chat, text: t, parse_mode: 'HTML' }).catch(() => {});
    const m = text.match(/^\/start\s+r([A-Za-z0-9_-]{6,})$/);
    if (m) {
      const cur = (await pool.query("SELECT value FROM app_settings WHERE key='report_link_token'")).rows[0]?.value || '';
      const [tok, at] = cur.split('|');
      if (!tok || tok !== m[1] || Date.now() - Number(at) > 24 * 3600e3) { await reply('Ссылка устарела. Попросите новую: сайт → «Telegram» → «Вечерний отчёт» → «Ссылка для получателя».'); continue; }
      const name = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') + (msg.from?.username ? ` (@${msg.from.username})` : '') || String(chat);
      await setSetting('report_chat_id', String(chat));
      await setSetting('report_chat_name', name.trim());
      await pool.query("DELETE FROM app_settings WHERE key='report_link_token'");
      await reply(`✅ Готово. Сюда каждый вечер будет приходить отчёт Expo Cargo AST за день${s.report_enabled === '0' ? ' (сейчас отчёт выключен на сайте)' : `, в ${esc(s.report_time || '21:00')}`}.`);
      continue;
    }
    if (String(chat) === String(s.report_chat_id)) await reply('Это бот для вечернего отчёта Expo Cargo AST. Отчёт придёт сам в назначенное время.');
    else await reply('Это бот для отчётов Expo Cargo AST. Подключиться можно только по ссылке с сайта.');
  }
}
async function reportBotLoop() {
  for (;;) {
    try { await reportBotTick(); } catch (e) { console.error('Бот отчётов:', e.message); }
    await sleep(5000);
  }
}
// ---------- журнал ошибок → личный Telegram главного администратора ----------
// Новая ошибка приходит сразу; если та же ошибка повторяется, напоминание о ней — не чаще раза в 6 часов.
async function errorsTick() {
  // подключён «Бот доработок» — ошибки приходят туда как задачи (bot/devbot.js), сюда не дублируем
  const dev = Object.fromEntries((await pool.query("SELECT key,value FROM app_settings WHERE key IN ('dev_bot_token','dev_bot_error','dev_owner_chat')")).rows.map((x) => [x.key, x.value]));
  if (dev.dev_bot_token && dev.dev_owner_chat && !dev.dev_bot_error) return;
  const chat = (await pool.query("SELECT value FROM app_settings WHERE key='errors_chat_id'")).rows[0]?.value;
  if (!chat) return;
  const { rows } = await pool.query(
    `SELECT id,source,level,title,details,count,notified_count,first_at,last_at FROM error_log
      WHERE resolved_at IS NULL AND (notified_at IS NULL OR (count > notified_count AND notified_at < now() - interval '6 hours'))
      ORDER BY id LIMIT 5`);
  for (const e of rows) {
    const again = e.notified_count > 0;
    const when = new Date(e.last_at).toLocaleString('ru-RU', { timeZone: 'Asia/Almaty' });
    const det = String(e.details || '').split('\n').slice(0, 6).join('\n').slice(0, 700);
    const text = `${again ? '🔁 Ошибка повторяется' : e.level === 'warn' ? '⚠️ Предупреждение' : '🚨 Ошибка системы'} <b>#${e.id}</b> · ${esc(errors.SOURCES[e.source] || e.source)}\n\n` +
      `<b>${esc(e.title)}</b>\n` +
      `Когда: ${esc(when)}${e.count > 1 ? ` · всего раз: <b>${e.count}</b>${again ? ` (новых: ${e.count - e.notified_count})` : ''}` : ''}\n` +
      (det ? `\n<pre>${esc(det)}</pre>\n` : '\n') +
      'Чтобы исправить, перешлите это сообщение Claude в проект Cargo. Все ошибки: сайт → «Ошибки».';
    try { await send(Number(chat), text); }
    catch (x) { console.error('Ошибка не отправлена в Telegram:', x.message); if (x.code === 403) await pool.query("DELETE FROM app_settings WHERE key IN ('errors_chat_id','errors_chat_name')"); return; }
    await pool.query('UPDATE error_log SET notified_at=now(), notified_count=$2 WHERE id=$1', [e.id, e.count]);
  }
}

// ---------- предложения клиентов → личный Telegram главного администратора (тот же чат, что для ошибок) ----------
// Клиент пишет в любом из ботов, предложение сохраняется в базе, а бот сотрудников пересылает его владельцу.
async function feedbackTick() {
  const chat = (await pool.query("SELECT value FROM app_settings WHERE key='errors_chat_id'")).rows[0]?.value;
  if (!chat) return; // владелец ещё не подключил Telegram на вкладке «Ошибки» — предложения дождутся
  const { rows } = await pool.query(
    `SELECT f.id,f.text,f.created_at,f.source,c.code,c.first_name,c.phone FROM client_feedback f LEFT JOIN clients c ON c.id=f.client_id
      WHERE f.sent_at IS NULL ORDER BY f.id LIMIT 10`);
  for (const f of rows) {
    const when = new Date(f.created_at).toLocaleString('ru-RU', { timeZone: 'Asia/Almaty' });
    const text = `💡 <b>${f.source === 'cabinet' ? 'Отзыв из кабинета' : 'Предложение клиента'}</b>${f.code != null ? ` EXPO${f.code}` : ''}${f.first_name ? ' · ' + esc(f.first_name) : ''}${f.phone ? ' · ' + esc(f.phone) : ''}\n${esc(when)}\n\n${esc(f.text)}`;
    try { await send(Number(chat), text); }
    catch (x) { console.error('Предложение не отправлено:', x.message); return; }
    await pool.query('UPDATE client_feedback SET sent_at=now() WHERE id=$1', [f.id]);
  }
}

async function autoLoop() {
  for (;;) {
    try {
      const s = await settings();
      if (MODE === 'main') { await remindersTick(s); await reportTick(s); await errorsTick(); await feedbackTick(); } // напоминания ставятся в очередь, а отправляет их бот, через которого клиент подключён
    } catch (e) { console.error('Автозадачи:', e.message); }
    await sleep(60000);
  }
}

async function handleCallback(q) {
  const chat = q.message?.chat?.id, data = q.data || '';
  const answer = (text) => tg('answerCallbackQuery', { callback_query_id: q.id, text }).catch(() => {});
  if (/^regb?:/.test(data)) return regCallback(q, data);
  if (/^pw:\d+$/.test(data)) { // новый пароль от кабинета — только для клиента, привязанного к этому чату
    const c = (await pool.query('SELECT id,code,phone FROM clients WHERE id=$1 AND telegram_chat_id=$2 AND active', [Number(data.slice(3)), chat])).rows[0];
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    if (!c) return answer('Этот код не привязан к вашему Telegram');
    const password = tempPassword();
    await pool.query('UPDATE clients SET password_hash=$2, pw_temp=true WHERE id=$1', [c.id, require('bcryptjs').hashSync(password, 10)]);
    await pool.query('INSERT INTO audit_log(user_id,action,entity,entity_id,details) VALUES (NULL,$1,$2,$3,$4)', ['client.password_reset_bot', 'client', String(c.id), { code: c.code }]);
    await answer('Готово');
    return send(chat, `🔑 Временный пароль для <b>EXPO${c.code}</b>: <code>${password}</code>\n\nВход: ${CABINET}\nЛогин — код <b>${c.code}</b>${c.phone ? ` или телефон ${esc(c.phone)}` : ''}.\nПосле входа сайт сразу попросит придумать свой пароль. Если забудете — снова нажмите «${PW_BTN}».`, CLIENT_KB);
  }
  if (MODE === 'client') return answer('');
  if (data === 'staff') { await answer(''); regState.delete(chat); return askLogin(chat); }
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

  if (data.startsWith('i:')) {
    await answer('');
    if (data === 'i:cancel') {
      issues.delete(chat);
      await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      return send(chat, 'Выдача отменена. Пришлите код следующего клиента или нажмите «📥 Приёмка».');
    }
    return issueFinish(q, link, data.slice(2));
  }

  if (data.startsWith('k:') || data.startsWith('p:')) {
    await answer('');
    return askInput(q, chat, data[0] === 'k' ? 'code' : 'phone', data.slice(2));
  }

  if (data.startsWith('r:')) {
    const p = pending.get(data.slice(2));
    if (!p || p.chat !== chat) return answer('Кнопка устарела, пришлите фото ещё раз');
    if (!link.branch_id) { await answer('Сначала выберите филиал'); return askBranch(chat); }
    const r = await receiveOne(link, p);
    if (r.ok || r.error === 'DUPLICATE_SCAN') pending.delete(data.slice(2));
    const text = r.text;
    await answer(r.ok ? 'Принято' : r.error === 'DUPLICATE_SCAN' ? 'Уже принят' : 'Ошибка');
    // убираем нажатую кнопку, остальные (если на фото несколько накладных) оставляем
    const rest = (q.message.reply_markup?.inline_keyboard || []).filter((row) => row[0]?.callback_data !== data);
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: rest } }).catch(() => {});
    return send(chat, text, { reply_to_message_id: q.message.message_id });
  }
  return answer('');
}

async function handleMessage(msg) {
  if (msg.chat?.type !== 'private') return; // только личные чаты
  if (MODE === 'client') return handleClient(msg); // отдельный бот для клиентов: только клиентские функции
  const chat = msg.chat.id, text = (msg.text || '').trim();
  const st = loginState.get(chat);
  if (st && !/^\/(start|cancel)/.test(text)) return handleLogin(msg, st);
  if (st) loginState.delete(chat);

  const el = text.match(/^\/start\s+e([A-Za-z0-9_-]{6,})$/);
  if (el) {
    const v = (await pool.query("SELECT value FROM app_settings WHERE key='errors_link_token'")).rows[0]?.value || '';
    const [tok, at] = v.split('|');
    if (!tok || tok !== el[1] || Date.now() - Number(at) > 24 * 3600e3) return send(chat, 'Ссылка устарела. Сделайте новую на сайте: «Ошибки» → «Подключить Telegram».');
    const name = msg.from?.username ? '@' + msg.from.username : [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || String(chat);
    for (const [k, val] of [['errors_chat_id', String(chat)], ['errors_chat_name', name]]) await setSetting(k, val);
    await pool.query("DELETE FROM app_settings WHERE key='errors_link_token'");
    return send(chat, '✅ Готово: сюда будут приходить ошибки системы Expo Cargo AST.\nОдинаковые ошибки группируются, повтор — не чаще раза в 6 часов. Отключить можно на сайте во вкладке «Ошибки».');
  }

  const link = await getLink(chat);
  if (!link && MODE === 'main' && /^\/(staff|admin|login)$/.test(text)) { regState.delete(chat); return askLogin(chat); }
  if (!link) {
    // есть отдельный бот для клиентов: новых клиентов направляем туда; уже подключённые здесь пока продолжают работать
    const cb = await clientBotName();
    if (cb && !regState.get(chat) && !msg.contact && !(await clientsOf(chat)).length) {
      return send(chat, `Это бот для сотрудников Expo Cargo AST.\n\n📦 Клиентам: откройте наш бот для клиентов @${esc(cb)} и нажмите «Старт».`,
        kb([[{ text: '📦 Открыть бот для клиентов', url: `https://t.me/${cb}` }], [{ text: '👷 Я сотрудник', callback_data: 'staff' }]]));
    }
    return handleClient(msg); // не сотрудник — значит клиент
  }
  if (text === '/logout') {
    await pool.query('DELETE FROM staff_telegram WHERE chat_id=$1', [chat]);
    await tg('deleteMyCommands', { scope: { type: 'chat', chat_id: chat } }).catch(() => {});
    return send(chat, 'Вы вышли. Чтобы войти снова, нажмите /start.');
  }
  if (text === '/branch') return link.role === 'owner' ? askBranch(chat) : send(chat, `Ваш филиал: ${esc(link.branch || '—')}. Он задаётся на сайте.`);
  if (!link.branch_id) return askBranch(chat);

  if (text === CPW_BTN || text === '/clientpass') {
    if (!canImport(link)) return send(chat, '⚠️ Задавать пароль клиенту может главный администратор или администратор филиала.', staffKb(link));
    asking.delete(chat); cpwState.set(chat, { client: null, t: Date.now() });
    return send(chat, '🔑 <b>Пароль клиента.</b>\nПришлите код клиента (EXPO208) или его телефон. Отменить: /cancel');
  }
  const cpw = cpwState.get(chat);
  if (cpw) {
    // другая кнопка, команда, фото или 10 минут тишины отменяют ввод пароля
    if (text && !text.startsWith('/') && !['📤 Выдача', '📥 Приёмка', IMPORT_BTN].includes(text) && Date.now() - cpw.t < 10 * 60e3 && canImport(link)) return clientPassword(msg, link, cpw, text);
    cpwState.delete(chat);
    if (text === '/cancel') return send(chat, 'Отменено, пароль клиента не изменён.', staffKb(link));
  }

  const ask = asking.get(chat);
  if (ask && text && !text.startsWith('/') && !['📤 Выдача', '📥 Приёмка', IMPORT_BTN].includes(text) && mode.get(chat) !== 'issue') return handleInput(msg, link, ask, text);
  asking.delete(chat);
  if (text === '📤 Выдача' || text === '/issue') {
    mode.set(chat, 'issue'); issues.delete(chat);
    return send(chat, '📤 <b>Режим выдачи.</b>\nПришлите код клиента (EXPO208), его телефон или фото наклейки любого его товара. Затем сканируйте все его товары: фото наклейки или трек-код текстом.', staffKb(link));
  }
  if (text === '📥 Приёмка' || text === '/receive') {
    mode.set(chat, 'receive'); issues.delete(chat);
    return send(chat, '📥 <b>Режим приёмки.</b> Пришлите фото накладной или <code>трек-код код-клиента</code>.', staffKb(link));
  }
  if (text === IMPORT_BTN || text === '/import') {
    if (!canImport(link)) return send(chat, '⚠️ Загружать файл из Китая может главный администратор или администратор филиала.', staffKb(link));
    mode.set(chat, 'import'); issues.delete(chat);
    return send(chat, '📄 <b>Загрузка треков из Китая.</b>\nПришлите файл <b>.xlsx</b> (скрепка 📎 → Файл). Трек-коды из первой колонки загрузятся как «В пути», трек-коды, которые клиенты добавили сами, тоже станут «В пути».\n\nЧтобы вернуться к приёмке, нажмите «📥 Приёмка».', staffKb(link));
  }
  if (isExcel(msg.document)) return handleImportFile(msg, link);
  if (mode.get(chat) === 'import' && (msg.document || (text && !text.startsWith('/')))) return send(chat, '📄 Жду файл из Китая в формате <b>.xlsx</b>. Чтобы вернуться к приёмке, нажмите «📥 Приёмка».', staffKb(link));
  const photo = msg.photo?.length ? msg.photo[msg.photo.length - 1].file_id
    : msg.document && /^image\//.test(msg.document.mime_type || '') ? msg.document.file_id : null;
  if (mode.get(chat) === 'issue') {
    if (photo) return issuePhoto(msg, link, photo);
    if (text && !text.startsWith('/')) return issueText(msg, link, text);
    return issueStatus(chat, link);
  }
  if (photo) return handlePhoto(msg, link, photo);

  const m = text.match(/^(\S{4,40})\s+(?:EXP[OО0]?\s*)?(\d{1,4})$/i);
  if (m) return handleManual(msg, link, m[1].toUpperCase(), m[2]);
  return help(chat, link);
}

// ---------- отдельный бот для клиентов ----------
// Токен клиентского бота главный администратор вводит на сайте («Telegram» → «Бот для клиентов»).
// Основной бот следит за ним и запускает/перезапускает клиентского бота как дочерний процесс.
async function clientBotName() {
  const { rows } = await pool.query("SELECT key,value FROM app_settings WHERE key IN ('telegram_client_token','telegram_client_bot_username')");
  const s = Object.fromEntries(rows.map((x) => [x.key, x.value]));
  return s.telegram_client_token && s.telegram_client_bot_username ? s.telegram_client_bot_username : null;
}
let child = null, childToken = '';
function startChild(token) {
  const { spawn } = require('child_process');
  child = spawn(process.execPath, [__filename], { stdio: 'inherit', env: { ...process.env, TELEGRAM_TOKEN: token, TELEGRAM_TOKEN_FILE: '', BOT_MODE: 'client',
    BOT_LOCK_PORT: String(Number(process.env.BOT_LOCK_PORT || 8101) + 1) } });
  const me = child;
  me.on('exit', (code) => {
    if (child === me) child = null;
    // неверный токен (код 3) не перезапускаем, пока на сайте не введут новый; остальные сбои — через 15 секунд
    if (code && code !== 3) errors.log({ source: 'bot', title: `Бот для клиентов остановился с ошибкой (код ${code})`, details: 'Перезапускаю через 15 секунд' });
    if (code !== 3 && childToken === token) setTimeout(() => { if (!child && childToken === token) startChild(token); }, 15000);
  });
}
async function superviseClientBot() {
  const stop = () => { if (child) child.kill(); };
  process.on('exit', stop);
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stop(); process.exit(0); });
  for (;;) {
    try {
      const t = (await pool.query("SELECT value FROM app_settings WHERE key='telegram_client_token'")).rows[0]?.value || '';
      if (t !== childToken) {
        childToken = t;
        if (child) { child.kill(); child = null; await sleep(1500); }
        if (t) { console.log('Запускаю бот для клиентов…'); startChild(t); }
      }
    } catch (e) { console.error('Бот для клиентов:', e.message); }
    await sleep(15000);
  }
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
  // при старте сеть до Telegram бывает недоступна несколько секунд (перезапуск при выкатке) — повторяем, а не падаем
  let me;
  for (let i = 1; ; i++) {
    try { me = await tg('getMe'); break; } catch (e) {
      if (e.code && e.code !== 429 && e.code < 500) throw e; // неверный токен и т.п. — это настоящая ошибка
      if (i === 10) errors.log({ source: 'bot', title: `Бот: нет связи с Telegram при запуске уже ~2 мин (${e.message}), продолжаю попытки`, details: e.stack });
      await sleep(Math.min(30000, 2000 * i));
    }
  }
  await setSetting(KEY + '_username', me.username);
  if (MODE === 'client') await pool.query("DELETE FROM app_settings WHERE key='telegram_client_bot_error'");
  // команды для всех (клиенты) и отдельно для сотрудников — в их чатах
  await tg('setMyCommands', { commands: [
    { command: 'start', description: 'Подключить уведомления / помощь' },
    { command: 'my', description: 'Мои посылки: в пути и на складе в Астане' },
    { command: 'history', description: 'Выданные посылки за 3 месяца' },
    { command: 'track', description: 'Статус посылки по трек-номеру' },
    { command: 'password', description: 'Новый пароль от кабинета' },
    { command: 'idea', description: 'Предложение по улучшению' },
  ] }).catch(() => {});
  if (MODE === 'main') for (const s of (await pool.query('SELECT chat_id FROM staff_telegram')).rows) {
    await tg('setMyCommands', { commands: STAFF_CMDS, scope: { type: 'chat', chat_id: Number(s.chat_id) } }).catch(() => {});
  }
  console.log(`Telegram-бот @${me.username} запущен. Сайт: ${SITE}`);
  outboxLoop();
  autoLoop();
  if (MODE === 'main') reportBotLoop();
  if (MODE === 'main') require('./devbot').create(pool)(); // бот доработок: баги и идеи → подтверждение владельца → GitHub
  if (MODE === 'main') superviseClientBot();
  else setInterval(() => { if (process.ppid === 1) process.exit(0); }, 10000); // основной бот остановлен — останавливаемся и мы

  let offset = 0;
  const queues = new Map();
  for (;;) {
    let updates;
    try {
      updates = await tg('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] });
    } catch (e) {
      if (e.code === 409) console.log('Этот бот уже запущен в другом окне или на другом компьютере. Жду 30 секунд…');
      else if (e.code === 401) {
        if (MODE === 'client') { await setSetting('telegram_client_bot_error', 'Telegram не принял токен бота для клиентов'); console.log('Токен клиентского бота неверный.'); process.exit(3); }
        console.log('Токен бота неверный. Запустите set-telegram-token.cmd заново.'); process.exit(1);
      }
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
          errors.log({ source: 'bot', title: `${MODE === 'client' ? 'Бот для клиентов' : 'Бот сотрудников'}: ${e.message}`, details: e.stack,
            ctx: { chat, text: String(u.message?.text || u.callback_query?.data || (u.message?.photo ? '[фото]' : '')).slice(0, 100) } });
          send(chat, '⚠️ Что-то пошло не так. Попробуйте ещё раз.').catch(() => {});
        }
      };
      const next = (queues.get(chat) || Promise.resolve()).then(run);
      queues.set(chat, next);
      next.then(() => { if (queues.get(chat) === next) queues.delete(chat); });
    }
  }
}

process.on('unhandledRejection', (e) => { console.error(e); errors.log({ source: 'bot', title: `Бот: необработанная ошибка: ${e?.message || e}`, details: e?.stack }); });
main().catch(async (e) => { console.error(e); await errors.log({ source: 'bot', title: `Бот не запустился: ${e.message}`, details: e.stack }); process.exit(1); });
