'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Number(n ?? 0).toLocaleString('ru-RU');
const dt = (d) => (d ? new Date(d).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const dd = (d) => (d ? new Date(d).toLocaleDateString('ru-RU') : '—');
const kg = (n) => Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 3 }) + ' кг';
const ST = { in_transit: ['В пути', 'in'], on_stock: ['На складе', 'wr'], issued: ['Выдано', 'ok'] };
const stTag = (s) => `<span class="tag ${ST[s][1]}">${ST[s][0]}</span>`;

// тема: светлая (по умолчанию) или тёмная «стеклянная»; выбор хранится в браузере
const setTheme = (t) => { document.documentElement.dataset.theme = t; localStorage.setItem('theme', t); const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t === 'dark' ? '#0b0d1a' : '#16296b'; };
setTheme(localStorage.getItem('theme') === 'dark' ? 'dark' : 'light');
const S = { token: localStorage.getItem('tok'), user: JSON.parse(localStorage.getItem('usr') || 'null'), branches: [], days: 30 };

async function api(method, path, body, isForm) {
  const r = await fetch('/api' + path, {
    method, headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && S.token) { logout(); throw Object.assign(new Error('Требуется вход'), j); }
  if (!r.ok) throw Object.assign(new Error(j.message || 'Ошибка'), j);
  return j;
}
function logout() { localStorage.removeItem('tok'); localStorage.removeItem('usr'); S.token = null; S.user = null; render(); }
const msg = (el, text, kind = 'er') => { el.innerHTML = text ? `<div class="msg ${kind}" role="alert">${esc(text)}</div>` : ''; };
const act = (fn) => async (e) => { try { await fn(e); } catch (err) { console.error(err); } };

// ---------- иконки ----------
const I = {
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4M10 10h4v4h-4z"/>',
  home: '<path d="M3 11l9-8 9 8v10h-6v-6H9v6H3z"/>', users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6M16 4.5a3.5 3.5 0 010 7M18 14c2.2.6 3.5 2.6 3.5 5"/>',
  pin: '<path d="M12 21s7-6.2 7-11.5A7 7 0 005 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>', up: '<path d="M7 18a4.5 4.5 0 01-.5-9A6 6 0 0118 10a4 4 0 010 8h-2M12 20v-8m-3 3l3-3 3 3"/>',
  box: '<path d="M12 3l8.5 4.5v9L12 21l-8.5-4.5v-9z M3.5 7.5L12 12l8.5-4.5M12 12v9"/>', search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.5-4.5"/>',
  scale: '<path d="M5 21h14M12 3v18M5 7h14M5 7l-3 7a3 3 0 006 0zM19 7l-3 7a3 3 0 006 0z"/>', store: '<path d="M3 9l2-5h14l2 5M4 9v11h16V9M9 20v-6h6v6"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/>', hist: '<path d="M3 12a9 9 0 109-9 9 9 0 00-7 3.5M3 4v4h4M12 7v5l3 2"/>',
  photo: '<rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="12" cy="12.5" r="3.5"/><path d="M8 5l1.5-2h5L16 5"/>',
  tg: '<path d="M21 4L3 11l6 2 2 6 3-4 5 4z"/>', chat: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>', bug: '<rect x="7" y="7" width="10" height="13" rx="5"/><path d="M12 11v9M7 12H3M21 12h-4M7 17l-3 2M17 17l3 2M7 8L4 5M17 8l3-3M9.5 7a2.5 2.5 0 015 0"/>', money: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.8"/><path d="M6 9.5v5M18 9.5v5"/>', chart: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>', gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
};
const ico = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${I[n]}</svg>`;

// ---------- навигация ----------
const NAV = [
  ['', 'Обзор', 'home', ['owner', 'branch_admin', 'warehouse']],
  ['clients', 'Клиенты', 'users', ['owner', 'branch_admin', 'warehouse']],
  ['staff', 'Сотрудники', 'users', ['owner', 'branch_admin']],
  ['imports', 'Импорт отправлений', 'up', ['owner', 'branch_admin']],
  ['receive', 'Приёмка', 'box', ['owner', 'branch_admin', 'warehouse']],
  ['voice', 'Голосовая приёмка (бета)', 'box', ['owner', 'branch_admin', 'warehouse']],
  ['parcels', 'Все трек-коды', 'search', ['owner', 'branch_admin', 'warehouse']],
  ['weighing', 'Взвешивание', 'scale', ['owner', 'branch_admin', 'warehouse']],
  ['issue', 'Выдача товаров', 'check', ['owner', 'branch_admin', 'warehouse']],
  ['audit', 'История операций', 'hist', ['owner', 'branch_admin']],
  ['photos', 'Фото накладных', 'photo', ['owner']],
  ['-'],
  ['telegram', 'Telegram', 'tg', ['owner', 'branch_admin']],
  ['feedback', 'Отзывы клиентов', 'chat', ['owner', 'branch_admin']],
  ['reports', 'Отчёты', 'chart', ['owner', 'branch_admin']],
  ['finance', 'Финансы', 'money', ['owner', 'branch_admin']],
  ['settings', 'Настройки', 'gear', ['owner']],
  ['errors', 'Ошибки', 'bug', ['owner']],
  ['server', 'Сервер', 'cpu', ['owner']],
];
const route = () => (location.hash.replace(/^#\/?/, '') || '').split('?')[0];

function render() {
  document.querySelectorAll('dialog[open]').forEach((d) => d.close()); // при переходе в другой раздел окна закрываются
  const app = $('#app');
  if (!S.token) return loginView(app);
  const cur = route();
  const items = NAV.filter((n) => n[0] === '-' || n[3].includes(S.user.role));
  app.innerHTML = `<div class="layout">
    <aside class="side" id="side"><div class="brand"><img src="/icon.svg" alt="">EXPO<br>CARGO AST</div>
      <nav class="nav" aria-label="Разделы">${items.map((n) => n[0] === '-' ? '<hr>' : `<a href="#/${n[0]}" class="${cur === n[0] ? 'on' : ''}">${ico(n[2])}${n[1]}</a>`).join('')}</nav>
      <div class="sidefoot"><b>Техподдержка</b><br><a href="tel:+77756879197" style="color:inherit">8 775 687 91 97</a><button class="btn" id="sup" type="button" style="width:100%;margin-top:8px;min-height:38px">Обратиться</button></div></aside><div class="scrim" id="scrim"></div>
    <div class="main"><header class="top"><button class="menu-btn" id="menu" aria-label="Меню">☰</button><div><h1 id="h1"></h1><div class="sub" id="sub"></div></div><div class="sp"></div>
      <div id="topctl" class="row"></div>
      ${['owner', 'branch_admin', 'warehouse'].includes(S.user.role) ? '<button class="btn sec theme-btn vc-btn" id="vcb" type="button" aria-label="Голосовые команды" title="Голосовые команды: «приёмка 85», «выдача 85»">🎙</button>' : ''}
      <button class="btn sec theme-btn" id="thm" type="button" aria-label="Сменить тему" title="Светлая / тёмная тема"></button>
      <div class="chip user"><span class="avatar">${esc(S.user.name[0])}</span><span><b>${esc(S.user.name)}</b><br><small style="color:var(--mut)">${{ owner: 'Главный администратор', branch_admin: 'Администратор филиала', warehouse: 'Сотрудник' }[S.user.role]}</small></span>
      <button class="btn sec" id="out" style="min-height:36px;padding:0 10px">Выйти</button></div></header>
      <main class="content" id="view"></main></div></div>`;
  $('#menu').onclick = () => $('#side').classList.toggle('open');
  $('#scrim').onclick = () => $('#side').classList.remove('open');
  $('#side').onclick = (e) => { if (e.target.closest('a') || e.target === $('#side')) $('#side').classList.remove('open'); };
  $('#out').onclick = logout;
  const thIco = () => { $('#thm').textContent = document.documentElement.dataset.theme === 'dark' ? '☀️' : '🌙'; };
  thIco();
  $('#thm').onclick = () => { setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); thIco(); };
  $('#sup').onclick = supportDialog;
  if ($('#vcb')) $('#vcb').onclick = () => { VC.set(!VC.on); };
  VC.sync();
  const v = VIEWS[cur] || VIEWS[''];
  const vw = $('#view'); vw.classList.remove('vin'); void vw.offsetWidth; vw.classList.add('vin'); // плавное появление раздела
  Promise.resolve(v(vw)).catch((e) => { $('#view').innerHTML = `<div class="msg er">${esc(e.message)}</div>`; });
}
// ---------- голосовые команды на любой странице админки: «приёмка 85», «выдача 85» ----------
// Включаются кнопкой 🎙 в шапке (запоминается в браузере). Браузер слушает микрофон только пока открыта эта вкладка.
// На странице «Голосовая приёмка» слушает сама страница, общий слушатель там выключается.
const VC = {
  on: localStorage.getItem('voiceCmd') === '1', rec: null,
  SR: window.SpeechRecognition || window.webkitSpeechRecognition,
  set(v) {
    if (v && !this.SR) { alert('Голосовые команды работают в Google Chrome (на компьютере или Android).'); return; }
    this.on = v; localStorage.setItem('voiceCmd', v ? '1' : '0'); this.sync();
    if (v) this.toast('🎙 Слушаю команды: «приёмка 85» или «выдача 85»');
  },
  sync() {
    const b = $('#vcb'); if (b) { b.classList.toggle('on', this.on); b.title = this.on ? 'Голосовые команды включены (нажмите, чтобы выключить)' : 'Голосовые команды: «приёмка 85», «выдача 85»'; }
    if (this.on && route() !== 'voice' && S.token) this.start(); else this.stop();
  },
  stop() { if (this.rec) { const r = this.rec; this.rec = null; r.onend = r.onresult = r.onerror = null; try { r.abort(); } catch {} } },
  start() {
    if (this.rec || !this.SR) return;
    const r = new this.SR(); r.lang = 'ru-RU'; r.continuous = true; r.interimResults = false; r.maxAlternatives = 5;
    r.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) this.cmd([...e.results[i]].map((a) => a.transcript)); };
    r.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { this.set(false); this.toast('Нет доступа к микрофону. Разрешите микрофон для сайта в настройках браузера.', true); } };
    r.onend = () => { if (this.rec === r) { this.rec = null; setTimeout(() => this.sync(), 300); } }; // Chrome сам останавливает распознавание после паузы — перезапускаем
    this.rec = r; try { r.start(); } catch { this.rec = null; }
  },
  cmd(alts) {
    const IN = /(^|\s)(при[её]м|прин[яи])/i, OUT = /(^|\s)выда/i;
    const hit = alts.find((a) => (IN.test(a) || OUT.test(a)) && voiceNumber(a) != null);
    if (!hit) return;
    const n = voiceNumber(hit), out = OUT.test(hit);
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(`${out ? 'Выдача' : 'Приёмка'} ${n}`); u.lang = 'ru-RU'; speechSynthesis.speak(u); } catch {}
    this.toast(`🎙 ${out ? 'Выдача' : 'Приёмка'} EXPO${n}`);
    sessionStorage.setItem(out ? 'issueQ' : 'voiceFixed', String(n));
    const to = out ? '#/issue' : '#/voice';
    if (location.hash === to) render(); else location.hash = to;
  },
  toast(text, bad) {
    let t = $('#vct'); if (!t) { document.body.insertAdjacentHTML('beforeend', '<div id="vct" class="vc-toast" role="status"></div>'); t = $('#vct'); }
    t.textContent = text; t.classList.toggle('bad', !!bad); t.classList.add('show'); clearTimeout(this.tt); this.tt = setTimeout(() => t.classList.remove('show'), 3500);
  },
};
// техподдержка: «Обратиться» → баг или доработка
function supportDialog() {
  let dlg = $('#sdlg'); if (dlg) dlg.remove();
  document.body.insertAdjacentHTML('beforeend', `<dialog id="sdlg" class="dlg"><div class="list" id="sb">
    <div class="row" style="justify-content:space-between"><h3 style="margin:0">Техподдержка</h3><button class="btn sec" type="button" id="sx" style="min-height:36px" aria-label="Закрыть">✕</button></div>
    <div id="sc" class="list"><button class="btn" type="button" data-s="bug" style="min-height:52px">🐞 Вы обнаружили баг?</button><button class="btn sec" type="button" data-s="dev" style="min-height:52px">🛠 Вы хотите доработку?</button></div></div></dialog>`);
  dlg = $('#sdlg');
  const ans = { bug: 'Обратитесь сами знаете к кому 😉', dev: 'Обратитесь сами знаете к кому с вискарём 🥃)' };
  dlg.querySelectorAll('[data-s]').forEach((b) => (b.onclick = () => {
    $('#sc').innerHTML = `<div class="msg ok" style="font-size:18px;text-align:center;padding:22px">${ans[b.dataset.s]}</div><button class="btn sec" type="button" id="sok">Понятно</button>`;
    $('#sok').onclick = () => dlg.close();
  }));
  $('#sx').onclick = () => dlg.close();
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}
const head = (t, s = '') => { $('#h1').textContent = t; $('#sub').textContent = s; document.title = t + ' · EXPO CARGO AST'; };
window.addEventListener('hashchange', render);
// ошибки JavaScript на странице отправляем в журнал ошибок (не больше 5 за загрузку страницы)
let jsErrs = 0;
function reportJsError(message, stack) {
  if (!S.token || jsErrs++ >= 5 || !message) return;
  fetch('/api/errors/report', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + S.token },
    body: JSON.stringify({ message: String(message).slice(0, 300), stack: String(stack || '').slice(0, 2500), page: location.hash || '#/' }) }).catch(() => {});
}
window.addEventListener('error', (e) => { if (e.message) reportJsError(e.message, e.error?.stack || `${e.filename}:${e.lineno}:${e.colno}`); });
window.addEventListener('unhandledrejection', (e) => { const r = e.reason; if (r && (r.status || r.error)) return; reportJsError(r?.message || String(r), r?.stack); });
// на телефоне таблицы показываются карточками: каждой ячейке подписываем название столбца
function labelTables(root = document) {
  root.querySelectorAll('.tbl table').forEach((t) => {
    const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    if (!heads.length) return;
    t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => { if (!td.hasAttribute('data-label')) td.setAttribute('data-label', heads[i] || ''); }));
  });
}
let labelQueued = false;
// анимация чисел: крупные цифры на карточках «набегают» от 0 до значения (один раз для каждого нового числа)
const RM = window.matchMedia('(prefers-reduced-motion: reduce)');
function countUp(root = document) {
  if (RM.matches) return;
  root.querySelectorAll('.stat .n:not(.nocu)').forEach((el) => { // только карточки-плитки: счётчики на выдаче и приёмке не анимируем, чтобы не мешать скану
    if (el.dataset.cuRun) return; // уже анимируется
    const tn = [...el.childNodes].find((n) => n.nodeType === 3 && /\d/.test(n.nodeValue));
    if (!tn || el.dataset.cu === tn.nodeValue) return;
    const final = tn.nodeValue;
    el.dataset.cu = final;
    const m = final.match(/\d+(?:[\s\u00a0\u202f]\d{3})*(?:[.,]\d+)?/);
    const raw = m[0].trim(), dec = (raw.split(/[.,]/)[1] || '').length;
    const target = Number(raw.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'));
    if (!Number.isFinite(target) || target === 0) return;
    const pre = final.slice(0, m.index), post = final.slice(m.index + m[0].length);
    const f = (v) => v.toLocaleString('ru-RU', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    const t0 = performance.now(), dur = Math.min(1400, 700 + Math.log10(target + 1) * 180);
    el.dataset.cuRun = '1';
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      tn.nodeValue = k < 1 ? pre + f(target * e) + post : final;
      if (k < 1 && el.isConnected) requestAnimationFrame(step); else { tn.nodeValue = final; delete el.dataset.cuRun; }
    };
    requestAnimationFrame(step);
  });
}
new MutationObserver(() => { if (labelQueued) return; labelQueued = true; requestAnimationFrame(() => { labelQueued = false; labelTables(); countUp(); }); })
  .observe(document.body, { childList: true, subtree: true });

function loginView(app) {
  app.innerHTML = `<div class="login"><form class="card" id="lf"><div class="brand" style="color:var(--navy);padding:0"><img src="/icon.svg" alt="">EXPO CARGO AST</div>
    <h2 style="margin:0">Вход для сотрудников</h2>
    <label class="f">Логин<input id="lg" autocomplete="username" required autofocus></label>
    <label class="f">Пароль<input id="pw" type="password" autocomplete="current-password" required></label>
    <div id="npw" style="display:none;gap:12px"><div class="msg er">Это стандартный пароль. Придумайте новый (не короче 8 символов), чтобы войти.</div>
    <label class="f">Новый пароль<input id="np1" type="password" autocomplete="new-password" minlength="8"></label>
    <label class="f">Новый пароль ещё раз<input id="np2" type="password" autocomplete="new-password" minlength="8"></label></div>
    <div id="le"></div><button class="btn">Войти</button><a href="/" style="text-align:center;color:var(--blue)">Я клиент — личный кабинет</a></form></div>`;
  let mustChange = false;
  $('#lf').onsubmit = act(async (e) => {
    e.preventDefault();
    try {
      const body = { login: $('#lg').value, password: $('#pw').value };
      if (mustChange) {
        if ($('#np1').value !== $('#np2').value) return msg($('#le'), 'Новые пароли не совпадают');
        body.new_password = $('#np1').value;
      }
      let r;
      try { r = await api('POST', '/auth/login', body); } catch (err) {
        if (err.error === 'MUST_CHANGE_PASSWORD') { mustChange = true; $('#npw').style.display = 'grid'; $('#np1').required = $('#np2').required = true; $('#np1').focus(); msg($('#le'), ''); return; }
        throw err;
      }
      S.token = r.token; S.user = r.user; localStorage.setItem('tok', r.token); localStorage.setItem('usr', JSON.stringify(r.user));
      await loadBranches(); location.hash = '#/'; render();
    } catch (err) { msg($('#le'), err.message); }
  });
}
async function loadBranches() { S.branches = await api('GET', '/branches'); }
// филиал пока один (Expo Cargo AST): выбор филиала нигде не показываем, сервер подставит его сам
const branchSelect = (id = 'br', all = false) => {
  if (S.user.role !== 'owner' || S.branches.filter((b) => b.active).length <= 1) return '';
  return `<label class="f">Филиал<select id="${id}">${all ? '<option value="">Все филиалы</option>' : ''}${S.branches.filter((b) => b.active).map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select></label>`;
};
const brVal = (id = 'br') => ($('#' + id) ? $('#' + id).value : '');

// ---------- графики (SVG без библиотек) ----------
// плавная линия без «выбросов» ниже нуля: монотонная кубическая кривая (Fritsch–Carlson)
function smoothPath(pts) {
  const n = pts.length;
  if (n < 2) return pts.length ? `M${pts[0][0]},${pts[0][1]}` : '';
  const dx = [], s = [], m = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0]; s[i] = (pts[i + 1][1] - pts[i][1]) / dx[i]; }
  m[0] = s[0]; m[n - 1] = s[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = s[i - 1] * s[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / s[i - 1] + (dx[i] + 2 * dx[i - 1]) / s[i]);
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += ` C${(pts[i][0] + h).toFixed(1)},${(pts[i][1] + m[i] * h).toFixed(1)} ${(pts[i + 1][0] - h).toFixed(1)},${(pts[i + 1][1] - m[i + 1] * h).toFixed(1)} ${pts[i + 1][0].toFixed(1)},${pts[i + 1][1].toFixed(1)}`;
  }
  return d;
}
function areaChart(series) {
  const W = 760, H = 260, p = { l: 36, r: 14, t: 16, b: 28 };
  const max = Math.max(4, ...series.flatMap((s) => [s.received, s.issued]));
  const top = Math.ceil((max * 1.1) / 4) * 4;
  const x = (i) => p.l + (i * (W - p.l - p.r)) / Math.max(1, series.length - 1);
  const y = (v) => H - p.b - (v / top) * (H - p.t - p.b);
  const base = H - p.b, last = series.length - 1;
  const line = (k) => smoothPath(series.map((s, i) => [x(i), y(s[k])]));
  const area = (k, c, id) => `<path d="${line(k)} L${x(last)},${base} L${x(0)},${base}Z" fill="url(#${id})" class="ch-area"/>
    <path d="${line(k)}" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" pathLength="1" class="ch-line"/>
    <circle cx="${x(last)}" cy="${y(series[last][k])}" r="4.5" fill="#fff" stroke="${c}" stroke-width="2.5"/>`;
  const grad = (id, c) => `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity=".28"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient>`;
  const grid = [0, 1, 2, 3, 4].map((i) => { const v = (top / 4) * i; return `<line x1="${p.l}" x2="${W - p.r}" y1="${y(v)}" y2="${y(v)}" stroke="#e8ecf4" ${i ? 'stroke-dasharray="3 5"' : ''}/><text x="${p.l - 8}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#8a94a6">${fmt(Math.round(v))}</text>`; }).join('');
  const step = Math.ceil(series.length / 8);
  const dm = (s) => new Date(s.day).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
  const lab = series.map((s, i) => (i % step === 0 || i === last ? `<text x="${x(i)}" y="${H - 7}" text-anchor="middle" font-size="11" fill="#8a94a6">${dm(s)}</text>` : '')).join('');
  const half = (W - p.l - p.r) / Math.max(1, last) / 2;
  const hits = series.map((s, i) => `<g class="ch-pt"><line x1="${x(i)}" x2="${x(i)}" y1="${p.t}" y2="${base}" stroke="#c4cde0" stroke-dasharray="3 3"/>
    <circle cx="${x(i)}" cy="${y(s.received)}" r="4" fill="#2f6bff"/><circle cx="${x(i)}" cy="${y(s.issued)}" r="4" fill="#12a37a"/>
    <rect x="${x(i) - half}" y="${p.t}" width="${half * 2}" height="${base - p.t}" fill="transparent" data-tip="<b>${new Date(s.day).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}</b><br><i style='background:#2f6bff'></i>Поступило: <b>${fmt(s.received)}</b><br><i style='background:#12a37a'></i>Выдано: <b>${fmt(s.issued)}</b>"/></g>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Движение отправлений: поступило и выдано по дням" class="ch">
    <defs>${grad('gIn', '#2f6bff')}${grad('gOut', '#12a37a')}</defs>${grid}${lab}${area('received', '#2f6bff', 'gIn')}${area('issued', '#12a37a', 'gOut')}${hits}</svg>`;
}
function donut(c) {
  // 3 статуса (решение владельца 2026-12-23): «В пути» (в т.ч. треки, добавленные клиентами), «На складе», «Выдано»
  const exp = c.expected || 0;
  const parts = [['В пути', c.in_transit, '#2f6bff'], ['На складе', c.on_stock, '#f5b44a'], ['Выдано', c.issued, '#12a37a']];
  const tot = parts.reduce((a, b) => a + b[1], 0) || 1; let acc = 0; const R = 70, C = 2 * Math.PI * R;
  const arcs = parts.map(([, v, col]) => { const len = (v / tot) * C; const a = `<circle r="${R}" cx="90" cy="90" fill="none" stroke="${col}" stroke-width="26" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-acc}" transform="rotate(-90 90 90)"/>`; acc += len; return a; }).join('');
  // точки легенды — тоже svg с тем же цветом, чтобы в тёмной теме цвет менялся так же, как у кольца
  const dot = (col) => `<svg width="10" height="10" viewBox="0 0 10 10" style="margin-right:6px;vertical-align:0" aria-hidden="true"><circle cx="5" cy="5" r="5" fill="${col}"/></svg>`;
  const kpi = (l, v, warn) => `<div class="li" style="display:block;padding:10px 12px"><small style="color:var(--mut)">${l}</small><div style="font-size:22px;font-weight:800${warn && v ? ';color:var(--er)' : ''}">${fmt(v || 0)}</div></div>`;
  return `<div class="row" style="justify-content:center;gap:20px"><svg viewBox="0 0 180 180" width="170" role="img" aria-label="Статусы отправлений">${arcs}<text x="90" y="88" text-anchor="middle" font-size="26" font-weight="800" fill="#14181f">${fmt(c.total)}</text><text x="90" y="108" text-anchor="middle" font-size="12" fill="#5a6579">Всего</text></svg>
  <div class="list" style="gap:10px">${parts.map(([n, v, col]) => `<div>${dot(col)}${n}<br><b>${fmt(v)}</b> <small style="color:var(--mut)">(${Math.round((v / tot) * 100)}%)</small></div>`).join('')}</div></div>
  <h3 style="margin:18px 0 10px">Склад сейчас</h3>
  <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">
    ${kpi('Принято сегодня', c.recv_today)}${kpi('Выдано сегодня', c.iss_today)}
    ${kpi('Клиентов ждут выдачи', c.clients_waiting)}${kpi('Не взвешено на складе', c.unweighed)}
    ${kpi('Лежат больше 14 дней', c.stale14, true)}${kpi('В пути, добавили клиенты', exp)}
  </div>`;
}
const spark = (c) => `<svg class="spark" width="90" height="36" viewBox="0 0 90 36" aria-hidden="true">${[8, 14, 12, 20, 26, 34].map((h, i) => `<rect x="${i * 15}" y="${36 - h}" width="9" rx="3" height="${h}" fill="${c}" opacity="${0.35 + i * 0.13}"/>`).join('')}</svg>`;
const dl = (v) => `<span class="${v >= 0 ? 'up' : 'down'}">${v >= 0 ? '↑ +' : '↓ '}${v}%</span> к прошлому периоду`;
const OP = { 'import.create': 'Импорт отправлений из Китая', 'parcel.receive': 'Приёмка товара', 'parcel.weigh': 'Взвешивание', 'parcel.issue': 'Выдача товара', 'client.create': 'Новый клиент' };
const opText = (a) => { const d = a.details || {}; return { 'import.create': `Загружено: ${d.ok ?? 0} трек-кодов, ошибок: ${(d.errors ?? 0) + (d.dups ?? 0)}`, 'parcel.receive': `Трек ${a.entity_id}, клиент ${d.client_code}`, 'parcel.weigh': `Трек ${a.entity_id}, вес ${d.weight_kg} кг`, 'parcel.issue': `Трек ${a.entity_id}`, 'client.create': `Личный код ${d.code}` }[a.action] || ''; };

// ---------- разделы ----------
const VIEWS = {};

VIEWS[''] = async (el) => {
  head('Обзор', 'Панель управления EXPO CARGO AST');
  const load = async () => {
    const b = brVal('fbr');
    const o = await api('GET', `/stats/overview?days=${S.days}${b ? '&branch_id=' + b : ''}`);
    $('#view').innerHTML = `
    <div class="cards">
      <div class="stat s1"><div class="t"><span class="ico" style="background:#2f6bff">${ico('users').replace('<svg', '<svg width="20" height="20" stroke="#fff" fill="none" stroke-width="2"')}</span>Клиенты</div><div class="n">${fmt(o.clients)}</div><div class="d">${dl(o.deltas.clients)}</div>${spark('#2f6bff')}</div>
      <div class="stat s2"><div class="t"><span class="ico" style="background:#12a37a">${ico('box').replace('<svg', '<svg width="20" height="20" stroke="#fff" fill="none" stroke-width="2"')}</span>Товары в пути</div><div class="n">${fmt(o.in_transit)}</div><div class="d">${dl(o.deltas.in_transit)}</div>${spark('#12a37a')}</div>
      <div class="stat s3"><div class="t"><span class="ico" style="background:#7a5af8">${ico('store').replace('<svg', '<svg width="20" height="20" stroke="#fff" fill="none" stroke-width="2"')}</span>На складе</div><div class="n">${fmt(o.on_stock)}</div><div class="d">${dl(o.deltas.on_stock)}</div>${spark('#7a5af8')}</div>
      <div class="stat s4"><div class="t"><span class="ico" style="background:#12a37a">${ico('check').replace('<svg', '<svg width="20" height="20" stroke="#fff" fill="none" stroke-width="2"')}</span>Выдано</div><div class="n">${fmt(o.issued)}</div><div class="d">${dl(o.deltas.issued)}</div>${spark('#12a37a')}</div>
    </div>
    <div class="grid2">
      <div class="card"><div class="row" style="justify-content:space-between"><h3>Движение отправлений</h3>
        <div class="row"><span><span style="color:#2f6bff">●</span> Поступило <span style="color:#12a37a">●</span> Выдано</span>
        <div class="seg" role="group" aria-label="Период">${[7, 30, 90].map((d) => `<button data-d="${d}" class="${S.days === d ? 'on' : ''}">${d} дн.</button>`).join('')}</div></div></div>${areaChart(o.series)}</div>
      <div class="card"><h3>Статусы отправлений</h3>${donut(o)}</div>
    </div>
    <div class="card"><h3>Последние операции</h3><div class="list">${o.recent.map((a) => `<div class="li"><div style="flex:1"><b>${OP[a.action]}</b><br><small style="color:var(--mut)">${esc(opText(a))}</small></div><small style="color:var(--mut);text-align:right">${dt(a.created_at)}<br>${esc(a.user_name || '')}</small></div>`).join('') || '<div class="empty">Операций пока нет</div>'}</div></div>
    <div class="foot"><div><span>Последний код клиента</span><b>${o.last_code ? 'EXPO' + o.last_code : '—'}</b></div><div><span>Всего трек-кодов</span><b>${fmt(o.total)}</b></div></div>`;
    document.querySelectorAll('[data-d]').forEach((b2) => (b2.onclick = () => { S.days = +b2.dataset.d; load(); }));
  };
  $('#topctl').innerHTML = branchSelect('fbr', true);
  if ($('#fbr')) $('#fbr').onchange = load;
  await load();
};

