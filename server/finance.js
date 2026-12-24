// Финансы: тариф за кг, начисления за взвешивания, оплаты и долги клиентов (в тенге).
// Долг клиента = начисления (вес, пакеты) − оплаты, и он никогда не бывает меньше нуля.
// Понятия «переплата» нет (решение владельца 2026-12-24): если приняли больше, чем нужно, лишнее не переносится
// на следующую выдачу. Поэтому долг считается по ходу событий: остаток ниже нуля сразу обнуляется.
// Всё, что было до включения правила (app_settings.no_overpay_since), берётся одним итогом: старые выдачи,
// где переплату уже вычли, не превращаются в долг.
// В «Финансах», «Отчётах» и вечернем отчёте начисление считается в момент ВЫДАЧИ (решение владельца 2026-12-20):
// сумма взвешивания делится поровну на его посылки и засчитывается по дате выдачи каждой посылки.
// Взвешенное, но ещё не выданное — «ждёт выдачи» (к оплате при выдаче, но в долг и начисления не входит).
// Сумма взвешивания фиксируется по тарифу на момент взвешивания; у старых взвешиваний без суммы — по текущему тарифу.
const express = require('express');
const { pool, tx, audit } = require('./db');
const { staff, roles, HttpError } = require('./auth');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const METHODS = { cash: 'Наличные', kaspi: 'Kaspi', transfer: 'Перевод', card: 'Карта' };
// скидка при выдаче — строка в payments с method='discount': уменьшает долг, но это не полученные деньги
const DISCOUNT = 'discount', LABELS = { ...METHODS, discount: 'Скидка' };

async function getTariff(q = pool) {
  const v = (await q.query("SELECT value FROM app_settings WHERE key='tariff_per_kg'")).rows[0]?.value;
  return v ? Number(v) : 0;
}
// пороговый тариф: от tier_kg кг (вес одного взвешивания) — цена tier_rate за 1 кг. Порог не задан — везде общий тариф.
async function getTiers(q = pool) {
  const s = Object.fromEntries((await q.query("SELECT key,value FROM app_settings WHERE key IN ('tariff_per_kg','tariff_tier_kg','tariff_tier_rate')")).rows.map((x) => [x.key, Number(x.value)]));
  const tariff = s.tariff_per_kg || 0, kg = s.tariff_tier_kg || 0, rate = s.tariff_tier_rate || 0;
  return { tariff, tier_kg: kg && rate ? kg : null, tier_rate: kg && rate ? rate : null };
}
const rateFor = (weight, t) => (t.tier_kg && t.tier_rate && Number(weight) >= t.tier_kg ? t.tier_rate : t.tariff);
// порог по общему весу: все взвешивания клиента, чьи товары ещё на складе (одна будущая выдача), плюс extra —
// их общий вес решает, по какому тарифу считать каждое из них. Без порога ничего не пересчитывается.
async function retier(c, clientId, extra = [], onStock = true) {
  const t = await getTiers(c);
  if (!t.tier_kg || !t.tariff) return null;
  const ids = (await c.query(
    `SELECT DISTINCT w.id FROM weighings w JOIN parcels p ON p.weighing_id=w.id WHERE $3::boolean AND w.client_id=$1 AND p.status='on_stock'
     UNION SELECT unnest($2::int[])`, [clientId, extra.filter(Boolean).map(Number), onStock])).rows.map((x) => x.id);
  if (!ids.length) return null;
  const total = Number((await c.query('SELECT COALESCE(sum(weight_kg),0) s FROM weighings WHERE id=ANY($1)', [ids])).rows[0].s);
  const rate = rateFor(total, t);
  await c.query('UPDATE weighings SET price_per_kg=$2, amount=round(weight_kg*$2) WHERE id=ANY($1)', [ids, rate]);
  return { total_kg: total, rate, ids };
}
const BAG_PRICE = 100; // «Добавить пакет» при выдаче, ₸ за пакет
const money = (n) => Math.round(Number(n) || 0);

