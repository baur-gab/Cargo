// Отчёты за период: дашборд и выгрузка в Excel.
// Доступ: главный администратор (все филиалы или один) и администратор филиала (только свой).
const express = require('express');
const ExcelJS = require('exceljs');
const { pool } = require('./db');
const { staff, roles, HttpError } = require('./auth');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
r.use(staff, roles('owner', 'branch_admin'));

const DAY = 86400e3;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return Number.isNaN(d.getTime()) ? null : d;
};

// период включительно: from..to; предыдущий период той же длины идёт прямо перед ним
function period(q) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const to = parse(q.to) || today;
  const from = parse(q.from) || new Date(to.getTime() - 29 * DAY);
  if (from > to) throw new HttpError(400, 'VALIDATION', 'Дата «с» позже даты «по»');
  const days = Math.round((to - from) / DAY) + 1;
  if (days > 3700) throw new HttpError(400, 'VALIDATION', 'Слишком длинный период (больше 10 лет)');
  const prevTo = new Date(from.getTime() - DAY), prevFrom = new Date(from.getTime() - days * DAY);
  // для длинных периодов график по неделям или месяцам, иначе столбики не читаются
  const unit = days <= 62 ? 'day' : days <= 366 ? 'week' : 'month';
  return { from: iso(from), to: iso(to), prevFrom: iso(prevFrom), prevTo: iso(prevTo), days, unit };
}

const STALE = [3, 7, 14, 30];
// корзины срока: сколько дней товар пролежал на складе
const BUCKETS = [[0, 2, '0–1 дн.'], [2, 4, '2–3 дн.'], [4, 8, '4–7 дн.'], [8, 15, '8–14 дн.'], [15, 31, '15–30 дн.'], [31, null, 'больше 30 дн.']];
const bucketSql = (expr) => `CASE ${BUCKETS.map(([a, b], i) => b === null ? `ELSE ${i}` : `WHEN ${expr} < ${b} THEN ${i}`).join(' ')} END`;
const fillBuckets = (rows) => BUCKETS.map(([, , label], i) => ({ label, n: rows.find((x) => x.b === i)?.n || 0 }));

// $1 = с, $2 = по (включительно), $3 = филиал или NULL
const IN = (col) => `${col} >= $1::date AND ${col} < $2::date + 1`;
const BR = (col = 'branch_id') => `($3::int IS NULL OR ${col}=$3)`;
const DAYS = (a, b) => `extract(epoch FROM ${b}-${a})/86400`;

async function kpis(from, to, b) {
  const { rows } = await pool.query(`WITH ${require('./finance').ISSUED_CHARGES(4)} SELECT
    (SELECT count(*)::int FROM parcels WHERE ${IN('received_at')} AND ${BR()}) received,
    (SELECT count(*)::int FROM parcels WHERE ${IN('issued_at')} AND ${BR()}) issued,
    (SELECT count(DISTINCT client_id)::int FROM parcels WHERE ${IN('received_at')} AND ${BR()}) active_clients,
    (SELECT count(*)::int FROM clients WHERE ${IN('created_at')} AND ${BR()}) new_clients,
    (SELECT count(*)::int FROM clients WHERE active AND ${BR()}) total_clients,
    (SELECT COALESCE(sum(kg),0)::float FROM chg WHERE ${IN('at')} AND ${BR()}) kg, -- «Взвешено при выдаче»: вес выданных посылок по дате выдачи
    (SELECT avg(${DAYS('received_at', 'issued_at')})::float FROM parcels WHERE ${IN('issued_at')} AND received_at IS NOT NULL AND ${BR()}) avg_pickup`,
  [from, to, b, await require('./finance').getTariff()]);
  return rows[0];
}