const tgTag = (c) => c.telegram ? `<span class="tag ok" title="Подключён ${c.telegram_linked_at ? dd(c.telegram_linked_at) : ''}">${c.telegram_username ? '@' + esc(c.telegram_username) : 'подключён'}</span>` : '<span style="color:var(--mut)">—</span>';
const waPhone = (p) => { let d = String(p || '').replace(/\D/g, ''); if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1); if (d.length === 10) d = '7' + d; return d; };

// карточка клиента: правка данных, Telegram, сброс пароля
async function editClient(c, onDone) {
  let dlg = $('#cdlg'); if (dlg) dlg.remove();
  document.body.insertAdjacentHTML('beforeend', `<dialog id="cdlg" class="dlg"><form class="list" id="cf">
    <div class="row" style="justify-content:space-between"><h3 style="margin:0">Клиент <span class="mono">EXPO${c.code}</span></h3><button class="btn sec" type="button" id="ex" style="min-height:36px" aria-label="Закрыть">✕</button></div>
    <label class="f">Имя (необязательно)<input id="ef" value="${esc(c.first_name)}"></label>
    <label class="f">Телефон<input id="ep" type="tel" value="${esc(c.phone)}" required></label>
    <label class="row" style="gap:8px"><input type="checkbox" id="ea" ${c.active ? 'checked' : ''} style="width:20px;height:20px;min-height:auto"> Клиент активен (отключённому нельзя принять товар)</label>
    <div class="row"><button class="btn" id="es">Сохранить</button><button class="btn dng" id="edel" type="button">Удалить клиента</button></div>
    <div id="em"></div>
    <hr style="border:0;border-top:1px solid #e3e8f2;width:100%">
    <h3 style="margin:0">Пароль кабинета</h3>
    <label class="f">Новый пароль, от 6 символов<input id="epw" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="72"></label>
    <label class="row" style="gap:8px;flex-wrap:nowrap"><input type="checkbox" id="ept" style="width:20px;height:20px;min-height:auto;flex:none"> Попросить клиента сменить его при первом входе</label>
    <div class="row"><button class="btn" id="eps" type="button">Задать пароль</button><button class="btn sec" id="erp" type="button">Сбросить на случайный</button></div>
    <div id="epm"></div>
    <hr style="border:0;border-top:1px solid #e3e8f2;width:100%">
    <h3 style="margin:0">Telegram</h3>
    <div id="etg"></div><div id="elk"></div></form></dialog>`);
  dlg = $('#cdlg');
  const paintTg = () => {
    $('#etg').innerHTML = c.telegram
      ? `<div class="msg ok">Подключён: ${c.telegram_username ? '<b>@' + esc(c.telegram_username) + '</b>' : 'аккаунт без имени пользователя'}${c.telegram_linked_at ? ' · с ' + dd(c.telegram_linked_at) : ''}</div>
         <div class="row" style="margin-top:8px"><button class="btn sec" type="button" id="eun">Отвязать Telegram</button><button class="btn sec" type="button" id="enl">Подключить другой аккаунт</button></div>`
      : `<p class="hint" style="margin:0">Не подключён. Клиент может сам открыть бота, нажать «Старт» и «Поделиться номером» (номер должен совпасть с номером выше). Или отправьте ему персональную ссылку:</p>
         <div class="row" style="margin-top:8px"><button class="btn sec" type="button" id="enl">Сделать ссылку для подключения</button></div>`;
    if ($('#eun')) $('#eun').onclick = act(async () => {
      if (!confirm('Отвязать Telegram от этого клиента? Уведомления перестанут приходить, пока он не подключится снова.')) return;
      await api('PATCH', '/clients/' + c.id, { telegram_unlink: true }); Object.assign(c, { telegram: false, telegram_username: null }); paintTg(); onDone();
    });
    $('#enl').onclick = act(async () => {
      try {
        const r = await api('POST', `/clients/${c.id}/telegram-link`);
        const text = `Здравствуйте! Подключите уведомления Expo Cargo AST о прибытии ваших товаров: откройте ссылку и нажмите «Старт».\n${r.url}`;
        $('#elk').innerHTML = `<div class="msg ok" style="margin-top:8px">Ссылка для клиента (действует один раз, старая ссылка больше не работает):<br><b class="mono" style="word-break:break-all">${esc(r.url)}</b>
          <div class="row" style="margin-top:8px"><button class="btn sec" type="button" id="ecp">Скопировать</button>
          <a class="btn" style="background:#1fa855;border-color:#1fa855" target="_blank" rel="noopener" href="https://wa.me/${waPhone($('#ep').value)}?text=${encodeURIComponent(text)}">Отправить клиенту в WhatsApp</a></div>
          <small>Когда клиент нажмёт «Старт», прежний Telegram (если был) заменится новым.</small></div>`;
        $('#ecp').onclick = () => { navigator.clipboard?.writeText(r.url); $('#ecp').textContent = 'Скопировано ✓'; };
      } catch (err) { msg($('#elk'), err.message); }
    });
  };
  paintTg();
  $('#ex').onclick = () => dlg.close();
  $('#cf').onsubmit = act(async (e) => {
    e.preventDefault();
    try {
      const r = await api('PATCH', '/clients/' + c.id, { first_name: $('#ef').value, phone: $('#ep').value, active: $('#ea').checked });
      Object.assign(c, r); msg($('#em'), 'Сохранено', 'ok'); onDone();
    } catch (err) { msg($('#em'), err.message); }
  });
  const setPw = act(async () => {
    const v = $('#epw').value.trim();
    if (v.length < 6 || /\s/.test(v)) return msg($('#epm'), 'Пароль — не короче 6 символов и без пробелов');
    if (!confirm(`Задать клиенту EXPO${c.code} этот пароль? Старый перестанет работать.`)) return;
    try {
      await api('PATCH', '/clients/' + c.id, { password: v, password_temp: $('#ept').checked });
      $('#epw').value = '';
      $('#epm').innerHTML = `<div class="msg ok">Пароль задан: <b class="mono">${esc(v)}</b><br>Логин: код <b>${c.code}</b> или телефон клиента.${/[а-яёәіңғүұқөһ]/i.test(v) ? '<br>⚠️ В пароле есть русские или казахские буквы: клиент должен вводить его в той же раскладке.' : ''}</div>`;
    } catch (err) { msg($('#epm'), err.message); }
  });
  $('#eps').onclick = setPw;
  $('#epw').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); setPw(); } }; // Enter не должен сохранять остальную карточку
  $('#erp').onclick = act(async () => {
    if (!confirm('Сделать новый пароль для личного кабинета клиента? Старый перестанет работать.')) return;
    const r = await api('PATCH', '/clients/' + c.id, { reset_password: true });
    $('#epm').innerHTML = `<div class="msg ok">Новый пароль кабинета (показывается один раз): <b class="mono">${esc(r.password)}</b></div>`;
  });
  $('#edel').onclick = act(async () => {
    try {
      const i = await api('GET', `/clients/${c.id}/delete-info`);
      const extra = [i.on_stock ? `• товаров на складе: ${i.on_stock} — вернутся в «В пути» без клиента` : '', i.parcels - i.on_stock > 0 ? `• выданные товары останутся в базе без клиента` : '', i.payments ? `• оплаты (${i.payments}), взвешивания и история выдач клиента будут удалены` : '• взвешивания и история выдач клиента будут удалены'].filter(Boolean).join('\n');
      if (!confirm(`Удалить клиента EXPO${i.code} (${i.first_name})?\n\n${extra}\n\nКлиента можно будет восстановить с тем же кодом («Клиенты» → «Удалённые клиенты»), но без оплат и взвешиваний.`)) return;
      if (prompt(`Для подтверждения введите код клиента: ${i.code}`) !== String(i.code)) { msg($('#em'), 'Код не совпал — клиент не удалён'); return; }
      await api('DELETE', '/clients/' + c.id);
      dlg.close(); onDone();
    } catch (err) { msg($('#em'), err.message); }
  });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

