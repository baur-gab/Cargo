// Выдуманные данные для демо: полгода работы карго. Всегда относительно текущего дня.
// Работает только при APP_ENV=demo и стирает базу, поэтому проверяет ещё и имя базы.
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const DAY = 864e5, HOUR = 36e5, TZ = 5 * HOUR; // время Казахстана
const DAYS = 180, CLIENTS = 184;

const MEN = ['Алихан', 'Нурлан', 'Ерлан', 'Данияр', 'Тимур', 'Арман', 'Санжар', 'Бекзат', 'Руслан', 'Дмитрий', 'Сергей', 'Максим', 'Асхат', 'Мирас', 'Олжас'];
const WOMEN = ['Айгерим', 'Динара', 'Мадина', 'Жанар', 'Алия', 'Асель', 'Гульнара', 'Камила', 'Сауле', 'Анна', 'Ольга', 'Елена', 'Томирис', 'Меруерт', 'Индира', 'Виктория'];
const GOODS = ['Кроссовки', 'Детская куртка', 'Чехол для телефона', 'Платье', 'Кофемашина', 'Рюкзак', 'Игрушки', 'Постельное бельё', 'Наушники', 'Посуда'];

function build(now = Date.now()) {
  let s = 20270102; // одинаковая последовательность при каждом сбросе
  const rnd = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1)), pick = (a) => a[int(0, a.length - 1)];
  const today = Math.floor((now + TZ) / DAY) * DAY - TZ; // полночь по Казахстану
  const at = (day, h1, h2) => today + day * DAY + h1 * HOUR + rnd() * (h2 - h1) * HOUR;
  const iso = (t) => new Date(t).toISOString();
  const D = { clients: [], imports: [], parcels: [], weighings: [], issues: [], payments: [], audit_log: [], track_added: [], track_labels: [], client_feedback: [] };
  const log = (t, user_id, action, entity, entity_id, details) => D.audit_log.push({ t, user_id, action, entity, entity_id: String(entity_id), details });

  // клиенты приходят постепенно; у первых заказов больше
  for (let i = 0; i < CLIENTS; i++) {
    const reg = i < 60 ? at(-DAYS - int(1, 90), 10, 19) : Math.min(at(-DAYS + Math.round(((i - 60) / (CLIENTS - 60)) * DAYS), 10, 19), now - HOUR * (CLIENTS - i));
    const n = String(1000000 + ((i + 1) * 48271) % 8999999);
    D.clients.push({ id: i + 1, code: 1001 + i, first_name: i ? pick(rnd() < 0.7 ? WOMEN : MEN) : 'Айгерим', last_name: '', phone: `8 799 ${n.slice(0, 3)} ${n.slice(3, 5)} ${n.slice(5)}`,
      branch_id: 1, telegram_chat_id: i % 5 < 3 ? -(i + 1) : null, telegram_linked_at: i % 5 < 3 ? iso(reg + HOUR) : null, created_at: iso(reg), reg, w: i ? 1 / (1 + (i % 47)) + 0.06 : 0.9 });
    log(reg, pick([2, 3]), 'client.create', 'client', i + 1, { code: 1001 + i, manual_code: true });
  }
  const chooseClient = (t) => { const ok = D.clients.filter((c) => c.reg < t); let x = rnd() * ok.reduce((a, c) => a + c.w, 0); for (const c of ok) if ((x -= c.w) <= 0) return c; return ok[0]; };
  const used = new Set();
  const track = () => { for (;;) { const p = pick(['YT', 'JT', 'SF', '7', '4']); let t = p; while (t.length < 15) t += int(0, 9); if (!used.has(t)) { used.add(t); return t; } } };
  const key = (t) => t.replace(/^[A-Z]{1,3}/, '');

  // машины из Китая: два раза в неделю, в Астане через 9–13 дней; объём растёт
  for (let d = -DAYS - 14; d <= -1; d++) {
    const dow = new Date(today + d * DAY + TZ).getUTCDay();
    if (dow !== 2 && dow !== 5) continue;
    const t = at(d, 11, 13), id = D.imports.length + 1, total = Math.round((38 + ((d + DAYS) / DAYS) * 52) * (0.85 + rnd() * 0.3));
    const file = `отправка-${iso(t + TZ).slice(0, 10)}.xlsx`, arrive = d + int(9, 13);
    D.imports.push({ id, filename: file, user_id: 1, branch_id: 1, total, ok: total, duplicates: 0, errors: 0, created_at: iso(t) });
    log(t, 1, 'import.create', 'import', id, { file, ok: total, dups: 0, errors: 0 });
    for (let i = 0; i < total; i++) {
      const c = chooseClient(t), known = rnd() < 0.55, tr = track(); // часть клиентов добавила трек заранее, остальных узнают на приёмке
      const p = { id: D.parcels.length + 1, track: tr, status: 'in_transit', import_id: id, branch_id: 1, client_id: known ? c.id : null, shipped_at: iso(t) };
      if (known) D.track_added.push({ client_id: c.id, key: key(tr), added_at: iso(Math.max(c.reg, t - int(1, 5) * DAY)) });
      const got = at(arrive + (rnd() < 0.15 ? 1 : 0), 10, 18);
      if (got < now && rnd() > 0.004) { Object.assign(p, { status: 'on_stock', client_id: c.id, received_at: iso(got), received_by: pick([3, 3, 4]), got }); log(got, p.received_by, 'parcel.receive', 'parcel', tr, { client_code: c.code, branch_id: 1 }); }
      D.parcels.push(p);
    }
  }

  // выдача: клиент приходит через 0–6 дней после прихода и забирает всё, что лежит; несколько человек не торопятся
  const rate = (kg) => (kg >= 30 ? 1900 : 2100);
  const weigh = (c, ps, t, user) => {
    const kg = Math.max(0.1, +ps.reduce((a) => a + 0.15 + rnd() ** 3 * 7, 0).toFixed(2)), id = D.weighings.length + 1;
    D.weighings.push({ id, client_id: c.id, branch_id: 1, group_id: id, mode: ps.length > 1 ? 'batch' : 'single', items_count: ps.length, weight_kg: kg, user_id: user, price_per_kg: rate(kg), amount: Math.round(kg * rate(kg)), created_at: iso(t) });
    for (const p of ps) { p.weighing_id = id; log(t, user, 'parcel.weigh', 'parcel', p.track, { weighing_id: id, weight_kg: kg, mode: ps.length > 1 ? 'batch' : 'single' }); }
  };
  for (const c of D.clients) {
    const mine = D.parcels.filter((p) => p.client_id === c.id && p.got).sort((a, b) => a.got - b.got);
    while (mine.length) {
      const slow = rnd() < 0.05;
      const t = at(Math.round((mine[0].got - today) / DAY - 0.5) + (slow ? int(12, 34) : Math.floor(rnd() ** 1.6 * 7)), 11, 19.5), visit = Math.max(t, mine[0].got + HOUR);
      const batch = []; while (mine.length && mine[0].got < visit) batch.push(mine.shift());
      if (visit > now || (c.id === 1 && batch.at(-1).got > now - 3 * DAY)) { if (rnd() < 0.5) weigh(c, batch, Math.min(now, batch.at(-1).got + HOUR / 2), 3); continue; }
      const user = pick([3, 4]), id = D.issues.length + 1, bags = rnd() < 0.25 ? 1 : 0;
      weigh(c, batch, visit - 3 * 6e4, user);
      const w = D.weighings.at(-1), due = w.amount + bags * 100, disc = rnd() < 0.08 ? due % 500 : 0, method = rnd() < 0.65 ? 'kaspi' : 'cash';
      D.issues.push({ id, client_id: c.id, branch_id: 1, user_id: user, expected: batch.length, scanned: batch.length, bags, bag_fee: bags * 100, created_at: iso(visit) });
      for (const p of batch) { Object.assign(p, { status: 'issued', issue_id: id, issued_at: iso(visit), issued_by: user }); log(visit, user, 'parcel.issue', 'parcel', p.track, { issue_id: id }); }
      const pay = (amount, m, comment) => { if (amount > 0) D.payments.push({ id: D.payments.length + 1, client_id: c.id, branch_id: 1, amount, method: m, comment, issue_id: id, user_id: user, created_at: iso(visit) }); };
      pay(due - disc, method, ''); pay(disc, 'discount', 'скидка при выдаче');
      if (due - disc > 0) log(visit, user, 'finance.payment', 'client', c.id, { amount: due - disc, method, issue_id: id, payment_id: D.payments.length });
      log(visit, user, 'issue.complete', 'client', c.id, { issue_id: id, expected: batch.length, scanned: batch.length, override_by: null });
    }
  }

  // клиент из демо-кабинета: есть посылки во всех статусах, с названиями
  for (let i = 0; i < 2; i++) {
    const id = D.imports.length + 1, tr = track(), t = now - (i + 1) * 20 * HOUR;
    D.imports.push({ id, filename: 'Кабинет клиента', user_id: null, branch_id: 1, total: 1, ok: 1, duplicates: 0, errors: 0, created_at: iso(t) });
    D.parcels.push({ id: D.parcels.length + 1, track: tr, status: 'in_transit', import_id: id, branch_id: 1, client_id: 1, shipped_at: iso(t) });
    D.track_added.push({ client_id: 1, key: key(tr), added_at: iso(t) });
  }
  D.parcels.filter((p) => p.client_id === 1).slice(-24).forEach((p, i) => { if (i % 2 === 0) D.track_labels.push({ client_id: 1, key: key(p.track), label: GOODS[(i / 2) % GOODS.length] }); });
  [[1, 'Спасибо, удобно видеть в кабинете, где посылка!', 'Спасибо за отзыв! Рады стараться.', 6], [8, 'Можно ли забирать посылки по воскресеньям?', null, 1], [15, 'Добавьте, пожалуйста, доставку по городу.', 'Думаем над этим, сообщим, когда запустим.', 12]].forEach(([c, text, answer, d], i) =>
    D.client_feedback.push({ id: i + 1, client_id: c, text, source: 'cabinet', answer, created_at: iso(at(-d, 10, 18)), answered_at: answer ? iso(at(-d, 18.5, 19)) : null, answered_by: answer ? 2 : null }));
  D.audit_log.sort((a, b) => a.t - b.t).forEach((a, i) => { a.id = i + 1; a.created_at = iso(a.t); });
  return D;
}