async function build(req) {
  const p = period(req.query);
  const b = req.user.role === 'owner' ? (Number(req.query.branch_id) || null) : req.user.branch_id;
  const stale = STALE.includes(Number(req.query.stale)) ? Number(req.query.stale) : 7;
  const A = [p.from, p.to, b];
  const q = (sql, args = A) => pool.query(sql, args).then((x) => x.rows);

  const [cur, prev, snap, series, topCount, topKg, slow, waiting, pickupDist, stockAge, branches, staffRows, heat, control] = await Promise.all([
    kpis(p.from, p.to, b),
    kpis(p.prevFrom, p.prevTo, b),
    // «сейчас» не зависит от периода
    q(`SELECT count(*) FILTER (WHERE status='on_stock')::int on_stock,
         count(*) FILTER (WHERE status='on_stock' AND received_at < now() - make_interval(days => $2))::int stale,
         count(*) FILTER (WHERE status='in_transit')::int in_transit,
         count(*) FILTER (WHERE status='in_transit' AND shipped_at < now() - interval '30 days')::int lost
       FROM parcels WHERE ($1::int IS NULL OR branch_id=$1)`, [b, stale]).then((x) => x[0]),
    q(`WITH d AS (SELECT g::date d FROM generate_series(date_trunc('${p.unit}', $1::date), $2::date, '1 ${p.unit}') g),
          rc AS (SELECT date_trunc('${p.unit}', received_at)::date d, count(*) n FROM parcels WHERE ${IN('received_at')} AND ${BR()} GROUP BY 1),
          iss AS (SELECT date_trunc('${p.unit}', issued_at)::date d, count(*) n FROM parcels WHERE ${IN('issued_at')} AND ${BR()} GROUP BY 1)
       SELECT to_char(d.d,'YYYY-MM-DD') AS day, COALESCE(rc.n,0)::int received, COALESCE(iss.n,0)::int issued
         FROM d LEFT JOIN rc ON rc.d=d.d LEFT JOIN iss ON iss.d=d.d ORDER BY d.d`),
    ...['parcels DESC, kg DESC', 'kg DESC, parcels DESC'].map((order) => q(`
       SELECT c.id,c.code,c.first_name,c.last_name,c.phone, count(*)::int parcels,
         count(*) FILTER (WHERE p.status='issued')::int issued,
         COALESCE((SELECT sum(w.weight_kg) FROM weighings w WHERE w.client_id=c.id AND ${IN('w.created_at')} AND ${BR('w.branch_id')}),0)::float kg,
         max(p.received_at) last_received
       FROM parcels p JOIN clients c ON c.id=p.client_id
       WHERE ${IN('p.received_at')} AND ${BR('p.branch_id')}
       GROUP BY c.id ORDER BY ${order} LIMIT 10`)),
    q(`SELECT c.id,c.code,c.first_name,c.last_name,c.phone, count(*)::int parcels,
         avg(${DAYS('p.received_at', 'p.issued_at')})::float avg_days,
         max(${DAYS('p.received_at', 'p.issued_at')})::float max_days
       FROM parcels p JOIN clients c ON c.id=p.client_id
       WHERE ${IN('p.issued_at')} AND p.received_at IS NOT NULL AND ${BR('p.branch_id')}
       GROUP BY c.id ORDER BY avg_days DESC LIMIT 10`),
    q(`SELECT c.id,c.code,c.first_name,c.last_name,c.phone, br.name branch, count(*)::int parcels,
         count(*) FILTER (WHERE p.received_at < now() - make_interval(days => $2))::int stale,
         max(${DAYS('p.received_at', 'now()')})::float oldest_days, min(p.received_at) since
       FROM parcels p JOIN clients c ON c.id=p.client_id LEFT JOIN branches br ON br.id=p.branch_id
       WHERE p.status='on_stock' AND ($1::int IS NULL OR p.branch_id=$1)
       GROUP BY c.id, br.name ORDER BY oldest_days DESC LIMIT 20`, [b, stale]),
    q(`SELECT ${bucketSql(DAYS('received_at', 'issued_at'))} b, count(*)::int n FROM parcels
       WHERE ${IN('issued_at')} AND received_at IS NOT NULL AND ${BR()} GROUP BY 1`).then(fillBuckets),
    q(`SELECT ${bucketSql(DAYS('received_at', 'now()'))} b, count(*)::int n FROM parcels
       WHERE status='on_stock' AND ($1::int IS NULL OR branch_id=$1) GROUP BY 1`, [b]).then(fillBuckets),
    q(`SELECT br.id, br.name,
         (SELECT count(*)::int FROM parcels p WHERE p.branch_id=br.id AND ${IN('p.received_at')}) received,
         (SELECT count(*)::int FROM parcels p WHERE p.branch_id=br.id AND ${IN('p.issued_at')}) issued,
         (SELECT COALESCE(sum(w.weight_kg),0)::float FROM weighings w WHERE w.branch_id=br.id AND ${IN('w.created_at')}) kg,
         (SELECT avg(${DAYS('p.received_at', 'p.issued_at')})::float FROM parcels p WHERE p.branch_id=br.id AND ${IN('p.issued_at')} AND p.received_at IS NOT NULL) avg_pickup,
         (SELECT count(*)::int FROM parcels p WHERE p.branch_id=br.id AND p.status='on_stock') on_stock
       FROM branches br WHERE br.active AND ${BR('br.id')} ORDER BY br.id`),
    q(`SELECT u.id,u.full_name,u.role,br.name branch,
         (SELECT count(*)::int FROM parcels p WHERE p.received_by=u.id AND ${IN('p.received_at')} AND ${BR('p.branch_id')}) received,
         (SELECT count(*)::int FROM weighings w WHERE w.user_id=u.id AND ${IN('w.created_at')} AND ${BR('w.branch_id')}) weighings,
         (SELECT COALESCE(sum(w.weight_kg),0)::float FROM weighings w WHERE w.user_id=u.id AND ${IN('w.created_at')} AND ${BR('w.branch_id')}) kg,
         (SELECT count(*)::int FROM parcels p WHERE p.issued_by=u.id AND ${IN('p.issued_at')} AND ${BR('p.branch_id')}) issued
       FROM users u LEFT JOIN branches br ON br.id=u.branch_id ORDER BY u.id`),
    q(`SELECT extract(isodow FROM received_at)::int dow, extract(hour FROM received_at)::int h, count(*)::int n
       FROM parcels WHERE ${IN('received_at')} AND ${BR()} GROUP BY 1,2`),
    q(`SELECT
         (SELECT count(*)::int FROM issues WHERE ${IN('created_at')} AND ${BR()} AND scanned < expected) partial_issues,
         (SELECT count(*)::int FROM weighing_history h JOIN weighings w ON w.id=h.weighing_id WHERE ${IN('h.created_at')} AND ${BR('w.branch_id')}) weight_edits,
         (SELECT count(*)::int FROM audit_log a LEFT JOIN parcels p ON p.track=a.entity_id WHERE a.action='parcel.correct' AND ${IN('a.created_at')} AND ${BR('p.branch_id')}) corrections`).then((x) => x[0]),
  ]);

  const pct = (a, z) => (a == null || z == null ? null : z === 0 ? (a > 0 ? 100 : 0) : Math.round(((a - z) / z) * 100));
  const br = b ? (await pool.query('SELECT name FROM branches WHERE id=$1', [b])).rows[0] : null;
  return {
    period: p, branch: br?.name || null, stale,
    kpis: cur, prev, deltas: Object.fromEntries(Object.keys(cur).map((k) => [k, pct(cur[k], prev[k])])),
    now: snap, series, top: { parcels: topCount, kg: topKg }, slow, waiting,
    pickup: pickupDist, stock_age: stockAge, branches,
    staff: staffRows.filter((u) => u.received || u.weighings || u.issued).sort((x, y) => (y.received + y.weighings + y.issued) - (x.received + x.weighings + x.issued)),
    heat, control: { ...control, lost: snap.lost },
  };
}

