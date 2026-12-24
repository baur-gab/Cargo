// Бот доработок: тестировщик пишет баг или идею (текст, скрин), владелец подтверждает «✅ В работу» или «❌ Отклонить».
// Подтверждённая задача уходит в приватный репозиторий GitHub (issue), если он задан на сайте; когда задачу закрывают
// (сделано и выкачено), бот пишет автору и владельцу «готово». Без GitHub владелец получает текст, чтобы переслать вручную.
// Ошибки системы (журнал error_log) бот присылает владельцу сам, такими же задачами с теми же кнопками.
// Токен бота и GitHub хранятся только в базе на сервере (вводятся на сайте), в код и в чат не попадают.

const API = (process.env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/+$/, '');
const GH = (process.env.GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ST = { new: '🕓 ждёт подтверждения', approved: '🛠 в работе', rejected: '❌ отклонена', done: '✅ готово' };

const ERR_PER_HOUR = 10; // не засыпать владельца, если сломалось сразу многое: остальное придёт позже

function create(pool) {
  const errors = require('../server/errors');
  const getS = async () => Object.fromEntries((await pool.query("SELECT key,value FROM app_settings WHERE key LIKE 'dev\\_%'")).rows.map((x) => [x.key, x.value]));
  const setS = (k, v) => pool.query('INSERT INTO app_settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [k, v]);
  const testers = (s) => { try { return JSON.parse(s.dev_testers || '[]'); } catch { return []; } };

  async function bot(token, method, body = {}) {
    const res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
    });
    const j = await res.json().catch(() => ({}));
    if (!j.ok) { const e = new Error(j.description || `Telegram ${method}: ${res.status}`); e.code = j.error_code; throw e; }
    return j.result;
  }
  async function gh(s, method, path, body) {
    const res = await fetch(`${GH}/repos/${s.dev_gh_repo}${path}`, {
      method, headers: { authorization: `Bearer ${s.dev_gh_token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'expo-cargo-devbot' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`GitHub ${res.status}: ${j.message || ''}`);
    return j;
  }
  const who = (from, chat) => ([from?.first_name, from?.last_name].filter(Boolean).join(' ') + (from?.username ? ` (@${from.username})` : '')).trim() || String(chat);
  const firstLine = (t) => (String(t || '').split('\n').find((x) => x.trim()) || 'Скриншот без описания').trim().slice(0, 90);

  // подтверждённая задача → issue в приватном репозитории (скрины кладём файлами в tasks/)
  async function toGithub(s, token, t) {
    const pics = [];
    for (const [i, fid] of (t.photos || []).entries()) {
      const f = await bot(token, 'getFile', { file_id: fid });
      const r = await fetch(`${API}/file/bot${token}/${f.file_path}`, { signal: AbortSignal.timeout(60000) });
      if (!r.ok) continue;
      const path = `tasks/${t.id}-${i + 1}.jpg`;
      await gh(s, 'PUT', `/contents/${path}`, { message: `Задача ${t.id}: скрин ${i + 1}`, content: Buffer.from(await r.arrayBuffer()).toString('base64') });
      pics.push(path);
    }
    const body = `${t.text || '(без текста)'}\n\n---\nАвтор: ${t.author_name}\nЗадача в боте: #${t.id}, подтверждена владельцем ${new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Almaty' })}`
      + (pics.length ? `\n\nСкрины:\n${pics.map((p) => `- ${p}`).join('\n')}` : '');
    const issue = await gh(s, 'POST', '/issues', { title: `#${t.id} ${firstLine(t.text)}`, body });
    await pool.query('UPDATE dev_tasks SET issue_number=$2, issue_url=$3 WHERE id=$1', [t.id, issue.number, issue.html_url]);
    return issue;
  }

  async function sendTask(token, chat, t) {
    const head = `🆕 <b>Задача #${t.id}</b> от ${esc(t.author_name)}\n\n${esc(t.text || '(только скрин)')}`;
    const ph = t.photos || [];
    if (ph.length === 1) await bot(token, 'sendPhoto', { chat_id: chat, photo: ph[0] }).catch(() => {});
    else if (ph.length > 1) await bot(token, 'sendMediaGroup', { chat_id: chat, media: ph.slice(0, 10).map((p) => ({ type: 'photo', media: p })) }).catch(() => {});
    const m = await bot(token, 'sendMessage', { chat_id: chat, text: head, parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: '✅ В работу', callback_data: `dv:a:${t.id}` }, { text: '❌ Отклонить', callback_data: `dv:r:${t.id}` }]] } });
    await pool.query('UPDATE dev_tasks SET owner_msg_id=$2 WHERE id=$1', [t.id, m.message_id]);
  }

  async function onCallback(s, token, q) {
    const answer = (text) => bot(token, 'answerCallbackQuery', { callback_query_id: q.id, text }).catch(() => {});
    const m = String(q.data || '').match(/^dv:([ar]):(\d+)$/);
    if (!m) return answer('');
    if (String(q.message?.chat?.id) !== String(s.dev_owner_chat)) return answer('Подтверждать задачи может только владелец');
    const t = (await pool.query("UPDATE dev_tasks SET status=$2, decided_at=now() WHERE id=$1 AND status='new' RETURNING *", [Number(m[2]), m[1] === 'a' ? 'approved' : 'rejected'])).rows[0];
    if (!t) return answer('Эта задача уже решена');
    const ok = m[1] === 'a';
    let tail = ok ? '\n\n🛠 <b>Взята в работу</b>' : '\n\n❌ <b>Отклонена</b>';
    if (ok && s.dev_gh_repo && s.dev_gh_token) {
      try { const i = await toGithub(s, token, t); tail += ` · передана Claude (задача GitHub №${i.number})`; }
      catch (e) { tail += `\n⚠️ Не удалось передать в GitHub: ${esc(e.message)}. Перешлите эту задачу в чат проекта вручную.`; }
    } else if (ok) tail += '\nGitHub на сайте не задан: перешлите эту задачу в чат проекта.';
    await bot(token, 'editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, text: `<b>Задача #${t.id}</b> от ${esc(t.author_name)}\n\n${esc(t.text || '(только скрин)')}${tail}`, parse_mode: 'HTML' }).catch(() => {});
    await answer(ok ? 'В работу' : 'Отклонена');
    if (String(t.author_chat) !== String(s.dev_owner_chat)) {
      await bot(token, 'sendMessage', { chat_id: t.author_chat, text: ok ? `🛠 Задачу #${t.id} подтвердили и взяли в работу. Когда будет готово, напишу.` : `❌ Задачу #${t.id} отклонили.` }).catch(() => {});
    }
  }

  async function onMessage(s, token, msg) {
    const chat = msg.chat.id, text = (msg.text || msg.caption || '').trim();
    const reply = (t, extra = {}) => bot(token, 'sendMessage', { chat_id: chat, text: t, parse_mode: 'HTML', ...extra }).catch(() => {});
    const st = text.match(/^\/start\s+([ot])([A-Za-z0-9_-]{6,})$/);
    if (st) {
      const [tok, at] = String(s[st[1] === 'o' ? 'dev_link_owner' : 'dev_link_tester'] || '').split('|');
      if (!tok || tok !== st[2] || Date.now() - Number(at) > 24 * 3600e3) return reply('Ссылка устарела. Попросите новую на сайте: «Telegram» → «Бот доработок».');
      const name = who(msg.from, chat);
      if (st[1] === 'o') {
        await setS('dev_owner_chat', String(chat)); await setS('dev_owner_name', name);
        await pool.query("DELETE FROM app_settings WHERE key='dev_link_owner'");
        return reply('✅ Вы подключены как владелец. Сюда будут приходить баги и доработки с кнопками «✅ В работу» и «❌ Отклонить». Свои задачи тоже можно писать сюда.');
      }
      const list = testers(s).filter((x) => String(x.chat) !== String(chat));
      list.push({ chat, name });
      await setS('dev_testers', JSON.stringify(list));
      await pool.query("DELETE FROM app_settings WHERE key='dev_link_tester'");
      return reply('✅ Вы подключены. Нашли баг или есть идея, что доработать? Просто напишите сюда, можно со скриншотом. Задача уйдёт в работу после подтверждения владельца.');
    }
    const isOwner = String(chat) === String(s.dev_owner_chat);
    if (!isOwner && !testers(s).some((x) => String(x.chat) === String(chat))) return reply('Это бот доработок Expo Cargo AST. Подключиться можно только по ссылке с сайта.');
    if (/^\/(start|help)$/.test(text)) return reply('Напишите, что сломалось или что доработать: одной задачей в одном сообщении, можно со скриншотом.\n/list — последние задачи и их статус');
    if (text === '/list') {
      const { rows } = await pool.query(`SELECT id,text,status FROM dev_tasks ${isOwner ? '' : 'WHERE author_chat=$1'} ORDER BY id DESC LIMIT 15`, isOwner ? [] : [chat]);
      return reply(rows.length ? rows.map((t) => `#${t.id} ${ST[t.status] || t.status}\n${esc(firstLine(t.text))}`).join('\n\n') : 'Задач пока нет.');
    }
    const photo = msg.photo?.length ? msg.photo[msg.photo.length - 1].file_id : msg.document?.mime_type?.startsWith('image/') ? msg.document.file_id : null;
    if (!text && !photo) return reply('Пришлите текст или скриншот.');
    if (/^\//.test(text)) return reply('Такой команды нет. /list — мои задачи.');
    // несколько скринов одним альбомом — это одна задача
    if (msg.media_group_id) {
      const u = await pool.query(`UPDATE dev_tasks SET photos=array_append(photos,$3), text=CASE WHEN text='' THEN $4 ELSE text END
        WHERE author_chat=$1 AND media_group=$2 AND NOT notified RETURNING id`, [chat, msg.media_group_id, photo, text]);
      if (u.rowCount) return;
    }
    const t = (await pool.query(`INSERT INTO dev_tasks (author_chat,author_name,text,photos,media_group) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [chat, who(msg.from, chat), text, photo ? [photo] : [], msg.media_group_id || null])).rows[0];
    await reply(isOwner ? `Задача #${t.id} записана, подтвердите её кнопкой ниже.` : `Принято, задача #${t.id}. Отправил владельцу на подтверждение.`);
  }

  // новая ошибка системы → задача. Одна ошибка — одна задача: повторы копятся счётчиком в журнале и не присылаются.
  // Отклонённая ошибка больше не приходит; после «готово» запись закрывается, и если ошибка вернётся, придёт новая задача
  async function errorTasks(s) {
    if (!s.dev_owner_chat) return;
    const { rows } = await pool.query(
      `SELECT e.* FROM error_log e WHERE e.resolved_at IS NULL AND e.last_at > $1::timestamptz
          AND NOT EXISTS (SELECT 1 FROM dev_tasks t WHERE t.error_id=e.id)
        ORDER BY e.id LIMIT GREATEST(0, $2 - (SELECT count(*)::int FROM dev_tasks WHERE error_id IS NOT NULL AND created_at > now() - interval '1 hour'))`,
      [s.dev_errors_since || '-infinity', ERR_PER_HOUR]);
    for (const e of rows) {
      const when = new Date(e.last_at).toLocaleString('ru-RU', { timeZone: 'Asia/Almaty' });
      const text = `${e.level === 'warn' ? 'Предупреждение' : 'Ошибка'} (${errors.SOURCES[e.source] || e.source}): ${e.title}\n\nКогда: ${when}${e.count > 1 ? `, всего раз: ${e.count}` : ''}\nВ журнале «Ошибки»: №${e.id}`
        + (e.details ? `\n\n${String(e.details).slice(0, 1500)}` : '');
      await pool.query(`INSERT INTO dev_tasks (author_chat,author_name,text,error_id) VALUES ($1,'🚨 Система',$2,$3) ON CONFLICT DO NOTHING`, [s.dev_owner_chat, text, e.id]);
      await pool.query('UPDATE error_log SET notified_at=now(), notified_count=count WHERE id=$1', [e.id]);
    }
  }

  // сайт перестал отвечать, а бот работает: записываем в журнал (следим, только если сайт до этого хоть раз ответил)
  const site = { at: 0, seen: false, fails: 0 };
  async function checkSite() {
    if (Date.now() - site.at < 60e3) return;
    site.at = Date.now();
    const ok = await fetch(`${(process.env.SITE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '')}/icon.svg`, { signal: AbortSignal.timeout(15000) }).then((r) => r.ok, () => false);
    if (ok) { site.seen = true; site.fails = 0; return; }
    if (site.seen && ++site.fails === 3) await errors.log({ source: 'site', title: 'Сайт не отвечает больше 2 минут', details: 'Бот доработок не смог открыть сайт три раза подряд' });
  }

  // новые задачи отправляем владельцу через пару секунд, чтобы альбом скринов успел собраться
  async function notifyNew(s, token) {
    if (!s.dev_owner_chat) return;
    const { rows } = await pool.query("SELECT * FROM dev_tasks WHERE NOT notified AND status='new' AND created_at < now() - interval '3 seconds' ORDER BY id LIMIT 5");
    for (const t of rows) {
      await pool.query('UPDATE dev_tasks SET notified=true WHERE id=$1', [t.id]);
      await sendTask(token, s.dev_owner_chat, t).catch((e) => console.error('Бот доработок:', e.message));
    }
  }

  // задача закрыта в GitHub (сделано и выкачено) → «готово» автору и владельцу, с последним комментарием
  let lastDone = 0;
  async function checkDone(s, token) {
    if (!s.dev_gh_repo || !s.dev_gh_token || Date.now() - lastDone < 3 * 60e3) return;
    lastDone = Date.now();
    const { rows } = await pool.query("SELECT * FROM dev_tasks WHERE status='approved' AND issue_number IS NOT NULL ORDER BY id LIMIT 30");
    for (const t of rows) {
      const i = await gh(s, 'GET', `/issues/${t.issue_number}`).catch(() => null);
      if (!i || i.state !== 'closed') continue;
      const cm = i.comments ? await gh(s, 'GET', `/issues/${t.issue_number}/comments?per_page=100`).catch(() => []) : [];
      const note = (cm[cm.length - 1]?.body || '').replace(/\n*---\n_Generated by[\s\S]*$/, '').trim().slice(0, 1500);
      const rejected = i.state_reason === 'not_planned';
      if (t.error_id && !rejected) await pool.query('UPDATE error_log SET resolved_at=now() WHERE id=$1 AND resolved_at IS NULL', [t.error_id]);
      await pool.query('UPDATE dev_tasks SET status=$2, done_at=now() WHERE id=$1', [t.id, rejected ? 'rejected' : 'done']);
      const txt = `${rejected ? '⚠️ Задачу не стали делать' : '✅ Готово'}: <b>#${t.id}</b> ${esc(firstLine(t.text))}${note ? `\n\n${esc(note)}` : ''}`;
      for (const c of new Set([String(s.dev_owner_chat || ''), String(t.author_chat)].filter(Boolean))) {
        await bot(token, 'sendMessage', { chat_id: c, text: txt, parse_mode: 'HTML', disable_web_page_preview: true }).catch(() => {});
      }
    }
  }

  async function tick() {
    const s = await getS();
    const token = s.dev_bot_token;
    if (!token || s.dev_bot_error) return;
    let ups;
    try { ups = await bot(token, 'getUpdates', { offset: Number(s.dev_bot_offset || 0), timeout: 0, allowed_updates: ['message', 'callback_query'] }); }
    catch (e) {
      if (e.code === 401) await setS('dev_bot_error', 'Telegram не принял токен бота доработок');
      else if (e.code !== 409) console.error('Бот доработок:', e.message);
      return;
    }
    for (const u of ups) {
      await setS('dev_bot_offset', String(u.update_id + 1));
      try {
        if (u.callback_query) await onCallback(await getS(), token, u.callback_query);
        else if (u.message?.chat?.type === 'private') await onMessage(await getS(), token, u.message);
      } catch (e) { console.error('Бот доработок:', e.message); }
    }
    await checkSite();
    await errorTasks(s);
    await notifyNew(s, token);
    await checkDone(s, token).catch((e) => console.error('Бот доработок, GitHub:', e.message));
  }

  return async function loop() {
    for (;;) {
      try { await tick(); } catch (e) { console.error('Бот доработок:', e.message); }
      await sleep(3000);
    }
  };
}

module.exports = { create };
