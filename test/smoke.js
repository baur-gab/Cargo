const ExcelJS = require('exceljs');
const assert = require('assert');
const B = (process.env.SMOKE_URL || 'http://localhost:3000') + '/api';
let T;
const call = async (m, p, body, tok = T) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, j: await r.json() };
};
(async () => {
  // стандартный admin123 при первом входе нужно сменить: тест меняет его на SMOKE_ADMIN_PASSWORD
  const NEWPW = process.env.SMOKE_ADMIN_PASSWORD || 'smoke-admin-pass';
  let lg = await call('POST', '/auth/login', { login: 'admin', password: 'admin123' });
  if (lg.j.error === 'MUST_CHANGE_PASSWORD') lg = await call('POST', '/auth/login', { login: 'admin', password: 'admin123', new_password: NEWPW });
  if (!lg.j.token) lg = await call('POST', '/auth/login', { login: 'admin', password: NEWPW });
  T = lg.j.token;

  // 1. код указывает администратор: без кода клиент не создаётся, один код достаётся только одному из 20 запросов
  let free = 1; const used = new Set((await call('GET', '/clients?q=')).j.map((x) => x.code));
  const nextFree = async () => { for (;;) { free = 1 + Math.floor(Math.random() * 9000); if (!used.has(free) && !(await call('GET', '/clients?q=' + free)).j.some((x) => x.code === free)) { used.add(free); return free; } } };
  assert.strictEqual((await call('POST', '/clients', { phone: '87001112233' })).s, 400, 'без кода'); const one = await nextFree();
  const res = await Promise.all(Array.from({ length: 20 }, (_, i) => call('POST', '/clients', { code: one, first_name: 'Тест ' + i, phone: '8700' + String(1000000 + i), branch_id: 1 })));
  assert.strictEqual(res.filter((x) => x.s === 200).length, 1, 'код выдан дважды');
  assert.ok(res.filter((x) => x.s !== 200).every((x) => x.j.error === 'CODE_TAKEN'));
  console.log('OK один код при 20 параллельных запросах:', one);

  // 2. импорт Excel с дублем и мусором
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('s');
  ws.addRow(['Трек-код']);
  const tr = Array.from({ length: 12 }, (_, i) => 'EC' + String(100000 + i + Date.now() % 100000));
  tr.forEach((t) => ws.addRow([t])); ws.addRow([tr[0]]); ws.addRow(['!!']);
  const buf = await wb.xlsx.writeBuffer();
  const fd = new FormData(); fd.append('file', new Blob([buf]), 'china.xlsx'); fd.append('branch_id', '1');
  const imp = await (await fetch(B + '/imports', { method: 'POST', headers: { Authorization: 'Bearer ' + T }, body: fd })).json();
  assert.strictEqual(imp.ok, 12); assert.strictEqual(imp.duplicates, 1); assert.strictEqual(imp.errors, 1);
  console.log('OK импорт:', imp.ok, 'принято,', imp.duplicates, 'дубль,', imp.errors, 'ошибка');
  const fd2 = new FormData(); fd2.append('file', new Blob([buf]), 'again.xlsx'); fd2.append('branch_id', '1');
  const imp2 = await (await fetch(B + '/imports', { method: 'POST', headers: { Authorization: 'Bearer ' + T }, body: fd2 })).json();
  assert.strictEqual(imp2.ok, 0); console.log('OK повторная загрузка не плодит дубли');

  // 3. приёмка
  const c1 = one, c2 = (await call('POST', '/clients', { code: await nextFree(), first_name: 'Тест', phone: '87002000000', branch_id: 1 })).j.code;
  // проверка «трек есть в импорте» включается в настройках; по умолчанию выключена — новый трек заводится при приёмке
  await call('PUT', '/settings/auto', { receive_require_import: true });
  assert.strictEqual((await call('POST', '/receive', { track: 'NOPE' + Date.now(), client_code: c1, branch_id: 1 })).j.error, 'TRACK_NOT_FOUND');
  await call('PUT', '/settings/auto', { receive_require_import: false });
  assert.strictEqual((await call('POST', '/receive', { track: 'NOIMP' + Date.now(), client_code: c1, branch_id: 1 })).j.status, 'on_stock');
  assert.strictEqual((await call('POST', '/receive', { track: tr[0], client_code: 99999, branch_id: 1 })).j.error, 'CLIENT_NOT_FOUND');
  for (let i = 0; i < 4; i++) assert.strictEqual((await call('POST', '/receive', { track: tr[i], client_code: c1, branch_id: 1 })).s, 200);
  assert.strictEqual((await call('POST', '/receive', { track: tr[0], client_code: c1, branch_id: 1 })).j.error, 'DUPLICATE_SCAN');
  assert.strictEqual((await call('POST', '/receive', { track: tr[1], client_code: c2, branch_id: 1 })).j.error, 'ALREADY_LINKED');
  await call('POST', '/receive', { track: tr[4], client_code: c2, branch_id: 1 });
  console.log('OK приёмка: не найден трек/клиент, повтор, чужая привязка');
  // параллельная привязка одного трека двум клиентам
  const race = await Promise.all([c1, c2].map((c) => call('POST', '/receive', { track: tr[5], client_code: c, branch_id: 1 })));
  assert.strictEqual(race.filter((x) => x.s === 200).length, 1); console.log('OK гонка привязки: один победитель');

  // 4. взвешивание партиями
  const info = (await call('GET', '/weighing/client/' + c1)).j;
  const ids = info.unweighed.map((p) => p.id);
  const a = (await call('POST', '/weighing/batch', { parcel_ids: ids.slice(0, 3), weight: '8,5' })).j;
  const b = (await call('POST', '/weighing/batch', { parcel_ids: ids.slice(3), weight: 5.2, group_id: a.group_id })).j;
  assert.strictEqual(b.total_kg, 13.7); assert.strictEqual(b.weighings, 2);
  console.log('OK взвешивание: итог', b.total_kg, 'кг,', b.items, 'товаров,', b.weighings, 'взвешивания');
  await call('PATCH', '/weighing/' + a.weighing_id, { weight: 9, reason: 'ошибка' });
  assert.strictEqual((await call('GET', '/weighing/' + a.weighing_id + '/history')).j.length, 1); console.log('OK правка веса с историей');

  // 5. выдача
  const iss = (await call('GET', '/issue/client?q=' + c1)).j;
  assert.strictEqual(iss.expected, info.parcels.length);
  const sc = await call('POST', '/issue/scan', { track: tr[4], client_id: iss.client.id });
  assert.strictEqual(sc.j.error, 'FOREIGN'); console.log('OK чужой товар определяется');
  const tracks = iss.parcels.map((p) => p.track);
  const wh = (await call('POST', '/users', { login: 'wh' + Date.now(), password: 'x', full_name: 'Склад', role: 'warehouse', branch_id: 1 })).j;
  const whTok = (await call('POST', '/auth/login', { login: wh.login, password: 'x' })).j.token;
  const partial = await call('POST', '/issue/complete', { client_id: iss.client.id, tracks: tracks.slice(1) }, whTok);
  assert.strictEqual(partial.j.error, 'MISSING'); assert.deepStrictEqual(partial.j.missing, [tracks[0]]);
  console.log('OK неполная выдача заблокирована, показан недостающий трек');
  const bad = await call('POST', '/issue/complete', { client_id: iss.client.id, tracks: tracks.slice(1), override: { login: 'admin', password: 'no' } }, whTok);
  assert.strictEqual(bad.j.error, 'OVERRIDE_DENIED');
  const full = await call('POST', '/issue/complete', { client_id: iss.client.id, tracks }, whTok);
  assert.strictEqual(full.j.issued, tracks.length); console.log('OK полная выдача:', full.j.issued);
  assert.strictEqual((await call('POST', '/issue/scan', { track: tracks[0], client_id: iss.client.id })).j.error, 'ALREADY_ISSUED');

  // 6. права и клиентский кабинет
  assert.strictEqual((await call('POST', '/branches', { name: 'X' }, whTok)).s, 403);
  const ct = (await call('POST', '/clients', { code: await nextFree(), first_name: 'A', phone: '87001112233', branch_id: 1 })).j;
  const cl = (await call('POST', '/auth/login', { login: ct.code, password: ct.password }, null));
  const cr = await fetch(B + '/client/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: String(ct.code), password: ct.password }) });
  const ctok = (await cr.json()).token; assert.ok(ctok);
  assert.strictEqual((await call('GET', '/clients', null, ctok)).s, 401);
  const me = (await call('GET', '/client/me', null, ctok)).j; assert.strictEqual(me.code, ct.code);
  console.log('OK права: склад не создаёт филиалы, клиент не попадает в админ-API');

  // подсказка «следующий код»: клиент с этим кодом становится последним (случайные большие коды выше на неё не влияют)
  const next = (await call('GET', '/clients/last-code')).j.next;
  assert.strictEqual((await call('POST', '/clients', { code: next, first_name: 'След', phone: '87003334455', branch_id: 1 })).s, 200, 'следующий код');
  assert.ok((await call('GET', '/clients/last-code')).j.last >= next, 'последний код');
  const ov = (await call('GET', '/stats/overview')).j;
  assert.ok(ov.last_code > 0 && ov.series.length === 30, 'обзор'); console.log('Обзор:', { clients: ov.clients, last: ov.last_code, in_transit: ov.in_transit, on_stock: ov.on_stock, issued: ov.issued });
  console.log('ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
})().catch((e) => { console.error('ПРОВАЛ:', e.message); process.exit(1); });
