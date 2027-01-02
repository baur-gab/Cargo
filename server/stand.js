// Стенды: отдельные копии сайта рядом с продом. APP_ENV=staging — стенд разработки (проверка обновлений),
// APP_ENV=demo — демо для показа потенциальным покупателям системы (выдуманные данные, вход в один клик).
// На обоих выключено всё, что выходит наружу: боты, рассылки, резервные копии и слежение за выкаткой прода.
const fs = require('fs');
const path = require('path');
const MODE = ['staging', 'demo'].includes(process.env.APP_ENV) ? process.env.APP_ENV : '';
const STAND = !!MODE, DEMO = MODE === 'demo';

const CSS = 'position:fixed;left:50%;top:0;transform:translateX(-50%);z-index:99999;color:#fff;font:600 12px/1 system-ui,sans-serif;padding:5px 12px 6px;border-radius:0 0 10px 10px;white-space:nowrap;text-decoration:none;';
const BADGE = DEMO
  ? `<a href="/demo" style="${CSS}background:#0f766e">ДЕМО · сменить роль</a><style>#sup{display:none!important}</style>` // шуточное окно «Обратиться» покупателям не показываем
  : `<div style="${CSS}pointer-events:none;background:#c2410c">СТЕНД · тестовые данные</div>`;

// в демо вместо названия и телефонов карго — нейтральные
const neutral = (s) => s.replace(/EXPO<br>CARGO AST/g, 'DEMO<br>CARGO').replace(/EXPO CARGO AST/g, 'DEMO CARGO').replace(/Expo Cargo AST/g, 'Demo Cargo').replace(/expo_cargo_ast_bot/g, 'demo_cargo_bot')
  .replace(/\+77756879197|\+77009291454/g, '+77990000000').replace(/8 775 687 91 97|8 700 929 14 54/g, '8 799 000 00 00');

function mount(app, pub) {
  if (!STAND) return;
  app.use((req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next(); });
  const read = (file) => { const s = fs.readFileSync(path.join(pub, file), 'utf8'); return DEMO ? neutral(s) : s; };
  const page = (file) => (req, res) => res.type('html').send(read(file).replace('</body>', BADGE + '</body>'));
  app.get(['/', '/cabinet.html'], page('cabinet.html'));
  app.get(['/admin', '/admin/'], page('index.html'));
  if (DEMO) for (const f of ['app.js', 'i18n.js', 'manifest.webmanifest', 'cabinet.webmanifest']) app.get('/' + f, (req, res) => res.type(f.endsWith('.js') ? 'js' : 'application/manifest+json').send(read(f)));
  // настоящие токены ботов и GitHub на стенд не сохраняем, копии базы здесь не делаем
  const off = (req, res) => res.status(409).json({ error: 'STAND', message: DEMO ? 'В демо-версии это выключено' : 'Это стенд разработки: боты здесь выключены, токены не сохраняются' });
  app.put(['/api/settings/client-bot', '/api/settings/report-bot', '/api/settings/dev-bot', '/api/settings/dev-bot/github'], off);
  app.post('/api/settings/backup-now', off);
  if (DEMO) require('./demo').mount(app);
}
module.exports = { STAND, DEMO, MODE, mount };