// начисления по факту выдачи: client_id, branch_id, at (дата выдачи), amt, kg. T — номер параметра с тарифом.
// Взвешивание без привязанных посылок (старые записи) засчитывается по дате взвешивания.
const ISSUED_CHARGES = (T) => `wa AS (SELECT w.id, w.client_id, w.branch_id, w.created_at, w.weight_kg, COALESCE(w.amount, round(w.weight_kg*$${T})) amt,
          (SELECT count(*) FROM parcels p WHERE p.weighing_id=w.id) n FROM weighings w),
     chg AS (SELECT wa.client_id, wa.branch_id, p.issued_at at, wa.amt/wa.n amt, wa.weight_kg/wa.n kg
               FROM wa JOIN parcels p ON p.weighing_id=wa.id WHERE wa.n>0 AND p.status='issued' AND p.issued_at IS NOT NULL
             UNION ALL SELECT client_id, branch_id, created_at, amt, weight_kg FROM wa WHERE n=0
             UNION ALL SELECT client_id, branch_id, created_at, bag_fee, 0 FROM issues WHERE bag_fee>0),
     pend AS (SELECT wa.client_id, wa.branch_id, wa.amt/wa.n amt FROM wa JOIN parcels p ON p.weighing_id=wa.id WHERE wa.n>0 AND p.status<>'issued')`;

// начислено / оплачено / долг по клиентам (branch = null — вся сеть)
async function balances(q, { branch = null, clientId = null, issuedOnly = false } = {}) {
  const t = await getTariff(q);
  const ch = issuedOnly
    ? `${ISSUED_CHARGES(1)}, ch AS (SELECT client_id, sum(amt) s FROM chg WHERE ($2::int IS NULL OR branch_id=$2) AND ($3::int IS NULL OR client_id=$3) GROUP BY client_id),
       pe AS (SELECT client_id, sum(amt) s FROM pend WHERE ($2::int IS NULL OR branch_id=$2) AND ($3::int IS NULL OR client_id=$3) GROUP BY client_id)`
    : `ch AS (SELECT client_id, sum(s) s FROM (SELECT client_id, branch_id, COALESCE(amount, round(weight_kg*$1)) s FROM weighings
                    UNION ALL SELECT client_id, branch_id, bag_fee FROM issues WHERE bag_fee>0) x
                  WHERE ($2::int IS NULL OR branch_id=$2) AND ($3::int IS NULL OR client_id=$3) GROUP BY client_id),
       pe AS (SELECT NULL::int client_id, 0::numeric s WHERE false)`;
  const { rows } = await q.query(
    `WITH ${ch},
          pa AS (SELECT client_id, sum(amount) s FROM payments
                  WHERE ($2::int IS NULL OR branch_id=$2) AND ($3::int IS NULL OR client_id=$3) GROUP BY client_id),
          -- события: начисления (+) и оплаты (−). Оплата при выдаче относится ко времени самой выдачи
          cut AS (SELECT COALESCE((SELECT value::timestamptz FROM app_settings WHERE key='no_overpay_since'), '-infinity') t),
          ev AS (SELECT x.client_id, GREATEST(x.at, cut.t) at, x.s FROM (
                    SELECT client_id, branch_id, created_at at, COALESCE(amount, round(weight_kg*$1)) s FROM weighings
                    UNION ALL SELECT client_id, branch_id, created_at, bag_fee FROM issues WHERE bag_fee>0
                    UNION ALL SELECT p.client_id, p.branch_id, COALESCE(i.created_at, p.created_at), -p.amount FROM payments p LEFT JOIN issues i ON i.id=p.issue_id) x, cut
                  WHERE ($2::int IS NULL OR x.branch_id=$2) AND ($3::int IS NULL OR x.client_id=$3)),
          -- остаток после каждого момента времени (события одной выдачи — один момент), самый низкий уровень ниже нуля отбрасывается
          run AS (SELECT client_id, sum(s) OVER (PARTITION BY client_id ORDER BY at) bal FROM ev),
          tot AS (SELECT client_id, sum(s) s FROM ev GROUP BY client_id),
          fd AS (SELECT tot.client_id, tot.s - LEAST(0, (SELECT min(bal) FROM run WHERE run.client_id=tot.client_id)) s FROM tot)
     SELECT c.id, c.code, c.first_name, c.last_name, c.phone,
            COALESCE(ch.s,0)::float charged, COALESCE(pa.s,0)::float paid, GREATEST(0, COALESCE(fd.s,0)-COALESCE(pe.s,0))::float debt, COALESCE(pe.s,0)::float pending,
            (SELECT count(*)::int FROM parcels p WHERE p.client_id=c.id AND p.status='on_stock') on_stock,
            (SELECT max(w.created_at) FROM weighings w WHERE w.client_id=c.id) last_weighed
       FROM clients c LEFT JOIN ch ON ch.client_id=c.id LEFT JOIN pa ON pa.client_id=c.id LEFT JOIN pe ON pe.client_id=c.id LEFT JOIN fd ON fd.client_id=c.id
      WHERE (ch.s IS NOT NULL OR pa.s IS NOT NULL OR pe.s IS NOT NULL) AND ($3::int IS NULL OR c.id=$3)`, [t, branch, clientId]);
  return rows;
}
async function clientDebt(q, clientId) {
  const b = (await balances(q, { clientId }))[0];
  return { charged: money(b?.charged), paid: money(b?.paid), debt: money(b?.debt) };
}

