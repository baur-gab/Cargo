// Стенд разработки (APP_ENV=staging): отдельная копия сайта для проверки обновлений перед продом.
// На стенде выключено всё, что выходит наружу: боты, рассылки, резервные копии и слежение за выкаткой прода.
const fs = require('fs');
const path = require('path');
const STAND = process.env.APP_ENV === 'staging';

const BADGE = '<div style="position:fixed;left:50%;bottom:6px;transform:translateX(-50%);z-index:99999;pointer-events:none;background:#c2410c;color:#fff;font:600 12px/1 system-ui,sans-serif;padding:6px 12px;border-radius:99px;white-space:nowrap">СТЕНД · тестовые данные</div>';

function mount(app, pub) {
  if (!STAND) return;
  app.use((req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next(); });
  const page = (file) => (req, res) => res.type('html').send(fs.readFileSync(path.join(pub, file), 'utf8').replace('</body>', BADGE + '</body>'));
  app.get(['/', '/cabinet.html'], page('cabinet.html'));
  app.get(['/admin', '/admin/'], page('index.html'));
  // настоящие токены ботов и GitHub на стенд не сохраняем
  app.put(['/api/settings/client-bot', '/api/settings/report-bot', '/api/settings/dev-bot', '/api/settings/dev-bot/github'], (req, res) =>
    res.status(409).json({ error: 'STAND', message: 'Это стенд разработки: боты здесь выключены, токены не сохраняются' }));
}
module.exports = { STAND, mount };