const COLS = {
  clients: 'id,code,first_name,last_name,phone,password_hash,branch_id,telegram_chat_id,telegram_linked_at,created_at',
  imports: 'id,filename,user_id,branch_id,total,ok,duplicates,errors,created_at',
  weighings: 'id,client_id,branch_id,group_id,mode,items_count,weight_kg,user_id,price_per_kg,amount,created_at',
  issues: 'id,client_id,branch_id,user_id,expected,scanned,bags,bag_fee,created_at',
  parcels: 'id,track,status,import_id,branch_id,client_id,shipped_at,received_at,received_by,weighing_id,issue_id,issued_at,issued_by',
  payments: 'id,client_id,branch_id,amount,method,comment,issue_id,user_id,created_at',
  client_feedback: 'id,client_id,text,source,answer,created_at,answered_at,answered_by',
  audit_log: 'id,user_id,action,entity,entity_id,details,created_at',
  track_added: 'client_id,key,added_at', track_labels: 'client_id,key,label',
};
const SETTINGS = {
  tariff_per_kg: '2100', tariff_tier_kg: '30', tariff_tier_rate: '1900', receive_auto_create: '1',
  cab_china_address: '收件人: DEMO {код}\n电话：00000000000\n广东省广州市 示例路1号 演示仓库 DEMO {код} {телефон}',
  cab_wh_address: 'г. Астана, ул. Примерная, 1', cab_wh_phone: '8 799 000 00 00', cab_wh_hours: 'Пн–Сб 10:00–20:00',
};

