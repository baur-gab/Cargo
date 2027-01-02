// Проверка стенда после выкатки: вход и чтение всех основных разделов на обезличенной копии прода.
const U = process.env.STAND_URL || 'http://127.0.0.1:3100', password = process.env.STAND_PASSWORD;
const call = async (path, token, body) => {
  const r = await fetch(U + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  return { s: r.status, j: await r.json().catch(() => null) };
};
(async () => {
  let bad = 0;
  const ok = (name, cond, extra = '') => { console.log(cond ? 'OK' : 'ПРОВАЛ', name, cond ? '' : extra); if (!cond) bad++; };
  for (const p of ['/', '/admin', '/cabinet.html']) {
    const t = await (await fetch(U + p)).text();
    ok(`страница ${p}`, t.includes('СТЕНД ·'), 'нет плашки «СТЕНД»: сайт запущен не в режиме стенда');
  }
  const a = await call('/api/auth/login', null, { login: 'admin', password });
  ok('вход администратора', !!a.j?.token, JSON.stringify(a));
  const T = a.j?.token;
  const today = new Date().toISOString().slice(0, 10), from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  for (const p of ['/branches', '/users', '/clients?q=', '/clients/deleted', '/clients/last-code', '/imports', '/parcels', '/parcels/count', '/receive/summary', '/feedback', '/audit',
    '/stats/overview', `/reports?from=${from}&to=${today}`, '/finance/tariff', `/finance/summary?from=${from}&to=${today}`, '/settings/auto', '/photos', '/errors', '/system']) {
    const r = await call('/api' + p, T); ok(p, r.s === 200, `${r.s} ${JSON.stringify(r.j)?.slice(0, 200)}`);
  }
  const clients = (await call('/api/clients?q=', T)).j || [];
  ok('данные обезличены', clients.every((c) => /^8 799 /.test(c.phone) || !/^Клиент \d+$/.test(c.first_name)), 'у клиента из копии прода настоящий телефон');
  const c = clients.find((x) => /^Клиент \d+$/.test(x.first_name) && x.active !== false);
  if (c) {
    const l = await call('/api/client/auth/login', null, { login: String(c.code), password });
    ok('вход клиента в кабинет', !!l.j?.token, JSON.stringify(l));
    for (const p of ['/me', '/parcels']) { const r = await call('/api/client' + p, l.j?.token); ok('кабинет ' + p, r.s === 200, `${r.s} ${JSON.stringify(r.j)?.slice(0, 200)}`); }
  }
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('ПРОВАЛ:', e.message); process.exit(1); });