r.use(staff);
const branchOf = (req, explicit) => (req.user.role === 'owner' ? (explicit ? Number(explicit) : null) : req.user.branch_id);

r.get('/tariff', wrap(async (req, res) => res.json(await getTiers())));
// общий тариф и порог (от N кг — другой тариф): главный администратор и администратор филиала
r.put('/tariff', roles('owner', 'branch_admin'), wrap(async (req, res) => {
  const num = (v) => Number(String(v ?? '').replace(',', '.').replace(/\s/g, ''));
  const t = num(req.body.tariff);
  if (!(t > 0) || t > 1e6) throw new HttpError(400, 'VALIDATION', 'Введите тариф за 1 кг в тенге, например 1500');
  const kgRaw = String(req.body.tier_kg ?? '').trim(), rateRaw = String(req.body.tier_rate ?? '').trim();
  let kg = null, rate = null;
  if (kgRaw || rateRaw) {
    kg = num(kgRaw); rate = num(rateRaw);
    if (!(kg > 0) || kg > 5000) throw new HttpError(400, 'VALIDATION', 'Порог: вес в кг, например 30');
    if (!(rate > 0) || rate > 1e6) throw new HttpError(400, 'VALIDATION', 'Тариф от порога: цена за 1 кг в тенге');
  }
  const old = await getTiers();
  const put = (k, v) => (v == null ? pool.query('DELETE FROM app_settings WHERE key=$1', [k]) : pool.query('INSERT INTO app_settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [k, String(v)]));
  await put('tariff_per_kg', t); await put('tariff_tier_kg', kg); await put('tariff_tier_rate', rate);
  await audit(pool, req.user.id, 'finance.tariff', 'settings', 'tariff_per_kg', { old: old.tariff, new: t, old_tier_kg: old.tier_kg, old_tier_rate: old.tier_rate, tier_kg: kg, tier_rate: rate });
  res.json(await getTiers());
}));

r.get('/summary', roles('owner', 'branch_admin'), wrap(async (req, res) => {
  const b = branchOf(req, req.query.branch_id);
  // период «с … по …» по времени Казахстана (UTC+5); без параметров — сегодня
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  const kzToday = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
  const noPer = !('from' in req.query) && !('to' in req.query);
  const pf = noPer ? kzToday : day(req.query.from), pt = noPer ? kzToday : day(req.query.to);
  const loc = (col) => `((${col} AT TIME ZONE 'UTC') + interval '5 hours')::date`;
  const per = (col, f, t) => `(${f}::date IS NULL OR ${loc(col)} >= ${f}::date) AND (${t}::date IS NULL OR ${loc(col)} <= ${t}::date)`;
  const [all, today, pays, tariff] = await Promise.all([
    balances(pool, { branch: b, issuedOnly: true }),
    pool.query(`WITH ${ISSUED_CHARGES(2)} SELECT
        (SELECT COALESCE(sum(amt),0)::float FROM chg WHERE ${per('at', '$3', '$4')} AND ($1::int IS NULL OR branch_id=$1)) charged,
        (SELECT COALESCE(sum(amount),0)::float FROM payments WHERE method<>'discount' AND ${per('created_at', '$3', '$4')} AND ($1::int IS NULL OR branch_id=$1)) paid,
        (SELECT count(*)::int FROM payments WHERE method<>'discount' AND ${per('created_at', '$3', '$4')} AND ($1::int IS NULL OR branch_id=$1)) pay_count,
        (SELECT COALESCE(sum(amount),0)::float FROM payments WHERE method='discount' AND ${per('created_at', '$3', '$4')} AND ($1::int IS NULL OR branch_id=$1)) discount,
        (SELECT COALESCE(sum(kg),0)::float FROM chg WHERE ${per('at', '$3', '$4')} AND ($1::int IS NULL OR branch_id=$1)) kg`, [b, await getTariff(), pf, pt]),
    pool.query(`SELECT p.id,p.amount::float,p.method,p.comment,p.created_at,p.issue_id,c.code,c.first_name,c.last_name,u.full_name user_name
        FROM payments p JOIN clients c ON c.id=p.client_id LEFT JOIN users u ON u.id=p.user_id
       WHERE ($1::int IS NULL OR p.branch_id=$1) AND ${per('p.created_at', '$2', '$3')} ORDER BY p.id DESC LIMIT 300`, [b, pf, pt]),
    getTiers(),
  ]);
  const debtors = all.filter((x) => money(x.debt) > 0).map((x) => ({ ...x, debt: money(x.debt), charged: money(x.charged), paid: money(x.paid) })).sort((a, z) => z.debt - a.debt);
  res.json({
    tariff: tariff.tariff, tier_kg: tariff.tier_kg, tier_rate: tariff.tier_rate, debt_total: debtors.reduce((s, x) => s + x.debt, 0), debtors_count: debtors.length,
    pending_total: money(all.reduce((s, x) => s + x.pending, 0)), pending_clients: all.filter((x) => money(x.pending) > 0).length,
    overpaid: [], // переплат нет; поле оставлено для вкладок, открытых до обновления
    today: { charged: money(today.rows[0].charged), paid: money(today.rows[0].paid), discount: money(today.rows[0].discount), kg: today.rows[0].kg, pay_count: today.rows[0].pay_count, from: pf, to: pt },
    top: debtors.slice(0, 3), debtors: debtors.slice(0, 200), payments: pays.rows, methods: METHODS, labels: LABELS,
  });
}));

r.get('/client/:code', wrap(async (req, res) => {
  const code = Number(String(req.params.code).toUpperCase().replace(/^EXP[OО0]?\s*/, ''));
  const c = (await pool.query('SELECT id,code,first_name,last_name,phone FROM clients WHERE code=$1', [code])).rows[0];
  if (!c) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  res.json({ client: c, ...(await clientDebt(pool, c.id)), tariff: await getTariff() });
}));

// принять оплату (при выдаче или отдельно)
async function addPayment(q, req, { client_id, amount, method, comment, issue_id, branch_id }, discount = false) {
  const a = Math.round(Number(String(amount ?? '').replace(',', '.').replace(/\s/g, '')) * 100) / 100;
  if (!(a > 0) || a > 1e9) throw new HttpError(400, 'VALIDATION', 'Введите сумму оплаты');
  const m = discount ? DISCOUNT : METHODS[method] ? method : 'cash';
  const p = (await q.query('INSERT INTO payments(client_id,branch_id,amount,method,comment,issue_id,user_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [client_id, branch_id || null, a, m, String(comment || '').slice(0, 300), issue_id || null, req.user.id])).rows[0];
  await audit(q, req.user.id, discount ? 'finance.discount' : 'finance.payment', 'client', client_id, { amount: a, method: m, issue_id: issue_id || null, payment_id: p.id });
  return p.id;
}
r.post('/payments', roles('owner', 'branch_admin', 'warehouse'), wrap(async (req, res) => {
  const out = await tx(async (c) => {
    const cl = (await c.query('SELECT id,branch_id FROM clients WHERE id=$1', [Number(req.body.client_id)])).rows[0];
    if (!cl) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
    const id = await addPayment(c, req, { ...req.body, branch_id: branchOf(req, req.body.branch_id) || cl.branch_id });
    return { id, ...(await clientDebt(c, cl.id)) };
  });
  res.json(out);
}));
// документ оплаты: полная информация (из «Финансов» и «Истории операций»)
const kzLocal = (t) => new Date(new Date(t).getTime() + 5 * 3600e3).toISOString().slice(0, 16); // «2026-12-21T17:05» по времени Казахстана
async function payDoc(q, id) {
  const p = (await q.query(
    `SELECT p.id,p.amount::float amount,p.method,p.comment,p.created_at,p.issue_id,p.client_id,c.code client_code,c.first_name client_name,c.phone client_phone,
        u.full_name user_name,b.name branch_name
       FROM payments p JOIN clients c ON c.id=p.client_id LEFT JOIN users u ON u.id=p.user_id LEFT JOIN branches b ON b.id=p.branch_id WHERE p.id=$1`, [id])).rows[0];
  if (!p) throw new HttpError(404, 'NOT_FOUND', 'Оплата не найдена (возможно, отменена)');
  const edits = (await q.query(
    `SELECT a.created_at,a.details,u.full_name user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
      WHERE a.action='finance.payment_edit' AND a.details->>'payment_id'=$1 ORDER BY a.id DESC LIMIT 20`, [String(id)])).rows;
  return { ...p, local: kzLocal(p.created_at), edits, ...(await clientDebt(q, p.client_id)) };
}
r.get('/payments/:id', roles('owner', 'branch_admin'), wrap(async (req, res) => {
  res.json({ ...(await payDoc(pool, Number(req.params.id))), methods: LABELS, can_edit: true });
}));
// изменить оплату: сумму, способ, комментарий, клиента, дату. Старые значения — в истории (можно отменить)
r.patch('/payments/:id', roles('owner', 'branch_admin'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const out = await tx(async (c) => {
    const p = (await c.query('SELECT p.*, c.code FROM payments p JOIN clients c ON c.id=p.client_id WHERE p.id=$1 FOR UPDATE OF p', [id])).rows[0];
    if (!p) throw new HttpError(404, 'NOT_FOUND', 'Оплата не найдена');
    const a = Math.round(Number(String(req.body.amount ?? '').replace(',', '.').replace(/\s/g, '')) * 100) / 100;
    if (!(a > 0) || a > 1e9) throw new HttpError(400, 'VALIDATION', 'Введите сумму больше нуля');
    const m = LABELS[req.body.method] ? req.body.method : p.method;
    const comment = String(req.body.comment ?? p.comment ?? '').slice(0, 300);
    let clientId = p.client_id, code = p.code;
    const cc = String(req.body.client_code ?? '').toUpperCase().replace(/^EXP[OО0]?\s*/, '').trim();
    if (cc && Number(cc) !== Number(p.code)) {
      if (p.issue_id) throw new HttpError(409, 'ISSUE_PAYMENT', 'Это оплата при выдаче: клиента меняют в документе выдачи');
      const cl = (await c.query('SELECT id,code FROM clients WHERE code=$1', [Number(cc)])).rows[0];
      if (!cl) throw new HttpError(404, 'CLIENT_NOT_FOUND', `Клиент EXPO${cc} не найден`);
      clientId = cl.id; code = cl.code;
    }
    let at = p.created_at;
    const lv = String(req.body.local || '');
    if (lv && lv !== kzLocal(p.created_at)) {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(lv)) throw new HttpError(400, 'VALIDATION', 'Неверная дата');
      at = new Date(lv + ':00+05:00');
      if (isNaN(at) || at > new Date(Date.now() + 60e3)) throw new HttpError(400, 'VALIDATION', 'Дата оплаты не может быть в будущем');
    }
    const old = { amount: Number(p.amount), method: p.method, comment: p.comment, client_id: p.client_id, client_code: p.code, created_at: p.created_at };
    const nw = { amount: a, method: m, comment, client_id: clientId, client_code: code, created_at: at };
    if (old.amount === a && old.method === m && old.comment === comment && old.client_id === clientId && +new Date(old.created_at) === +new Date(at)) return { unchanged: true };
    await c.query('UPDATE payments SET amount=$2,method=$3,comment=$4,client_id=$5,created_at=$6 WHERE id=$1', [id, a, m, comment, clientId, at]);
    await audit(c, req.user.id, 'finance.payment_edit', 'client', clientId, { payment_id: id, issue_id: p.issue_id || null, old, new: nw });
    return {};
  });
  res.json({ ...out, ...(await payDoc(pool, id)) });
}));

// отмена ошибочной оплаты — только главный администратор
r.delete('/payments/:id', roles('owner'), wrap(async (req, res) => {
  const { rows } = await pool.query('DELETE FROM payments WHERE id=$1 RETURNING client_id,amount', [req.params.id]);
  if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Оплата не найдена');
  await audit(pool, req.user.id, 'finance.payment_cancel', 'client', rows[0].client_id, { payment_id: Number(req.params.id), amount: Number(rows[0].amount) });
  res.json({ ok: true });
}));

module.exports = { BAG_PRICE, router: r, getTariff, getTiers, rateFor, retier, clientDebt, addPayment, balances, METHODS, LABELS, ISSUED_CHARGES };
