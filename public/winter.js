// Зимнее оформление клиентского кабинета: падающий снег, сугробы и человечек, который кидает снежки.
// Включено по умолчанию; выключается в «Профиль → Оформление» (localStorage cwinter = '0').
(function () {
  const KEY = 'cwinter';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let root = null, raf = 0, stopSnow = null;

  const css = `
html.winter body{background:linear-gradient(180deg,#dfeaff 0%,#eef4ff 45%,#f7fbff 100%);background-attachment:fixed}
html.winter[data-theme=dark] body{background:radial-gradient(circle at 15% 0%,#3a5cff30,transparent 50%),radial-gradient(circle at 90% 20%,#7ab8ff1f,transparent 45%),linear-gradient(180deg,#040817 0%,#08112b 70%,#0e1a3c 100%);background-attachment:fixed}
#wnt{position:fixed;inset:0;pointer-events:none;z-index:5}
#wnt-snow{position:fixed;inset:0;pointer-events:none;z-index:5}
/* светлая тема: снег на втором плане, за карточками */
html.winter:not([data-theme=dark]) #wnt-snow{z-index:1}
#wnt-snow canvas{position:absolute;inset:0;width:100%;height:100%}
#wnt-drift{position:fixed;left:0;right:0;bottom:0;width:100%;height:150px;pointer-events:none;z-index:0;filter:drop-shadow(0 -3px 8px #7f9fe055)}
html.winter #app{position:relative;z-index:1}
html[data-theme=dark] #wnt-drift path:nth-of-type(2){fill:#a9bbe3}html[data-theme=dark] #wnt-drift path:nth-of-type(3){fill:#dbe4f8}html[data-theme=dark] #wnt-drift{filter:drop-shadow(0 -4px 14px #7fa2ff40)}
#wnt .kid{position:absolute;right:10px;bottom:calc(80px + env(safe-area-inset-bottom));width:64px;height:86px;pointer-events:auto;cursor:pointer;-webkit-tap-highlight-color:transparent;border:0;background:none;padding:0}
#wnt .kid svg{width:100%;height:100%;overflow:visible}
#wnt .kid .arm{transform-origin:47px 52px;transition:transform .18s ease}
#wnt .kid.make .body{animation:wcrouch .45s ease}
#wnt .kid.make .arm{transform:rotate(55deg)}
#wnt .kid.throw .arm{transform:rotate(-150deg);transition:transform .12s ease-in}
#wnt .kid:focus-visible{outline:2px solid #2f6bff;outline-offset:4px;border-radius:12px}
#wnt .hint{position:absolute;right:8px;bottom:calc(170px + env(safe-area-inset-bottom));background:#fff;color:#0f1b3d;font:600 12px/1.3 Inter,-apple-system,"Segoe UI",Roboto,sans-serif;padding:6px 10px;border-radius:12px;box-shadow:0 6px 20px #2f6bff2a;white-space:nowrap;animation:whint 4s ease forwards}
#wnt .ball{position:absolute;left:0;top:0;width:16px;height:16px;margin:-8px 0 0 -8px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#fff 0 45%,#dbe7ff 75%,#b9cdf5);box-shadow:0 2px 6px #2f4fa044}
#wnt .splat{position:absolute;width:64px;height:64px;margin:-32px 0 0 -32px;animation:wsplat 1.6s ease-out forwards}
@keyframes wcrouch{0%,100%{transform:none}45%{transform:translateY(6px) scaleY(.92)}}
@keyframes wsplat{0%{transform:scale(.3);opacity:1}18%{transform:scale(1);opacity:1}70%{opacity:.9}100%{transform:scale(1.05) translateY(10px);opacity:0}}
@keyframes whint{0%,80%{opacity:1}100%{opacity:0;visibility:hidden}}
@media (min-width:1000px){#wnt .kid{right:auto;left:max(70px,calc(50vw - 680px));bottom:96px;width:104px;height:139px}#wnt .hint{right:auto;left:max(40px,calc(50vw - 710px));bottom:244px}#wnt-drift{height:170px}}
/* ночная панорама Астана — Китай за сугробами (фото Unsplash, см. public/winter/SOURCES.md) */
#wnt-sky{display:none}
html.winter #wnt-sky{display:block;position:fixed;left:0;right:0;bottom:40px;width:100%;aspect-ratio:780/460;pointer-events:none;z-index:0;--sky:url(/winter/sky-m.webp);--tw:url(/winter/tower-m.webp)}
/* светлая тема: зимние фото — ЭКСПО (Нур Алем) слева, Запретный город справа (public/winter/light-*.webp, выбор владельца 2026-12-23) */
html.winter:not([data-theme=dark]) #wnt-sky{display:none}
#wnt-lsky{display:none}
/* высота по ширине экрана — кадр виден целиком на любом мониторе (2880×690 на ПК, 780×460 на телефоне) */
html.winter:not([data-theme=dark]) #wnt-lsky{display:block;position:fixed;left:0;right:0;bottom:52px;height:calc(100vw * 690 / 2880);pointer-events:none;z-index:0}
@media (max-width:699px){html.winter:not([data-theme=dark]) #wnt-lsky{bottom:56px;height:calc(100vw * 460 / 780)}}
#wnt-lsky img{width:100%;height:100%;display:block;object-fit:contain;object-position:50% 100%}
#wnt-sky>*{position:absolute;inset:0}
#wnt-sky .b{background:var(--sky) 50% 100%/100% 100% no-repeat}
#wnt-sky .g{background:var(--sky) 50% 100%/100% 100% no-repeat;filter:blur(7px) brightness(1.7) saturate(1.2);opacity:.25;animation:wsglow 6s ease-in-out infinite alternate}
#wnt-sky .w{-webkit-mask:var(--sky) 50% 100%/100% 100% no-repeat;mask:var(--sky) 50% 100%/100% 100% no-repeat;overflow:hidden}
#wnt-sky .w i{position:absolute;top:0;bottom:0;left:-40%;width:40%;background:linear-gradient(100deg,transparent,#fff6dc55 45%,#ffffff88 50%,#fff6dc55 55%,transparent);mix-blend-mode:screen;animation:wssweep 11s linear infinite;will-change:transform}
#wnt-sky .t{inset:auto;left:var(--tx);top:var(--ty);width:var(--tww);height:var(--twh);background:var(--tw) 0 0/100% 100% no-repeat;animation:wshue 14s linear infinite}
#wnt-sky .s{inset:auto;left:var(--sx);top:var(--sy);width:var(--sr);aspect-ratio:1;transform:translate(-50%,-50%);border-radius:50%;background:radial-gradient(circle,#ffd27a 0%,#ffb84a88 30%,#ffb84a00 70%);mix-blend-mode:screen;animation:wssun 4s ease-in-out infinite alternate}
html.winter #wnt-sky{--tx:87.95%;--ty:36.3%;--tww:11.28%;--twh:51.3%;--sx:38.46%;--sy:50.74%;--sr:17.7%}
@media (min-width:700px){html.winter #wnt-sky{bottom:58px;aspect-ratio:2880/690;--sky:url(/winter/sky-d.webp);--tw:url(/winter/tower-d.webp);--tx:93.65%;--ty:18.26%;--tww:5.42%;--twh:60.58%;--sx:48.42%;--sy:41.64%;--sr:7.2%}}
@media (min-width:1000px){html.winter #wnt-sky{bottom:0}}
@keyframes wsglow{from{opacity:.12}to{opacity:.5}}
@keyframes wssweep{from{transform:translateX(0)}to{transform:translateX(350%)}}
@keyframes wshue{to{filter:hue-rotate(360deg)}}
@keyframes wssun{from{opacity:.35;transform:translate(-50%,-50%) scale(.85)}to{opacity:.9;transform:translate(-50%,-50%) scale(1.15)}}
@media (prefers-reduced-motion:reduce){#wnt-sky *{animation:none!important}}
`;

  const sky = `<div id="wnt-sky" aria-hidden="true"><div class="g"></div><div class="b"></div><div class="w"><i></i></div><div class="t"></div><div class="s"></div></div>`;

  // сугробы: два слоя волн внизу экрана
  const drift = `<svg id="wnt-drift" viewBox="0 0 1200 120" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 70 C120 30 220 40 330 62 C450 86 540 40 660 46 C790 52 860 88 990 70 C1080 58 1140 40 1200 48" stroke="#b9cdf5" stroke-width="3" fill="none"/>
    <path d="M0 70 C120 30 220 40 330 62 C450 86 540 40 660 46 C790 52 860 88 990 70 C1080 58 1140 40 1200 48 L1200 120 L0 120Z" fill="#dde8ff"/>
    <path d="M0 92 C90 70 200 66 300 84 C420 104 520 76 640 80 C760 84 850 106 980 92 C1080 82 1150 74 1200 80 L1200 120 L0 120Z" fill="#ffffff"/>
    <path d="M300 84 C420 104 520 76 640 80" stroke="#cfdcf7" stroke-width="2" fill="none" opacity=".7"/>
  </svg>`;

  // человечек в зимней одежде (собственный рисунок)
  const kid = `<button class="kid" type="button" aria-label="Кинуть снежок"><svg viewBox="0 0 80 110" aria-hidden="true">
    <ellipse cx="40" cy="106" rx="26" ry="4" fill="#9db6e8" opacity=".45"/>
    <g class="body">
      <rect x="27" y="80" width="10" height="22" rx="4" fill="#24305e"/><rect x="43" y="80" width="10" height="22" rx="4" fill="#24305e"/>
      <ellipse cx="32" cy="103" rx="8" ry="4" fill="#3a2a22"/><ellipse cx="48" cy="103" rx="8" ry="4" fill="#3a2a22"/>
      <rect x="22" y="44" width="36" height="42" rx="14" fill="#2f6bff"/>
      <rect x="22" y="58" width="36" height="6" fill="#ffffff" opacity=".85"/>
      <path d="M26 44 Q40 52 54 44 L54 50 Q40 58 26 50Z" fill="#e5484d"/>
      <path d="M51 46 l8 16 l-5 2 l-7 -14z" fill="#e5484d"/>
      <g class="arm"><rect x="44" y="48" width="9" height="26" rx="4.5" fill="#2f6bff"/><circle cx="48.5" cy="76" r="5" fill="#e5484d"/></g>
      <rect x="18" y="50" width="9" height="24" rx="4.5" fill="#2a5ee0" transform="rotate(12 22 52)"/><circle cx="18" cy="74" r="5" fill="#e5484d"/>
      <circle cx="40" cy="32" r="15" fill="#ffd9b8"/>
      <circle cx="34.5" cy="32" r="1.8" fill="#1d2440"/><circle cx="45.5" cy="32" r="1.8" fill="#1d2440"/>
      <circle cx="31" cy="37" r="2.6" fill="#ff9aa2" opacity=".7"/><circle cx="49" cy="37" r="2.6" fill="#ff9aa2" opacity=".7"/>
      <path d="M35 39 Q40 43 45 39" stroke="#1d2440" stroke-width="1.6" fill="none" stroke-linecap="round"/>
      <path d="M24 30 Q24 13 40 13 Q56 13 56 30 Q48 24 40 24 Q32 24 24 30Z" fill="#e5484d"/>
      <rect x="23" y="26" width="34" height="6" rx="3" fill="#ffffff"/>
      <circle cx="40" cy="11" r="5" fill="#ffffff"/>
    </g></svg></button>`;

  const COLORS = ['#ff4d8d', '#ffb020', '#22b8ff', '#7a5cff', '#14c38e', '#ff7a3d', '#3a7bff', '#e04dff'];
  function snow(canvas) {
    const ctx = canvas.getContext('2d');
    let w, h, dpr, flakes = [], t0 = performance.now(), wasDark = null;
    const size = () => {
      dpr = Math.min(2, devicePixelRatio || 1); w = innerWidth; h = innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = reduce ? 0 : Math.min(170, Math.round((w * h) / 9000));
      while (flakes.length < n) flakes.push(mk(true));
      flakes.length = n;
    };
    const mk = (any) => ({ x: Math.random() * (w || innerWidth), y: any ? Math.random() * (h || innerHeight) : -10, r: 1 + Math.random() * 2.8,
      v: 18 + Math.random() * 42, s: Math.random() * 6.28, a: .55 + Math.random() * .45, c: COLORS[Math.floor(Math.random() * COLORS.length)] });
    const tick = (t) => {
      const dt = Math.min(0.05, (t - t0) / 1000); t0 = t;
      ctx.clearRect(0, 0, w, h);
      // светлая тема: разноцветные снежинки; тёмная — белые и чуть светятся
      const dark = document.documentElement.dataset.theme === 'dark';
      if (dark !== wasDark) { wasDark = dark; canvas.style.filter = dark ? 'drop-shadow(0 0 3px #d6e6ffcc)' : 'drop-shadow(0 0 1.5px #0f1b3d33)'; }
      ctx.fillStyle = '#ffffff';
      for (const f of flakes) {
        if (!dark) ctx.fillStyle = f.c;
        f.y += f.v * dt; f.s += dt * 1.3; f.x += Math.sin(f.s) * 12 * dt + 6 * dt;
        if (f.y > h + 6 || f.x > w + 6) Object.assign(f, mk(false), { x: Math.random() * w });
        ctx.globalAlpha = f.a; ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.283); ctx.fill();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(tick);
    };
    size(); addEventListener('resize', size);
    const vis = () => { cancelAnimationFrame(raf); if (!document.hidden && flakes.length) { t0 = performance.now(); raf = requestAnimationFrame(tick); } };
    document.addEventListener('visibilitychange', vis); vis();
    return () => { cancelAnimationFrame(raf); removeEventListener('resize', size); document.removeEventListener('visibilitychange', vis); };
  }

  function throwBall(btn) {
    if (btn.classList.contains('make') || btn.classList.contains('throw')) return;
    btn.classList.add('make'); // лепит снежок
    setTimeout(() => {
      btn.classList.remove('make'); btn.classList.add('throw'); // замах и бросок
      const k = btn.getBoundingClientRect();
      const x0 = k.left + k.width * 0.62, y0 = k.top + k.height * 0.3;
      const x1 = innerWidth * (0.12 + Math.random() * 0.7), y1 = innerHeight * (0.05 + Math.random() * 0.17);
      const peak = Math.min(y0, y1) - 60 - Math.random() * 60;
      const ball = document.createElement('div'); ball.className = 'ball'; root.appendChild(ball);
      const dur = reduce ? 1 : 620 + Math.random() * 180, s = performance.now();
      const step = (t) => {
        const p = Math.min(1, (t - s) / dur), q = 1 - p;
        // квадратичная кривая Безье: из руки вверх по дуге к верхней части экрана
        const cx = (x0 + x1) / 2, x = q * q * x0 + 2 * q * p * cx + p * p * x1, y = q * q * y0 + 2 * q * p * peak + p * p * y1;
        ball.style.transform = `translate(${x}px,${y}px) scale(${1 - p * 0.35})`;
        if (p < 1) requestAnimationFrame(step);
        else { ball.remove(); splat(x1, y1); }
      };
      requestAnimationFrame(step);
      setTimeout(() => btn.classList.remove('throw'), 260);
    }, reduce ? 0 : 430);
  }

  function splat(x, y) {
    const d = document.createElement('div'); d.className = 'splat'; d.style.left = x + 'px'; d.style.top = y + 'px';
    const r = () => (Math.random() * 2 - 1);
    let dots = ''; for (let i = 0; i < 9; i++) { const a = (i / 9) * 6.283 + r() * .3, L = 18 + Math.random() * 12; dots += `<circle cx="${32 + Math.cos(a) * L}" cy="${32 + Math.sin(a) * L}" r="${2 + Math.random() * 3}" fill="#fff"/>`; }
    d.innerHTML = `<svg viewBox="0 0 64 64" width="64" height="64" style="filter:drop-shadow(0 2px 4px #2f4fa055)"><circle cx="32" cy="32" r="13" fill="#fff"/><circle cx="26" cy="28" r="7" fill="#fff"/><circle cx="39" cy="35" r="8" fill="#fff"/>${dots}<circle cx="29" cy="29" r="4" fill="#e9f0ff"/></svg>`;
    root.appendChild(d); setTimeout(() => d.remove(), 1700);
  }

  // зимние фото для светлой темы: на телефоне — отдельный кадр, на компьютере — панорама ЭКСПО + Запретный город
  function lightSky() {
    const box = document.getElementById('wnt-lsky'); if (!box) return;
    box.innerHTML = '<picture><source media="(max-width:699px)" srcset="/winter/light-m.webp?v=1"><img src="/winter/light-d.webp?v=2" alt="" decoding="async"></picture>';
  }

  function on() {
    if (root) return;
    document.documentElement.classList.add('winter');
    if (!document.getElementById('wnt-css')) { const st = document.createElement('style'); st.id = 'wnt-css'; st.textContent = css; document.head.appendChild(st); }
    root = document.createElement('div'); root.id = 'wnt';
    root.innerHTML = kid; root.querySelector('.kid').setAttribute('aria-label', tr('Кинуть снежок'));
    document.body.insertAdjacentHTML('afterbegin', drift);
    document.body.insertAdjacentHTML('afterbegin', '<div id="wnt-snow"><canvas aria-hidden="true"></canvas></div>');
    document.body.insertAdjacentHTML('afterbegin', sky); // панорама под сугробами
    document.body.insertAdjacentHTML('afterbegin', '<div id="wnt-lsky" aria-hidden="true"></div>');
    lightSky();
    document.body.appendChild(root);
    stopSnow = snow(document.querySelector('#wnt-snow canvas'));
    const btn = root.querySelector('.kid');
    btn.onclick = () => throwBall(btn);
    if (!sessionStorage.getItem('wnt-hint')) { sessionStorage.setItem('wnt-hint', '1'); const h = document.createElement('div'); h.className = 'hint'; h.textContent = tr('Нажми — кину снежок ❄️'); root.appendChild(h); setTimeout(() => h.remove(), 4200); }
  }
  function off() {
    document.documentElement.classList.remove('winter');
    if (stopSnow) stopSnow(); stopSnow = null;
    if (root) root.remove(); root = null; document.getElementById('wnt-drift')?.remove(); document.getElementById('wnt-sky')?.remove(); document.getElementById('wnt-lsky')?.remove(); document.getElementById('wnt-snow')?.remove();
  }
  const enabled = () => localStorage.getItem(KEY) !== '0';
  window.winter = { enabled, set(v) { localStorage.setItem(KEY, v ? '1' : '0'); v ? on() : off(); } };
  const start = () => { if (enabled()) on(); };
  if (document.body) start(); else addEventListener('DOMContentLoaded', start);
})();