VIEWS.clients = async (el) => {
  head('Клиенты', 'Поиск по коду или телефону, правка данных и Telegram');
  const canEdit = ['owner', 'branch_admin'].includes(S.user.role), owner = S.user.role === 'owner';
  el.innerHTML = `<div class="card"><h3>Найти клиента</h3><div class="row" style="margin-bottom:12px"><input id="q" placeholder="Код (208 или EXPO208), телефон (8 775… или +7 775…) или имя" style="flex:1;min-width:220px;font-size:17px" autofocus></div><div class="tbl cl-list" id="tb"></div></div>
    ${canEdit ? `<div class="${owner ? 'grid2b' : ''}"><div class="card"><h3>Новый клиент</h3><div id="lc" class="row" style="gap:8px;margin-bottom:12px;align-items:center;flex-wrap:wrap"></div><form class="form" id="nf">
    <label class="f">Код клиента<input id="mc" inputmode="numeric" maxlength="8" required placeholder="например 1435"></label><label class="f">Имя (необязательно)<input id="fn"></label><label class="f">Телефон<input id="ph" type="tel" required></label>${branchSelect()}<button class="btn">Зарегистрировать</button></form><div id="nm" style="margin-top:12px"></div></div>
    ${owner ? `<div class="card"><h3>Загрузить базу клиентов из файла</h3>
      <p class="hint" style="margin-top:0">Файл Excel (.xlsx) или CSV, столбцы: <b>Код | Имя | Телефон</b> (код — «208» или «EXPO208», телефон в любом виде). <details style="display:inline"><summary style="display:inline;cursor:pointer;color:var(--blue)">подробнее</summary> Столбец «Фамилия» в старых файлах пропускается. Клиенты с кодом, который уже есть в базе, пропускаются (ничего не перезаписывается).</details></p>
      <form class="form" id="cif">${branchSelect('cib')}<label class="f">Файл .xlsx или .csv<input type="file" id="cifl" accept=".xlsx,.csv" required></label><button class="btn sec">Проверить файл</button><button class="btn sec" type="button" id="ctpl">⬇ Скачать шаблон</button></form><div id="cim" style="margin-top:12px"></div></div>` : ''}</div>` : ''}
    ${canEdit ? '<div class="card"><details id="cdd"><summary style="cursor:pointer;font-weight:700">Удалённые клиенты</summary><p class="hint">Восстановленный клиент получает прежний код, имя и телефон. Оплаты, взвешивания и старые посылки не возвращаются.</p><div id="cdm"></div><div class="tbl" id="cdl"></div></details></div>' : ''}`;
  let rows = [];
  const list = async () => {
    rows = await api('GET', '/clients?q=' + encodeURIComponent($('#q').value));
    $('#tb').innerHTML = `<table><thead><tr><th>Код</th><th>Клиент</th><th>Телефон</th><th>В пути</th><th>На складе</th><th>Выдано</th><th>Telegram</th><th>Регистрация</th>${canEdit ? '<th></th>' : ''}</tr></thead><tbody>${rows.map((c, i) => `<tr><td><b class="mono">EXPO${c.code}</b></td><td>${esc(c.first_name) || '<span style="color:var(--mut)">без имени</span>'} ${c.active ? '' : '<span class="tag er">отключён</span>'}</td><td class="nw">${esc(c.phone)}</td><td>${c.in_transit}</td><td>${c.on_stock}</td><td>${c.issued}</td><td>${tgTag(c)}</td><td>${dd(c.created_at)}</td>${canEdit ? `<td><button class="btn sec" data-ed="${i}" style="min-height:36px">Изменить</button></td>` : ''}</tr>`).join('') || '<tr><td colspan="9" class="empty">Ничего не найдено</td></tr>'}</tbody></table>`;
    document.querySelectorAll('[data-ed]').forEach((b) => (b.onclick = () => editClient({ ...rows[b.dataset.ed] }, () => list())));
  };
  const LOGIN_INIT = 'Вход в кабинет: телефон и первичный пароль (кнопка «Первый вход»), потом клиент придумает свой';
  const deleted = async () => {
    const d = await api('GET', '/clients/deleted');
    $('#cdl').innerHTML = `<table><thead><tr><th>Код</th><th>Клиент</th><th>Телефон</th><th>Удалён</th><th>Кто удалил</th><th></th></tr></thead><tbody>${d.map((c) => `<tr><td><b class="mono">EXPO${c.code}</b></td><td>${esc(c.name) || '<span style="color:var(--mut)">без имени</span>'}</td><td class="nw">${esc(c.phone) || '—'}</td><td class="nw">${dt(c.created_at)}</td><td>${esc(c.user_name || '')}</td><td><button class="btn sec" data-rst="${c.id}" data-code="${c.code}" style="min-height:36px">Восстановить</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty">Удалённых клиентов нет</td></tr>'}</tbody></table>`;
    document.querySelectorAll('[data-rst]').forEach((b) => (b.onclick = act(async () => {
      if (!confirm(`Восстановить клиента EXPO${b.dataset.code}?`)) return;
      try {
        const c = await api('POST', '/clients/restore', { id: Number(b.dataset.rst) });
        await Promise.all([deleted(), list()]);
        $('#cdm').innerHTML = `<div class="msg ok">Клиент <b>EXPO${c.code}</b> восстановлен.<br>${c.initial ? LOGIN_INIT : `Пароль для кабинета (показывается один раз): <b class="mono">${esc(c.password)}</b>`}</div>`;
      } catch (err) { msg($('#cdm'), err.message); }
    })));
  };
  if (canEdit) $('#cdd').ontoggle = act(async () => { if ($('#cdd').open) await deleted(); });
  let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(list, 250); };
  if (owner) {
    const send = async (dry) => {
      const fd = new FormData(); fd.append('file', $('#cifl').files[0]); fd.append('dry', dry ? '1' : '0'); if (brVal('cib')) fd.append('branch_id', brVal('cib'));
      return api('POST', '/clients/import', fd, true);
    };
    const errTable = (r) => r.errors.length ? `<details ${r.ok ? '' : 'open'}><summary>Строки с замечаниями: ${r.skipped}</summary><div class="tbl"><table><thead><tr><th>Строка</th><th>Код</th><th>Клиент</th><th>Телефон</th><th>Что не так</th></tr></thead><tbody>${r.errors.map((x) => `<tr><td>${x.row}</td><td>${esc(x.code)}</td><td>${esc(x.name)}</td><td>${esc(x.phone)}</td><td>${esc(x.reason)}</td></tr>`).join('')}</tbody></table></div></details>` : '';
    $('#cif').onsubmit = act(async (e) => {
      e.preventDefault();
      try {
        const r = await send(true);
        $('#cim').innerHTML = `<div class="msg ${r.ok ? 'ok' : 'wr'}">В файле строк: <b>${r.total}</b>. Готово к загрузке: <b>${r.ok}</b>. Будет пропущено: <b>${r.skipped}</b>.</div>
          ${r.preview.length ? `<div class="tbl"><table><thead><tr><th>Код</th><th>Имя</th><th>Телефон</th></tr></thead><tbody>${r.preview.map((x) => `<tr><td class="mono">EXPO${x.code}</td><td>${esc(x.first)}</td><td>${esc(x.phone)}</td></tr>`).join('')}</tbody></table>${r.ok > r.preview.length ? `<small style="color:var(--mut)">…и ещё ${r.ok - r.preview.length}</small>` : ''}</div>` : ''}
          ${errTable(r)}${r.ok ? `<button class="btn" id="cgo" style="margin-top:10px">Загрузить ${r.ok} клиентов</button>` : ''}`;
        if ($('#cgo')) $('#cgo').onclick = act(async () => {
          $('#cgo').disabled = true;
          try { const r2 = await send(false); $('#cim').innerHTML = `<div class="msg ok">Загружено клиентов: <b>${r2.ok}</b>. Пропущено: ${r2.skipped}.</div>${errTable(r2)}`; $('#cif').reset(); list(); }
          catch (err) { msg($('#cim'), err.message); }
        });
      } catch (err) { msg($('#cim'), err.message); }
    });
    $('#ctpl').onclick = act(async () => {
      const r = await fetch('/api/clients-import-template.xlsx', { headers: { Authorization: 'Bearer ' + S.token } });
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = 'Шаблон-клиенты.xlsx'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
  }
  const lastCode = async () => {
    const l = await api('GET', '/clients/last-code');
    $('#lc').innerHTML = `<span>Последний код: <b class="mono">${l.last ? 'EXPO' + l.last : 'нет'}</b>${l.name ? ' · ' + esc(l.name) : ''}${l.created_at ? ' · ' + dd(l.created_at) : ''}</span>${l.next ? `<button class="btn sec" type="button" id="lcn" style="min-height:36px">Поставить следующий: ${l.next}</button>` : ''}`;
    if (l.next) $('#lcn').onclick = () => { $('#mc').value = l.next; $('#fn').focus(); };
  };
  if (canEdit) $('#nf').onsubmit = act(async (e) => {
    e.preventDefault();
    try {
      const c = await api('POST', '/clients', { first_name: $('#fn').value, phone: $('#ph').value, code: $('#mc').value, branch_id: brVal() || undefined });
      $('#nm').innerHTML = `<div class="msg ok">Клиент зарегистрирован. Личный код: <b class="big">${c.code}</b><br>${c.initial ? LOGIN_INIT : `Пароль для кабинета (показывается один раз): <b class="mono">${esc(c.password)}</b> · вход на главной странице сайта`}</div>`;
      $('#nf').reset(); list(); lastCode();
    } catch (err) { msg($('#nm'), err.message); }
  });
  await Promise.all([list(), canEdit && lastCode()]);
};

VIEWS.staff = async (el) => {
  head('Сотрудники', 'Три уровня доступа: главный администратор, администратор филиала, сотрудник');
  const roleOpts = S.user.role === 'owner' ? '<option value="warehouse">Сотрудник</option><option value="branch_admin">Администратор филиала</option><option value="owner">Главный администратор</option>' : '<option value="warehouse">Сотрудник</option>';
  el.innerHTML = `<div class="card"><h3>Добавить сотрудника</h3><form class="form" id="sf"><label class="f">Имя<input id="sn" required></label><label class="f">Логин<input id="sl" required></label><label class="f">Пароль<input id="sp" type="password" required minlength="6"></label>
    <label class="f">Роль<select id="sr">${roleOpts}</select></label>${branchSelect('sb')}<button class="btn">Добавить</button></form><div id="sm" style="margin-top:12px"></div></div><div class="card tbl" id="tb"></div>`;
  const list = async () => {
    const rows = await api('GET', '/users');
    $('#tb').innerHTML = `<table><thead><tr><th>Имя</th><th>Логин</th><th>Роль</th><th>Статус</th>${S.user.role === 'owner' ? '<th></th>' : ''}</tr></thead><tbody>${rows.map((u) => `<tr><td>${esc(u.full_name)}</td><td>${esc(u.login)}</td><td>${S.user.role === 'owner' && u.id !== S.user.id ? `<select data-r="${u.id}" aria-label="Роль ${esc(u.login)}" style="min-height:36px">${[['warehouse', 'Сотрудник'], ['branch_admin', 'Админ филиала'], ['owner', 'Главный админ']].map(([v, t]) => `<option value="${v}" ${u.role === v ? 'selected' : ''}>${t}</option>`).join('')}</select>` : { owner: 'Главный админ', branch_admin: 'Админ филиала', warehouse: 'Сотрудник' }[u.role]}</td><td>${u.active ? '<span class="tag ok">активен</span>' : '<span class="tag er">отключён</span>'}</td>${S.user.role === 'owner' ? `<td><button class="btn sec" data-t="${u.id}" data-a="${u.active}" style="min-height:36px">${u.active ? 'Отключить' : 'Включить'}</button></td>` : ''}</tr>`).join('')}</tbody></table>`;
    document.querySelectorAll('[data-t]').forEach((b) => (b.onclick = act(async () => { await api('PATCH', '/users/' + b.dataset.t, { active: b.dataset.a !== 'true' }); list(); })));
    document.querySelectorAll('[data-r]').forEach((s) => (s.onchange = async () => {
      const u = rows.find((x) => x.id === +s.dataset.r), t = s.options[s.selectedIndex].text;
      if (!confirm(`Сделать «${u.full_name}» (${u.login}) — ${t}?`)) { s.value = u.role; return; }
      try { await api('PATCH', '/users/' + u.id, { role: s.value }); msg($('#sm'), `Роль изменена: ${u.full_name} — ${t}. Новые права действуют после повторного входа на сайт.`, 'ok'); list(); }
      catch (err) { msg($('#sm'), err.message); s.value = u.role; }
    }));
  };
  $('#sf').onsubmit = act(async (e) => {
    e.preventDefault();
    try { await api('POST', '/users', { full_name: $('#sn').value, login: $('#sl').value, password: $('#sp').value, role: $('#sr').value, branch_id: brVal('sb') || undefined }); $('#sf').reset(); msg($('#sm'), 'Сотрудник добавлен', 'ok'); list(); }
    catch (err) { msg($('#sm'), err.message); }
  });
  await list();
};

VIEWS.branches = async (el) => {
  head('Филиалы', 'Каждый филиал ведёт свой склад, приёмку, взвешивание и выдачу');
  const o = await api('GET', '/stats/overview'); const st = Object.fromEntries(o.branches.map((b) => [b.id, b]));
  const owner = S.user.role === 'owner';
  el.innerHTML = `${owner ? `<div class="card"><h3>Новый филиал</h3><form class="form" id="bf"><label class="f">Название<input id="bn" required placeholder="Алматы №1"></label><label class="f">Адрес<input id="ba"></label><button class="btn">Добавить</button></form><div id="bm" style="margin-top:12px"></div></div>` : ''}
  <div class="card tbl"><table><thead><tr><th>Филиал</th><th>Адрес</th><th>В пути</th><th>На складе</th><th>Выдано</th><th>Статус</th>${owner ? '<th></th>' : ''}</tr></thead><tbody>${S.branches.map((b) => `<tr><td><b>${esc(b.name)}</b></td><td>${esc(b.address) || '—'}</td><td>${st[b.id]?.in_transit ?? 0}</td><td>${st[b.id]?.on_stock ?? 0}</td><td>${st[b.id]?.issued ?? 0}</td><td>${b.active ? '<span class="tag ok">работает</span>' : '<span class="tag er">отключён</span>'}</td>${owner ? `<td class="row"><button class="btn sec" data-e="${b.id}" style="min-height:36px">Изменить</button><button class="btn sec" data-t="${b.id}" data-a="${b.active}" style="min-height:36px">${b.active ? 'Отключить' : 'Включить'}</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`;
  if (!owner) return;
  $('#bf').onsubmit = act(async (e) => { e.preventDefault(); try { await api('POST', '/branches', { name: $('#bn').value, address: $('#ba').value }); await loadBranches(); VIEWS.branches(el); } catch (err) { msg($('#bm'), err.message); } });
  document.querySelectorAll('[data-t]').forEach((b) => (b.onclick = act(async () => { await api('PATCH', '/branches/' + b.dataset.t, { active: b.dataset.a !== 'true' }); await loadBranches(); VIEWS.branches(el); })));
  document.querySelectorAll('[data-e]').forEach((b) => (b.onclick = act(async () => {
    const br = S.branches.find((x) => x.id == b.dataset.e); const name = prompt('Название филиала', br.name); if (name === null) return; const address = prompt('Адрес', br.address);
    await api('PATCH', '/branches/' + br.id, { name, address: address ?? br.address }); await loadBranches(); VIEWS.branches(el);
  })));
};

VIEWS.imports = async (el) => {
  head('Импорт отправлений', 'Excel из Китая: в первом столбце трек-коды');
  const today = ymd(new Date()), dru = (s) => (s ? s.split('-').reverse().join('.') : '—');
  el.innerHTML = `<div class="card"><h3>Загрузить Excel</h3><p class="hint" style="margin-top:0">С выбранной даты трек-коды числятся на складе в Китае: её увидит клиент в «Моих посылках».</p><form class="form" id="if">${branchSelect()}<label class="f">Дата прибытия на склад в Китае<input type="date" id="fd" value="${today}" min="2020-01-01" max="${today}" required></label><label class="f">Файл .xlsx<input type="file" id="fl" accept=".xlsx" required></label><button class="btn">Загрузить</button></form><div id="im" style="margin-top:12px"></div></div>
    <div class="card"><h3>Ручной ввод (для тестирования)</h3><p class="hint" style="margin-top:0">Добавить один трек-код без Excel. Код клиента необязателен: если указать, товар сразу появится у клиента в кабинете как «Склад Китай». Принять на склад его всё равно нужно в «Приёмке».</p>
      <form class="form" id="mf"><label class="f">Трек-код (штрих-код)<input id="mt" data-scan required autocomplete="off" placeholder="YT1234567890"></label><label class="f">Код клиента (необязательно)<input id="mc2" data-scan autocomplete="off" placeholder="EXPO208 или 208"></label><label class="f">Дата прибытия на склад в Китае<input type="date" id="md" value="${today}" min="2020-01-01" max="${today}" required></label><button class="btn">Добавить</button></form><div id="mm" style="margin-top:12px"></div></div>
    <div class="card tbl" id="tb"></div>`;
  $('#mf').onsubmit = act(async (e) => {
    e.preventDefault();
    try {
      const r = await api('POST', '/imports/manual', { track: $('#mt').value, client_code: $('#mc2').value, date: $('#md').value });
      msg($('#mm'), `Добавлен трек ${r.track}${r.client_code ? ` для клиента EXPO${r.client_code} (${r.client_name})` : ' (без клиента)'}. На складе в Китае с ${dru(r.date)}.`, 'ok');
      $('#mt').value = ''; $('#mt').focus(); list();
    } catch (err) { msg($('#mm'), err.message); }
  });
  const list = async () => {
    const rows = await api('GET', '/imports');
    $('#tb').innerHTML = `<h3>История загрузок</h3><table><thead><tr><th>Загружено</th><th>Склад Китай с</th><th>Файл</th><th>Кто</th><th>Всего</th><th>Принято</th><th>Дубли</th><th>Ошибки</th><th></th></tr></thead><tbody>${rows.map((i) => `<tr><td>${dt(i.created_at)}</td><td>${dru(i.ship_date)}</td><td>${esc(i.filename)}</td><td>${esc(i.user_name)}</td><td>${i.total}</td><td>${i.ok}</td><td>${i.duplicates}</td><td>${i.errors}</td><td>${i.removable ? `<button class="btn sec" data-d="${i.id}" data-n="${i.removable}" style="min-height:36px">Удалить непринятые (${i.removable})</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">Загрузок ещё не было</td></tr>'}</tbody></table>`;
    document.querySelectorAll('[data-d]').forEach((b) => (b.onclick = act(async () => {
      if (!confirm(`Удалить ${b.dataset.n} непринятых трек-кодов из этой загрузки? Принятые на склад товары останутся.`)) return;
      const r = await api('DELETE', `/imports/${b.dataset.d}/parcels`); alert(`Удалено: ${r.deleted}. Сохранено принятых: ${r.protected}`); list();
    })));
  };
  $('#if').onsubmit = act(async (e) => {
    e.preventDefault(); const fd = new FormData(); fd.append('file', $('#fl').files[0]); fd.append('date', $('#fd').value); if (brVal()) fd.append('branch_id', brVal());
    try {
      const r = await api('POST', '/imports', fd, true);
      $('#im').innerHTML = `<div class="msg ${r.errors || r.duplicates ? 'wr' : 'ok'}">Загружено: <b>${r.ok}</b> из ${r.total}, на складе в Китае с ${dru(r.date)}. Дублей: ${r.duplicates}, ошибок: ${r.errors}.</div>${r.error_rows.length ? `<div class="tbl"><table><tbody>${r.error_rows.map((x) => `<tr><td>${esc(x.value)}</td><td>${esc(x.reason)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
      list();
    } catch (err) { msg($('#im'), err.message); }
  });
  await list();
};

VIEWS.receive = async (el) => {
  head('Приёмка товаров', 'Трек-код и личный код с упаковки: сканером, с фото или вручную');
  el.innerHTML = `<div class="grid2b"><div class="card"><h3>Приёмка</h3><div class="list">
    ${branchSelect()}
    <label class="f">Фото накладной (распознавание)<input type="file" id="ph" accept="image/*" capture="environment"></label>
    <div id="om"></div><div id="pc"></div>
    <label class="f">Трек-код<input id="tr" data-scan class="mono" autocomplete="off" autofocus style="font-size:20px"></label>
    <label class="f">Личный код клиента (цифры после EXPO)<input id="cc" data-scan inputmode="numeric" autocomplete="off" style="font-size:20px"></label>
    <button class="btn" id="go">Подтвердить приёмку</button><div id="rm"></div></div></div>
    <div><div class="card"><h3>Лента приёмки</h3><div class="list" id="feed"><div class="empty">Пока пусто</div></div></div>
    <div class="card" style="margin-top:16px"><h3>Сообщить в группу WhatsApp</h3><div class="list">
      <div class="form wa-two" style="grid-template-columns:1fr 1fr"><div class="f">Скан за<button class="btn sec" id="wd" type="button" style="justify-content:flex-start"></button></div><label class="f">Склад работает до, часов<input id="wh" inputmode="numeric" placeholder="например, 19" autocomplete="off"></label></div>
      <label class="f">Какие посылки включить<select id="wp"><option value="today">Принятые за выбранные дни</option><option value="last">Принятые после прошлого сообщения</option></select></label>
      <label class="f">Текст сообщения (можно поправить)<textarea id="wt" rows="8" style="width:100%;box-sizing:border-box;font:inherit;padding:10px;border-radius:10px;border:1px solid #c4cde0"></textarea></label>
      <div class="row wa-btns" style="gap:8px;flex-wrap:wrap"><button class="btn" id="wa" style="background:#1fa855;border-color:#1fa855;flex:1">Открыть WhatsApp с этим текстом</button><button class="btn sec" id="wcp" type="button">📋 Скопировать</button></div>
      <small style="color:var(--mut)">Откроется WhatsApp: выберите группу и нажмите «Отправить».</small></div></div>
    <div class="card" style="margin-top:16px"><h3>Сообщить клиентам в Telegram (каждому лично)</h3><div class="list">
      <p class="hint" style="margin:0">При приёмке сообщение клиенту уходит само. Здесь можно написать тем, кому оно не ушло, например если клиент подключил Telegram позже.</p>
      <div id="tgbot"></div>
      <label class="f">Кому писать<select id="tp"><option value="new">О товарах, о которых ещё не сообщали</option><option value="since">Обо всех принятых сегодня</option></select></label>
      <div id="tgl"></div>
      <details><summary>Текст сообщения (можно поправить)</summary>
        <label class="f" style="margin-top:8px"><textarea id="tt" rows="8" style="font:inherit;padding:10px;border-radius:10px;border:1px solid #c4cde0"></textarea></label>
        <small style="color:var(--mut)">Подставится каждому своё: {имя}, {код}, {кол} — сколько товаров, {треки} — список трек-кодов, {филиал}.</small>
        <div id="tgs"></div></details>
      <button class="btn" id="tgo" style="background:#229ed9;border-color:#229ed9">Отправить в Telegram</button><div id="tgm"></div></div></div></div></div>`;
  const WA_KEY = () => 'wa_last_' + (brVal() || 'my');
  const wper = { from: ymd(new Date()), to: ymd(new Date()) }; $('#wh').value = localStorage.getItem('wa_hours') || '';
  // период рассылки: «Весь период» в календаре не нужен — пустые даты считаем сегодняшним днём
  const waFrom = () => new Date((wper.from || wper.to || ymd(new Date())) + 'T00:00');
  const waTo = () => new Date((wper.to || wper.from || ymd(new Date())) + 'T00:00');
  const waDay = waFrom;
  const waSince = () => {
    if ($('#wp').value === 'last' && localStorage.getItem(WA_KEY())) return new Date(localStorage.getItem(WA_KEY()));
    return waDay();
  };
  const waText = async () => {
    const since = waSince(), byDay = !($('#wp').value === 'last' && localStorage.getItem(WA_KEY()));
    const until = byDay ? new Date(waTo().getTime() + 864e5) : null;
    const s = await api('GET', `/receive/summary?since=${encodeURIComponent(since.toISOString())}${until ? '&until=' + encodeURIComponent(until.toISOString()) : ''}${brVal() ? '&branch_id=' + brVal() : ''}`);
    const lastAt = localStorage.getItem(WA_KEY());
    $('#wp').options[1].textContent = 'Принятые после прошлого сообщения' + (lastAt ? ` (${new Date(lastAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })})` : ' (ещё не было, берём выбранный день)');
    if (!s.clients.length) { $('#wt').value = ''; $('#wt').placeholder = 'За этот период принятых посылок нет'; return; }
    // формат владельца: «Скан за 19.12.2026 завершен.», коды по возрастанию через запятую, короткие — с нулями до 3 цифр
    const codes = s.clients.map((c) => Number(c.code)).sort((x, y) => x - y).map((c) => String(c).padStart(3, '0'));
    const hours = $('#wh').value.trim() || '_____';
    const d1 = waFrom().toLocaleDateString('ru-RU'), d2 = waTo().toLocaleDateString('ru-RU');
    $('#wt').value = `Скан за ${d1 === d2 ? d1 : `${d1}–${d2}`} завершен.\nНиже указал ваши коды:\n${codes.join(', ')}\n\n\nТакже хочу уведомить, что сегодня склад будет работать до ${hours} часов.\n@все`;
  };
  periodPicker($('#wd'), wper, act(waText));
  let wht; $('#wh').oninput = () => { localStorage.setItem('wa_hours', $('#wh').value.trim()); clearTimeout(wht); wht = setTimeout(act(waText), 300); };
  $('#wp').onchange = act(waText);
  if ($('#br')) $('#br').addEventListener('change', act(waText));
  // ---- Telegram: каждому клиенту его товары ----
  const TPL_KEY = 'tg_tpl';
  const tgParams = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return { mode: $('#tp').value, since: d.toISOString(), branch_id: brVal() || undefined }; };
  let tgPreview = null;
  const tgLoad = async () => {
    const p = tgParams();
    const r = await api('GET', `/notify/telegram/preview?mode=${p.mode}&since=${encodeURIComponent(p.since)}${p.branch_id ? '&branch_id=' + p.branch_id : ''}&template=${encodeURIComponent($('#tt').value || '')}`);
    tgPreview = r;
    if (!$('#tt').value) $('#tt').value = localStorage.getItem(TPL_KEY) || r.template;
    $('#tgbot').innerHTML = !r.bot ? '<div class="msg wr">Telegram-бот ещё не запускался: сообщения не уйдут.</div>' : r.alive ? '' : '<div class="msg wr">Telegram-бот сейчас не работает. Сообщения встанут в очередь и уйдут, когда бот запустится.</div>';
    const yes = r.clients.filter((c) => c.telegram), no = r.clients.filter((c) => !c.telegram);
    $('#tgl').innerHTML = !r.clients.length ? '<div class="empty" style="padding:8px">Сообщать некому: новых товаров нет</div>'
      : `<div class="msg ${yes.length ? 'ok' : 'wr'}">Получат сообщение: <b>${yes.length}</b> из ${r.clients.length} клиентов${no.length ? `. Без Telegram: <b>${no.length}</b>` : ''}</div>
        <details><summary>Список клиентов</summary><div class="list" style="margin-top:6px">${r.clients.map((c) => `<div class="li"><b class="mono">EXPO${c.code}</b><span style="flex:1">${esc(c.name)} · ${c.n} шт.</span>${c.telegram ? '<span class="tag ok">Telegram</span>' : `<span class="tag wr">нет Telegram</span><small class="nw" style="color:var(--mut)">${esc(c.phone)}</small>`}</div>`).join('')}</div></details>
        ${no.length ? '<small style="color:var(--mut)">Клиентам без Telegram сообщите через WhatsApp-группу. Подключить Telegram можно в разделе «Клиенты» → «Изменить».</small>' : ''}`;
    $('#tgs').innerHTML = r.sample ? `<div class="hint" style="margin-top:8px">Так увидит первый клиент:</div><pre style="white-space:pre-wrap;background:#f1f4fa;border-radius:10px;padding:10px;font:inherit;margin:4px 0 0">${esc(r.sample)}</pre>` : '';
    $('#tgo').disabled = !yes.length; $('#tgo').textContent = yes.length ? `Отправить в Telegram (${yes.length})` : 'Отправить в Telegram';
  };
  $('#tp').onchange = act(tgLoad);
  if ($('#br')) $('#br').addEventListener('change', act(tgLoad));
  let tt; $('#tt').oninput = () => { localStorage.setItem(TPL_KEY, $('#tt').value); clearTimeout(tt); tt = setTimeout(() => tgLoad().catch(() => {}), 500); };
  $('#tgo').onclick = act(async () => {
    const n = tgPreview?.clients.filter((c) => c.telegram).length || 0;
    if (!confirm(`Отправить личное сообщение в Telegram ${n} клиентам?`)) return;
    $('#tgo').disabled = true;
    try {
      const r = await api('POST', '/notify/telegram', { ...tgParams(), template: $('#tt').value });
      msg($('#tgm'), `Отправляю: ${r.queued} сообщений…`, 'wr');
      const poll = async (k = 0) => {
        const s = await api('GET', '/notify/telegram/batch/' + r.batch);
        if (s.pending && k < 40) { msg($('#tgm'), `Отправлено ${s.sent} из ${s.total}…`, 'wr'); return setTimeout(() => poll(k + 1).catch(() => {}), 1500); }
        $('#tgm').innerHTML = `<div class="msg ${s.failed || s.pending ? 'wr' : 'ok'}">Доставлено: <b>${s.sent}</b> из ${s.total}.${s.pending ? ` В очереди: ${s.pending} (уйдут, когда бот будет на связи).` : ''}${s.failed ? ` Не доставлено: ${s.failed}.` : ''}</div>
          ${s.errors.length ? `<div class="list">${s.errors.map((x) => `<div class="li"><b class="mono">EXPO${x.code}</b><span style="flex:1">${esc(x.name)}</span><small style="color:var(--er)">${esc(x.error)}</small></div>`).join('')}</div>` : ''}`;
        tgLoad().catch(() => {});
      };
      await poll();
    } catch (err) { msg($('#tgm'), err.message); $('#tgo').disabled = false; }
  });
  tgLoad().catch((e) => msg($('#tgl'), e.message));
  $('#wcp').onclick = async () => {
    const t = $('#wt').value.trim(); if (!t) return msg($('#rm'), 'Нет текста: за выбранный период ничего не принято', 'wr');
    try { await navigator.clipboard.writeText(t); } catch { $('#wt').select(); document.execCommand('copy'); }
    $('#wcp').textContent = '✓ Скопировано'; setTimeout(() => { if ($('#wcp')) $('#wcp').textContent = '📋 Скопировать'; }, 1500);
  };
  $('#wa').onclick = () => {
    const t = $('#wt').value.trim(); if (!t) return msg($('#rm'), 'Нет текста для отправки: за выбранный период ничего не принято', 'wr');
    window.open('https://wa.me/?text=' + encodeURIComponent(t), '_blank', 'noopener');
    localStorage.setItem(WA_KEY(), new Date().toISOString());
  };
  const feed = []; const sound = (ok) => { try { const a = new AudioContext(), o = a.createOscillator(); o.frequency.value = ok ? 880 : 220; o.connect(a.destination); o.start(); o.stop(a.currentTime + (ok ? 0.08 : 0.25)); } catch {} };
  const draw = () => { $('#feed').innerHTML = feed.slice(0, 15).map((f) => `<div class="li"><span class="tag ${f.ok ? 'ok' : 'er'}">${f.ok ? 'принято' : 'ошибка'}</span><span class="mono">${esc(f.track)}</span><span style="flex:1">${esc(f.text)}</span><small style="color:var(--mut)">${f.t}</small></div>`).join(''); };
  let shot = null; // последнее распознанное фото: { id, tracks } — привязываем к посылке, если трек с этого фото
  const submit = act(async () => {
    if ($('#tr').value.trim()) $('#tr').value = trackNorm($('#tr').value); // русская раскладка: НЕ… → YT…
    const track = $('#tr').value.trim(), code = $('#cc').value.trim(); if (!track || !code) return;
    const fromShot = shot && shot.tracks.includes(track.replace(/\s+/g, '').toUpperCase());
    const photo_id = fromShot && shot.id ? shot.id : undefined;
    // первый скан: если клиента с этим кодом нет, сервер создаст его по телефону с наклейки
    const row = fromShot ? shot.rows.find((x) => x.track === track.replace(/\s+/g, '').toUpperCase() && x.client_code === code.replace(/^EXP[OО0]?\s*/i, '')) : null;
    const isNew = !!row && row.phone_check === 'new_client', phone = isNew ? row.phone || undefined : undefined;
    try {
      const r = await api('POST', '/receive', { track, client_code: code, branch_id: brVal() || undefined, photo_id, phone, auto_create: isNew });
      msg($('#rm'), `Принято: ${r.track} → клиент ${r.client_code} (${r.client_name}) · ${r.branch}${r.client_created ? '. Новый клиент создан автоматически по коду с наклейки' : ''}${r.notified ? '. Клиенту уйдёт сообщение в Telegram' : ''}`, 'ok'); feed.unshift({ ok: 1, track: r.track, text: `клиент ${r.client_code}`, t: new Date().toLocaleTimeString('ru-RU') }); sound(true);
      $('#tr').value = ''; $('#cc').value = ''; msg($('#om'), ''); msg($('#pc'), ''); $('#tr').focus();
    } catch (err) { msg($('#rm'), err.message, err.error === 'DUPLICATE_SCAN' ? 'wr' : 'er'); feed.unshift({ ok: 0, track, text: err.message, t: new Date().toLocaleTimeString('ru-RU') }); sound(false); }
    draw(); waText().catch(() => {}); tgLoad().catch(() => {});
  });
  $('#go').onclick = submit;
  waText().catch(() => {});
  $('#tr').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#tr').value = trackNorm($('#tr').value); $('#cc').focus(); } };
  $('#tr').onchange = () => { if (/[А-ЯЁа-яё]/.test($('#tr').value)) $('#tr').value = trackNorm($('#tr').value); };
  $('#cc').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
  $('#ph').onchange = act(async () => {
    const fd = new FormData(); fd.append('image', $('#ph').files[0]);
    msg($('#om'), 'Распознаю фото…', 'wr'); msg($('#pc'), '');
    const r = await api('POST', '/ocr/recognize', fd, true); $('#ph').value = '';
    shot = { id: r.photo_id || null, tracks: (r.rows || []).map((x) => x.track).filter(Boolean), rows: r.rows || [] };
    if (!r.ok) return msg($('#om'), r.message, 'wr');
    const pick = (x) => {
      $('#tr').value = x.track; $('#cc').value = x.client_code; $('#cc').focus();
      msg($('#pc'), x.phone_text, { match: 'ok', close: 'wr', no_phone: 'wr', new_client: 'wr', by_phone: 'wr' }[x.phone_check] || 'er');
      if (x.already) { msg($('#pc'), x.already_text, 'er'); sound(false); }
      else if (x.track_read) $('#pc').insertAdjacentHTML('beforeend', `<div class="hint">На фото прочитано ${esc(x.track_read)}, в базе трек записан как ${esc(x.track)}</div>`);
    };
    pick(r);
    const line = (x) => `${x.track || 'трек не найден'} · ${x.expo || 'EXPO не найден'}${x.already ? ' · УЖЕ ПРИНЯТ' : x.status === 'ok' ? '' : ' · проверьте'}`;
    if (r.rows.length > 1) {
      msg($('#om'), `На фото несколько накладных (${r.rows.length}). Подставлена первая, нажмите нужную:`, 'ok');
      $('#om').insertAdjacentHTML('beforeend', `<div class="list" style="margin-top:6px">${r.rows.map((x, i) => `<button class="btn sec mono" data-ocr="${i}" style="text-align:left">${esc(line(x))}</button>`).join('')}</div>`);
      $('#om').querySelectorAll('[data-ocr]').forEach((b) => (b.onclick = () => pick(r.rows[b.dataset.ocr])));
    } else msg($('#om'), `Распознано: ${line(r.rows[0])}. Проверьте коды и подтвердите.`, r.status === 'ok' ? 'ok' : 'wr');
  });
};

// ---------- фото накладных ----------
const photoUrls = new Map();
async function photoSrc(id) {
  if (!photoUrls.has(id)) {
    const r = await fetch('/api/photos/' + id + '/file', { headers: { Authorization: 'Bearer ' + S.token } });
    if (!r.ok) throw new Error('Фото не найдено (возможно, уже удалено)');
    photoUrls.set(id, URL.createObjectURL(await r.blob()));
  }
  return photoUrls.get(id);
}
async function showPhoto(id, caption = '') {
  let dlg = $('#pdlg'); if (dlg) dlg.remove();
  document.body.insertAdjacentHTML('beforeend', `<dialog id="pdlg" class="dlg" style="width:min(900px,96vw)"><div class="row" style="justify-content:space-between;margin-bottom:10px"><b>${esc(caption || 'Фото накладной')}</b><button class="btn sec" type="button" id="px" style="min-height:36px" aria-label="Закрыть">✕</button></div><div id="pb"><div class="empty">Загрузка…</div></div></dialog>`);
  dlg = $('#pdlg'); $('#px').onclick = () => dlg.close(); dlg.addEventListener('close', () => dlg.remove()); dlg.showModal();
  try { $('#pb').innerHTML = `<img src="${await photoSrc(id)}" alt="Фото накладной" style="width:100%;border-radius:12px">`; } catch (e) { msg($('#pb'), e.message); }
}
const mb = (b) => (b / 1048576).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МБ';
// ---------- журнал ошибок (только главный администратор) ----------
VIEWS.errors = async (el) => {
  head('Ошибки', 'Сбои сайта, сканера и Telegram-бота. Одинаковые ошибки собираются в одну строку');
  if (S.user.role !== 'owner') { el.innerHTML = '<div class="card"><div class="empty">Раздел доступен главному администратору</div></div>'; return; }
  let resolved = false;
  el.innerHTML = `<div class="row" style="gap:8px;margin-bottom:12px"><button class="btn" id="tbe">🐞 Ошибки</button><button class="btn sec" id="tbi">🛠 Реестр доработок</button></div>
    <div id="pe"><div class="card"><h3 style="margin-top:0">Уведомления в Telegram</h3><div id="et"></div><div id="etm"></div></div>
    <div class="card"><div class="row" style="gap:10px;flex-wrap:wrap;justify-content:space-between">
      <div class="row" style="gap:8px"><button class="btn" id="eo">Открытые</button><button class="btn sec" id="er">Решённые</button></div>
      <div class="row" style="gap:8px"><button class="btn sec" id="ea">Отметить все решёнными</button><button class="btn dng" id="ed" hidden>Очистить решённые</button></div></div>
      <div id="em"></div><div id="el" class="list" style="margin-top:12px"></div></div></div>
    <div id="pi" hidden><div class="card"><p class="hint" style="margin-top:0">Все доработки и исправления системы по порядку: что было не так и что сделано. Реестр ведёт Claude и пополняет его с каждым обновлением.</p><div id="il" class="tbl"></div></div></div>`;
  const KIND = { fix: ['исправление', 'er'], feature: ['доработка', 'ok'] };
  const tab = async (imp) => {
    $('#pe').hidden = imp; $('#pi').hidden = !imp; $('#tbe').className = imp ? 'btn sec' : 'btn'; $('#tbi').className = imp ? 'btn' : 'btn sec';
    if (!imp) return;
    const list = await api('GET', '/errors/improvements');
    $('#il').innerHTML = `<table><thead><tr><th>№</th><th>Дата</th><th>Тип</th><th>Что было</th><th>Что сделано</th></tr></thead><tbody>${list.map((x) => `<tr>
      <td><b>${x.n}</b></td><td class="nw">${dd(x.date)}</td><td><span class="tag ${KIND[x.kind]?.[1] || ''}">${KIND[x.kind]?.[0] || esc(x.kind)}</span></td>
      <td>${x.problem ? esc(x.problem) : '<span style="color:var(--mut)">—</span>'}${(x.errors || []).length ? `<br><small style="color:var(--mut)">ошибки ${x.errors.map((e) => '#' + e).join(', ')}</small>` : ''}</td>
      <td><b>${esc(x.title)}</b><br><span style="color:var(--mut)">${esc(x.desc)}</span></td></tr>`).join('')}</tbody></table>`;
  };
  $('#tbe').onclick = () => tab(false);
  $('#tbi').onclick = () => tab(true);
  const LV = { error: ['ошибка', 'er'], warn: ['предупреждение', 'wr'] };
  const drawTg = (t) => {
    $('#et').innerHTML = t.dev
      ? `<p style="margin:0 0 10px">Новые ошибки приходят в «Бот доработок» (<b>@${esc(t.dev)}</b>) как задачи с кнопками «✅ В работу» и «❌ Отклонить». Повторы той же ошибки не присылаются. Когда ошибка исправлена, она сама отмечается решённой.</p>
         <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn sec" id="ett">Отправить тестовую ошибку</button></div>`
      : t.linked
      ? `<p style="margin:0 0 10px">Ошибки приходят в Telegram: <b>${esc(t.name || 'подключено')}</b>. Новая ошибка приходит сразу, повтор той же ошибки не чаще раза в 6 часов.</p>
         <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn sec" id="ett">Отправить тестовую ошибку</button><button class="btn sec" id="etl">Подключить другой Telegram</button><button class="btn dng" id="etx">Отключить</button></div>`
      : `<p style="margin:0 0 10px">Нажмите кнопку, откройте ссылку на телефоне или в Telegram на компьютере под своим личным аккаунтом и нажмите «Старт» (Start). После этого бот будет присылать вам новые ошибки.</p>
         <button class="btn" id="etl">Подключить Telegram</button>`;
    if ($('#etl')) $('#etl').onclick = async () => {
      try {
        const r = await api('POST', '/errors/telegram');
        $('#etm').innerHTML = `<div class="msg ok">Ссылка действует сутки: <a href="${esc(r.url)}" target="_blank" rel="noopener"><b>${esc(r.url)}</b></a><br>Откройте её и нажмите «Старт». Потом обновите эту страницу.</div>`;
        window.open(r.url, '_blank', 'noopener');
      } catch (e) { msg($('#etm'), e.message); }
    };
    if ($('#etx')) $('#etx').onclick = async () => { if (!confirm('Отключить уведомления об ошибках в Telegram?')) return; await api('DELETE', '/errors/telegram'); load(); };
    if ($('#ett')) $('#ett').onclick = async () => { await api('POST', '/errors/test'); msg($('#etm'), 'Тестовая запись создана, сообщение придёт в Telegram в течение минуты.', 'ok'); load(); };
  };
  const load = async () => {
    const d = await api('GET', `/errors${resolved ? '?resolved=1' : ''}`);
    drawTg(d.telegram);
    $('#eo').className = resolved ? 'btn sec' : 'btn'; $('#er').className = resolved ? 'btn' : 'btn sec';
    $('#eo').textContent = `Открытые (${d.open})`;
    $('#ea').hidden = resolved || !d.rows.length; $('#ed').hidden = !resolved || !d.rows.length;
    $('#el').innerHTML = d.rows.map((e) => `<div class="card" style="margin:0;padding:12px 14px">
      <div class="row" style="justify-content:space-between;gap:8px;flex-wrap:wrap"><div><b>#${e.id}</b> <span class="tag ${LV[e.level]?.[1] || 'er'}">${LV[e.level]?.[0] || e.level}</span> <span class="tag">${esc(e.source_name)}</span>${e.count > 1 ? ` <span class="tag wr">×${fmt(e.count)}</span>` : ''}</div>
        <div class="row" style="gap:6px">${e.ctx?.photo_id ? `<button class="btn sec" data-ph="${e.ctx.photo_id}" style="min-height:34px">📷 Фото</button>` : ''}${resolved ? '' : `<button class="btn sec" data-ok="${e.id}" style="min-height:34px">✓ Решено</button>`}</div></div>
      <div style="margin:8px 0 4px;font-weight:600;word-break:break-word">${esc(e.title)}</div>
      <div class="hint" style="margin:0">Первый раз: ${dt(e.first_at)} · последний: ${dt(e.last_at)}${e.notified_at ? ' · отправлено в Telegram' : ''}${e.resolved_at ? ' · решено ' + dt(e.resolved_at) : ''}</div>
      ${e.details ? `<details style="margin-top:6px"><summary style="cursor:pointer;color:var(--mut)">Подробности</summary><pre style="white-space:pre-wrap;word-break:break-word;font-size:12px;max-height:300px;overflow:auto;margin:6px 0 0">${esc(e.details)}</pre></details>` : ''}
    </div>`).join('') || `<div class="empty">${resolved ? 'Решённых ошибок нет' : 'Ошибок нет 🎉'}</div>`;
    el.querySelectorAll('[data-ok]').forEach((b) => (b.onclick = async () => { await api('POST', `/errors/${b.dataset.ok}/resolve`); load(); }));
    el.querySelectorAll('[data-ph]').forEach((b) => (b.onclick = () => showPhoto(b.dataset.ph)));
  };
  $('#eo').onclick = () => { resolved = false; load(); };
  $('#er').onclick = () => { resolved = true; load(); };
  $('#ea').onclick = async () => { if (!confirm('Отметить все открытые ошибки решёнными?')) return; await api('POST', '/errors/resolve-all'); load(); };
  $('#ed').onclick = async () => { if (!confirm('Удалить все решённые ошибки из журнала?')) return; await api('DELETE', '/errors/resolved'); load(); };
  await load();
};

VIEWS.photos = async (el) => {
  head('Фото накладных', 'Фото с приёмки. Удаляются сами, когда клиент забрал все посылки с фото');
  if (S.user.role !== 'owner') { el.innerHTML = '<div class="card"><div class="empty">Галерея доступна главному администратору</div></div>'; return; }
  const P = { q: '', offset: 0, sel: new Set() };
  el.innerHTML = `<div class="card"><div class="row" style="gap:10px;flex-wrap:wrap"><input id="gq" data-scan placeholder="Трек-код или код клиента" style="flex:1;min-width:200px">
    <button class="btn sec" id="gzip" title="Все фото и таблица manifest (трек, код клиента, телефон, что распознал сканер)">⬇️ Скачать все (zip)</button><button class="btn sec" id="gsa">Выбрать все на странице</button><button class="btn dng" id="gds" disabled>Удалить выбранные</button><button class="btn dng" id="gda">Удалить все фото</button></div>
    <div id="gi" class="hint" style="margin:10px 0 0"></div><div id="gm"></div></div><div id="gg" class="gal"></div><div class="row" id="gp" style="justify-content:center;margin-top:12px"></div>`;
  const ST2 = { in_transit: 'в пути', on_stock: 'на складе', issued: 'выдано' };
  const upd = () => { $('#gds').disabled = !P.sel.size; $('#gds').textContent = P.sel.size ? `Удалить выбранные (${P.sel.size})` : 'Удалить выбранные'; };
  const load = async () => {
    const d = await api('GET', `/photos?q=${encodeURIComponent(P.q)}&offset=${P.offset}&limit=60`);
    $('#gi').textContent = `Всего фото: ${fmt(d.total)} · занимают ${mb(d.bytes)}. Удаляются сами, только когда клиент забрал все посылки с фото.`;
    $('#gg').innerHTML = d.photos.map((p) => `<div class="gcard ${P.sel.has(p.id) ? 'on' : ''}" data-id="${p.id}">
      <div class="gimg" data-open="${p.id}"><span class="empty">…</span></div>
      <label class="row" style="gap:6px;margin-top:6px"><input type="checkbox" data-sel="${p.id}" ${P.sel.has(p.id) ? 'checked' : ''} style="width:18px;height:18px;min-height:auto"><small>${dt(p.created_at)}</small></label>
      <small style="color:var(--mut)">${p.source === 'bot' ? 'Telegram' : 'Сайт'} · ${esc(p.user_name || '')}</small>
      <small class="mono">${p.parcels.length ? p.parcels.map((x) => `${esc(x.track)}${x.code ? ' → EXPO' + x.code : ''} (${ST2[x.status] || x.status})`).join('<br>') : '<span style="color:var(--mut)">не принято</span>'}</small></div>`).join('') || '<div class="card"><div class="empty">Фото пока нет</div></div>';
    $('#gp').innerHTML = `${P.offset ? '<button class="btn sec" id="gprev">← Назад</button>' : ''}${P.offset + 60 < d.total ? '<button class="btn sec" id="gnext">Дальше →</button>' : ''}`;
    if ($('#gprev')) $('#gprev').onclick = () => { P.offset = Math.max(0, P.offset - 60); load(); };
    if ($('#gnext')) $('#gnext').onclick = () => { P.offset += 60; load(); };
    document.querySelectorAll('[data-sel]').forEach((c) => (c.onchange = () => { const id = +c.dataset.sel; c.checked ? P.sel.add(id) : P.sel.delete(id); c.closest('.gcard').classList.toggle('on', c.checked); upd(); }));
    document.querySelectorAll('[data-open]').forEach((g) => {
      const id = +g.dataset.open; g.onclick = () => showPhoto(id);
      photoSrc(id).then((u) => { g.innerHTML = `<img src="${u}" alt="" loading="lazy">`; }).catch(() => { g.innerHTML = '<span class="empty">нет файла</span>'; });
    });
    $('#gsa').onclick = () => { d.photos.forEach((p) => P.sel.add(p.id)); load(); };
    upd();
  };
  let t; $('#gq').oninput = () => { clearTimeout(t); t = setTimeout(() => { P.q = $('#gq').value.trim(); P.offset = 0; load(); }, 250); };
  $('#gzip').onclick = act(async () => {
    try { const r = await api('POST', '/photos/export-link'); location.href = r.url; msg($('#gm'), 'Архив скачивается. Чем больше фото, тем дольше: не закрывайте страницу до конца загрузки', 'ok'); } catch (e) { msg($('#gm'), e.message); }
  });
  $('#gds').onclick = act(async () => {
    if (!confirm(`Удалить выбранные фото (${P.sel.size})? Восстановить их будет нельзя.`)) return;
    try { const r = await api('DELETE', '/photos', { ids: [...P.sel] }); P.sel.clear(); msg($('#gm'), `Удалено фото: ${r.deleted}`, 'ok'); load(); } catch (e) { msg($('#gm'), e.message); }
  });
  $('#gda').onclick = act(async () => {
    if (!confirm('Удалить ВСЕ фото накладных? Восстановить их будет нельзя.')) return;
    if (prompt('Для подтверждения напишите слово: УДАЛИТЬ') !== 'УДАЛИТЬ') return msg($('#gm'), 'Не подтверждено — ничего не удалено');
    try { const r = await api('DELETE', '/photos', { all: true }); P.sel.clear(); msg($('#gm'), `Удалено фото: ${r.deleted}`, 'ok'); load(); } catch (e) { msg($('#gm'), e.message); }
  });
  await load();
};

// маленький календарь для выбора периода: первый клик — начало, второй — конец; слева быстрые варианты
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
function periodPicker(btn, state, onChange) {
  const fmtD = (s) => { const [y, m, d] = s.split('-'); return `${d}.${m}.${y}`; };
  const label = () => { btn.innerHTML = `📅 ${state.from || state.to ? `${state.from ? fmtD(state.from) : '…'} — ${state.to ? fmtD(state.to) : '…'}` : 'Весь период'}`; };
  label();
  let pop = null, view, pick;
  const close = () => { if (pop) { pop.remove(); pop = null; document.removeEventListener('mousedown', outside, true); } };
  const outside = (e) => { if (pop && !pop.contains(e.target) && e.target !== btn) close(); };
  const apply = (f, t) => { state.from = f || ''; state.to = t || ''; label(); close(); onChange(); };
  const draw = () => {
    const y = view.getFullYear(), m = view.getMonth(), first = (new Date(y, m, 1).getDay() + 6) % 7, n = new Date(y, m + 1, 0).getDate(), today = ymd(new Date());
    const a = pick ?? state.from, b = pick ? '' : state.to;
    let cells = '<span></span>'.repeat(first);
    for (let d = 1; d <= n; d++) {
      const k = ymd(new Date(y, m, d));
      const cls = [k === a || k === b ? 'sel' : '', a && b && k > a && k < b ? 'in' : '', k === today ? 'today' : ''].filter(Boolean).join(' ');
      cells += `<button type="button" data-d="${k}" class="${cls}">${d}</button>`;
    }
    pop.innerHTML = `<div class="pp-pre">${PRESETS.map(([id, name]) => `<button type="button" data-p="${id}">${name}</button>`).join('')}<button type="button" data-p="all">Весь период</button></div>
      <div class="pp-cal"><div class="pp-head"><button type="button" data-nav="-1" aria-label="Предыдущий месяц">‹</button><b>${MONTHS[m]} ${y}</b><button type="button" data-nav="1" aria-label="Следующий месяц">›</button></div>
      <div class="pp-grid pp-wd"><span>Пн</span><span>Вт</span><span>Ср</span><span>Чт</span><span>Пт</span><span>Сб</span><span>Вс</span></div><div class="pp-grid">${cells}</div>
      <div class="pp-hint">${pick ? 'Теперь выберите конец периода' : 'Выберите начало периода'}</div></div>`;
    pop.querySelectorAll('[data-nav]').forEach((x) => (x.onclick = () => { view = new Date(y, m + Number(x.dataset.nav), 1); draw(); }));
    pop.querySelectorAll('[data-d]').forEach((x) => (x.onclick = () => {
      const k = x.dataset.d;
      if (!pick) { pick = k; draw(); return; }
      const [f, t] = k < pick ? [k, pick] : [pick, k]; pick = null; apply(f, t);
    }));
    pop.querySelectorAll('[data-p]').forEach((x) => (x.onclick = () => {
      if (x.dataset.p === 'all') return apply('', '');
      const [f, t] = PRESETS.find((p) => p[0] === x.dataset.p)[2](); apply(ymd(f), ymd(t));
    }));
  };
  btn.onclick = () => {
    if (pop) return close();
    pick = null; view = state.from ? new Date(state.from + 'T00:00') : new Date(); view = new Date(view.getFullYear(), view.getMonth(), 1);
    pop = document.createElement('div'); pop.className = 'pp'; btn.parentElement.style.position = 'relative'; btn.after(pop);
    pop.style.left = btn.offsetLeft + 'px'; pop.style.top = btn.offsetTop + btn.offsetHeight + 6 + 'px';
    draw(); document.addEventListener('mousedown', outside, true);
  };
  return { label };
}

// трек-код как на сервере: скан в русской раскладке (НЕ… → YT…, ОЕ… → JT…) и похожие кириллические буквы
const TR_RU = 'ЙЦУКЕНГШЩЗФЫВАПРОЛДЯЧСМИТЬ', TR_EN = 'QWERTYUIOPASDFGHJKLZXCVBNM', TR_HO = { А: 'A', В: 'B', Е: 'E', Ё: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', І: 'I', Ј: 'J' };
// поля для ручного сканера (data-scan): буквы русской раскладки сразу меняются на латиницу по клавишам (НЕ… → YT…, УЧЗЩ → EXPO),
// поэтому переключать раскладку Windows не нужно
const KB_RU = 'ЙЦУКЕНГШЩЗФЫВАПРОЛДЖЭЯЧСМИТЬБЮЁХЪ', KB_EN = 'QWERTYUIOPASDFGHJKL;\'ZXCVBNM,.`[]';
// казахская раскладка «КАЗ»: в верхнем ряду вместо цифр буквы (78166… → «.ү",,ң…»), буквы те же, что в русской
const KB_KZ = { '"': '1', Ә: '2', І: '3', Ң: '4', Ғ: '5', ',': '6', '.': '7', Ү: '8', Ұ: '9', Қ: '0', Ө: '-', Һ: '=' };
function kzFix(v) { const t = String(v || '').toUpperCase(); if (!/[ӘҢҒҮҰҚӨҺ"]/.test(t) && !(/І/.test(t) && !/[A-Z]/.test(t))) return v; return [...t].map((ch) => KB_KZ[ch] ?? ch).join(''); }
function layoutFix(v) { return [...kzFix(v)].map((ch) => { const i = KB_RU.indexOf(ch.toUpperCase()); return i < 0 ? ch : KB_EN[i]; }).join(''); }
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el.matches || !el.matches('input[data-scan]') || !/[А-Яа-яЁёӘәІіҢңҒғҮүҰұҚқӨөҺһ"]/.test(el.value)) return;
  const pos = el.selectionStart; el.value = layoutFix(el.value);
  try { el.setSelectionRange(pos, pos); } catch {}
}, true);
function trackNorm(t) {
  t = kzFix(String(t || '').normalize('NFKC')).toUpperCase();
  if (/[А-ЯЁІЈ]/.test(t) && /\d/.test(t)) { const mx = /[A-Z]/.test(t); t = [...t].map((ch) => (mx ? TR_HO[ch] : TR_EN[TR_RU.indexOf(ch)]) ?? ch).join(''); }
  return t.replace(/[^A-Z0-9-]/g, '');
}

VIEWS.server = async (el) => {
  head('Сервер', 'Нагрузка на процессор, память и диск. Обновляется каждые 10 секунд');
  if (S.user.role !== 'owner') { el.innerHTML = '<div class="card"><div class="empty">Доступно главному администратору</div></div>'; return; }
  const gb = (b) => (b / 1073741824).toFixed(1).replace('.', ',') + ' ГБ';
  const up = (s) => { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d} дн. ${h} ч` : h ? `${h} ч ${m} мин` : `${m} мин`; };
  const col = (p) => (p >= 85 ? 'var(--er)' : p >= 60 ? '#f0a020' : 'var(--ok)');
  let first = true; // цифры «набегают» только при открытии, а не при каждом обновлении
  const tile = (t, v, d, p) => `<div class="stat"><div class="t">${t}</div><div class="n${first ? '' : ' nocu'}" style="color:${p == null ? 'inherit' : col(p)}">${v}</div><div class="d">${d}</div>${p == null ? '' : `<div style="height:6px;border-radius:3px;background:var(--line,#e5e7eb);margin-top:8px"><div style="height:6px;border-radius:3px;width:${Math.min(100, p)}%;background:${col(p)}"></div></div>`}</div>`;
  const chart = (h) => {
    if (h.length < 2) return '<div class="empty">График появится через несколько минут: точка записывается раз в минуту</div>';
    const W = 800, H = 180, x = (i) => (i / (h.length - 1)) * W, y = (v) => H - (Math.min(100, v) / 100) * H;
    const line = (k) => h.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join('');
    const t = (i) => new Date(h[i].at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    return `<svg viewBox="0 0 ${W} ${H + 20}" style="width:100%;height:auto" preserveAspectRatio="none">
      ${[25, 50, 75].map((g) => `<line x1="0" x2="${W}" y1="${y(g)}" y2="${y(g)}" stroke="currentColor" stroke-opacity=".12"/><text x="4" y="${y(g) - 3}" font-size="11" fill="currentColor" fill-opacity=".5">${g}%</text>`).join('')}
      <path d="${line('mem')}" fill="none" stroke="#7a5af8" stroke-width="2"/><path d="${line('cpu')}" fill="none" stroke="#2f6bff" stroke-width="2"/>
      <text x="0" y="${H + 16}" font-size="11" fill="currentColor" fill-opacity=".6">${t(0)}</text><text x="${W}" y="${H + 16}" font-size="11" text-anchor="end" fill="currentColor" fill-opacity=".6">${t(h.length - 1)}</text></svg>`;
  };
  el.innerHTML = '<div id="sv"><div class="card"><div class="empty">Загрузка…</div></div></div>';
  const load = async () => {
    const d = await api('GET', '/system');
    if (route() !== 'server' || !$('#sv')) return false;
    const o = d.ocr;
    $('#sv').innerHTML = `<div class="cards">
        ${tile('Процессор', `${String(d.cpu).replace('.', ',')}%`, `ядер: ${d.cores} · загрузка ${d.load.map((v) => String(v).replace('.', ',')).join(' / ')}`, d.cpu)}
        ${tile('Память', `${String(d.mem.pct).replace('.', ',')}%`, `${gb(d.mem.used)} из ${gb(d.mem.total)}${d.mem.swap_total ? ` · подкачка ${gb(d.mem.swap_used)}` : ''}`, d.mem.pct)}
        ${d.disk ? tile('Диск', `${String(d.disk.pct).replace('.', ',')}%`, `${gb(d.disk.used)} из ${gb(d.disk.total)}`, d.disk.pct) : ''}
        ${tile('Распознавание фото', o.count ? `${(o.avg_ocr_ms / 1000).toFixed(1).replace('.', ',')} с` : '—', o.count ? `в среднем за ${o.count} фото · сверка с базой ${o.avg_db_ms} мс` : 'ещё не было фото с последнего запуска', null)}
      </div>
      <div class="card"><div class="row" style="justify-content:space-between"><h3>Нагрузка за сутки</h3><span><span style="color:#2f6bff">●</span> Процессор <span style="color:#7a5af8">●</span> Память</span></div>${chart(d.history)}
        <div class="hint" style="margin-top:8px">${esc(d.cpu_model)} · сервер работает ${up(d.uptime_s)}, сайт перезапускался ${up(d.app_uptime_s)} назад (при каждом обновлении). История хранится с последнего перезапуска.</div></div>
      ${o.last.length ? `<div class="card"><h3>Последние распознавания</h3><div class="list">${o.last.map((x) => `<div class="li"><small style="color:var(--mut)">${dt(x.at)}</small><span style="flex:1">сканер ${(x.ocr_ms / 1000).toFixed(1).replace('.', ',')} с · база ${x.db_ms} мс</span></div>`).join('')}</div></div>` : ''}`;
    first = false;
    return true;
  };
  await load();
  const tick = async () => { try { if (await load() !== false) setTimeout(tick, 10e3); } catch { if (route() === 'server') setTimeout(tick, 30e3); } };
  setTimeout(tick, 10e3);
};

VIEWS.parcels = async (el) => {
  head('Все трек-коды', 'Поиск по трек-коду или личному коду клиента');
  el.innerHTML = `<div class="card"><div class="row" style="margin-bottom:12px"><input id="q" data-scan placeholder="Трек-код или код клиента" style="flex:1;min-width:220px"><select id="st"><option value="">Все статусы</option><option value="in_transit">В пути</option><option value="on_stock">На складе</option><option value="issued">Выдано</option></select><button class="btn sec" id="px">⬇ Excel</button></div>
    <div class="row" style="margin:-4px 0 12px;gap:8px;align-items:center"><span class="hint" style="margin:0">Период</span><select id="pdb"><option value="received">по дате приёмки</option><option value="shipped">по дате отправки</option><option value="issued">по дате выдачи</option></select><button class="btn sec" id="pper" type="button">📅 Весь период</button></div>
    <div id="pn" class="hint" style="margin:0 0 8px"></div><div class="tbl" id="tb"></div><div id="pmore" style="margin-top:12px;text-align:center"></div><div id="pxm"></div></div><div id="hist"></div>`;
  const PAGE = 100; let rows = [], total = 0, seq = 0; const per = { from: '', to: '' };
  const canMove = ['owner', 'branch_admin'].includes(S.user.role);
  const qs = () => `q=${encodeURIComponent($('#q').value)}&status=${$('#st').value}` + (per.from || per.to ? `&date_by=${$('#pdb').value}&from=${per.from}&to=${per.to}` : '');
  const row = (p) => `<tr><td><a href="#" data-h="${esc(p.track)}" class="mono">${esc(p.track)}</a></td><td>${stTag(p.status, p.branch)}</td><td class="nw">${p.client_code ?? '—'}${canMove && p.status !== 'issued' ? ` <button class="btn sec" data-mv="${esc(p.track)}" data-cc="${p.client_code ?? ''}" style="min-height:28px;padding:0 6px" title="Сменить клиента">✏️</button>` : ''}${canMove && p.status !== 'issued' && !p.weighing_id ? ` <button class="btn sec" data-del="${esc(p.track)}" style="min-height:28px;padding:0 6px" title="Удалить трек-код">🗑</button>` : ''}</td><td>${dd(p.shipped_at)}</td><td>${dd(p.received_at)}</td><td>${dd(p.issued_at)}</td><td>${p.weight_kg ? kg(p.weight_kg) : '—'}${p.photo_id && S.user.role !== 'warehouse' ? ` <button class="btn sec" data-ph="${p.photo_id}" style="min-height:32px;padding:0 8px" title="Фото накладной">📷</button>` : ''}</td></tr>`;
  const paint = () => {
    $('#pn').textContent = total ? `Найдено: ${total.toLocaleString('ru-RU')}${rows.length < total ? `, показано ${rows.length}` : ''}` : '';
    $('#tb').innerHTML = `<table><thead><tr><th>Трек-код</th><th>Статус</th><th>Клиент</th><th>Отправлен</th><th>Принят</th><th>Выдан</th><th>Вес</th></tr></thead><tbody>${rows.map(row).join('') || '<tr><td colspan="7" class="empty">Ничего не найдено</td></tr>'}</tbody></table>`;
    $('#pmore').innerHTML = rows.length < total ? `<button class="btn sec" id="pm">Показать ещё ${Math.min(PAGE, total - rows.length)}</button>` : '';
    if ($('#pm')) $('#pm').onclick = act(() => list(true));
    document.querySelectorAll('[data-ph]').forEach((b) => (b.onclick = () => showPhoto(b.dataset.ph)));
    document.querySelectorAll('[data-mv]').forEach((b) => (b.onclick = act(async () => {
      const cur = b.dataset.cc, v = prompt(`Трек ${b.dataset.mv}${cur ? `, сейчас клиент EXPO${cur}` : ''}.\nНовый код клиента:`, cur);
      if (v == null || !v.trim() || v.trim() === cur) return;
      const reason = prompt('Причина (необязательно), например «код прочитан неверно»:', '') ?? '';
      try {
        const r = await api('POST', `/parcels/${encodeURIComponent(b.dataset.mv)}/reassign`, { client_code: v.trim(), reason });
        const it = rows.find((x) => x.track === b.dataset.mv); if (it) it.client_code = r.client_code;
        paint(); msg($('#pxm'), `Трек ${r.track}: клиент ${r.from_code != null ? `EXPO${r.from_code} → ` : ''}EXPO${r.client_code}`, 'ok');
      } catch (e) { msg($('#pxm'), e.message); }
    })));
    document.querySelectorAll('[data-del]').forEach((b) => (b.onclick = act(async () => {
      const t = b.dataset.del, tail = t.slice(-4);
      const v = prompt(`Удалить трек ${t}? Восстановить его будет нельзя.\nДля подтверждения введите последние 4 символа трека (${tail}):`, '');
      if (v == null) return;
      if (v.trim().toUpperCase() !== tail.toUpperCase()) return msg($('#pxm'), 'Не подтверждено, трек не удалён');
      const reason = prompt('Причина (необязательно), например «ошибочный трек»:', '') ?? '';
      try {
        await api('DELETE', `/parcels/${encodeURIComponent(t)}`, { reason });
        rows = rows.filter((x) => x.track !== t); total = Math.max(0, total - 1);
        paint(); msg($('#pxm'), `Трек ${t} удалён`, 'ok');
      } catch (e) { msg($('#pxm'), e.message); }
    })));
    document.querySelectorAll('[data-h]').forEach((a) => (a.onclick = act(async (e) => {
      e.preventDefault(); const h = await api('GET', `/parcels/${encodeURIComponent(a.dataset.h)}/history`);
      $('#hist').innerHTML = `<div class="card"><h3>История ${esc(a.dataset.h)}</h3><div class="list">${h.map((x) => `<div class="li"><b>${esc(x.action)}</b><span style="flex:1;color:var(--mut)">${esc(JSON.stringify(x.details))}</span><small>${dt(x.created_at)} · ${esc(x.user_name || '')}</small></div>`).join('') || '<div class="empty">Событий нет</div>'}</div></div>`;
    })));
  };
  const list = async (more = false) => {
    const my = ++seq;
    const [page, cnt] = await Promise.all([api('GET', `/parcels?${qs()}&limit=${PAGE}&offset=${more ? rows.length : 0}`), more ? null : api('GET', `/parcels/count?${qs()}`)]);
    if (my !== seq) return; // пока ждали, фильтр поменяли
    rows = more ? rows.concat(page) : page; if (cnt) total = cnt.total;
    paint();
  };
  $('#px').onclick = act(async () => {
    $('#px').disabled = true;
    try {
      const r = await fetch('/api/parcels/export.xlsx?' + qs(), { headers: { Authorization: 'Bearer ' + S.token } });
      if (!r.ok) throw new Error('Не удалось сделать выгрузку');
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = `Трек-коды-${ymd(new Date())}.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      msg($('#pxm'), '');
    } catch (e) { msg($('#pxm'), e.message); } finally { $('#px').disabled = false; }
  });
  let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(act(() => list()), 250); }; // выбрали статус «Выдано» — период удобнее считать по дате выдачи, «На складе» — по дате приёмки
  $('#st').onchange = act(() => { if ($('#st').value === 'issued') $('#pdb').value = 'issued'; else if ($('#st').value === 'on_stock') $('#pdb').value = 'received'; return list(); });
  $('#pdb').onchange = act(() => list());
  periodPicker($('#pper'), per, act(() => list()));
  await list();
};

const tg = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU') + ' ₸';
const dueBox = (label, sum) => `<div class="kpi"><div class="l">${label}</div><div class="big">${tg(sum)}</div></div>`;

// ---- Голосовая приёмка (бета): трек — ручным сканером, номер клиента — голосом в гарнитуру ----
// Отдельная страница, обычная «Приёмка» не меняется. Распознавание речи — встроенное в Chrome (Web Speech API, ru-RU).
const RU_NUM = {
  ноль: 0, нуль: 0, один: 1, одна: 1, одно: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
  десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19,
  двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90,
  сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500, шестьсот: 600, семьсот: 700, восемьсот: 800, девятьсот: 900,
};
// «сто двадцать три» → 123, «ноль шесть» → 6, «один два три» → 123, «1 435» → 1435, «экспо 208» → 208
function voiceNumber(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е').replace(/экспо|expo|эксп|код|клиент[а-я]*|номер/g, ' ').replace(/[^\dа-я ]/g, ' ').trim();
  if (!t) return null;
  const toks = t.split(/\s+/).filter(Boolean);
  if (toks.every((w) => /^\d+$/.test(w))) { const n = Number(toks.join('')); return n >= 1 && n <= 9999 ? n : null; }
  const vals = [];
  for (const w of toks) {
    if (/^\d+$/.test(w)) { vals.push({ v: Number(w), digit: w.length === 1 }); continue; }
    if (/^тысяч/.test(w)) { vals.push({ k: 1000 }); continue; }
    if (!(w in RU_NUM)) continue; // посторонние слова пропускаем
    vals.push({ v: RU_NUM[w], digit: RU_NUM[w] < 10 });
  }
  if (!vals.length) return null;
  // одни цифры по отдельности («ноль шесть», «один два три») — склеиваем
  if (vals.length > 1 && vals.every((x) => x.digit)) { const n = Number(vals.map((x) => x.v).join('')); return n >= 1 && n <= 9999 ? n : null; }
  let total = 0, cur = 0;
  for (const x of vals) { if (x.k) { total += (cur || 1) * 1000; cur = 0; } else cur += x.v; }
  const n = total + cur;
  return n >= 1 && n <= 9999 ? n : null;
}
VIEWS.voice = async (el) => {
  head('Голосовая приёмка (бета)', 'Пикните трек-код сканером и скажите номер клиента с этикетки');
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  el.innerHTML = `<div class="grid2b"><div class="card"><div class="list">
    ${SR ? '' : '<div class="msg er">Этот браузер не умеет распознавать речь. Откройте страницу в Google Chrome (на компьютере или Android). Номер клиента можно ввести вручную ниже.</div>'}
    <div id="vfx"></div>
    <label class="f">Трек-код (сканером)<input id="vt" data-scan class="mono" autocomplete="off" autofocus style="font-size:22px"></label>
    <div id="vs" class="vbox"><div class="vmic">🎤</div><div class="vtx">Пикните трек-код</div></div>
    <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn sec" id="vr" type="button">🎤 Сказать номер ещё раз</button><button class="btn sec" id="vx" type="button">✖ Отмена</button></div>
    <details><summary>Ввести номер клиента вручную</summary><form class="row" id="vmf" style="gap:8px;margin-top:8px"><input id="vc" inputmode="numeric" placeholder="например, 208" style="flex:1;min-width:0"><button class="btn">Принять</button></form></details>
    <small style="color:var(--mut)">Как работает: пикнули трек, страница слушает гарнитуру. Скажите номер, например «сто двадцать три» или «ноль шесть». Через секунду посылка принимается. Если номер услышан неверно, скажите «нет» или «отмена» и повторите. «Да» принимает сразу.</small>
    </div></div>
    <div class="card"><h3>Лента</h3><div class="list" id="vfeed"><div class="empty">Пока пусто</div></div></div></div>`;
  const feed = [], st = { track: '', code: null, client: null, timer: null, rec: null, phase: 'idle', fixed: null };
  const beep = (ok) => { try { const a = beep.c || (beep.c = new (window.AudioContext || window.webkitAudioContext)()), o = a.createOscillator(), g = a.createGain(); o.frequency.value = ok ? 880 : 220; g.gain.value = 0.1; o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + (ok ? 0.12 : 0.35)); } catch {} };
  const say = (t) => { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'ru-RU'; u.rate = 1.15; speechSynthesis.speak(u); } catch {} };
  const show = (text, cls = '', mic = false) => { $('#vs').className = 'vbox ' + cls + (mic ? ' on' : ''); $('#vs .vtx').innerHTML = text; };
  const drawFeed = () => { $('#vfeed').innerHTML = feed.slice(0, 20).map((f) => `<div class="li"><span class="tag ${f.ok ? 'ok' : 'er'}">${f.ok ? 'принято' : 'ошибка'}</span><span class="mono">${esc(f.track)}</span><span style="flex:1">${esc(f.text)}</span><small style="color:var(--mut)">${f.t}</small></div>`).join('') || '<div class="empty">Пока пусто</div>'; };
  const stopRec = () => { if (st.rec) { try { st.rec.onresult = st.rec.onend = st.rec.onerror = null; st.rec.abort(); } catch {} st.rec = null; } };
  const reset = (text = st.fixed ? `Пикните следующий товар EXPO${st.fixed.code}` : 'Пикните следующий трек-код') => { clearTimeout(st.timer); stopRec(); Object.assign(st, { track: '', code: null, client: null, phase: 'idle' }); $('#vt').value = ''; show(text); $('#vt').focus(); idleListen(); };
  // ---- голосовые команды, пока ждём трек: «приёмка 85» — все следующие товары на клиента 85; «выдача 85» — открыть выдачу ----
  const CMD_IN = /(^|\s)(при[её]м|прин[яи])/i, CMD_OUT = /(^|\s)выда/i, CMD_END = /(^|\s)(готово|стоп|закончи|конец|заверш)/i;
  const idleListen = () => { if (st.phase === 'idle' && alive()) setTimeout(() => { if (st.phase === 'idle' && !st.rec) listen(onIdle); }, 300); };
  const onIdle = async (alts) => {
    const t = alts.join(' | ');
    if (st.fixed && CMD_END.test(t)) { endFixed(); return; }
    const hit = alts.find((a) => (CMD_IN.test(a) || CMD_OUT.test(a)) && voiceNumber(a) != null);
    if (!hit) return; // посторонний разговор — продолжаем слушать
    const n = voiceNumber(hit);
    if (CMD_OUT.test(hit)) { sessionStorage.issueQ = String(n); say(`Выдача ${n}`); location.hash = '#/issue'; return; }
    await startFixed(n);
  };
  const drawFixed = () => {
    const f = st.fixed;
    $('#vfx').innerHTML = f ? `<div class="msg ok" style="display:block"><div style="font-size:22px;font-weight:800">Приёмка на EXPO${f.code}</div>${esc(f.name || 'без имени')} · принято: <b>${f.tracks.length}</b>
      <form class="row" id="vwf" style="gap:8px;margin-top:8px;flex-wrap:wrap"><input id="vww" inputmode="decimal" placeholder="Общий вес, кг" style="flex:1;min-width:120px"><button class="btn sec" ${f.tracks.length ? '' : 'disabled'}>⚖ Записать вес</button><button class="btn sec" type="button" id="vfe">✔ Завершить</button></form>
      <div id="vwm"></div></div>` : `<p class="hint" style="margin:0">🎙 Скажите <b>«приёмка 85»</b> — все следующие товары примутся на клиента 85 без номера. <b>«Выдача 85»</b> — откроет выдачу этого клиента. «Готово» — закончить.</p>`;
    if (!f) return;
    $('#vfe').onclick = () => endFixed();
    $('#vwf').onsubmit = act(async (e) => {
      e.preventDefault();
      try {
        const w = await api('GET', '/weighing/client/' + f.code);
        const ids = w.unweighed.filter((p) => f.tracks.includes(p.track)).map((p) => p.id);
        if (!ids.length) { msg($('#vwm'), 'Эти товары уже взвешены'); return; }
        const r = await api('POST', '/weighing/batch', { parcel_ids: ids, weight: $('#vww').value, client_code: String(f.code) });
        f.weighed = (f.weighed || 0) + ids.length; $('#vww').value = '';
        msg($('#vwm'), `Вес записан: ${kg(r.total_kg)} за ${ids.length} шт.${r.amount ? ` · ${tg(r.amount)}` : ''}`, 'ok'); say('Вес записан');
      } catch (err) { msg($('#vwm'), err.message); }
      $('#vt').focus();
    });
  };
  const startFixed = async (n) => {
    let cl = null; try { cl = (await api('GET', '/finance/client/' + n)).client; } catch {}
    if (!cl) { beep(false); say(`Клиента ${n} нет`); show(`Клиента <b>EXPO${n}</b> нет в базе. Создайте его в «Клиенты» или скажите другой номер`, 'er'); idleListen(); return; }
    st.fixed = { code: n, name: cl.first_name, tracks: [] }; drawFixed(); beep(true); say(`Приёмка ${n}`);
    show(`Пикните товары клиента <b>EXPO${n}</b>`, 'ok'); $('#vt').focus(); idleListen();
  };
  const endFixed = () => { if (!st.fixed) return; const f = st.fixed; st.fixed = null; drawFixed(); say('Готово'); show(`Приёмка EXPO${f.code} завершена: ${f.tracks.length} шт. Скажите «приёмка» и номер следующего клиента или пикните трек-код`); idleListen(); };
  const alive = () => document.body.contains($('#vs'));
  // слушаем один ответ; onText получает варианты распознавания
  const listen = (onText) => {
    stopRec(); if (!SR || !alive()) return;
    const r = new SR(); r.lang = 'ru-RU'; r.interimResults = false; r.maxAlternatives = 5; r.continuous = false;
    let got = false;
    r.onresult = (e) => { got = true; const alts = [...e.results[0]].map((a) => a.transcript); onText(alts); };
    r.onerror = (e) => { if (e.error === 'not-allowed') show('Нет доступа к микрофону. Разрешите микрофон для сайта в настройках браузера.', 'er'); };
    const keep = () => st.phase === 'code' || st.phase === 'confirm' || (st.phase === 'idle' && onText === onIdle);
    r.onend = () => { if (st.rec === r) st.rec = null; if (alive() && keep() && (!got || onText === onIdle)) setTimeout(() => { if (st.rec == null && keep()) listen(onText); }, 200); };
    st.rec = r; try { r.start(); } catch {}
  };
  // \b в JS не работает с кириллицей, поэтому границы слов — пробелы
  const NO = /(^|\s)(нет|не так|отмен|стоп|неверно|заново|повтор)/i, YES = /(^|\s)(да|принять|принимай|верно|правильно|ок|окей)(\s|$)/i;
  const askCode = (hint = '') => {
    st.phase = 'code'; st.code = null; st.client = null; clearTimeout(st.timer);
    show(`<b class="mono">${esc(st.track)}</b><br>${hint ? esc(hint) + '<br>' : ''}Скажите номер клиента…`, '', true);
    listen(onCode);
  };
  const onCode = async (alts) => {
    const n = alts.map(voiceNumber).find((x) => x != null);
    if (n == null) { beep(false); return askCode(`Не понял: «${alts[0] || ''}». Повторите`); }
    await pickCode(n, alts[0]);
  };
  const pickCode = async (n, heard = '') => {
    st.code = n;
    let cl = null;
    try { cl = (await api('GET', '/finance/client/' + n)).client; } catch {}
    st.client = cl;
    if (!cl) {
      st.phase = 'confirm';
      show(`<b class="mono">${esc(st.track)}</b><br>Клиента <b>EXPO${n}</b> нет в базе${heard ? ` (услышал «${esc(heard)}»)` : ''}.<br>Скажите «да», чтобы создать клиента и принять, или «нет», чтобы повторить.`, 'wr', true);
      say(`Клиента ${n} нет. Создать?`);
      setTimeout(() => listen(onConfirm), 1500);
      return;
    }
    st.phase = 'confirm';
    show(`<b class="mono">${esc(st.track)}</b> → <b style="font-size:30px">EXPO${n}</b><br>${esc(cl.first_name || 'без имени')}<br><small>Принимаю через секунду. «Нет» — отмена</small>`, 'ok', true);
    say(String(n));
    clearTimeout(st.timer); st.timer = setTimeout(() => save(false), 1800);
    listen(onConfirm);
  };
  const onConfirm = (alts) => {
    const t = alts.join(' ');
    if (NO.test(t)) { beep(false); return askCode('Отменено. Повторите номер'); }
    if (YES.test(t)) return save(!st.client);
    const n = alts.map(voiceNumber).find((x) => x != null); // сказали другой номер — берём его
    if (n != null && n !== st.code) { clearTimeout(st.timer); return pickCode(n, alts[0]); }
    if (st.phase === 'confirm') listen(onConfirm);
  };
  const save = async (create) => {
    if (st.phase !== 'confirm' || st.code == null) return;
    if (!st.client && !create) return; // неизвестного клиента создаём только по «да»
    st.phase = 'saving'; clearTimeout(st.timer); stopRec();
    const track = st.track, code = st.code;
    try {
      const r = await api('POST', '/receive', { track, client_code: String(code), branch_id: brVal() || undefined, auto_create: create || undefined });
      beep(true); say('Принято');
      feed.unshift({ ok: 1, track: r.track, text: `EXPO${r.client_code} ${r.client_name || ''}${r.client_created ? ' (новый клиент)' : ''}`, t: new Date().toLocaleTimeString('ru-RU') });
      if (st.fixed && Number(r.client_code) === st.fixed.code) { st.fixed.tracks.push(r.track); drawFixed(); }
      drawFeed(); reset(`✅ Принято: ${esc(r.track)} → EXPO${esc(r.client_code)}. ${st.fixed ? `Пикните следующий товар EXPO${st.fixed.code}` : 'Пикните следующий трек-код'}`);
    } catch (err) {
      beep(false); say('Ошибка');
      feed.unshift({ ok: 0, track, text: err.message, t: new Date().toLocaleTimeString('ru-RU') }); drawFeed();
      reset(`<span style="color:var(--er)">${esc(err.message)}</span><br>Пикните следующий трек-код`);
    }
  };
  const startTrack = async () => {
    const tr = trackNorm($('#vt').value); if (!tr) return;
    clearTimeout(st.timer); stopRec(); st.track = tr; $('#vt').value = tr;
    // трек уже принят или выдан — говорить номер не нужно
    try {
      const rows = await api('GET', '/parcels?limit=5&q=' + encodeURIComponent(tr));
      const p = rows.find((x) => x.track === tr);
      if (p && p.status !== 'in_transit') { beep(false); say('Уже принят'); feed.unshift({ ok: 0, track: tr, text: `уже ${p.status === 'issued' ? 'выдан' : 'на складе'}${p.client_code ? ', EXPO' + p.client_code : ''}`, t: new Date().toLocaleTimeString('ru-RU') }); drawFeed(); return reset(`<span style="color:var(--er)">Трек ${esc(tr)} уже ${p.status === 'issued' ? 'выдан' : 'принят'}${p.client_code ? ' (EXPO' + p.client_code + ')' : ''}</span>. Пикните следующий`); }
    } catch {}
    if (st.fixed) { // режим «приёмка N»: номер не спрашиваем
      Object.assign(st, { code: st.fixed.code, client: { first_name: st.fixed.name }, phase: 'confirm' });
      show(`<b class="mono">${esc(tr)}</b> → <b style="font-size:30px">EXPO${st.fixed.code}</b>`, 'ok'); return save(false);
    }
    beep(true); askCode();
  };
  drawFixed();
  const pre = sessionStorage.getItem('voiceFixed'); sessionStorage.removeItem('voiceFixed');
  if (pre) startFixed(Number(pre)); else idleListen();
  $('#vt').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); startTrack(); } };
  $('#vr').onclick = () => { if (st.track) askCode(); else $('#vt').focus(); };
  $('#vx').onclick = () => reset('Отменено. Пикните трек-код');
  $('#vmf').onsubmit = (e) => { e.preventDefault(); const n = voiceNumber($('#vc').value); if (!st.track) { st.track = trackNorm($('#vt').value); } if (!st.track || n == null) return; $('#vc').value = ''; st.phase = 'confirm'; pickCode(n); };
  // уходим со страницы — выключаем микрофон
  const off = () => setTimeout(() => { if (!alive()) { clearTimeout(st.timer); stopRec(); window.removeEventListener('hashchange', off); } }, 0);
  window.addEventListener('hashchange', off);
};
// тариф с порогом: от tier_kg кг — tier_rate за 1 кг, иначе общий тариф
const rateOf = (w, t) => (t.tier_kg && t.tier_rate && Number(w) >= t.tier_kg ? t.tier_rate : t.tariff);
const tariffText = (t) => `${tg(t.tariff)} за 1 кг${t.tier_kg ? `, от ${kg(t.tier_kg)} — ${tg(t.tier_rate)} за 1 кг` : ''}`;
VIEWS.weighing = async (el) => {
  head('Взвешивание', 'Индивидуально по каждой посылке или общим весом партиями');
  let mode = 'batch', data = null, group = null;
  el.innerHTML = `<div class="card"><form class="row" id="sf"><input id="cc" data-scan inputmode="numeric" placeholder="Личный код клиента" style="min-width:220px" autofocus><button class="btn">Найти</button></form><div id="sm" style="margin-top:12px"></div></div><div id="body"></div>`;
  // порог считается по общему весу: уже взвешенные товары клиента на складе + новый вес
  const onKg = () => { const ids = new Set(data.parcels.map((p) => p.weighing_id).filter(Boolean)); return data.weighings.filter((x) => ids.has(x.id)).reduce((a, x) => a + Number(x.weight_kg), 0); };
  const cost = (v) => { const w = Number(String(v).replace(',', '.')), base = data.tier_kg ? onKg() : 0, r = rateOf(w + base, data); return r && w > 0 ? `= ${tg(w * r)}${base && r !== rateOf(w, data) ? ` (всего на складе ${kg(w + base)}, тариф ${tg(r)} за кг для всех)` : ''}` : ''; };
  const paint = () => {
    if (!data) return;
    const un = data.unweighed;
    $('#body').innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h3>Клиент ${data.client.code} · ${esc(data.client.first_name)}</h3>
      <div class="seg" role="group"><button data-m="single" class="${mode === 'single' ? 'on' : ''}">Индивидуально</button><button data-m="batch" class="${mode === 'batch' ? 'on' : ''}">Общий вес</button></div></div>
      ${data.tariff ? `<p class="hint" style="margin:0">Тариф: <b>${tariffText(data)}</b></p>` : `<div class="msg wr">Тариф за кг не задан: сумма к оплате не считается. ${S.user.role === 'owner' ? 'Задайте его в разделе <a href="#/finance">Финансы</a>.' : 'Попросите главного администратора задать его в разделе «Финансы».'}</div>`}
      <p>Не взвешено: <b>${un.length}</b> из ${data.parcels.length}</p><div id="wm"></div>
      ${mode === 'single' ? `<div class="list">${un.map((p) => `<div class="li"><span class="mono" style="flex:1">${esc(p.track)}</span><input data-w="${p.id}" inputmode="decimal" placeholder="кг" style="width:110px"><b data-wc="${p.id}" class="nw" style="min-width:90px"></b><button class="btn" data-s="${p.id}">Сохранить</button></div>`).join('') || '<div class="empty">Всё взвешено</div>'}</div>`
      : `<div class="list">${un.map((p) => `<label class="li"><input type="checkbox" data-c="${p.id}" checked style="min-height:auto;width:20px;height:20px"><span class="mono">${esc(p.track)}</span></label>`).join('') || '<div class="empty">Всё взвешено</div>'}</div>
         ${un.length ? `<div class="row" style="margin-top:12px"><input id="bw" inputmode="decimal" placeholder="Вес партии, кг" style="width:180px"><b id="bwc" class="nw"></b><button class="btn" id="ba">Добавить взвешивание</button><button class="btn sec" id="bn">Новая партия</button></div>` : ''}
         ${group ? `<div class="kpis" style="margin-top:12px"><div class="kpi"><div class="l">Товаров</div><div class="big">${group.items}</div></div><div class="kpi"><div class="l">Взвешиваний</div><div class="big">${group.weighings}</div></div><div class="kpi"><div class="l">Общий вес</div><div class="big">${kg(group.total_kg)}</div></div>${group.tariff ? `<div class="kpi"><div class="l">К оплате за партию</div><div class="big" style="color:var(--blue)">${tg(group.total_amount)}</div></div>` : ''}</div>` : ''}`}
      <div class="kpis" style="margin-top:12px">${dueBox('К оплате за взвешенное на складе', data.debt)}</div>
    </div>
    <div class="card tbl"><h3>История взвешиваний</h3><table><thead><tr><th>Дата</th><th>Тип</th><th>Товаров</th><th>Вес</th><th>Сумма</th><th>Кто</th><th></th></tr></thead><tbody>${data.weighings.map((w) => `<tr><td>${dt(w.created_at)}</td><td>${w.mode === 'single' ? 'Индивид.' : 'Партия'}</td><td>${w.items_count}</td><td>${kg(w.weight_kg)}</td><td class="nw">${w.amount != null ? tg(w.amount) : '—'}</td><td>${esc(w.user_name || '')}</td><td><button class="btn sec" data-f="${w.id}" data-v="${w.weight_kg}" style="min-height:36px">Исправить</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">Взвешиваний ещё не было</td></tr>'}</tbody></table>
    <h3 style="margin-top:16px">Итоги по партиям</h3><table><tbody>${data.groups.map((g) => `<tr><td>${dd(g.date)}</td><td>${g.items} тов.</td><td>${g.weighings} взвеш.</td><td><b>${kg(g.total_kg)}</b></td><td class="nw">${data.tariff || g.amount ? `<b>${tg(g.amount)}</b>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
    document.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => { mode = b.dataset.m; paint(); }));
    document.querySelectorAll('[data-w]').forEach((i) => (i.oninput = () => { $(`[data-wc="${i.dataset.w}"]`).textContent = cost(i.value); }));
    if ($('#bw')) $('#bw').oninput = () => { $('#bwc').textContent = cost($('#bw').value); };
    document.querySelectorAll('[data-s]').forEach((b) => (b.onclick = act(async () => {
      try {
        const r = await api('POST', '/weighing/single', { parcel_id: b.dataset.s, weight: $(`[data-w="${b.dataset.s}"]`).value }); await load();
        if (r.tariff) msg($('#wm'), `Сохранено. К оплате за эту посылку: ${tg(r.amount)}. За всё взвешенное на складе: ${tg(r.debt)}`, 'ok');
      } catch (e) { msg($('#wm'), e.message); }
    })));
    if ($('#ba')) $('#ba').onclick = act(async () => {
      const ids = [...document.querySelectorAll('[data-c]:checked')].map((c) => +c.dataset.c);
      try { group = await api('POST', '/weighing/batch', { parcel_ids: ids, weight: $('#bw').value, group_id: group?.group_id }); await load(true); } catch (e) { msg($('#wm'), e.message); }
    });
    if ($('#bn')) $('#bn').onclick = () => { group = null; paint(); };
    document.querySelectorAll('[data-f]').forEach((b) => (b.onclick = act(async () => {
      const v = prompt('Новый вес, кг', b.dataset.v); if (!v) return; const reason = prompt('Причина исправления') || '';
      try { await api('PATCH', '/weighing/' + b.dataset.f, { weight: v, reason }); await load(true); } catch (e) { msg($('#wm'), e.message); }
    })));
  };
  const load = async (keep) => { data = await api('GET', '/weighing/client/' + data.client.code); if (!keep) group = null; paint(); };
  $('#sf').onsubmit = act(async (e) => {
    e.preventDefault();
    try { data = await api('GET', '/weighing/client/' + $('#cc').value.trim().toUpperCase().replace(/^EXP[OО0]?\s*/, '')); group = null; msg($('#sm'), ''); paint(); } catch (err) { data = null; $('#body').innerHTML = ''; msg($('#sm'), err.message); }
  });
};

VIEWS.issue = async (el) => {
  head('Выдача товаров', 'Откройте клиента или сразу сканируйте товар — владелец определится по трек-коду');
  let st = null;
  el.innerHTML = `<div class="card"><form class="row" id="sf"><input id="q" data-scan placeholder="Код клиента, телефон или трек-код любого его товара" style="min-width:260px;flex:1" autofocus><button class="btn">Открыть</button>
    <label class="btn sec" style="display:inline-flex;align-items:center;cursor:pointer">📷 Фото наклейки<input type="file" id="iph" accept="image/*" capture="environment" style="display:none"></label></form>
    <p class="hint" style="margin:10px 0 0">Можно сразу сканировать товар: по трек-коду или фото наклейки откроется его владелец, а товар отметится как найденный.</p><div id="sm" style="margin-top:12px"></div></div><div id="body"></div>`;
  // открыть клиента по коду/телефону; если не нашли, а введён трек-код — открыть владельца товара и отметить его
  const open = async (q) => {
    try { const r = await api('GET', '/issue/client?q=' + encodeURIComponent(q)); st = { ...r, done: new Set(), pay: { amount: '', method: 'cash' } }; msg($('#sm'), ''); paint(); return true; }
    catch (err) {
      if (err.error === 'CLIENT_NOT_FOUND' && /^[A-Za-z0-9-]{6,40}$/.test(q.replace(/\s+/g, ''))) return scanTrack(q, true);
      st = null; $('#body').innerHTML = ''; msg($('#sm'), err.message); return false;
    }
  };
  const scanTrack = async (t, quiet) => {
    try {
      const r = await api('POST', '/issue/scan', { track: t, client_id: st?.client.id });
      if (!st) { if (!(await open(String(r.owner_code)))) return false; }
      if (st.done.has(r.track)) { msg($('#scm'), `Повторное сканирование: ${r.track} уже отмечен`, 'wr'); return true; }
      st.done.add(r.track); st.last = r.track; paint(); $('#scm').innerHTML = `<div class="msg ok">Клиент EXPO${r.owner_code} · ${esc(r.track)} проверен</div>`; return true;
    } catch (err) {
      if (!st) { msg($('#sm'), err.message); return false; }
      msg($('#scm'), err.message, 'er');
      // товар записан на другого клиента: администратор может перенести его на открытого клиента
      if (err.error === 'FOREIGN' && ['owner', 'branch_admin'].includes(S.user.role)) {
        $('#scm').insertAdjacentHTML('beforeend', `<button class="btn sec" id="rea" style="margin-top:8px">Перенести этот товар клиенту EXPO${st.client.code}</button>`);
        $('#rea').onclick = act(async () => {
          const reason = prompt(`Перенести трек ${err.track} с клиента EXPO${err.owner_code} на EXPO${st.client.code}?\nПричина (необязательно):`, 'при приёмке неверно прочитан код клиента');
          if (reason === null) return;
          try {
            await api('POST', `/parcels/${encodeURIComponent(err.track)}/reassign`, { client_id: st.client.id, reason });
            const keep = st.done; await open(String(st.client.code)); keep.forEach((t) => st.done.add(t)); st.done.add(err.track); st.last = err.track; paint();
            msg($('#scm'), `Перенесён и отмечен: ${err.track}`, 'ok');
          } catch (e2) { msg($('#scm'), e2.message); }
        });
      }
      return false;
    }
  };
  $('#iph').onchange = act(async () => {
    const f = $('#iph').files[0]; if (!f) return; $('#iph').value = '';
    const fd = new FormData(); fd.append('image', f); fd.append('purpose', 'issue');
    msg(st ? $('#scm') : $('#sm'), 'Распознаю фото…', 'wr');
    let r; try { r = await api('POST', '/ocr/recognize', fd, true); } catch (err) { return msg(st ? $('#scm') : $('#sm'), err.message); }
    if (!r.ok) return msg(st ? $('#scm') : $('#sm'), r.message, 'wr');
    if (!st) { const c = r.rows.find((x) => x.client_code); if (c) await open(c.client_code); else msg($('#sm'), ''); }
    for (const x of r.rows) if (x.track) await scanTrack(x.track);
  });
  // звук для ручного сканера: короткий высокий — принято, низкий двойной — ошибка/повтор
  const beep = (ok) => { try {
    const C = beep.ctx || (beep.ctx = new (window.AudioContext || window.webkitAudioContext)());
    (ok ? [[880, 0]] : [[220, 0], [220, 0.16]]).forEach(([f, t]) => { const o = C.createOscillator(), g = C.createGain(); o.frequency.value = f; o.type = ok ? 'sine' : 'square'; g.gain.value = 0.08; o.connect(g); g.connect(C.destination); o.start(C.currentTime + t); o.stop(C.currentTime + t + 0.12); });
  } catch {} };
  const norm = trackNorm;
  // сканы идут очередью: сканер «печатает» быстро, ни один код не теряется
  const queue = []; let busy = false;
  const pump = async () => {
    if (busy) return; busy = true;
    try {
      while (queue.length && st) {
        const t = queue.shift(), k = norm(t);
        const own = st.parcels.find((p) => norm(p.track) === k);
        if (own && st.done.has(own.track)) { beep(false); msg($('#scm'), `Повтор: ${own.track} уже отмечен`, 'wr'); continue; }
        if (own) { st.done.add(own.track); st.last = own.track; beep(true); paint(); $('#scm').innerHTML = `<div class="msg ok">✓ ${esc(own.track)} — отмечен</div>`; continue; }
        const before = st.done.size; const ok = await scanTrack(t);
        beep(ok && st && st.done.size > before);
      }
    } finally { busy = false; }
  };
  // клик по пустому месту возвращает курсор в поле скана, чтобы сканер всегда «печатал» туда
  el.onclick = (e) => {
    if (!st || !$('#sc') || e.target.closest('input,select,textarea,button,a,label,summary,form')) return;
    $('#sc').focus();
  };
  const takeScan = () => { const t = ($('#sc')?.value || '').trim(); if ($('#sc')) $('#sc').value = ''; if (!t) return false; queue.push(t); pump(); return true; };
  const paint = () => {
    if (!st) return;
    const left = st.parcels.filter((p) => !st.done.has(p.track));
    const ok = left.length === 0 && st.parcels.length > 0;
    const admin = ['owner', 'branch_admin'].includes(S.user.role);
    // поле веса активно сразу, до скана: вес можно ввести заранее, он запишется на выдаваемые невзвешенные товары
    const unw = st.parcels.filter((p) => !p.weighing_id).length;
    // все товары клиента взвесили заранее: вес сразу в поле, его можно поправить. fix — новый вес (0 — не меняли)
    const allW = st.parcels.length > 0 && !unw;
    const num = (v) => Number(String(v || '').replace(',', '.').replace(/\s/g, '')) || 0, r3 = (n) => Math.round(n * 1000) / 1000;
    const kgSum = (ps) => r3(ps.reduce((a, p) => a + (p.kgs || 0), 0));
    const autoKg = allW ? kgSum(st.parcels) : 0, marked = () => st.parcels.filter((p) => st.done.has(p.track));
    const fix = () => { const w = num(st.weight); return allW && w > 0 && w !== autoKg ? w : 0; };
    // сумма за исправленный вес: с порогом — по новому весу, без порога — по цене, по которой взвешивали
    const fixCost = () => { const w = fix(), ps = st.done.size ? marked() : st.parcels, k = ps.reduce((a, p) => a + (p.kgs || 0), 0);
      return st.tier_kg ? Math.round(w * rateOf(w, st)) : k ? Math.round(ps.reduce((a, p) => a + (p.share || 0), 0) * w / k) : 0; };
    // вес: стоимость по тарифу добавляется к сумме оплаты (если сумму не меняли вручную)
    // порог — по общему весу выдачи: новый вес + уже взвешенные товары из отсканированных; их сумма тоже пересчитается
    const done = () => { const m = new Map(); for (const p of st.parcels) if (p.weighing_id && st.done.has(p.track)) m.set(p.weighing_id, p); return [...m.values()]; };
    const wrate = () => { const w = Number(String(st.weight || '').replace(',', '.')); return w > 0 && !allW ? rateOf(w + (st.tier_kg ? done().reduce((a, p) => a + (p.wkg || 0), 0) : 0), st) : 0; };
    const wcost = () => { const w = Number(String(st.weight || '').replace(',', '.')), r = wrate(); if (!(r && w > 0)) return 0;
      return Math.round(w * r) + (st.tier_kg ? done().reduce((a, p) => a + Math.round((p.wkg || 0) * r) - (p.wamt || 0), 0) : 0); };
    const bagSum = () => (st.bags || 0) * (st.bag_price || 100); // пакеты: +100 ₸ за каждый
    const extra = () => wcost() + bagSum();
    // к оплате — только эта выдача: уже взвешенные из отмеченных + введённый вес × тариф + пакеты. Прошлых долгов и переплат нет
    const base = () => fix() ? fixCost() : Math.round(st.parcels.reduce((a, p) => a + (st.done.has(p.track) ? p.share || 0 : 0), 0));
    const total = () => Math.max(0, base() + extra());
    const syncPay = () => { if (!st.pay.edited) st.pay.amount = total() > 0 ? String(total()) : ''; };
    syncPay();
    if (!$('#sc') || $('#body').dataset.cid !== String(st.client.id)) {
      $('#body').dataset.cid = st.client.id;
      $('#body').innerHTML = `<div class="card"><h3>Клиент ${st.client.code} · ${esc(st.client.first_name)}</h3><div id="ikpi"></div>
        <form id="scf" class="scanbox row" style="flex-wrap:nowrap;gap:8px"><input id="sc" data-scan placeholder="Скан или трек-код" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-label="Трек-код" style="flex:1;min-width:0"><button class="btn" id="scb">Добавить</button></form><div id="scm" style="margin:10px 0"></div><div id="idyn"></div></div>`;
      // Enter со сканера или клавиатуры, «Готово» на телефоне и кнопка «Добавить» — всё отправляет форму
      $('#scf').onsubmit = (e) => { e.preventDefault(); takeScan(); $('#sc').focus(); };
      $('#sc').focus();
    }
    $('#ikpi').innerHTML = `<div class="kpis"><div class="kpi"><div class="l">Всего к выдаче</div><div class="big">${st.parcels.length}</div></div><div class="kpi"><div class="l">Отсканировано</div><div class="big" style="color:var(--ok)">${st.done.size}</div></div><div class="kpi"><div class="l">Осталось найти</div><div class="big" style="color:${left.length ? 'var(--er)' : 'var(--ok)'}">${left.length}</div></div><div id="idue" style="display:contents"></div></div>
      <div class="bar" style="margin:14px 0" role="progressbar" aria-valuenow="${st.done.size}" aria-valuemax="${st.parcels.length}"><i style="width:${st.parcels.length ? (st.done.size / st.parcels.length) * 100 : 0}%"></i></div>`;
    $('#idyn').innerHTML = `<div class="list">${st.parcels.map((p) => `<div class="li ${st.done.has(p.track) ? 'done' : 'miss'}${st.last === p.track ? ' just' : ''}"><span class="mono" style="flex:1">${esc(p.track)}</span>${st.done.has(p.track) ? '<span class="tag ok">проверен</span>' : '<span class="tag wr">не найден</span>'}</div>`).join('') || '<div class="empty">На складе нет товаров этого клиента</div>'}</div>
      <div class="form" style="margin-top:14px;grid-template-columns:repeat(auto-fit,minmax(180px,1fr))">
        <label class="f">Вес выдаваемых товаров, кг<input id="iw" inputmode="decimal" value="${esc(st.weight || (allW ? String(autoKg).replace('.', ',') : ''))}" placeholder="${unw ? `не взвешено: ${unw} шт.` : allW ? 'вес из взвешивания' : 'нет товаров'}" ${st.parcels.length ? '' : 'disabled'}></label>
        <label class="f">Оплата при выдаче, ₸<input id="pa" inputmode="decimal" value="${esc(st.pay.amount)}" placeholder="0 — без оплаты"></label>
        <label class="f">Способ<select id="pm">${Object.entries(st.methods).map(([k, v]) => `<option value="${k}" ${st.pay.method === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
      <div class="row" style="margin-top:10px;gap:8px;align-items:center"><button class="btn sec" id="bag" type="button">🛍 Добавить пакет (+${tg(st.bag_price || 100)})</button>${st.bags ? `<button class="btn sec" id="bagm" type="button" aria-label="Убрать пакет">−</button><span class="hint" style="margin:0">Пакетов: <b>${st.bags}</b> × ${tg(st.bag_price || 100)} = <b>${tg(st.bags * (st.bag_price || 100))}</b></span>` : ''}</div>
      <div id="iwc" class="hint" style="margin:6px 0 0"></div><div id="idc"></div>
      <div class="row" style="margin-top:14px"><button class="btn" id="fin" ${ok || (admin && st.done.size) ? '' : 'disabled'}>✅ Выдать${st.done.size ? ` ${st.done.size}${ok ? '' : ` из ${st.parcels.length}`}` : ''}</button>${!ok && st.done.size && !admin ? '<button class="btn sec" id="ovr">Завершить с разрешением администратора</button>' : ''}</div>
      ${!ok && st.done.size && admin ? `<p class="hint" style="margin:6px 0 0">Отсканировано не всё: выдадутся только отмеченные, остальные ${st.parcels.length - st.done.size} останутся на складе.</p>` : ''}<div id="fm" style="margin-top:10px"></div>`;
    const showCost = () => {
      const w = Number(String(st.weight || '').replace(',', '.')) || 0, c = wcost(), was = st.tier_kg ? done().reduce((a, p) => a + (p.wkg || 0), 0) : 0, adj = c - Math.round(w * (wrate() || 0));
      const parts = [
        base() ? `${fix() ? `Исправленный вес ${kg(fix())}` : 'Уже взвешенное'}: <b>${tg(base())}</b>` : '',
        wrate() ? `${base() ? 'за' : 'За'} вес: <b>${tg(Math.round(w * wrate()))}</b> (тариф ${tg(wrate())} за кг${st.tier_kg ? `, от ${kg(st.tier_kg)} — ${tg(st.tier_rate)}` : ''}${was ? `; общий вес выдачи ${kg(was + w)}` : ''})${adj ? `, перерасчёт уже взвешенных ${kg(was)}: <b>${adj > 0 ? '+' : '−'}${tg(Math.abs(adj))}</b>` : ''}` : '',
        bagSum() ? `пакеты <b>${tg(bagSum())}</b>` : ''].filter(Boolean);
      const m = marked(), some = m.length < st.parcels.length;
      const info = !allW ? '' : fix() ? `Вес изменён: было ${kg(some && m.length ? kgSum(m) : autoKg)}${some && m.length ? ' у отмеченных' : ''}, запишется <b>${kg(fix())}</b> на выдаваемые товары.<br>`
        : `Вес из взвешивания: <b>${kg(autoKg)}</b>, товаров: ${st.parcels.length}${some && m.length ? `, у отмеченных ${m.length} — ${kg(kgSum(m))}` : ''}${m.length ? '' : '. Сумма посчитается по мере сканирования'}<br>`;
      $('#iwc').innerHTML = info + (st.weight && !st.tariff ? 'Тариф за кг не задан: вес сохранится без суммы. ' : '') + (parts.length ? `${parts.join(' + ')}. Итого к оплате: <b>${tg(total())}</b>` : '');
      $('#idue').innerHTML = dueBox('К оплате за эту выдачу', total());
    };
    // оплатили меньше, чем к оплате: введённая сумма — правильная, разница всегда скидка
    const paidNow = () => Number(String(st.pay.amount || '').replace(',', '.').replace(/\s/g, '')) || 0;
    const gap = () => Math.max(0, Math.round(total() - paidNow()));
    const showDisc = () => { const g = gap(); $('#idc').innerHTML = g && paidNow() > 0 ? `<p class="hint" style="margin:8px 0 0">🏷 Скидка: <b>${tg(g)}</b></p>` : ''; };
    showCost(); showDisc();
    $('#iw').oninput = () => { st.weight = $('#iw').value; syncPay(); $('#pa').value = st.pay.amount; showCost(); showDisc(); };
    // «Добавить пакет»: сумма к оплате +100 ₸ (и в поле оплаты тоже)
    const bagBy = (d) => { const price = st.bag_price || 100; if (d < 0 && !st.bags) return; st.bags = (st.bags || 0) + d;
      if (st.pay.edited) st.pay.amount = String(Math.max(0, paidNow() + d * price));
      paint(); };
    $('#bag').onclick = () => bagBy(1);
    if ($('#bagm')) $('#bagm').onclick = () => bagBy(-1);
    $('#pa').oninput = () => { st.pay.amount = $('#pa').value; st.pay.edited = true; showDisc(); };
    $('#pm').onchange = () => { st.pay.method = $('#pm').value; };
    const finish = async (override) => {
      if (takeScan()) { while (busy || queue.length) await new Promise((r) => setTimeout(r, 50)); if (!st) return; }
      const paid = Number(String(st.pay.amount || '').replace(',', '.').replace(/\s/g, '')) || 0;
      if (!override && st.done.size < st.parcels.length && !confirm(`Выдать ${st.done.size} из ${st.parcels.length}? Остальные ${st.parcels.length - st.done.size} останутся на складе.${fix() ? ` На выдаваемые запишется вес ${kg(fix())}.` : ''}`)) return;
      const due = total();
      const disc = paid > 0 ? gap() : 0;
      if (due > 0 && paid < due && !disc && !confirm(`К оплате ${tg(due)}, а оплата не введена. Выдать без оплаты?`)) return;
      try {
        const r = await api('POST', '/issue/complete', { client_id: st.client.id, tracks: [...st.done], override, ...(allW ? { weight_fix: fix() || undefined } : { weight: st.weight || undefined }), payment: paid > 0 ? { amount: paid, method: st.pay.method } : undefined, discount: disc || undefined, bags: st.bags || undefined });
        $('#body').innerHTML = `<div class="msg ok">Выдача завершена: выдано ${r.issued}${r.left ? `, оставлено ${r.left}` : ''}. Статус «Выдано» сохранён.${r.weighed ? ` Вес ${kg(r.weighed.weight_kg)} ${r.weighed.corrected ? 'исправлен' : 'записан'}${r.weighed.amount ? ` (${tg(r.weighed.amount)})` : ''}.` : ''}${r.bags ? ` Пакетов: ${r.bags}.` : ''}${paid > 0 ? ` Оплата ${tg(paid)} записана.` : ''}${r.discount ? ` Скидка ${tg(r.discount)}.` : ''}</div>`; st = null; delete $('#body').dataset.cid; $('#q').value = ''; $('#q').focus();
      } catch (err) { msg($('#fm'), err.message + (err.missing ? ': ' + err.missing.join(', ') : '')); }
    };
    $('#fin').onclick = act(() => finish());
    if ($('#ovr')) $('#ovr').onclick = () => {
      $('#fm').innerHTML = `<form class="form" id="of"><label class="f">Логин администратора<input id="ol" required></label><label class="f">Пароль<input id="op" type="password" required></label><button class="btn dng">Подтвердить</button></form>`;
      $('#of').onsubmit = act((e) => { e.preventDefault(); return finish({ login: $('#ol').value, password: $('#op').value }); });
    };
  };
  $('#sf').onsubmit = act(async (e) => { e.preventDefault(); st = null; await open($('#q').value.trim()); });
  // голосовая команда «выдача 85» с любой страницы
  const iq = sessionStorage.getItem('issueQ'); if (iq) { sessionStorage.removeItem('issueQ'); $('#q').value = iq; await open(iq); }
  $('#q').focus();
};

VIEWS.finance = async (el) => {
  head('Финансы', 'Тариф и оплаты (в тенге)');
  const owner = S.user.role === 'owner', canTariff = owner || S.user.role === 'branch_admin';
  const t0 = ymd(new Date()), per = { from: t0, to: t0 }; // по умолчанию — сегодня
  el.innerHTML = `<div class="row" style="margin:0 0 12px;gap:8px;align-items:center;position:relative;z-index:14"><span class="hint" style="margin:0">Период оплат</span><button class="btn sec" id="fper" type="button"></button></div><div id="fin"><div class="empty">Загрузка…</div></div>`;
  const load = async () => {
    const d = await api('GET', `/finance/summary?from=${per.from}&to=${per.to}` + (brVal('ffb') ? '&branch_id=' + brVal('ffb') : ''));
    const isToday = per.from === t0 && per.to === t0, pname = isToday ? 'сегодня' : 'за период';
    $('#fin').innerHTML = `
    <div class="cards">
      ${tile('s1', '#2f6bff', 'chart', 'Взвешено, ждёт выдачи', tg(d.pending_total), `клиентов: <b>${fmt(d.pending_clients)}</b>`)}
      ${tile('s2', '#12a37a', 'check', `Оплачено ${pname}`, tg(d.today.paid), `оплат: <b>${fmt(d.today.pay_count)}</b>${d.today.discount ? `<br>скидки: <b>${tg(d.today.discount)}</b>` : ''}`)}
      ${tile('s4', '#7a5af8', 'gear', 'Тариф за 1 кг', d.tariff ? tg(d.tariff) : 'не задан', `${d.tier_kg ? `от <b>${kg(d.tier_kg)}</b> — <b>${tg(d.tier_rate)}</b> за кг<br>` : ''}${canTariff ? '<a href="#" id="trf">изменить</a>' : 'меняет администратор'}`)}
    </div>
    <div>
      <div class="card"><h3>Принять оплату</h3><p class="hint">Для оплаты вне выдачи: попадёт в оплаты за день, на сумму следующей выдачи не влияет.</p><form class="list" id="pf"><label class="f">Код клиента<input id="pc" placeholder="208 или EXPO208" required></label><div id="pci"></div>
        <div class="form" style="grid-template-columns:1fr 1fr"><label class="f">Сумма, ₸<input id="ps" inputmode="decimal" required></label><label class="f">Способ<select id="pmt">${Object.entries(d.methods).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label></div>
        <label class="f">Комментарий<input id="pcm" placeholder="необязательно"></label><button class="btn">Записать оплату</button><div id="pm2"></div></form></div>
    </div>
    <div class="card"><h3>${isToday ? 'Оплаты сегодня' : 'Оплаты за период'}</h3><div class="tbl"><table><thead><tr><th>Время</th><th>Клиент</th><th>Сумма</th><th>Способ</th><th>Кто принял</th><th>Комментарий</th>${owner ? '<th></th>' : ''}</tr></thead><tbody>
      ${d.payments.map((p) => `<tr><td class="nw"><a href="#" data-pdoc="${p.id}" title="Открыть документ оплаты">${dt(p.created_at)} ›</a></td><td><b class="mono">EXPO${p.code}</b> ${esc(p.first_name)}</td><td class="nw"><b>${tg(p.amount)}</b></td><td>${esc((d.labels || d.methods)[p.method] || p.method)}</td><td>${esc(p.user_name || '')}</td><td>${p.issue_id ? 'при выдаче ' : ''}${esc(p.comment)}</td>${owner ? `<td><button class="btn sec" data-del="${p.id}" style="min-height:36px">Отменить</button></td>` : ''}</tr>`).join('') || '<tr><td colspan="7" class="empty">Оплат за этот период нет</td></tr>'}</tbody></table></div></div>`;
    if ($('#trf')) $('#trf').onclick = (e) => {
      e.preventDefault();
      const box = document.createElement('div'); box.className = 'card'; box.id = 'trfbox';
      box.innerHTML = `<h3>Тарифы</h3><p class="hint">Общий тариф действует для любого веса. Если задать порог, то взвешивание от этого веса (например, от 30 кг) считается по другому тарифу. Новые тарифы применяются к следующим взвешиваниям, уже взвешенное не пересчитывается.</p>
        <div class="form" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))"><label class="f">Общий тариф, ₸ за 1 кг<input id="tt" inputmode="decimal" value="${d.tariff || ''}"></label>
        <label class="f">Порог, кг (необязательно)<input id="tk" inputmode="decimal" value="${d.tier_kg || ''}" placeholder="например 30"></label>
        <label class="f">Тариф от порога, ₸ за 1 кг<input id="tr" inputmode="decimal" value="${d.tier_rate || ''}" placeholder="например 1300"></label></div>
        <div class="row" style="margin-top:10px"><button class="btn" id="tsv">Сохранить</button>${d.tier_kg ? '<button class="btn sec" id="toff">Убрать порог (один тариф для всех)</button>' : ''}<button class="btn sec" id="tcl">Отмена</button></div><div id="tm"></div>`;
      $('#trfbox')?.remove(); $('#fin').prepend(box); box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const save = async (kgv, rv) => { try { await api('PUT', '/finance/tariff', { tariff: $('#tt').value, tier_kg: kgv, tier_rate: rv }); load(); } catch (err) { msg($('#tm'), err.message); } };
      $('#tsv').onclick = () => save($('#tk').value, $('#tr').value);
      if ($('#toff')) $('#toff').onclick = () => { if (confirm('Убрать порог? Дальше всё будет считаться по общему тарифу.')) save('', ''); };
      $('#tcl').onclick = () => box.remove();
    };
    let cl = null;
    const findClient = async () => {
      cl = null; const v = $('#pc').value.trim(); if (!v) { $('#pci').innerHTML = ''; return; }
      try { const r = await api('GET', '/finance/client/' + encodeURIComponent(v)); cl = r.client; $('#pci').innerHTML = `<div class="msg ok">${esc(r.client.first_name)}</div>`; }
      catch (err) { $('#pci').innerHTML = `<div class="msg er">${esc(err.message)}</div>`; }
    };
    let ft; $('#pc').oninput = () => { clearTimeout(ft); ft = setTimeout(findClient, 400); };
    $('#pf').onsubmit = act(async (e) => {
      e.preventDefault(); if (!cl) await findClient(); if (!cl) return;
      try { await api('POST', '/finance/payments', { client_id: cl.id, amount: $('#ps').value, method: $('#pmt').value, comment: $('#pcm').value }); await load(); msg($('#pm2'), 'Оплата записана', 'ok'); }
      catch (err) { msg($('#pm2'), err.message); }
    });
    document.querySelectorAll('[data-pdoc]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); docDialog.changed = false; openPayDoc(Number(a.dataset.pdoc)); docDialog.onClose = () => { if (docDialog.changed) load(); }; }));
    document.querySelectorAll('[data-del]').forEach((b) => (b.onclick = act(async () => { if (!confirm('Отменить эту оплату?')) return; await api('DELETE', '/finance/payments/' + b.dataset.del); load(); })));
  };
  periodPicker($('#fper'), per, act(load));
  $('#topctl').innerHTML = branchSelect('ffb', true);
  if ($('#ffb')) $('#ffb').onchange = act(load);
  await load();
};

// журнал операций человеческим языком: { t: что сделано, o: над чем, d: подробности }
const ROLE_RU = { owner: 'главный администратор', branch_admin: 'администратор филиала', warehouse: 'сотрудник' };
const PAY_LBL = { cash: 'наличные', kaspi: 'Kaspi', transfer: 'перевод', card: 'карта', discount: 'скидка' };
const PAY_RU = { cash: 'наличными', kaspi: 'через Kaspi', transfer: 'переводом', card: 'картой', discount: '' };
const STATUS_RU = { in_transit: '«В пути»', on_stock: '«На складе»', issued: '«Выдано»' };
const FIELD_RU = { first_name: 'имя', phone: 'телефон', active: 'активен' };
const yn = (v) => (v === true ? 'да' : v === false ? 'нет' : v);
const money = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU') + ' ₸';
// ---------- документы приёма и выдачи (из «Истории операций») ----------
function docDialog(title) {
  let dlg = $('#ddlg'); if (dlg) dlg.remove();
  document.body.insertAdjacentHTML('beforeend', `<dialog id="ddlg" class="dlg" style="width:min(640px,96vw)"><div class="row" style="justify-content:space-between;margin-bottom:10px;flex-wrap:nowrap"><b id="dtl" style="font-size:18px">${esc(title)}</b><button class="btn sec" type="button" id="dx" style="min-height:36px" aria-label="Закрыть">✕</button></div><div id="db"><div class="empty">Загрузка…</div></div></dialog>`);
  dlg = $('#ddlg'); $('#dx').onclick = () => dlg.close(); dlg.addEventListener('close', () => { dlg.remove(); if (docDialog.onClose) { const f = docDialog.onClose; docDialog.onClose = null; f(); } }); dlg.showModal();
  return dlg;
}
const docRow = (l, v) => `<div class="li" style="display:block"><small style="display:block;color:var(--mut);margin-bottom:2px">${l}</small><div style="min-width:0;overflow-wrap:anywhere">${v}</div></div>`;
async function openParcelDoc(track) {
  docDialog('Документ приёма');
  const paint = async (t) => {
    let p; try { p = await api('GET', '/docs/parcel/' + encodeURIComponent(t)); } catch (e) { msg($('#db'), e.message); return; }
    const ed = p.can_edit, canMove = ed && p.status !== 'issued' && !p.weighing_id;
    $('#dtl').textContent = `Документ приёма · ${p.track}`;
    $('#db').innerHTML = `<div class="list">
      ${docRow('Трек-код', ed ? `<form class="row" id="dtf" style="gap:6px;flex-wrap:nowrap"><input id="dtt" data-scan value="${esc(p.track)}" class="mono" style="flex:1;min-width:0"><button class="btn sec" style="min-height:40px;flex:0 0 auto;width:auto">Сохранить</button></form>` : `<b class="mono">${esc(p.track)}</b>`)}
      ${docRow('Статус', esc((STATUS_RU[p.status] || p.status).replace(/[«»]/g, '')))}
      ${docRow('Клиент', `${p.client_code != null ? `<b class="mono">EXPO${p.client_code}</b> ${esc(p.client_name || '')}` : 'не привязан'}${canMove ? `<form class="row" id="dcf" style="gap:6px;margin-top:6px;flex-wrap:nowrap"><input id="dcc" data-scan inputmode="numeric" placeholder="Новый код клиента" style="flex:1;min-width:0"><button class="btn sec" style="min-height:40px;flex:0 0 auto;width:auto">Сменить</button></form>` : ed && p.status !== 'issued' ? '<br><small style="color:var(--mut)">Товар уже взвешен: чтобы сменить клиента, сначала отмените взвешивание</small>' : ''}`)}
      ${docRow('Принят', p.received_at ? `${dt(p.received_at)}${p.received_by_name ? ' · ' + esc(p.received_by_name) : ''}` : 'ещё не принят')}
      ${docRow('Вес', p.weighing_id ? `${kg(p.w_kg)}${p.w_items > 1 ? ` (общим весом, товаров: ${p.w_items})` : ''}${p.w_amount ? ` · ${tg(p.w_amount)}` : ''}${p.w_rate ? ` · ${tg(p.w_rate)} за кг` : ''}
        ${ed ? `<form class="row" id="dwf" style="gap:6px;margin-top:6px;flex-wrap:nowrap"><input id="dww" inputmode="decimal" value="${esc(String(p.w_kg))}" style="flex:1;min-width:0"><button class="btn sec" style="min-height:40px;flex:0 0 auto;width:auto">Исправить вес</button></form>` : ''}` : 'не взвешен')}
      ${p.issue_id ? docRow('Выдан', `${dt(p.issued_at)}${p.issued_by_name ? ' · ' + esc(p.issued_by_name) : ''} · <a href="#" id="dio">документ выдачи</a>`) : ''}
      ${p.photo_id && ed ? docRow('Фото', '<a href="#" id="dph">📷 фото накладной</a>') : ''}
    </div><div id="dm" style="margin-top:10px"></div>`;
    const done = (text) => { docDialog.changed = true; msg($('#dm'), text, 'ok'); };
    if ($('#dtf')) $('#dtf').onsubmit = act(async (e) => { e.preventDefault(); try { const r = await api('PATCH', '/docs/parcel/' + encodeURIComponent(p.track), { track: $('#dtt').value }); await paint(r.track); done('Трек-код исправлен'); } catch (err) { msg($('#dm'), err.message); } });
    if ($('#dcf')) $('#dcf').onsubmit = act(async (e) => { e.preventDefault(); try { await api('POST', '/parcels/' + encodeURIComponent(p.track) + '/reassign', { client_code: $('#dcc').value, reason: 'изменено в документе приёма' }); await paint(p.track); done('Клиент изменён'); } catch (err) { msg($('#dm'), err.message); } });
    if ($('#dwf')) $('#dwf').onsubmit = act(async (e) => { e.preventDefault(); try { await api('PATCH', '/weighing/' + p.weighing_id, { weight: $('#dww').value, reason: 'изменено в документе приёма' }); await paint(p.track); done('Вес исправлен'); } catch (err) { msg($('#dm'), err.message); } });
    if ($('#dio')) $('#dio').onclick = (e) => { e.preventDefault(); openIssueDoc(p.issue_id); };
    if ($('#dph')) $('#dph').onclick = (e) => { e.preventDefault(); showPhoto(p.photo_id, p.track); };
  };
  await paint(track);
}
async function openIssueDoc(id) {
  docDialog('Документ выдачи');
  const paint = async () => {
    let d; try { d = await api('GET', '/docs/issue/' + id); } catch (e) { msg($('#db'), e.message); return; }
    const ed = d.can_edit;
    $('#dtl').textContent = `Документ выдачи №${d.id}`;
    $('#db').innerHTML = `<div class="list">
      ${docRow('Клиент', `<b class="mono">EXPO${d.client_code}</b> ${esc(d.client_name || '')}`)}
      ${docRow('Когда', `${dt(d.created_at)}${d.user_name ? ' · ' + esc(d.user_name) : ''}${d.override_name ? ` · неполная, разрешил ${esc(d.override_name)}` : ''}`)}
      ${docRow(`Товары (${d.parcels.length})`, d.parcels.map((p) => `<div class="row" style="gap:6px;justify-content:space-between;flex-wrap:wrap;align-items:center;margin:4px 0"><a href="#" class="mono" data-dp="${esc(p.track)}" style="min-width:0;overflow-wrap:anywhere">${esc(p.track)}</a>${ed ? `<button class="btn sec" data-ret="${esc(p.track)}" style="min-height:32px;padding:0 10px;white-space:nowrap">Вернуть на склад</button>` : ''}</div>`).join('') || 'все товары возвращены на склад')}
      ${docRow('Вес', d.weighings.map((w) => `<div style="margin:2px 0">${kg(w.weight_kg)}${w.n > 1 ? ` (товаров: ${w.n}${w.here < w.n ? `, в этой выдаче ${w.here}` : ''})` : ''} · ${tg(w.amount)}${ed ? ` <a href="#" data-wf="${w.id}" data-wk="${w.weight_kg}">исправить</a>` : ''}</div>`).join('') || 'без веса')}
      ${docRow('К оплате', `<b>${tg(d.due)}</b> <small style="color:var(--mut)">по весу этой выдачи${d.bags ? `, вкл. пакеты ${d.bags} шт. — ${tg(d.bag_fee)}` : ''}</small>`)}
    </div>
    <form id="dpf" class="form" style="margin-top:12px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
      <label class="f">Оплата, ₸<input id="dpa" inputmode="decimal" value="${d.paid || ''}" placeholder="0" ${ed ? '' : 'disabled'}></label>
      <label class="f">Способ<select id="dpm" ${ed ? '' : 'disabled'}>${Object.entries(d.methods).map(([k, v]) => `<option value="${k}" ${d.method === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="f">Скидка, ₸<input id="dpd" inputmode="decimal" value="${d.discount || ''}" placeholder="0" ${ed ? '' : 'disabled'}></label>
      ${ed ? '<button class="btn" style="align-self:end">Сохранить оплату</button>' : ''}
    </form>
    <div id="dm" style="margin-top:10px"></div>`;
    const done = (text) => { docDialog.changed = true; msg($('#dm'), text, 'ok'); };
    document.querySelectorAll('[data-dp]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); openParcelDoc(a.dataset.dp); }));
    if (!ed) return;
    // оплата меньше суммы к оплате → разница скидкой (как при выдаче), пока скидку не меняли руками
    let discEdited = false;
    const num = (v) => Number(String(v || '').replace(',', '.').replace(/\s/g, '')) || 0;
    $('#dpa').oninput = () => { if (!discEdited) { const g = Math.max(0, d.due - num($('#dpa').value)); $('#dpd').value = g && num($('#dpa').value) > 0 ? g : ''; } };
    $('#dpd').oninput = () => { discEdited = true; };
    $('#dpf').onsubmit = act(async (e) => { e.preventDefault(); try { await api('PUT', `/docs/issue/${id}/payment`, { amount: $('#dpa').value, method: $('#dpm').value, discount: $('#dpd').value }); await paint(); done('Оплата выдачи сохранена'); } catch (err) { msg($('#dm'), err.message); } });
    document.querySelectorAll('[data-ret]').forEach((b) => (b.onclick = act(async () => {
      if (!confirm(`Вернуть ${b.dataset.ret} на склад? Он снова будет «На складе», оплата выдачи не изменится.`)) return;
      try { await api('POST', `/docs/issue/${id}/return`, { track: b.dataset.ret }); await paint(); done('Товар возвращён на склад'); } catch (err) { msg($('#dm'), err.message); }
    })));
    document.querySelectorAll('[data-wf]').forEach((a) => (a.onclick = act(async (e) => {
      e.preventDefault();
      const v = prompt('Новый вес, кг', a.dataset.wk); if (v == null || !v.trim()) return;
      try { await api('PATCH', '/weighing/' + a.dataset.wf, { weight: v, reason: 'изменено в документе выдачи' }); await paint(); done('Вес исправлен. Если нужно, поправьте оплату и скидку'); } catch (err) { msg($('#dm'), err.message); }
    })));
  };
  await paint();
}
// документ оплаты (из «Финансов» и «Истории операций»): всё об оплате + изменение
async function openPayDoc(id) {
  docDialog('Документ оплаты');
  const paint = async (d) => {
    if (!d) { try { d = await api('GET', '/finance/payments/' + id); } catch (e) { msg($('#db'), e.message); return; } }
    const ed = d.can_edit;
    $('#dtl').textContent = `${d.method === 'discount' ? 'Скидка' : 'Оплата'} №${d.id}`;
    $('#db').innerHTML = `<div class="list">
      ${docRow('Клиент', `<b class="mono">EXPO${d.client_code}</b> ${esc(d.client_name || '')}${d.client_phone ? ` · ${esc(d.client_phone)}` : ''}`)}
      ${docRow('Когда и кто принял', `${dt(d.created_at)}${d.user_name ? ' · ' + esc(d.user_name) : ''}${d.branch_name ? ' · ' + esc(d.branch_name) : ''}`)}
      ${docRow('Сумма', `<b style="font-size:18px">${tg(d.amount)}</b> · ${esc(d.methods[d.method] || d.method)}`)}
      ${d.issue_id ? docRow('Выдача', `оплата при выдаче · <a href="#" id="dio">документ выдачи №${d.issue_id}</a>`) : ''}
      ${d.comment ? docRow('Комментарий', esc(d.comment)) : ''}
      ${d.edits.length ? docRow('Изменения', d.edits.map((e) => { const x = auditText({ action: 'finance.payment_edit', details: e.details, client_code: d.client_code }); return `<div style="margin:2px 0"><small style="color:var(--mut)">${dt(e.created_at)}${e.user_name ? ' · ' + esc(e.user_name) : ''}</small><br>${esc(x.d.replace(/^оплата №\d+: /, ''))}</div>`; }).join('')) : ''}
    </div>
    ${ed ? `<form id="dpe" class="form" style="margin-top:12px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
      <label class="f">Сумма, ₸<input id="dea" inputmode="decimal" value="${d.amount}" required></label>
      <label class="f">Способ<select id="dem">${Object.entries(d.methods).map(([k, v]) => `<option value="${k}" ${d.method === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="f">Код клиента<input id="dec" data-scan inputmode="numeric" value="${d.client_code}" ${d.issue_id ? 'disabled title="Оплата при выдаче: клиент как в выдаче"' : ''}></label>
      <label class="f">Дата и время<input id="det" type="datetime-local" value="${esc(d.local)}"></label>
      <label class="f" style="grid-column:1/-1">Комментарий<input id="deo" value="${esc(d.comment || '')}" placeholder="необязательно"></label>
      <button class="btn" style="grid-column:1/-1">Сохранить изменения</button></form>` : ''}<div id="dm" style="margin-top:10px"></div>`;
    if ($('#dio')) $('#dio').onclick = (e) => { e.preventDefault(); openIssueDoc(d.issue_id); };
    if (!ed) return;
    $('#dpe').onsubmit = act(async (e) => {
      e.preventDefault();
      try {
        const r = await api('PATCH', '/finance/payments/' + id, { amount: $('#dea').value, method: $('#dem').value, client_code: $('#dec').value, local: $('#det').value, comment: $('#deo').value });
        docDialog.changed = true; await paint({ ...r, methods: d.methods, can_edit: true }); msg($('#dm'), r.unchanged ? 'Ничего не изменилось' : 'Оплата изменена. Старые данные сохранены в «Истории операций», изменение можно отменить', r.unchanged ? 'wr' : 'ok');
      } catch (err) { msg($('#dm'), err.message); }
    });
  };
  await paint();
}
// какая строка истории открывает какой документ
const DOC_P = ['parcel.receive', 'parcel.weigh', 'parcel.reassign', 'parcel.rename', 'parcel.correct', 'import.manual'];
const docOf = (a) => {
  const d = a.details || {};
  if (DOC_P.includes(a.action) && a.entity === 'parcel') return 'p:' + a.entity_id;
  if (['parcel.issue', 'issue.return', 'issue.complete', 'issue.edit', 'finance.payment', 'finance.discount'].includes(a.action) && d.issue_id) return 'i:' + d.issue_id;
  if (['finance.payment', 'finance.discount', 'finance.payment_edit'].includes(a.action) && d.payment_id) return 'f:' + d.payment_id;
  return '';
};
function auditText(a) {
  const d = a.details || {};
  const cli = (code = a.client_code ?? d.code, name = a.client_name || d.name) => (code ? `клиент EXPO${code}${name ? ' — ' + name : ''}` : name ? 'клиент ' + name : 'клиент (удалён)');
  const usr = () => (a.target_name ? `${a.target_name}${a.target_login ? ' (логин ' + a.target_login + ')' : ''}` : d.login ? `логин ${d.login}` : 'сотрудник');
  const trk = () => `трек ${a.entity_id}`;
  const n = (x) => fmt(x ?? 0);
  switch (a.action) {
    case 'parcel.receive': return { t: 'Приёмка товара', o: trk(), d: `принят на склад для клиента EXPO${d.client_code}${d.no_import ? ' (трека не было в импорте)' : ''}` };
    case 'parcel.weigh': return { t: 'Взвешивание', o: trk(), d: `вес ${kg(d.weight_kg)}${d.mode === 'batch' ? ', общим весом с другими товарами' : ''}` };
    case 'weighing.correct': return { t: 'Исправлен вес', o: a.weighing_client ? `взвешивание клиента EXPO${a.weighing_client}` : 'взвешивание', d: `${kg(d.old)} → ${kg(d.new)}` };
    case 'parcel.issue': return { t: 'Выдача товара', o: trk(), d: 'выдан клиенту' };
    case 'issue.complete': return { t: 'Выдача клиенту завершена', o: cli(), d: `выдано ${n(d.scanned)} из ${n(d.expected)}${d.override_by ? ' (неполная выдача с разрешения администратора)' : ''}` };
    case 'parcel.delete': return { t: 'Удалён трек-код', o: trk(), d: `${d.client_code != null ? `клиент EXPO${d.client_code}, ` : ''}был: ${STATUS_RU[d.status] || d.status}${d.reason ? `. Причина: ${d.reason}` : ''}` };
    case 'parcel.reassign': return { t: 'Товар перенесён на другого клиента', o: trk(), d: `с EXPO${d.from_code ?? '—'} на EXPO${d.to_code}${d.reason ? `. Причина: ${d.reason}` : ''}` };
    case 'parcel.correct': return { t: 'Ручное исправление товара', o: trk(), d: (d.unlink ? 'отвязан от клиента, снова «В пути»' : `статус изменён на ${STATUS_RU[d.status] || d.status}`) + (d.reason ? `. Причина: ${d.reason}` : '') };
    case 'import.create': return { t: 'Импорт отправлений из Китая', o: d.file ? `файл «${d.file}»` : 'файл', d: `добавлено трек-кодов: ${n(d.ok)}${d.dups ? `, дублей: ${n(d.dups)}` : ''}${d.errors ? `, ошибок: ${n(d.errors)}` : ''}${d.date ? `, склад Китай с ${d.date.split('-').reverse().join('.')}` : ''}` };
    case 'import.manual': return { t: 'Трек-код добавлен вручную', o: trk(), d: (d.client_code ? `для клиента EXPO${d.client_code}` : 'без клиента') + (d.date ? `, склад Китай с ${d.date.split('-').reverse().join('.')}` : '') };
    case 'import.delete_parcels': return { t: 'Удалены непринятые трек-коды', o: a.import_file ? `загрузка «${a.import_file}»` : 'загрузка', d: `удалено: ${n(d.deleted)}${d.protected ? `, осталось (уже приняты): ${n(d.protected)}` : ''}` };
    case 'client.create': return { t: d.self_registered ? (d.via === 'site' ? 'Клиент зарегистрировался сам на сайте' : 'Клиент зарегистрировался сам в Telegram') : d.auto_created ? 'Клиент создан автоматически при приёмке' : 'Создан клиент', o: cli(), d: d.auto_created ? (d.phone ? `по коду и телефону с наклейки, тел. ${d.phone}` : 'по коду с наклейки, без телефона') : d.manual_code ? 'личный код задан вручную' : d.self_registered ? (d.username ? '@' + d.username : '') : 'код выдан автоматически' };
    case 'client.update': {
      const ch = Object.entries(d).filter(([k]) => FIELD_RU[k] && d[k] && typeof d[k] === 'object').map(([k, v]) => `${FIELD_RU[k]}: ${yn(v.old) ?? '—'} → ${yn(v.new) ?? '—'}`);
      if (d.password) ch.push(`пароль кабинета ${d.password}`); if (d.telegram) ch.push('Telegram отвязан');
      return { t: 'Изменены данные клиента', o: cli(), d: ch.join('; ') || 'без изменений' };
    }
    case 'client.restore': return { t: 'Восстановлен удалённый клиент', o: cli(d.code, d.name), d: d.phone ? `тел. ${d.phone}` : '' };
    case 'client.delete': return { t: 'Удалён клиент', o: cli(d.code, d.name), d: [d.phone ? `тел. ${d.phone}` : '', d.returned_to_transit ? `товаров вернулось в «В пути»: ${n(d.returned_to_transit)}` : '', d.issued_unlinked ? `выданных товаров отвязано: ${n(d.issued_unlinked)}` : ''].filter(Boolean).join('; ') };
    case 'client.import': return { t: 'Загрузка базы клиентов', o: d.file ? `файл «${d.file}»` : 'файл', d: `загружено: ${n(d.ok)}, пропущено: ${n(d.skipped)}` };
    case 'client.telegram_link': return { t: 'Сделана ссылка для подключения Telegram', o: cli(), d: 'ссылку отправляют клиенту' };
    case 'client.telegram_link_self': return { t: 'Клиент открыл подключение Telegram в кабинете', o: cli(), d: '' };
    case 'client.telegram_unlink_self': return { t: 'Клиент отключил Telegram в кабинете', o: cli(), d: '' };
    case 'client.password_reset_bot': return { t: 'Клиент получил новый пароль в Telegram-боте', o: cli(), d: '' };
    case 'client.password_self': return { t: 'Клиент сменил пароль в кабинете', o: cli(), d: '' };
    case 'client.name_self': return { t: 'Клиент указал имя в кабинете', o: cli(), d: d.name || '' };
    case 'client.track_add': return { t: 'Клиент добавил трек-код заранее в кабинете', o: cli(), d: '' };
    case 'client.track_delete': return { t: 'Клиент удалил ожидаемый трек-код в кабинете', o: cli(), d: '' };
    case 'settings.cabinet': return { t: 'Изменены данные для кабинета клиента', o: '', d: '' };
    case 'client.telegram_linked': return { t: 'Клиент подключил Telegram', o: cli(), d: `${d.how === 'phone' ? 'по номеру телефона' : 'по ссылке'}${d.username ? ', @' + d.username : ''}` };
    case 'finance.payment': return { t: 'Оплата от клиента', o: cli(), d: `${money(d.amount)} ${PAY_RU[d.method] || d.method || ''}${d.issue_id ? ' (при выдаче)' : ''}` };
    case 'finance.discount': return { t: 'Скидка клиенту', o: cli(), d: `${money(d.amount)}${d.old_fix ? ' (старая выдача: разница была записана долгом)' : d.issue_id ? ' (при выдаче)' : ''}` };
    case 'issue.edit': return { t: 'Изменён документ выдачи', o: cli(), d: `выдача №${d.issue_id}: оплата ${money(d.old_paid)} → ${money(d.paid)}, скидка ${money(d.old_discount)} → ${money(d.discount)}` };
    case 'issue.return': return { t: 'Товар возвращён из выдачи на склад', o: trk(), d: `выдача №${d.issue_id}${d.client_code != null ? `, клиент EXPO${d.client_code}` : ''}` };
    case 'parcel.rename': return { t: 'Исправлен трек-код', o: trk(), d: `${d.old} → ${d.new}` };
    case 'finance.payment_edit': { const o = d.old || {}, w = d.new || {}, ch = [];
      if (o.amount !== w.amount) ch.push(`сумма ${money(o.amount)} → ${money(w.amount)}`);
      if (o.method !== w.method) ch.push(`способ ${PAY_LBL[o.method] || o.method} → ${PAY_LBL[w.method] || w.method}`);
      if (o.client_code !== w.client_code) ch.push(`клиент EXPO${o.client_code} → EXPO${w.client_code}`);
      if (o.created_at !== w.created_at) ch.push(`дата ${dt(o.created_at)} → ${dt(w.created_at)}`);
      if ((o.comment || '') !== (w.comment || '')) ch.push('комментарий');
      return { t: 'Изменена оплата', o: cli(), d: `оплата №${d.payment_id}: ${ch.join(', ') || 'без изменений'}` }; }
    case 'feedback.answer': return { t: d.old ? 'Изменён ответ клиенту' : 'Ответ на отзыв клиента', o: cli(), d: `сообщение №${d.feedback_id}` };
    case 'finance.payment_cancel': return { t: 'Отменена оплата', o: cli(), d: money(d.amount) };
    case 'finance.tariff': return { t: 'Изменён тариф', o: 'цена за 1 кг', d: `${money(d.old)} → ${money(d.new)}${d.tier_kg || d.old_tier_kg ? `; порог: ${d.old_tier_kg ? `от ${d.old_tier_kg} кг — ${money(d.old_tier_rate)}` : 'нет'} → ${d.tier_kg ? `от ${d.tier_kg} кг — ${money(d.tier_rate)}` : 'нет'}` : ''}` };
    case 'user.create': return { t: 'Создан сотрудник', o: usr(), d: ROLE_RU[d.role] || d.role || '' };
    case 'user.update': {
      const ch = []; if ('active' in d) ch.push(d.active ? 'включён' : 'отключён'); if (d.password) ch.push('пароль изменён'); if (d.full_name) ch.push(`имя: ${d.full_name}`); if (d.permissions) ch.push('права изменены'); if (d.role) ch.push(`роль: ${ROLE_RU[d.role] || d.role}`);
      return { t: 'Изменён сотрудник', o: usr(), d: ch.join('; ') };
    }
    case 'telegram.login': return { t: 'Сотрудник вошёл в Telegram-бота', o: usr(), d: d.username ? '@' + d.username : '' };
    case 'telegram.mailing': return { t: 'Рассылка клиентам в Telegram', o: 'клиенты', d: `отправлено: ${n(d.clients)}${d.without_tg ? `, без Telegram: ${n(d.without_tg)}` : ''}` };
    case 'settings.update': {
      const ch = []; if ('reminders_enabled' in d) ch.push(`напоминания ${d.reminders_enabled === '1' ? 'включены' : 'выключены'}`); if (d.reminder_days) ch.push(`напоминать через ${d.reminder_days.split(',').join(', ')} дн.`);
      if ('report_enabled' in d) ch.push(`вечерний отчёт ${d.report_enabled === '1' ? 'включён' : 'выключен'}`); if (d.report_time) ch.push(`время отчёта ${d.report_time}`); if (d.backup_keep) ch.push(`хранить копий: ${d.backup_keep}`); if ('receive_require_import' in d) ch.push(`приёмка ${d.receive_require_import === '1' ? 'только трек-кодов из импорта' : 'любых трек-кодов'}`); if ('receive_auto_create' in d) ch.push(`автосоздание клиента при приёмке ${d.receive_auto_create === '1' ? 'включено' : 'выключено'}`);
      return { t: 'Изменены настройки', o: 'настройки', d: ch.join('; ') };
    }
    case 'settings.client_bot': return { t: 'Подключён бот для клиентов', o: d.bot ? '@' + d.bot : '', d: '' };
    case 'settings.client_bot_off': return { t: 'Отключён бот для клиентов', o: '', d: '' };
    case 'settings.report_bot': return { t: 'Подключён бот для отчёта', o: d.bot ? '@' + d.bot : '', d: '' };
    case 'settings.report_bot_off': return { t: 'Отключён бот для отчёта', o: '', d: '' };
    case 'backup.create': return { t: d.reason === 'auto' ? 'Автоматическая резервная копия базы' : 'Резервная копия базы', o: `файл ${a.entity_id}`, d: '' };
    case 'photo.export': return { t: 'Скачан архив фото накладных', o: 'фото', d: `фото: ${n(d.photos)}` };
    case 'photo.delete': return { t: d.all ? 'Удалены все фото накладных' : 'Удалены фото накладных', o: 'фото', d: `удалено: ${n(d.deleted)}` };
    case 'branch.create': return { t: 'Создан филиал', o: d.name || '', d: '' };
    case 'branch.update': return { t: 'Изменён филиал', o: d.name || '', d: 'active' in d ? (d.active ? 'включён' : 'отключён') : '' };
    default: return { t: a.action, o: [a.entity, a.entity_id].filter(Boolean).join(' '), d: Object.entries(d).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ') };
  }
}
VIEWS.audit = async (el) => {
  head('История операций', 'Кто, что и когда сделал');
  const own = S.user.role === 'owner';
  el.innerHTML = `<div class="card"><div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:12px"><input id="q" placeholder="Поиск: трек-код, код клиента, имя, сотрудник или слово («выдача», «оплата», «тариф»)" style="flex:1;min-width:220px;max-width:560px">${own ? '<button class="btn dng" id="adel" type="button" disabled>🗑 Удалить выбранные</button>' : ''}</div>${own ? '<p class="hint" style="margin:0 0 8px">Удаление записи отменяет и саму операцию в базе: приёмку, взвешивание, выдачу, оплату, перенос товара.</p><div id="aum"></div>' : ''}<div class="tbl" id="tb"></div></div>`;
  const sel = new Set();
  const upd = () => { if ($('#adel')) { $('#adel').disabled = !sel.size; $('#adel').textContent = `🗑 Удалить выбранные${sel.size ? ` (${sel.size})` : ''}`; } };
  let shown = [], UNDO = {};
  if (own) api('GET', '/audit/undo-info').then((r) => { UNDO = r.undo || {}; }).catch(() => {});
  const del = async (ids) => {
    if (!ids.length) return;
    const recs = ids.map((i) => shown.find((a) => a.id === i)).filter(Boolean);
    const can = recs.filter((a) => UNDO[a.action]), cant = recs.filter((a) => !UNDO[a.action]);
    const line = (a) => `• ${auditText(a).t}${a.entity === 'parcel' ? ' ' + a.entity_id : ''}`;
    let text = `Удалить ${recs.length === 1 ? 'эту операцию' : `операций: ${recs.length}`}?\n\n`;
    if (can.length) text += `Будет отменено в базе:\n${[...new Set(can.map((a) => `${auditText(a).t}: ${UNDO[a.action]}`))].join('\n')}\n\n`;
    if (cant.length) text += `Нельзя отменить автоматически, удалится только запись истории:\n${cant.slice(0, 8).map(line).join('\n')}${cant.length > 8 ? '\n…' : ''}\n\n`;
    text += 'Это действие нельзя вернуть.';
    if (!confirm(text)) return;
    try {
      const r = await api('POST', '/audit/undo', { ids, log_only: cant.length > 0 });
      const bad = r.results.filter((x) => !x.ok);
      msg($('#aum'), `Отменено: ${r.done} из ${r.results.length}.${bad.length ? ' Не отменено: ' + bad.map((x) => x.text).join('; ') : ''}`, bad.length ? 'wr' : 'ok');
      r.results.filter((x) => x.ok).forEach((x) => sel.delete(x.id)); await list();
    } catch (err) { msg($('#aum'), err.message, 'er'); }
  };
  if ($('#adel')) $('#adel').onclick = () => del([...sel]);
  const list = async () => {
    const rows = (await api('GET', '/audit?q=' + encodeURIComponent($('#q').value))).map((a) => ({ ...a, id: Number(a.id) })); shown = rows; // id приходит строкой (bigserial)
    $('#tb').innerHTML = `<table><thead><tr>${own ? '<th><input type="checkbox" id="aall" aria-label="Выбрать все" style="width:18px;height:18px;min-height:auto"></th>' : ''}<th>Время</th><th>Кто</th><th>Что сделано</th><th>С чем</th><th>Подробности</th>${own ? '<th></th>' : ''}</tr></thead><tbody>${rows.map((a) => { const x = auditText(a); return `<tr>${own ? `<td><input type="checkbox" data-as="${a.id}" ${sel.has(a.id) ? 'checked' : ''} aria-label="Выбрать" style="width:18px;height:18px;min-height:auto"></td>` : ''}<td class="nw">${dt(a.created_at)}</td><td>${esc(a.user_name || (a.action.startsWith('client.') && !a.user_name ? 'Клиент' : 'Система'))}</td><td>${docOf(a) ? `<a href="#" data-doc="${esc(docOf(a))}" title="Открыть документ"><b>${esc(x.t)}</b> ›</a>` : `<b>${esc(x.t)}</b>`}</td><td>${esc(x.o)}</td><td style="color:var(--mut)">${esc(x.d)}</td>${own ? `<td><button class="btn sec" data-ad="${a.id}" title="Удалить операцию" style="min-height:30px;padding:0 8px">🗑</button></td>` : ''}</tr>`; }).join('') || `<tr><td colspan="${own ? 7 : 5}" class="empty">Ничего не найдено</td></tr>`}</tbody></table>`;
    document.querySelectorAll('[data-doc]').forEach((l) => (l.onclick = (e) => {
      e.preventDefault(); const [k, v] = l.dataset.doc.split(/:(.*)/s);
      docDialog.changed = false; (k === 'p' ? openParcelDoc(v) : k === 'f' ? openPayDoc(Number(v)) : openIssueDoc(Number(v)));
      docDialog.onClose = () => { if (docDialog.changed) list(); };
    }));
    if (own) {
      document.querySelectorAll('[data-as]').forEach((c) => (c.onchange = () => { const id = Number(c.dataset.as); c.checked ? sel.add(id) : sel.delete(id); upd(); }));
      document.querySelectorAll('[data-ad]').forEach((b) => (b.onclick = () => del([Number(b.dataset.ad)])));
      if ($('#aall')) $('#aall').onchange = () => { document.querySelectorAll('[data-as]').forEach((c) => { c.checked = $('#aall').checked; const id = Number(c.dataset.as); c.checked ? sel.add(id) : sel.delete(id); }); upd(); };
      upd();
    }
  };
  let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(list, 250); }; await list();
};

const soon = (t, s) => async (el) => { head(t, s); el.innerHTML = `<div class="card"><div class="empty">Раздел в разработке: ${esc(s)}</div></div>`; };
const autoSettings = () => api('GET', '/settings/auto');
const sw = (id, on) => `<label class="row" style="gap:8px;font-weight:600"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} style="width:22px;height:22px;min-height:auto">Включено</label>`;

// «Отзывы и предложения» клиентов (кабинет и бот): ответ виден клиенту в кабинете и приходит в Telegram
VIEWS.feedback = async (el) => {
  head('Отзывы клиентов', 'Отзывы и предложения из личного кабинета и Telegram-бота. Ответ клиент увидит в кабинете, а если подключён Telegram, получит его и туда.');
  el.innerHTML = '<div id="fbl"><div class="empty">Загрузка…</div></div>';
  let show = 'wait';
  const load = async () => {
    const d = await api('GET', '/feedback');
    const items = show === 'wait' ? d.items.filter((x) => !x.answer) : d.items;
    $('#fbl').innerHTML = `<div class="row" style="gap:8px;margin-bottom:12px"><button class="btn ${show === 'wait' ? '' : 'sec'}" data-fs="wait">Ждут ответа (${d.waiting})</button><button class="btn ${show === 'all' ? '' : 'sec'}" data-fs="all">Все (${d.items.length})</button></div>
      <div class="list">${items.map((f) => `<div class="card" style="margin:0 0 10px">
        <div class="row" style="justify-content:space-between;gap:8px"><div>${f.code != null ? `<b class="mono">EXPO${f.code}</b> ${esc(f.first_name || '')}${f.phone ? ` · <span class="nw">${esc(f.phone)}</span>` : ''}` : '<span class="hint">клиент удалён</span>'}</div><small style="color:var(--mut)">${dt(f.created_at)} · ${f.source === 'cabinet' ? 'кабинет' : 'Telegram'}</small></div>
        <p style="white-space:pre-wrap;margin:8px 0;overflow-wrap:anywhere">${esc(f.text)}</p>
        ${f.answer ? `<div class="msg ok" style="white-space:pre-wrap"><b>Ответ</b>${f.answered_name ? ` · ${esc(f.answered_name)}` : ''} · ${dt(f.answered_at)}<br>${esc(f.answer)}</div><a href="#" data-fe="${f.id}" style="display:inline-block;margin-top:6px">изменить ответ</a>` : ''}
        <form data-fa="${f.id}" style="display:${f.answer ? 'none' : 'grid'};gap:8px;margin-top:8px"><textarea rows="2" placeholder="Ответ клиенту" style="width:100%;font:inherit;padding:10px;border-radius:10px;border:1px solid var(--bd);background:var(--card);color:var(--tx)">${esc(f.answer || '')}</textarea><div class="row" style="gap:8px"><button class="btn">Ответить</button><span class="hint" style="margin:0"></span></div></form>
      </div>`).join('') || `<div class="empty">${show === 'wait' ? 'Все сообщения отвечены 🎉' : 'Пока никто ничего не написал'}</div>`}</div>`;
    document.querySelectorAll('[data-fs]').forEach((b) => (b.onclick = act(() => { show = b.dataset.fs; return load(); })));
    document.querySelectorAll('[data-fe]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const f = $(`[data-fa="${a.dataset.fe}"]`); f.style.display = 'grid'; f.querySelector('textarea').focus(); }));
    document.querySelectorAll('[data-fa]').forEach((f) => (f.onsubmit = act(async (e) => {
      e.preventDefault();
      try { const r = await api('POST', `/feedback/${f.dataset.fa}/answer`, { text: f.querySelector('textarea').value }); f.querySelector('.hint').textContent = r.telegram ? 'Отправлено, клиент получит и в Telegram' : 'Сохранено'; await load(); }
      catch (err) { f.querySelector('.hint').textContent = err.message; }
    })));
  };
  await load();
};

VIEWS.telegram = async (el) => {
  head('Telegram', 'Бот для клиентов и склада, напоминания и вечерний отчёт');
  if (!['owner', 'branch_admin'].includes(S.user.role)) { el.innerHTML = '<div class="card"><div class="empty">Настройки Telegram меняет администратор</div></div>'; return; }
  const s = await autoSettings();
  const link = s.bot ? `https://t.me/${s.bot}` : '';
  const cbot = s.client_bot || s.bot, clink = cbot ? `https://t.me/${cbot}` : '';
  el.innerHTML = `<div class="cards">
      ${tile('s1', '#229ed9', 'tg', 'Бот сотрудников', s.bot ? '@' + esc(s.bot) : 'не запущен', s.bot_alive ? '<span class="up">● работает</span>' : '<span class="down">● не на связи</span>')}
      ${tile('s2', '#12a37a', 'users', 'Клиентов в Telegram', fmt(s.clients_linked), 'получают уведомления')}
    </div>
    <div class="grid2b g11">
      <div class="card"><h3>Напоминания клиентам</h3><p class="hint">Если товар лежит на складе долго, бот сам напомнит клиенту и напишет, сколько к оплате. Одно сообщение на каждый срок, только днём (10:00–20:00).</p>
        <div class="list">${sw('re', s.reminders_enabled)}<label class="f">Напоминать, когда товар лежит (дней)<input id="rd" value="${esc(s.reminder_days.split(',').join(', '))}" placeholder="3, 7, 14"></label>
        <button class="btn" id="rs">Сохранить</button><div id="rm"></div></div></div>
      <div class="card"><h3>Вечерний финансовый отчёт</h3><p class="hint">Каждый день в это время отдельный бот для отчёта пришлёт итоги дня по деньгам: взвешено при выдаче, получено денег, скидки.</p>
        <div class="list">${sw('pe', s.report_enabled)}<label class="f">Время<input id="pt" type="time" value="${esc(s.report_time)}"></label>
        <div class="msg ${s.report_chat ? 'ok' : 'wr'}">${s.report_chat ? `Получит: ${esc(s.report_chat)} через бота <a href="https://t.me/${esc(s.report_bot)}" target="_blank" rel="noopener">@${esc(s.report_bot)}</a>` : s.report_bot ? `Бот <a href="https://t.me/${esc(s.report_bot)}" target="_blank" rel="noopener">@${esc(s.report_bot)}</a> задан, но получатель ещё не подключён: нажмите «Ссылка для получателя» и отправьте ссылку ему.` : 'Бот для отчёта не задан, отчёт никому не приходит. Вставьте токен ниже.'}</div>
        <div id="rberr"></div>
        ${s.report_last ? `<small style="color:var(--mut)">Последний отчёт: ${dshort(s.report_last)}</small>` : ''}
        <div class="row"><button class="btn" id="ps">Сохранить</button><button class="btn sec" id="pn" ${s.report_chat ? '' : 'disabled'}>Прислать отчёт сейчас</button></div><div id="pm"></div>
        ${s.report_bot ? '' : `<ol style="margin:0;padding-left:20px;line-height:1.7"><li>В <a href="https://t.me/BotFather" target="_blank" rel="noopener">@BotFather</a> отправьте <b>/newbot</b>, придумайте название и имя на <b>bot</b>.</li><li>Скопируйте токен вида <b>1234567890:AAH…</b> и вставьте ниже. В чат его присылать не нужно.</li></ol>`}
        <label class="f">Токен бота для отчёта<input id="rbt" autocomplete="off" spellcheck="false" placeholder="${s.report_bot ? 'сохранён, введите новый, чтобы заменить' : '1234567890:AAH…'}"></label>
        <div class="row wa-btns"><button class="btn sec" id="rbs">Сохранить токен</button>${s.report_bot ? `<button class="btn sec" id="rbl">Ссылка для получателя</button><button class="btn sec" id="rbd">Отключить</button>` : ''}</div>
        <div id="rbm"></div></div></div>
    </div>
    <div class="card"><h3>Отдельный бот для клиентов</h3>
      <p class="hint">Бот ${s.bot ? '@' + esc(s.bot) : 'сотрудников'} остаётся для приёмки и выдачи. Клиенты подключаются к своему боту: там посылки, сумма к оплате, история и уведомления.</p>
      <div class="list">
        <div class="msg ${s.client_bot ? (s.client_bot_alive ? 'ok' : 'wr') : 'wr'}" id="cbst">${s.client_bot ? `Бот для клиентов: <a href="https://t.me/${esc(s.client_bot)}" target="_blank" rel="noopener">@${esc(s.client_bot)}</a> · ${s.client_bot_alive ? '● работает' : '● запускается, обновите страницу через минуту'}` : 'Бот для клиентов ещё не подключён. Пока клиенты пользуются ботом сотрудников.'}</div>
        <div id="cberr"></div>
        <details ${s.client_bot ? '' : 'open'}><summary>Как создать бота в @BotFather</summary><ol style="margin:8px 0 0;padding-left:20px;line-height:1.7">
          <li>Откройте в Telegram <a href="https://t.me/BotFather" target="_blank" rel="noopener">@BotFather</a> и нажмите «Старт».</li>
          <li>Отправьте команду <b>/newbot</b>.</li>
          <li>Введите название, которое увидят клиенты, например <b>Expo Cargo AST</b>.</li>
          <li>Введите имя бота латиницей, оно должно заканчиваться на <b>bot</b>, например <b>expo_cargo_ast_bot</b>.</li>
          <li>BotFather пришлёт токен вида <b>1234567890:AAH…</b>. Скопируйте его целиком и вставьте ниже.</li></ol></details>
        <label class="f">Токен бота для клиентов<input id="cbt" autocomplete="off" spellcheck="false" placeholder="${s.client_bot ? 'сохранён, введите новый, чтобы заменить' : '1234567890:AAH…'}"></label>
        <div class="row"><button class="btn" id="cbs">Сохранить</button>${s.client_bot ? '<button class="btn sec" id="cbd">Отключить</button>' : ''}</div><div id="cbm"></div></div></div>
    ${S.user.role === 'owner' ? '<div class="card" id="devbot"><h3>Бот доработок</h3><div class="empty">Загрузка…</div></div>' : ''}
    <div class="card"><h3>Как клиенту подключить уведомления</h3><ol style="margin:0;padding-left:20px;line-height:1.7">
      <li>Открыть бота ${clink ? `<a href="${clink}" target="_blank" rel="noopener">@${esc(cbot)}</a>` : ''} и нажать «Старт». Или в личном кабинете нажать «Подключить Telegram».</li>
      <li>Нажать «📱 Поделиться номером». Номер должен совпасть с номером в базе.</li>
      <li>Если номер другой: «Клиенты» → «Изменить» → «Сделать ссылку для подключения» и отправить её клиенту.</li></ol>
      <p class="hint">В боте клиент видит свои посылки на складе, сумму к оплате и историю.</p></div>`;
  $('#rs').onclick = act(async () => { try { await api('PUT', '/settings/auto', { reminders_enabled: $('#re').checked, reminder_days: $('#rd').value }); msg($('#rm'), 'Сохранено', 'ok'); } catch (e) { msg($('#rm'), e.message); } });
  $('#ps').onclick = act(async () => { try { await api('PUT', '/settings/auto', { report_enabled: $('#pe').checked, report_time: $('#pt').value }); msg($('#pm'), 'Сохранено', 'ok'); } catch (e) { msg($('#pm'), e.message); } });
  api('GET', '/settings/client-bot').then((c) => { if (c.error) msg($('#cberr'), c.error); else if (c.token) $('#cbt').placeholder = 'сохранён: ' + c.token; }).catch(() => {});
  $('#cbs').onclick = act(async () => {
    try { const r = await api('PUT', '/settings/client-bot', { token: $('#cbt').value }); $('#cbt').value = ''; msg($('#cbm'), `Сохранено: @${r.bot}. Бот запустится в течение минуты.`, 'ok'); setTimeout(() => render(), 2500); } catch (e) { msg($('#cbm'), e.message); }
  });
  if ($('#cbd')) $('#cbd').onclick = act(async () => {
    if (!confirm('Отключить бота для клиентов? Клиенты, подключённые к нему, перестанут получать уведомления, пока не подключатся заново.')) return;
    await api('DELETE', '/settings/client-bot'); render();
  });
  $('#pn').onclick = act(async () => { await api('POST', '/settings/report-now'); msg($('#pm'), 'Отчёт придёт в Telegram в течение минуты', 'ok'); });
  api('GET', '/settings/report-bot').then((c) => {
    if (c.error) msg($('#rberr'), c.error); else if (c.token) $('#rbt').placeholder = 'сохранён: ' + c.token;
    if (c.link && !c.chat) showRbLink(c.link);
  }).catch(() => {});
  const showRbLink = (url) => {
    $('#rbm').innerHTML = `<div class="msg ok">Отправьте эту ссылку получателю отчёта. Он открывает её и нажимает «Старт». Ссылка одноразовая и действует сутки.<br><a href="${esc(url)}" target="_blank" rel="noopener" style="word-break:break-all">${esc(url)}</a></div><div class="row"><button class="btn sec" id="rbc">Скопировать ссылку</button></div>`;
    $('#rbc').onclick = () => navigator.clipboard?.writeText(url).then(() => { $('#rbc').textContent = 'Скопировано ✓'; }, () => {});
  };
  $('#rbs').onclick = act(async () => {
    try { const r = await api('PUT', '/settings/report-bot', { token: $('#rbt').value }); $('#rbt').value = ''; msg($('#rbm'), `Сохранено: @${r.bot}. Теперь нажмите «Ссылка для получателя».`, 'ok'); setTimeout(() => render(), 1500); } catch (e) { msg($('#rbm'), e.message); }
  });
  if ($('#rbl')) $('#rbl').onclick = act(async () => { try { showRbLink((await api('POST', '/settings/report-bot/link')).url); } catch (e) { msg($('#rbm'), e.message); } });
  if ($('#rbd')) $('#rbd').onclick = act(async () => {
    if (!confirm('Отключить бота для отчёта? Вечерний отчёт перестанет приходить.')) return;
    await api('DELETE', '/settings/report-bot'); render();
  });
  if ($('#devbot')) devBotCard($('#devbot'));
};

// бот доработок: тестировщик пишет баги/идеи, владелец подтверждает, подтверждённое уходит Claude через приватный GitHub
const DEV_ST = { new: ['wr', 'ждёт подтверждения'], approved: ['ok', 'в работе'], rejected: ['er', 'отклонена'], done: ['ok', 'готово'] };
async function devBotCard(el) {
  let d;
  try { d = await api('GET', '/settings/dev-bot'); } catch (e) { el.innerHTML = `<h3>Бот доработок</h3><div class="msg er">${esc(e.message)}</div>`; return; }
  const blink = (u) => `<a href="https://t.me/${esc(u)}" target="_blank" rel="noopener">@${esc(u)}</a>`;
  el.innerHTML = `<h3>Бот доработок</h3>
    <p class="hint">Тестировщик пишет в этого бота баги и идеи (можно со скриншотом). Вам приходит задача с кнопками «✅ В работу» и «❌ Отклонить». Подтверждённые задачи уходят Claude через приватный репозиторий GitHub, а когда всё готово и выкачено, бот пишет «готово» вам и автору. Сюда же сами приходят новые ошибки системы.</p>
    <div class="list">
      <div class="msg ${d.bot && d.owner ? 'ok' : 'wr'}">${d.bot ? `Бот: ${blink(d.bot)}<br>Владелец: ${d.owner ? esc(d.owner) : 'не подключён, нажмите «Ссылка для меня»'}<br>Тестировщики: ${d.testers.length ? d.testers.map((t) => `${esc(t.name)} <a href="#" data-dt="${esc(t.chat)}" title="Отключить">✕</a>`).join(', ') : 'нет, нажмите «Ссылка для тестировщика»'}` : 'Бот доработок не задан. Создайте нового бота в @BotFather (/newbot) и вставьте его токен ниже. В чат токен присылать не нужно.'}</div>
      ${d.error ? `<div class="msg er">${esc(d.error)}</div>` : ''}
      <label class="f">Токен бота доработок<input id="dvt" autocomplete="off" spellcheck="false" placeholder="${d.token ? 'сохранён: ' + esc(d.token) : '1234567890:AAH…'}"></label>
      <div class="row wa-btns"><button class="btn sec" id="dvs">Сохранить токен</button>${d.bot ? '<button class="btn sec" id="dvo">Ссылка для меня</button><button class="btn sec" id="dvl">Ссылка для тестировщика</button><button class="btn sec" id="dvd">Отключить</button>' : ''}</div>
      <div id="dvm"></div>
      <details ${d.gh_repo ? '' : 'open'}><summary>Передача задач Claude (приватный GitHub)${d.gh_repo ? `: ${esc(d.gh_repo)} ✓` : ''}</summary>
        <ol style="margin:8px 0;padding-left:20px;line-height:1.7"><li>На GitHub создайте <b>приватный</b> репозиторий, например <b>cargo-tasks</b>.</li>
        <li>Settings → Developer settings → Fine-grained tokens → Generate: доступ только к этому репозиторию, права <b>Issues</b> и <b>Contents</b>: Read and write.</li>
        <li>Вставьте имя репозитория и токен ниже. Токен хранится только на сервере.</li></ol>
        <label class="f">Репозиторий<input id="dgr" value="${esc(d.gh_repo || '')}" placeholder="baur-gab/cargo-tasks"></label>
        <label class="f">Токен GitHub<input id="dgt" autocomplete="off" spellcheck="false" placeholder="${d.gh_token ? 'сохранён: ' + esc(d.gh_token) : 'github_pat_…'}"></label>
        <div class="row"><button class="btn sec" id="dgs">Сохранить</button>${d.gh_repo ? '<button class="btn sec" id="dgd">Отключить GitHub</button>' : ''}</div><div id="dgm"></div></details>
      ${d.tasks.length ? `<div><b>Последние задачи</b>${d.tasks.map((t) => `<div style="padding:8px 0;border-top:1px solid var(--bd)"><span class="tag ${DEV_ST[t.status]?.[0] || ''}">${DEV_ST[t.status]?.[1] || esc(t.status)}</span> <b>#${t.id}</b> <small style="color:var(--mut)">${esc(t.author_name)} · ${dt(t.created_at)}${t.photos ? ` · 🖼 ${t.photos}` : ''}</small><div style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(t.text || '(скрин)')}</div></div>`).join('')}</div>` : ''}
    </div>`;
  const link = (role) => act(async () => {
    try {
      const { url } = await api('POST', '/settings/dev-bot/link', { role });
      $('#dvm').innerHTML = `<div class="msg ok">${role === 'owner' ? 'Откройте эту ссылку в своём Telegram' : 'Отправьте ссылку тестировщику'} и нажмите «Старт». Ссылка одноразовая, действует сутки.<br><a href="${esc(url)}" target="_blank" rel="noopener" style="word-break:break-all">${esc(url)}</a></div><div class="row"><button class="btn sec" id="dvc">Скопировать ссылку</button></div>`;
      $('#dvc').onclick = () => navigator.clipboard?.writeText(url).then(() => { $('#dvc').textContent = 'Скопировано ✓'; }, () => {});
    } catch (e) { msg($('#dvm'), e.message); }
  });
  $('#dvs').onclick = act(async () => { try { const r = await api('PUT', '/settings/dev-bot', { token: $('#dvt').value }); msg($('#dvm'), `Сохранено: @${r.bot}. Теперь нажмите «Ссылка для меня».`, 'ok'); setTimeout(() => devBotCard(el), 1500); } catch (e) { msg($('#dvm'), e.message); } });
  if ($('#dvo')) $('#dvo').onclick = link('owner');
  if ($('#dvl')) $('#dvl').onclick = link('tester');
  if ($('#dvd')) $('#dvd').onclick = act(async () => { if (!confirm('Отключить бота доработок?')) return; await api('DELETE', '/settings/dev-bot'); devBotCard(el); });
  el.querySelectorAll('[data-dt]').forEach((a) => { a.onclick = async (e) => { e.preventDefault(); if (!confirm('Отключить этого тестировщика от бота?')) return; await api('DELETE', '/settings/dev-bot/tester/' + a.dataset.dt); devBotCard(el); }; });
  $('#dgs').onclick = act(async () => { try { const r = await api('PUT', '/settings/dev-bot/github', { repo: $('#dgr').value, token: $('#dgt').value }); msg($('#dgm'), `Подключено: ${r.repo}`, 'ok'); setTimeout(() => devBotCard(el), 1500); } catch (e) { msg($('#dgm'), e.message); } });
  if ($('#dgd')) $('#dgd').onclick = act(async () => { await api('DELETE', '/settings/dev-bot/github'); devBotCard(el); });
}

// ---------- отчёты ----------
const C_IN = '#2f6bff', C_OUT = '#12a37a';
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dshort = (s) => { const [y, m, d] = s.split('-'); return `${d}.${m}.${y}`; };
const days1 = (n) => (n == null ? '—' : Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' дн.');
const kgs = (n) => Number(n || 0).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' кг';
const cname = (c) => `${esc(c.first_name)}`;
const PRESETS = [
  ['today', 'Сегодня', () => { const t = new Date(); return [t, t]; }],
  ['yday', 'Вчера', () => { const t = new Date(); t.setDate(t.getDate() - 1); return [t, t]; }],
  ['7', '7 дней', () => { const t = new Date(), f = new Date(); f.setDate(t.getDate() - 6); return [f, t]; }],
  ['30', '30 дней', () => { const t = new Date(), f = new Date(); f.setDate(t.getDate() - 29); return [f, t]; }],
  ['month', 'Этот месяц', () => { const t = new Date(); return [new Date(t.getFullYear(), t.getMonth(), 1), t]; }],
  ['pmonth', 'Прошлый месяц', () => { const t = new Date(); return [new Date(t.getFullYear(), t.getMonth() - 1, 1), new Date(t.getFullYear(), t.getMonth(), 0)]; }],
  ['year', 'Этот год', () => { const t = new Date(); return [new Date(t.getFullYear(), 0, 1), t]; }],
];
S.rep = { preset: '30', stale: 7, top: 'parcels' };
{ const [f, t] = PRESETS[3][2](); S.rep.from = ymd(f); S.rep.to = ymd(t); }

// всплывающая подсказка для всех графиков: любой элемент с data-tip
document.addEventListener('mouseover', (e) => {
  const t = e.target.closest?.('[data-tip]'); let tip = $('#tip');
  if (!t) { if (tip) tip.hidden = true; return; }
  if (!tip) { tip = document.createElement('div'); tip.id = 'tip'; tip.className = 'tip'; document.body.appendChild(tip); }
  tip.innerHTML = t.dataset.tip; tip.hidden = false;
  const r = t.getBoundingClientRect();
  tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, Math.max(8, r.left + r.width / 2 - tip.offsetWidth / 2)) + 'px';
  tip.style.top = Math.max(8, r.top + window.scrollY - tip.offsetHeight - 8) + 'px';
});

// динамика: сгруппированные столбики «принято / выдано»
function flowChart(series, unit) {
  const W = 760, H = 250, p = { l: 36, r: 8, t: 12, b: 28 };
  const max = Math.max(4, ...series.flatMap((s) => [s.received, s.issued]));
  const top = Math.ceil(max / 4) * 4;
  const n = series.length, slot = (W - p.l - p.r) / n, bw = Math.max(2, Math.min(18, (slot - 4) / 2 - 1));
  const y = (v) => H - p.b - (v / top) * (H - p.t - p.b);
  const lbl = (s) => unit === 'month' ? new Date(s.day).toLocaleDateString('ru-RU', { month: 'short', year: '2-digit' }) : dshort(s.day).slice(0, 5);
  const when = (s) => unit === 'day' ? dshort(s.day) : unit === 'week' ? 'Неделя с ' + dshort(s.day) : new Date(s.day).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
  const grid = [0, 1, 2, 3, 4].map((i) => { const v = (top / 4) * i; return `<line x1="${p.l}" x2="${W - p.r}" y1="${y(v)}" y2="${y(v)}" stroke="#e3e8f2"/><text x="${p.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#5a6579">${fmt(v)}</text>`; }).join('');
  const bar = (x, v, c) => { const h = H - p.b - y(v); return h <= 0 ? '' : `<path d="M${x},${H - p.b} v${-(h - Math.min(4, h, bw / 2))} q0,${-Math.min(4, h, bw / 2)} ${bw / 2},${-Math.min(4, h, bw / 2)} q${bw / 2},0 ${bw / 2},${Math.min(4, h, bw / 2)} V${H - p.b}z" fill="${c}"/>`; };
  const step = Math.ceil(n / 10);
  const cols = series.map((s, i) => {
    const cx = p.l + slot * i + slot / 2;
    return `<g>${bar(cx - bw - 1, s.received, C_IN)}${bar(cx + 1, s.issued, C_OUT)}
      ${i % step === 0 ? `<text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#5a6579">${lbl(s)}</text>` : ''}
      <rect x="${p.l + slot * i}" y="${p.t}" width="${slot}" height="${H - p.t - p.b}" fill="transparent" class="hit" data-tip="<b>${when(s)}</b><br><i style='background:${C_IN}'></i>Принято: <b>${fmt(s.received)}</b><br><i style='background:${C_OUT}'></i>Выдано: <b>${fmt(s.issued)}</b>"/></g>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Принято и выдано по периодам">${grid}${cols}</svg>`;
}

// столбики одной серии (сроки, возраст склада)
function colChart(rows, color, unitWord) {
  const W = 380, H = 200, p = { l: 8, r: 8, t: 22, b: 34 };
  const max = Math.max(1, ...rows.map((x) => x.n)), tot = rows.reduce((a, x) => a + x.n, 0) || 1;
  const slot = (W - p.l - p.r) / rows.length, bw = Math.min(40, slot - 12);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Распределение по срокам">${rows.map((x, i) => {
    const cx = p.l + slot * i + slot / 2, h = (x.n / max) * (H - p.t - p.b), yy = H - p.b - h;
    const rr = Math.min(4, h);
    return `<g>${h > 0 ? `<path d="M${cx - bw / 2},${H - p.b} V${yy + rr} q0,${-rr} ${rr},${-rr} H${cx + bw / 2 - rr} q${rr},0 ${rr},${rr} V${H - p.b}z" fill="${color}"/>` : ''}
      <text x="${cx}" y="${yy - 6}" text-anchor="middle" font-size="12" font-weight="700" fill="#14181f">${x.n ? fmt(x.n) : ''}</text>
      <text x="${cx}" y="${H - 14}" text-anchor="middle" font-size="11" fill="#5a6579">${x.label.replace(' дн.', '')}</text>
      <rect x="${p.l + slot * i}" y="0" width="${slot}" height="${H}" fill="transparent" data-tip="<b>${x.label}</b><br>${fmt(x.n)} ${unitWord} · ${Math.round((x.n / tot) * 100)}%"/></g>`;
  }).join('')}<line x1="${p.l}" x2="${W - p.r}" y1="${H - p.b}" y2="${H - p.b}" stroke="#c4cde0"/><text x="${W / 2}" y="${H - 1}" text-anchor="middle" font-size="11" fill="#5a6579">дней</text></svg>`;
}

// тепловая карта: день недели × час приёмки
function heatmap(cells) {
  const DOW = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const hs = cells.map((c) => c.h);
  const h0 = Math.min(8, ...hs), h1 = Math.max(20, ...hs);
  const max = Math.max(1, ...cells.map((c) => c.n));
  const at = (d, h) => cells.find((c) => c.dow === d && c.h === h)?.n || 0;
  const hours = Array.from({ length: h1 - h0 + 1 }, (_, i) => h0 + i);
  return `<div class="heat" style="grid-template-columns:28px repeat(${hours.length},1fr)"><span></span>${hours.map((h) => `<span class="hh">${h % 2 === 0 ? h : ''}</span>`).join('')}
    ${DOW.map((dn, di) => `<span class="hd">${dn}</span>${hours.map((h) => { const v = at(di + 1, h); return `<span class="hc" style="background:${v ? `color-mix(in srgb, ${C_IN} ${Math.round(15 + (v / max) * 85)}%, var(--mixbg))` : 'var(--cellbg)'}" data-tip="<b>${dn}, ${h}:00–${h + 1}:00</b><br>Принято: <b>${fmt(v)}</b>"></span>`; }).join('')}`).join('')}</div>
    <div class="row" style="justify-content:flex-end;gap:6px;margin-top:8px;font-size:12px;color:var(--mut)">меньше<span class="hc" style="width:16px;height:12px;background:color-mix(in srgb, ${C_IN} 15%, var(--mixbg))"></span><span class="hc" style="width:16px;height:12px;background:color-mix(in srgb, ${C_IN} 55%, var(--mixbg))"></span><span class="hc" style="width:16px;height:12px;background:${C_IN}"></span>больше</div>`;
}

const delta = (v, lowerIsBetter) => v == null ? '<span style="color:var(--mut)">нет данных за прошлый период</span>'
  : `<span class="${(v >= 0) !== !!lowerIsBetter ? 'up' : 'down'}">${v >= 0 ? '↑ +' : '↓ '}${v}%</span> к прошлому периоду`;
const tile = (cls, color, icon, title, value, sub) => `<div class="stat ${cls}"><div class="t"><span class="ico" style="background:${color}">${ico(icon).replace('<svg', '<svg width="20" height="20" stroke="#fff" fill="none" stroke-width="2"')}</span>${title}</div><div class="n">${value}</div><div class="d">${sub}</div></div>`;

VIEWS.reports = async (el) => {
  head('Отчёты', 'Аналитика за выбранный период');
  const R = S.rep;
  el.innerHTML = `<div class="card filt"><div class="seg wrap" role="group" aria-label="Период">${PRESETS.map(([k, t]) => `<button data-p="${k}" class="${R.preset === k ? 'on' : ''}">${t}</button>`).join('')}</div>
    <div class="row"><label class="f">С<input type="date" id="rf" value="${R.from}"></label><label class="f">По<input type="date" id="rt" value="${R.to}"></label>
    ${branchSelect('rbr', true)}<button class="btn sec" id="xls" style="align-self:flex-end">⬇ Скачать Excel</button></div></div><div id="rep"><div class="empty">Загрузка…</div></div>`;
  if ($('#rbr')) $('#rbr').value = R.branch || '';
  const qs = () => `from=${R.from}&to=${R.to}&stale=${R.stale}${R.branch ? '&branch_id=' + R.branch : ''}`;
  const load = async () => {
    let d;
    try { d = await api('GET', '/reports?' + qs()); } catch (err) { $('#rep').innerHTML = `<div class="msg er">${esc(err.message)}</div>`; return; }
    const k = d.kpis, x = d.deltas, per = d.period;
    const topRows = d.top[R.top], topMax = Math.max(1, ...topRows.map((c) => (R.top === 'kg' ? c.kg : c.parcels)));
    const cmpTxt = `Сравнение с ${dshort(per.prevFrom)} — ${dshort(per.prevTo)}`;
    $('#rep').innerHTML = `
    <div class="sub" style="color:var(--mut);margin:-4px 0 0">${dshort(per.from)} — ${dshort(per.to)} · ${per.days} дн. · <span title="${cmpTxt}">${cmpTxt}</span></div>
    <div class="cards c6">
      ${tile('s1', C_IN, 'box', 'Принято', fmt(k.received), delta(x.received))}
      ${tile('s2', C_OUT, 'check', 'Выдано', fmt(k.issued), delta(x.issued))}
      ${tile('s3', '#7a5af8', 'scale', 'Взвешено при выдаче', kgs(k.kg), delta(x.kg))}
      ${tile('s1', C_IN, 'users', 'Количество клиентов в базе', fmt(k.total_clients), `новых за период: <b>${fmt(k.new_clients)}</b>`)}
      ${tile('s5', '#e08a00', 'hist', 'Среднее время до выдачи', days1(k.avg_pickup), delta(x.avg_pickup, true))}
      ${tile('s5', '#e08a00', 'store', 'На складе сейчас', fmt(d.now.on_stock), `дольше ${d.stale} дн.: <b style="color:${d.now.stale ? 'var(--er)' : 'inherit'}">${fmt(d.now.stale)}</b>`)}
    </div>
    <div class="card"><div class="row" style="justify-content:space-between"><h3>Динамика приёмки и выдачи${per.unit === 'week' ? ' (по неделям)' : per.unit === 'month' ? ' (по месяцам)' : ''}</h3>
      <span class="legend"><i style="background:${C_IN}"></i>Принято <i style="background:${C_OUT}"></i>Выдано</span></div>
      ${flowChart(d.series, per.unit)}
      <details><summary>Показать таблицей</summary><div class="tbl"><table><thead><tr><th>Дата</th><th>Принято</th><th>Выдано</th></tr></thead><tbody>${d.series.map((s) => `<tr><td>${dshort(s.day)}</td><td>${fmt(s.received)}</td><td>${fmt(s.issued)}</td></tr>`).join('')}</tbody></table></div></details></div>
    <div class="grid2b">
      <div class="card"><div class="row" style="justify-content:space-between"><h3>Топ-10 клиентов</h3>
        <div class="seg" role="group" aria-label="Сортировка"><button data-top="parcels" class="${R.top === 'parcels' ? 'on' : ''}">По количеству</button><button data-top="kg" class="${R.top === 'kg' ? 'on' : ''}">По весу</button></div></div>
        <div class="list">${topRows.map((c, i) => { const v = R.top === 'kg' ? c.kg : c.parcels; return `<div class="hb" data-tip="${esc(`<b>EXPO${c.code}</b> ${cname(c)}<br>Принято: <b>${fmt(c.parcels)}</b>, выдано: <b>${fmt(c.issued)}</b><br>Вес: <b>${kgs(c.kg)}</b><br>Тел.: ${esc(c.phone)}`)}">
          <span class="rk">${i + 1}</span><div style="flex:1;min-width:0"><div class="row" style="justify-content:space-between;gap:6px"><span><b class="mono">EXPO${c.code}</b> ${cname(c)}</span><b>${R.top === 'kg' ? kgs(c.kg) : fmt(c.parcels) + ' шт.'}</b></div>
          <div class="bar"><i style="width:${(v / topMax) * 100}%;background:${C_IN}"></i></div></div></div>`; }).join('') || '<div class="empty">За период никто не получал посылок</div>'}</div></div>
      <div class="card"><h3>За сколько дней забирают товар</h3><p class="hint">Выданные за период: сколько дней товар пролежал на складе</p>${colChart(d.pickup, C_OUT, 'товаров')}</div>
    </div>
    <div class="grid2b g11">
      <div class="card"><h3>Дольше всех забирают</h3><p class="hint">Клиенты, получившие товар за период, по среднему сроку от приёмки до выдачи</p>
        <div class="tbl"><table><thead><tr><th>Код</th><th>Клиент</th><th>Телефон</th><th>Выдано</th><th>В среднем</th><th>Максимум</th></tr></thead><tbody>
        ${d.slow.map((c) => `<tr><td><b class="mono">EXPO${c.code}</b></td><td>${cname(c)}</td><td>${esc(c.phone)}</td><td>${fmt(c.parcels)}</td><td class="nw"><b>${days1(c.avg_days)}</b></td><td class="nw">${days1(c.max_days)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">За период выдач не было</td></tr>'}</tbody></table></div></div>
      <div class="card"><div class="row" style="justify-content:space-between"><h3>Сейчас ждут на складе</h3>
        <label class="row" style="gap:6px;font-size:13px;color:var(--mut)">Долго — это больше<select id="stale" style="min-height:36px">${[3, 7, 14, 30].map((n) => `<option value="${n}" ${n === d.stale ? 'selected' : ''}>${n} дн.</option>`).join('')}</select></label></div>
        <p class="hint">Кому стоит позвонить: у кого товар лежит дольше всех (не зависит от периода)${d.waiting.length > 10 ? '. Полный список (до 20 клиентов) в Excel' : ''}</p>
        <div class="tbl"><table><thead><tr><th>Код</th><th>Клиент</th><th>Телефон</th><th>Товаров</th><th>Лежит</th></tr></thead><tbody>
        ${d.waiting.slice(0, 10).map((c) => `<tr><td><b class="mono">EXPO${c.code}</b></td><td>${cname(c)}</td><td>${esc(c.phone)}</td><td class="nw">${fmt(c.parcels)}${c.stale ? `<br><span class="tag er">${c.stale} долго</span>` : ''}</td><td class="nw"><b>${days1(c.oldest_days)}</b></td></tr>`).join('') || '<tr><td colspan="5" class="empty">На складе пусто</td></tr>'}</tbody></table></div></div>
    </div>
    <div class="grid2b">
      <div class="card"><h3>Когда больше всего приёмки</h3><p class="hint">По дням недели и часам за период: помогает планировать смены</p>${heatmap(d.heat)}</div>
      <div class="card"><h3>Сколько лежит товар на складе сейчас</h3><p class="hint">Все товары на складе по сроку хранения</p>${colChart(d.stock_age, '#7a5af8', 'товаров')}</div>
    </div>
    <div>
      <div class="card"><h3>Сотрудники за период</h3><div class="tbl"><table><thead><tr><th>Сотрудник</th><th>Принял</th><th>Взвешиваний</th><th>Взвесил</th><th>Выдал</th></tr></thead><tbody>
        ${d.staff.map((u) => `<tr><td><b>${esc(u.full_name)}</b></td><td>${fmt(u.received)}</td><td>${fmt(u.weighings)}</td><td>${kgs(u.kg)}</td><td>${fmt(u.issued)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">За период операций не было</td></tr>'}</tbody></table></div></div>
    </div>
    <div class="card"><h3>Контроль</h3><p class="hint">Операции, на которые стоит обратить внимание</p><div class="ctl">
      ${[['Неполные выдачи', d.control.partial_issues, 'выдано не всё, с разрешения администратора'], ['Правки веса', d.control.weight_edits, 'вес меняли после взвешивания'], ['Ручные исправления', d.control.corrections, 'статус или привязку трека исправляли вручную'], ['Не приняты больше 30 дней', d.control.lost, 'загружены из Китая, но так и не пришли на склад (сейчас)']]
        .map(([t, n, s]) => `<div class="kpi"><div class="l">${t}</div><div class="big" style="color:${n ? 'var(--er)' : 'var(--ok)'}">${fmt(n)}</div><small style="color:var(--mut)">${s}</small></div>`).join('')}</div></div>`;
    document.querySelectorAll('[data-top]').forEach((b) => (b.onclick = () => { R.top = b.dataset.top; load(); }));
    $('#stale').onchange = () => { R.stale = +$('#stale').value; load(); };
  };
  const setPreset = (k) => { R.preset = k; const [f, t] = PRESETS.find((p) => p[0] === k)[2](); R.from = ymd(f); R.to = ymd(t); $('#rf').value = R.from; $('#rt').value = R.to; document.querySelectorAll('[data-p]').forEach((b) => b.classList.toggle('on', b.dataset.p === k)); load(); };
  document.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => setPreset(b.dataset.p)));
  const onDate = () => { if (!$('#rf').value || !$('#rt').value) return; R.from = $('#rf').value; R.to = $('#rt').value; R.preset = ''; document.querySelectorAll('[data-p]').forEach((b) => b.classList.remove('on')); load(); };
  $('#rf').onchange = onDate; $('#rt').onchange = onDate;
  if ($('#rbr')) $('#rbr').onchange = () => { R.branch = $('#rbr').value; load(); };
  $('#xls').onclick = act(async () => {
    const r = await fetch('/api/reports/export.xlsx?' + qs(), { headers: { Authorization: 'Bearer ' + S.token } });
    if (!r.ok) { const j = await r.json().catch(() => ({})); alert(j.message || 'Не удалось выгрузить'); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = `EXPO-CARGO-отчёт-${R.from}_${R.to}.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  await load();
};
VIEWS.settings = async (el) => {
  head('Настройки', 'Приёмка и резервные копии базы');
  const s = await autoSettings();
  const cab = await api('GET', '/settings/cabinet').catch(() => ({}));
  s.ip_set = S.user.role === 'owner' ? (await api('GET', '/settings/initial-password').catch(() => ({}))).set : false;
  const mb = (n) => (n / 1048576).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МБ';
  el.innerHTML = `<div class="card"><h3>Проверка трек-кода при приёмке</h3>
    <p class="hint">Если включено, принять можно только трек-код, который уже есть в «Импорте отправлений». Если выключено, новый трек-код заводится в базу прямо при приёмке.</p>
    <div class="list"><label class="row" style="gap:8px;font-weight:600"><input type="checkbox" id="ri" ${s.receive_require_import ? 'checked' : ''} style="width:22px;height:22px;min-height:auto">Принимать только трек-коды из импорта</label>
      <label class="row" style="gap:8px;font-weight:600"><input type="checkbox" id="rac" ${s.receive_auto_create ? 'checked' : ''} style="width:22px;height:22px;min-height:auto">Создавать клиента автоматически, если его нет в базе</label>
      <p class="hint" style="margin:0">Если выключено, товар на неизвестный код EXPO не принимается: сначала создайте клиента в «Клиенты».</p>
    <div><button class="btn sec" id="rsv">Сохранить</button></div><div id="rim"></div></div></div>
    <div class="card"><h3>Личный кабинет клиента</h3>
    <p class="hint">Эти данные клиенты видят в кабинете. Пустое поле — блок в кабинете не показывается.</p>
    <div class="list"><label class="f">Адрес склада в Китае (клиенты копируют его в заказы)<textarea id="cba" rows="4" placeholder="收件人: EXPO {код} …&#10;电话: …&#10;广东省…">${esc(cab.china_address)}</textarea></label>
      <p class="hint" style="margin:0">Напишите <b>{код}</b> там, где нужен номер клиента (например, «EXPO {код}» → «EXPO 1849»), и <b>{телефон}</b> там, где нужен его телефон.</p>
      <div class="form" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))"><label class="f">Адрес склада в Астане<input id="cbw" value="${esc(cab.wh_address)}" placeholder="ул. …, 1"></label><label class="f">Телефон склада<input id="cbp" value="${esc(cab.wh_phone)}" placeholder="8 7XX XXX XX XX"></label><label class="f">Часы работы<input id="cbh" value="${esc(cab.wh_hours)}" placeholder="Пн–Сб 10:00–20:00"></label><label class="f">Ссылка на карту (2ГИС, необязательно)<input id="cbm" value="${esc(cab.wh_map)}" placeholder="https://2gis.kz/…"></label></div>
      <div><button class="btn sec" id="cbsv">Сохранить</button> <a class="btn sec" href="/" target="_blank" rel="noopener">Открыть кабинет</a></div><div id="cbmm"></div></div></div>
    ${S.user.role === 'owner' ? `<div class="card"><h3>Первичный пароль клиентов</h3>
    <p class="hint">Этот пароль получают клиенты, которых вы заводите сами: при приёмке, в «Клиенты» и импортом из Excel. Клиент входит на сайте через кнопку «Первый вход» по телефону и этому паролю, а потом сразу придумывает свой. Пароль хранится зашифрованным, посмотреть его потом нельзя.</p>
    <div class="list"><div class="msg ${s.ip_set ? 'ok' : 'wr'}" id="ipst">${s.ip_set ? 'Первичный пароль задан' : 'Не задан: новым клиентам выдаётся случайный пароль'}</div>
      <div class="form" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))"><label class="f">${s.ip_set ? 'Новый первичный пароль' : 'Первичный пароль'}<input id="ipw" type="text" autocomplete="off" spellcheck="false" placeholder="не короче 6 символов"></label><button class="btn sec" id="ips" style="align-self:end">Сохранить</button>${s.ip_set ? '<button class="btn sec" id="ipd" style="align-self:end">Отключить</button>' : ''}</div><div id="ipm"></div></div></div>` : ''}
    <div class="card"><h3>Резервные копии базы</h3>
    <p class="hint">Раз в сутки, пока компьютер включён, сайт сам сохраняет копию всей базы (клиенты, посылки, взвешивания, оплаты). Если компьютер был выключен, копия сделается при следующем запуске. Старые копии удаляются, остаются последние.</p>
    ${s.backup_error ? `<div class="msg er">Последняя попытка не удалась: ${esc(s.backup_error)}</div>` : ''}
    <div class="msg ${s.backups.length ? 'ok' : 'wr'}">${s.backups.length ? `Последняя копия: <b>${dt(s.backups[0].at)}</b>` : 'Копий ещё нет'}</div>
    <p class="hint">Папка с копиями: <b class="mono">${esc(s.backup_dir)}</b>. Для надёжности иногда копируйте эту папку на флешку или в облако (Google Диск).</p>
    <div class="form" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))"><label class="f">Сколько копий хранить<input id="bk" type="number" min="3" max="365" value="${s.backup_keep}"></label><button class="btn sec" id="bs" style="align-self:end">Сохранить</button><button class="btn" id="bn" style="align-self:end">Сделать копию сейчас</button></div><div id="bm" style="margin-top:10px"></div>
    <div class="tbl" style="margin-top:12px"><table><thead><tr><th>Файл</th><th>Когда</th><th>Размер</th></tr></thead><tbody>${s.backups.map((b) => `<tr><td class="mono">${esc(b.name)}</td><td>${dt(b.at)}</td><td>${mb(b.size)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">Пока нет</td></tr>'}</tbody></table></div></div>`;
  $('#rsv').onclick = act(async () => { try { await api('PUT', '/settings/auto', { receive_require_import: $('#ri').checked, receive_auto_create: $('#rac').checked }); msg($('#rim'), 'Сохранено', 'ok'); } catch (e) { msg($('#rim'), e.message); } });
  $('#cbsv').onclick = act(async () => { try { await api('PUT', '/settings/cabinet', { china_address: $('#cba').value, wh_address: $('#cbw').value, wh_phone: $('#cbp').value, wh_hours: $('#cbh').value, wh_map: $('#cbm').value }); msg($('#cbmm'), 'Сохранено', 'ok'); } catch (e) { msg($('#cbmm'), e.message); } });
  if ($('#ips')) $('#ips').onclick = act(async () => { try { if (!$('#ipw').value) return msg($('#ipm'), 'Введите пароль'); await api('PUT', '/settings/initial-password', { password: $('#ipw').value }); VIEWS.settings(el); } catch (e) { msg($('#ipm'), e.message); } });
  if ($('#ipd')) $('#ipd').onclick = act(async () => { if (!confirm('Отключить первичный пароль? Новые клиенты будут получать случайный пароль.')) return; await api('PUT', '/settings/initial-password', { password: '' }); VIEWS.settings(el); });
  $('#bs').onclick = act(async () => { try { await api('PUT', '/settings/auto', { backup_keep: $('#bk').value }); msg($('#bm'), 'Сохранено', 'ok'); } catch (e) { msg($('#bm'), e.message); } });
  $('#bn').onclick = act(async () => { $('#bn').disabled = true; msg($('#bm'), 'Сохраняю…', 'wr'); try { await api('POST', '/settings/backup-now'); VIEWS.settings(el); } catch (e) { msg($('#bm'), e.message); $('#bn').disabled = false; } });
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
(async () => { if (S.token) { try { await loadBranches(); } catch {} } render(); })();
