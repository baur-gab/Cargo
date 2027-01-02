// Демо-версия (APP_ENV=demo): страница выбора роли и выдуманные данные. На проде этот файл не подключается.
// Данные пересоздаются сами, когда демо открывают после перерыва, чтобы «сегодня» всегда было живым и без следов прошлого показа.
const { pool } = require('./db');
const { sign } = require('./auth');
const { seed } = require('./demo-seed');

const STALE = 3 * 3600e3, IDLE = 60 * 60e3; // данным больше 3 часов и час никто не входил — начинаем с чистого листа
let seededAt = 0, usedAt = 0, running = null;
function reset() {
  running ??= seed(pool).then(() => { seededAt = Date.now(); }).finally(() => { running = null; });
  return running;
}

const ROLES = [
  ['owner', '👑', 'Руководитель', 'Отчёты, финансы, клиенты, сотрудники, настройки'],
  ['warehouse', '📦', 'Сотрудник склада', 'Приёмка, взвешивание и выдача товаров'],
  ['client', '📱', 'Клиент', 'Личный кабинет: где мои посылки и когда забирать'],
];
const PAGE = `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Демо · система для карго</title><link rel="icon" href="/icon.svg"><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#eef3ff;color:#16296b;font:16px/1.45 system-ui,sans-serif;padding:24px}
main{width:100%;max-width:560px}h1{font-size:28px;line-height:1.2;margin:0 0 8px}p{margin:0 0 20px;color:#4b5a85}
button{font:inherit;color:inherit;cursor:pointer}.r{display:flex;gap:16px;align-items:center;width:100%;text-align:left;background:#fff;border:1px solid #d5def5;border-radius:16px;padding:18px;margin-bottom:12px}
.r:hover,.r:focus-visible{border-color:#2f6bff}.r span{font-size:30px}.r b{display:block;font-size:18px}.r small{color:#4b5a85;font-size:14px}
.x{background:none;border:0;padding:8px 0;text-decoration:underline;color:#4b5a85;font-size:14px}button:disabled{opacity:.55;cursor:wait}#m{color:#b42318;min-height:1.4em}</style></head><body><main>
<h1>Система для карго: демо</h1><p>Выберите, чьими глазами посмотреть. Все клиенты, телефоны и посылки выдуманы, нажимать можно всё.</p>
${ROLES.map(([k, i, n, d]) => `<button class="r" data-r="${k}"><span>${i}</span><div><b>${n}</b><small>${d}</small></div></button>`).join('')}
<button class="x" id="x">Вернуть данные к началу</button><div id="m" role="status"></div></main><script>
const all=document.querySelectorAll('button'),m=document.getElementById('m');
const post=async(u,b)=>{all.forEach(x=>x.disabled=true);m.textContent='';try{const r=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})});const j=await r.json();if(!r.ok)throw new Error(j.message||'Ошибка');return j}catch(e){m.textContent=e.message;throw e}finally{all.forEach(x=>x.disabled=false)}};
document.querySelectorAll('.r').forEach(b=>b.onclick=async()=>{const j=await post('/api/demo/login',{role:b.dataset.r}).catch(()=>null);if(!j)return;
 if(j.user){localStorage.setItem('tok',j.token);localStorage.setItem('usr',JSON.stringify(j.user));location.href='/admin'}else{localStorage.setItem('ctok',j.token);location.href='/'}});
document.getElementById('x').onclick=()=>post('/api/demo/reset').then(()=>{m.style.color='#0f766e';m.textContent='Готово, данные как в начале'}).catch(()=>{});
</script></body></html>`;

function mount(app) {
  const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
  app.get('/demo', (req, res) => res.type('html').send(PAGE));
  app.post('/api/demo/login', wrap(async (req, res) => {
    if (running || (Date.now() - seededAt > STALE && Date.now() - usedAt > IDLE)) await reset();
    usedAt = Date.now();
    if (req.body?.role === 'client') {
      const c = (await pool.query('SELECT id,code FROM clients WHERE active ORDER BY id LIMIT 1')).rows[0];
      return res.json({ token: sign({ kind: 'client', id: c.id, code: c.code }) });
    }
    const role = req.body?.role === 'warehouse' ? 'warehouse' : 'owner';
    const u = (await pool.query('SELECT id,full_name,role,branch_id FROM users WHERE role=$1 ORDER BY id LIMIT 1', [role])).rows[0];
    res.json({ token: sign({ kind: 'staff', id: u.id, role: u.role, branch_id: u.branch_id, name: u.full_name }), user: { id: u.id, name: u.full_name, role: u.role, branch_id: u.branch_id } });
  }));
  app.post('/api/demo/reset', wrap(async (req, res) => { await reset(); usedAt = Date.now(); res.json({ ok: true }); }));
  // бота в демо нет: сообщения клиентам просто отмечаем отправленными, наружу ничего не уходит
  setInterval(() => pool.query("UPDATE telegram_outbox SET status='sent', sent_at=now() WHERE status='pending'").catch(() => {}), 2000).unref();
}
module.exports = { mount };
