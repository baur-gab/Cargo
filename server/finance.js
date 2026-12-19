// Финансы: тариф за кг, начисления за взвешивания, оплаты и долги клиентов (в тенге).
// Долг клиента = сумма за все его взвешивания − все его оплаты.
// Сумма взвешивания фиксируется по тарифу на момент взвешивания; у старых взвешиваний без суммы — по текущему тарифу.
const express = require('express');
const { pool, tx, audit } = require('./db');
const { staff, roles, HttpError } = require('./auth');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const METHODS = { cash: 'Наличные', kaspi: 'Kaspi', transfer: 'Перевод', card: 'Карта' };

async function getTariff(q = pool) {
  const v = (await q.query("SELECT value FROM app_settings WHERE key='tariff_per_kg'")).rows[0]?.value;
  return v ? Number(v) : 0;
}
const money = (n) => Math.round(Number(n) || 0);

// начислено / оплачено / долг по клиентам (branch = null — вся сеть)
async function balances(q, { branch = null, clientId = null } = {}) {
  const t = await getTariff(q);
  const { rows } = await q.query(
    `WITH ch AS (SELECT client_id, sum(COALESCE(amount, round(weight_kg*$1))) s FROM weighings
                  WHERE ($2::int IS NULL OR branch_id=$2) AND ($3::int IS NULL OR client_id=$3) GROUP BY client_id),
          pa AS (SELECT client_id, sum(amount) s FROM payments
                  WHERE ($2::int IS NULL OR branch_id=$2) AND ($3::int IS NULL OR client_id=$3) GROUP BY client_id)
     SELECT c.id, c.code, c.first_name, c.last_name, c.phone,
            COALESCE(ch.s,0)::float charged, COALESCE(pa.s,0)::float paid, (COALESCE(ch.s,0)-COALESCE(pa.s,0))::float debt,
            (SELECT count(*)::int FROM parcels p WHERE p.client_id=c.id AND p.status='on_stock') on_stock,
            (SELECT max(w.created_at) FROM weighings w WHERE w.client_id=c.id) last_weighed
       FROM clients c LEFT JOIN ch ON ch.client_id=c.id LEFT JOIN pa ON pa.client_id=c.id
      WHERE (ch.s IS NOT NULL OR pa.s IS NOT NULL) AND ($3::int IS NULL OR c.id=$3)`, [t, branch, clientId]);
  return rows;
}
async function clientDebt(q, clientId) {
  const b = (await balances(q, { clientId }))[0];
  return { charged: money(b?.charged), paid: money(b?.paid), debt: money(b?.debt) };
}

r.use(staff);
const branchOf = (req, explicit) => (req.user.role === 'owner' ? (explicit ? Number(explicit) : null) : req.user.branch_id);

r.get('/tariff', wrap(async (req, res) => res.json({ tariff: await getTariff() })));
r.put('/tariff', roles('owner'), wrap(async (req, res) => {
  const t = Number(String(req.body.tariff ?? '').replace(',', '.').replace(/\s/g, ''));
  if (!(t > 0) || t > 1e6) throw new HttpError(400, 'VALIDATION', 'Введите тариф за 1 кг в тенге, например 1500');
  const old = await getTariff();
  await pool.query("INSERT INTO app_settings(key,value) VALUES ('tariff_per_kg',$1) ON CONFLICT (key) DO UPDATE SET value=$1", [String(t)]);
  await audit(pool, req.user.id, 'finance.tariff', 'settings', 'tariff_per_kg', { old, new: t });
  res.json({ tariff: t });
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
    balances(pool, { branch: b }),
    pool.query(`SELECT
        (SELECT COALESCE(sum(COALESCE(amount, round(weight_kg*$2))),0)::float FROM weighings WHERE ${per('created_at', '$3', '$4')} AND ($1::int IS NULL OR branch_id=$1)) charged,
        (SELECT COALESCE(sum(amount),0)::float FROM payments WHERE ${per('created_at', '$3', '$4')} AND ($1::int IS NULL OR branch_id=$1)) paid,
        (SELECT count(*)::int FROM payments WHERE ${per('created_at', '$3', '$4')} AND ($1::int IS NULL OR branch_id=$1)) pay_count,
        (SELECT COALESCE(sum(weight_kg),0)::float FROM weighings WHERE ${per('created_at', '$3', '$4')} AND ($1::int IS NULL OR branch_id=$1)) kg`, [b, await getTariff(), pf, pt]),
    pool.query(`SELECT p.id,p.amount::float,p.method,p.comment,p.created_at,p.issue_id,c.code,c.first_name,c.last_name,u.full_name user_name
        FROM payments p JOIN clients c ON c.id=p.client_id LEFT JOIN users u ON u.id=p.user_id
       WHERE ($1::int IS NULL OR p.branch_id=$1) AND ${per('p.created_at', '$2', '$3')} ORDER BY p.id DESC LIMIT 300`, [b, pf, pt]),
    getTariff(),
  ]);
  const debtors = all.filter((x) => money(x.debt) > 0).map((x) => ({ ...x, debt: money(x.debt), charged: money(x.charged), paid: money(x.paid) })).sort((a, z) => z.debt - a.debt);
  res.json({
    tariff, debt_total: debtors.reduce((s, x) => s + x.debt, 0), debtors_count: debtors.length,
    overpaid: all.filter((x) => money(x.debt) < 0).map((x) => ({ code: x.code, name: `${x.first_name}`.trim(), amount: -money(x.debt) })),
    today: { charged: money(today.rows[0].charged), paid: money(today.rows[0].paid), kg: today.rows[0].kg, pay_count: today.rows[0].pay_count, from: pf, to: pt },
    top: debtors.slice(0, 3), debtors: debtors.slice(0, 200), payments: pays.rows, methods: METHODS,
  });
}));

r.get('/client/:code', wrap(async (req, res) => {
  const code = Number(String(req.params.code).toUpperCase().replace(/^EXP[OО0]?\s*/, ''));
  const c = (await pool.query('SELECT id,code,first_name,last_name,phone FROM clients WHERE code=$1', [code])).rows[0];
  if (!c) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
  res.json({ client: c, ...(await clientDebt(pool, c.id)), tariff: await getTariff() });
}));

// принять оплату (при выдаче или отдельно)
async function addPayment(q, req, { client_id, amount, method, comment, issue_id, branch_id }) {
  const a = Math.round(Number(String(amount ?? '').replace(',', '.').replace(/\s/g, '')) * 100) / 100;
  if (!(a > 0) || a > 1e9) throw new HttpError(400, 'VALIDATION', 'Введите сумму оплаты');
  const m = METHODS[method] ? method : 'cash';
  const p = (await q.query('INSERT INTO payments(client_id,branch_id,amount,method,comment,issue_id,user_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [client_id, branch_id || null, a, m, String(comment || '').slice(0, 300), issue_id || null, req.user.id])).rows[0];
  await audit(q, req.user.id, 'finance.payment', 'client', client_id, { amount: a, method: m, issue_id: issue_id || null });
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
// отмена ошибочной оплаты — только главный администратор
r.delete('/payments/:id', roles('owner'), wrap(async (req, res) => {
  const { rows } = await pool.query('DELETE FROM payments WHERE id=$1 RETURNING client_id,amount', [req.params.id]);
  if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Оплата не найдена');
  await audit(pool, req.user.id, 'finance.payment_cancel', 'client', rows[0].client_id, { payment_id: Number(req.params.id), amount: Number(rows[0].amount) });
  res.json({ ok: true });
}));

module.exports = { router: r, getTariff, clientDebt, addPayment, balances, METHODS };