async function seed(pool) {
  if (process.env.APP_ENV !== 'demo') throw new Error('Демо-данные создаются только при APP_ENV=demo');
  const c = await pool.connect();
  try {
    const db = (await c.query('SELECT current_database() d')).rows[0].d;
    if (!/demo/.test(db)) throw new Error(`База «${db}» не похожа на демо: в имени должно быть «demo»`);
    const D = build(), hash = await bcrypt.hash(crypto.randomBytes(12).toString('hex'), 10); // войти можно только со страницы /demo
    D.clients.forEach((x) => { x.password_hash = hash; });
    await c.query('BEGIN');
    await c.query(`TRUNCATE clients,imports,weighings,weighing_history,issues,parcels,payments,client_feedback,audit_log,track_added,track_labels,
      photos,telegram_outbox,staff_telegram,error_log,dev_tasks,users,branches RESTART IDENTITY CASCADE`);
    await c.query("INSERT INTO branches(name,address) VALUES ('Demo Cargo','г. Астана, ул. Примерная, 1')");
    for (const [login, name, role] of [['demo-owner', 'Руководитель (демо)', 'owner'], ['demo-admin', 'Дина, администратор', 'branch_admin'], ['demo-wh1', 'Марат, склад', 'warehouse'], ['demo-wh2', 'Сания, склад', 'warehouse']])
      await c.query('INSERT INTO users(login,password_hash,full_name,role,branch_id) VALUES ($1,$2,$3,$4,$5)', [login, hash, name, role, role === 'owner' ? null : 1]);
    for (const [t, cols] of Object.entries(COLS)) await c.query(`INSERT INTO ${t}(${cols}) SELECT ${cols} FROM json_populate_recordset(NULL::${t}, $1::json)`, [JSON.stringify(D[t])]);
    for (const t of Object.keys(COLS)) if (COLS[t].startsWith('id,')) await c.query(`SELECT setval(pg_get_serial_sequence('${t}','id'), (SELECT max(id) FROM ${t}))`);
    await c.query("DELETE FROM app_settings WHERE key NOT LIKE 'migr\\_%'"); // метки разовых миграций оставляем
    for (const [k, v] of Object.entries(SETTINGS)) await c.query('INSERT INTO app_settings(key,value) VALUES ($1,$2)', [k, v]);
    await c.query("UPDATE counters SET last_value=1000 WHERE name='client_code'");
    await c.query('COMMIT');
    await c.query('ANALYZE');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}
module.exports = { seed, build };