r.get('/', wrap(async (req, res) => res.json(await build(req))));

// выгрузка того же отчёта в Excel
r.get('/export.xlsx', wrap(async (req, res) => {
  const d = await build(req);
  const wb = new ExcelJS.Workbook();
  const name = (c) => `${c.first_name}`;
  const r1 = (n) => (n == null ? '' : Math.round(n * 10) / 10);
  const sheet = (title, cols, rows) => {
    const ws = wb.addWorksheet(title);
    ws.columns = cols.map(([header, key, width = 16]) => ({ header, key, width }));
    ws.getRow(1).font = { bold: true };
    rows.forEach((x) => ws.addRow(x));
  };
  const k = d.kpis;
  sheet('Сводка', [['Показатель', 'k', 42], ['Значение', 'v', 18]], [
    { k: 'Период', v: `${d.period.from} — ${d.period.to}` }, { k: 'Филиал', v: d.branch || 'Все филиалы' },
    { k: 'Принято товаров', v: k.received }, { k: 'Выдано товаров', v: k.issued },
    { k: 'Взвешено при выдаче, кг', v: r1(k.kg) }, { k: 'Клиентов в базе', v: k.total_clients }, { k: 'Клиентов с приёмкой', v: k.active_clients }, { k: 'Новых клиентов', v: k.new_clients },
    { k: 'Среднее время до выдачи, дней', v: r1(k.avg_pickup) },
    { k: 'На складе сейчас', v: d.now.on_stock }, { k: `Из них лежат дольше ${d.stale} дн.`, v: d.now.stale },
    { k: 'В пути сейчас', v: d.now.in_transit }, { k: 'В пути дольше 30 дней (не приняты)', v: d.now.lost },
    { k: 'Неполные выдачи (с разрешением)', v: d.control.partial_issues }, { k: 'Правки веса', v: d.control.weight_edits }, { k: 'Ручные исправления треков', v: d.control.corrections },
  ]);
  sheet('По дням', [['Дата', 'day', 14], ['Принято', 'received'], ['Выдано', 'issued']], d.series);
  const cl = [['Код', 'code', 10], ['Клиент', 'name', 28], ['Телефон', 'phone', 18]];
  sheet('Топ клиентов', [...cl, ['Принято', 'parcels'], ['Из них выдано', 'issued'], ['Вес, кг', 'kg']], d.top.parcels.map((c) => ({ ...c, name: name(c), kg: r1(c.kg) })));
  sheet('Долго забирают', [...cl, ['Выдано товаров', 'parcels'], ['В среднем дней', 'avg'], ['Максимум дней', 'max']], d.slow.map((c) => ({ ...c, name: name(c), avg: r1(c.avg_days), max: r1(c.max_days) })));
  sheet('Ждут на складе', [...cl, ['Филиал', 'branch', 18], ['Товаров', 'parcels'], [`Дольше ${d.stale} дн.`, 'stale'], ['Самый старый, дней', 'old']], d.waiting.map((c) => ({ ...c, name: name(c), old: r1(c.oldest_days) })));
  sheet('Филиалы', [['Филиал', 'name', 24], ['Принято', 'received'], ['Выдано', 'issued'], ['Вес, кг', 'kg'], ['Ср. дней до выдачи', 'avg'], ['На складе сейчас', 'on_stock']], d.branches.map((x) => ({ ...x, kg: r1(x.kg), avg: r1(x.avg_pickup) })));
  sheet('Сотрудники', [['Сотрудник', 'full_name', 28], ['Филиал', 'branch', 18], ['Принял', 'received'], ['Взвешиваний', 'weighings'], ['Взвесил, кг', 'kg'], ['Выдал', 'issued']], d.staff.map((x) => ({ ...x, kg: r1(x.kg) })));
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="expo-cargo-report-${d.period.from}_${d.period.to}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
}));

module.exports = r;
