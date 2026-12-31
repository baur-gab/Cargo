// Отмена операции из «Истории операций» (только главный администратор).
// Удаление записи истории отменяет и саму операцию в базе (решение владельца 2026-12-20).
// Операции, которые нельзя безопасно отменить, удаляются только из истории, и только если владелец это явно подтвердил (log_only).
const { HttpError } = require('./auth');

const norm = (t) => String(t || '').trim();
const fail = (msg) => { throw new HttpError(409, 'CANT_UNDO', msg); };

// что будет сделано — для текста подтверждения на сайте
const UNDO_TEXT = {
  'parcel.receive': 'приёмка отменится: товар снова «В пути» (если трек появился только при приёмке, он удалится)',
  'parcel.weigh': 'взвешивание удалится целиком (у всех товаров этого взвешивания), начисление за вес пропадёт',
  'weighing.correct': 'вес вернётся к прежнему значению',
  'parcel.issue': 'выдача этого товара отменится: он снова «На складе»',
  'issue.complete': 'вся выдача отменится: товары снова «На складе», оплата при этой выдаче удалится',
  'finance.payment': 'оплата удалится',
  'finance.discount': 'скидка удалится',
  'parcel.reassign': 'товар вернётся прежнему клиенту',
  'import.manual': 'трек-код, добавленный вручную, удалится',
  'client.create': 'клиент удалится (только если у него нет товаров и оплат)',
  'issue.edit': 'оплата и скидка выдачи вернутся к прежним',
  'issue.return': 'товар снова будет выдан по этой выдаче',
  'parcel.rename': 'трек-код вернётся к прежнему',
  'finance.payment_edit': 'оплата вернётся к прежним сумме, способу, клиенту и дате',
};

async function delAudit(c, sql, params) { await c.query(`DELETE FROM audit_log WHERE ${sql}`, params); }

async function undoIssue(c, issueId, onlyTrack = null) {
  const iss = (await c.query('SELECT * FROM issues WHERE id=$1 FOR UPDATE', [issueId])).rows[0];
  const ps = (await c.query(`SELECT id,track FROM parcels WHERE issue_id=$1 ${onlyTrack ? 'AND track=$2' : ''} FOR UPDATE`, onlyTrack ? [issueId, onlyTrack] : [issueId])).rows;
  if (!ps.length && onlyTrack) fail('Этот товар уже не числится выданным по этой выдаче');
  await c.query(`UPDATE parcels SET status='on_stock', issue_id=NULL, issued_at=NULL, issued_by=NULL WHERE id=ANY($1)`, [ps.map((p) => p.id)]);
  await delAudit(c, `action='parcel.issue' AND details->>'issue_id'=$1 AND entity_id=ANY($2)`, [String(issueId), ps.map((p) => p.track)]);
  const left = Number((await c.query('SELECT count(*) n FROM parcels WHERE issue_id=$1', [issueId])).rows[0].n);
  if (!left && iss) {
    // выдача отменена целиком: оплата при ней — часть операции
    await c.query('DELETE FROM payments WHERE issue_id=$1', [issueId]);
    await delAudit(c, `action IN ('finance.payment','finance.discount','issue.edit','issue.complete') AND details->>'issue_id'=$1`, [String(issueId)]);
    await c.query('DELETE FROM issues WHERE id=$1', [issueId]);
  } else if (iss) await c.query('UPDATE issues SET scanned=GREATEST(0,scanned-$2) WHERE id=$1', [issueId, ps.length]);
  return `выдача отменена, товаров снова на складе: ${ps.length}`;
}

async function undoOne(c, a, logOnly) {
  const d = a.details || {};
  switch (a.action) {
    case 'parcel.receive': {
      const p = (await c.query('SELECT * FROM parcels WHERE track=$1 FOR UPDATE', [norm(a.entity_id)])).rows[0];
      if (!p) return 'трек уже удалён';
      if (p.status === 'issued') fail(`Трек ${p.track} уже выдан. Сначала отмените выдачу`);
      if (p.weighing_id) fail(`Трек ${p.track} уже взвешен. Сначала отмените взвешивание`);
      if (p.status !== 'on_stock') return 'товар уже не на складе';
      // сообщение клиенту ещё не ушло — не отправляем; при новой приёмке клиент получит новое
      await c.query(`DELETE FROM telegram_outbox WHERE batch_id=$1 AND status='pending'`, ['receive-' + p.id]);
      if (d.no_import && !p.import_id) { await c.query('DELETE FROM parcels WHERE id=$1', [p.id]); return `трек ${p.track} удалён из базы`; }
      await c.query(`UPDATE parcels SET status='in_transit', received_at=NULL, received_by=NULL, tg_notified_at=NULL WHERE id=$1`, [p.id]);
      return `трек ${p.track} снова «В пути»`;
    }
    case 'parcel.weigh': {
      const wid = Number(d.weighing_id);
      const w = (await c.query('SELECT * FROM weighings WHERE id=$1 FOR UPDATE', [wid])).rows[0];
      if (!w) return 'взвешивание уже удалено';
      const issued = (await c.query(`SELECT track FROM parcels WHERE weighing_id=$1 AND status='issued'`, [wid])).rows;
      if (issued.length) fail(`Товары этого взвешивания уже выданы (${issued.map((x) => x.track).join(', ')}). Сначала отмените выдачу`);
      const ps = (await c.query('UPDATE parcels SET weighing_id=NULL WHERE weighing_id=$1 RETURNING track', [wid])).rows;
      await c.query('DELETE FROM weighing_history WHERE weighing_id=$1', [wid]);
      await c.query('DELETE FROM weighings WHERE id=$1', [wid]);
      await require('./finance').retier(c, w.client_id); // без этого веса общий вес мог стать меньше порога
      await delAudit(c, `(action='parcel.weigh' AND details->>'weighing_id'=$1) OR (action='weighing.correct' AND entity_id=$1)`, [String(wid)]);
      return `взвешивание ${Number(w.weight_kg)} кг удалено, товаров снова без веса: ${ps.length}`;
    }
    case 'weighing.correct': {
      const w = (await c.query('SELECT * FROM weighings WHERE id=$1 FOR UPDATE', [Number(a.entity_id)])).rows[0];
      if (!w) return 'взвешивание уже удалено';
      const old = Number(d.old); if (!(old > 0)) fail('В записи нет прежнего веса');
      const rate = Number(d.old_rate) || Number(w.price_per_kg) || 0; // прежняя цена (с порогом она могла поменяться вместе с весом)
      await c.query('UPDATE weighings SET weight_kg=$2, amount=$3, price_per_kg=$4 WHERE id=$1', [w.id, old, d.old_amount != null ? d.old_amount : rate ? Math.round(old * rate) : w.amount, rate || w.price_per_kg]);
      await c.query('DELETE FROM weighing_history WHERE id=(SELECT max(id) FROM weighing_history WHERE weighing_id=$1)', [w.id]);
      return `вес возвращён: ${old} кг`;
    }
    case 'parcel.issue': return undoIssue(c, Number(d.issue_id), norm(a.entity_id));
    case 'issue.complete': return undoIssue(c, Number(d.issue_id));
    case 'finance.discount':
    case 'finance.payment': {
      const pay = d.payment_id
        ? (await c.query('SELECT * FROM payments WHERE id=$1', [Number(d.payment_id)])).rows[0]
        // старые записи без номера оплаты: та же сумма у того же клиента в пределах минуты
        : (await c.query(`SELECT * FROM payments WHERE client_id=$1 AND amount=$2 AND created_at BETWEEN $3::timestamptz - interval '1 minute' AND $3::timestamptz + interval '1 minute'
                          ORDER BY abs(extract(epoch FROM created_at - $3::timestamptz)) LIMIT 1`, [Number(a.entity_id), Number(d.amount), a.created_at])).rows[0];
      if (!pay) return 'оплата уже удалена';
      await c.query('DELETE FROM payments WHERE id=$1', [pay.id]);
      return `${pay.method === 'discount' ? 'скидка' : 'оплата'} ${Number(pay.amount)} ₸ удалена`;
    }
    case 'finance.payment_edit': {
      const pay = (await c.query('SELECT * FROM payments WHERE id=$1 FOR UPDATE', [Number(d.payment_id)])).rows[0];
      if (!pay) return 'оплата уже удалена';
      const o = d.old || {}, n = d.new || {};
      if (Number(pay.amount) !== Number(n.amount) || pay.method !== n.method || pay.client_id !== Number(n.client_id))
        fail('После этого изменения оплату меняли ещё раз. Сначала отмените более позднее изменение');
      if (!(await c.query('SELECT 1 FROM clients WHERE id=$1', [Number(o.client_id)])).rows[0]) fail('Прежнего клиента уже нет в базе');
      await c.query('UPDATE payments SET amount=$2,method=$3,comment=$4,client_id=$5,created_at=$6 WHERE id=$1', [pay.id, o.amount, o.method, o.comment || '', Number(o.client_id), o.created_at]);
      return `оплата вернулась: ${o.amount} ₸`;
    }
    case 'parcel.reassign': {
      const p = (await c.query('SELECT * FROM parcels WHERE track=$1 FOR UPDATE', [norm(a.entity_id)])).rows[0];
      if (!p) return 'трек уже удалён';
      if (p.status === 'issued' || p.weighing_id) fail('Товар уже взвешен или выдан, вернуть его прежнему клиенту нельзя');
      const from = d.from_code == null ? null : (await c.query('SELECT id FROM clients WHERE code=$1', [Number(d.from_code)])).rows[0];
      if (d.from_code != null && !from) fail(`Прежнего клиента EXPO${d.from_code} уже нет в базе`);
      await c.query('UPDATE parcels SET client_id=$2 WHERE id=$1', [p.id, from ? from.id : null]);
      return d.from_code != null ? `товар возвращён клиенту EXPO${d.from_code}` : 'товар отвязан от клиента';
    }
    case 'import.manual': {
      const p = (await c.query('SELECT * FROM parcels WHERE track=$1 FOR UPDATE', [norm(a.entity_id)])).rows[0];
      if (!p) return 'трек уже удалён';
      if (p.status !== 'in_transit') fail(`Трек ${p.track} уже принят. Сначала отмените приёмку`);
      await c.query('DELETE FROM parcels WHERE id=$1', [p.id]);
      return `трек ${p.track} удалён`;
    }
    case 'client.create': {
      const id = Number(a.entity_id);
      const used = (await c.query(`SELECT (SELECT count(*) FROM parcels WHERE client_id=$1) + (SELECT count(*) FROM payments WHERE client_id=$1) + (SELECT count(*) FROM weighings WHERE client_id=$1) n`, [id])).rows[0];
      if (Number(used.n)) fail('У клиента уже есть товары или оплаты. Удалите клиента в разделе «Клиенты»');
      const cl = (await c.query('DELETE FROM clients WHERE id=$1 RETURNING code', [id])).rows[0];
      return cl ? `клиент EXPO${cl.code} удалён` : 'клиент уже удалён';
    }
    case 'issue.edit': {
      const id = Number(d.issue_id);
      if (!(await c.query('SELECT 1 FROM issues WHERE id=$1', [id])).rows[0]) return 'выдача уже отменена';
      const cur = (await c.query('SELECT id FROM payments WHERE issue_id=$1', [id])).rows.map((x) => x.id);
      const mine = (d.new_ids || []).map(Number);
      if (cur.some((x) => !mine.includes(x))) fail('После этого изменения оплату выдачи меняли ещё раз. Сначала отмените более позднее изменение');
      await c.query('DELETE FROM payments WHERE issue_id=$1', [id]);
      const iss = (await c.query('SELECT client_id,branch_id FROM issues WHERE id=$1', [id])).rows[0];
      for (const x of d.old_rows || []) await c.query('INSERT INTO payments(id,client_id,branch_id,amount,method,comment,issue_id,user_id,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [x.id, iss.client_id, iss.branch_id, x.amount, x.method, x.comment || '', id, x.user_id, x.created_at]);
      return `оплата выдачи вернулась: ${d.old_paid} ₸, скидка ${d.old_discount} ₸`;
    }
    case 'issue.return': {
      const p = (await c.query('SELECT * FROM parcels WHERE track=$1 FOR UPDATE', [norm(a.entity_id)])).rows[0];
      if (!p) return 'трек уже удалён';
      if (p.status !== 'on_stock') fail(`Трек ${p.track} уже не на складе`);
      if (!(await c.query('SELECT 1 FROM issues WHERE id=$1', [Number(d.issue_id)])).rows[0]) fail('Эта выдача уже отменена');
      await c.query(`UPDATE parcels SET status='issued', issue_id=$2, issued_at=$3, issued_by=$4 WHERE id=$1`, [p.id, Number(d.issue_id), d.issued_at || new Date(), d.issued_by || null]);
      await c.query('UPDATE issues SET scanned=scanned+1 WHERE id=$1', [Number(d.issue_id)]);
      return `трек ${p.track} снова выдан`;
    }
    case 'parcel.rename': {
      const p = (await c.query('SELECT * FROM parcels WHERE track=$1 FOR UPDATE', [norm(a.entity_id)])).rows[0];
      if (!p) return 'трек уже удалён';
      if ((await c.query('SELECT 1 FROM parcels WHERE track=$1', [d.old])).rows[0]) fail(`Трек ${d.old} уже есть в базе`);
      await c.query('UPDATE parcels SET track=$2 WHERE id=$1', [p.id, d.old]);
      await c.query(`UPDATE audit_log SET entity_id=$2 WHERE entity='parcel' AND entity_id=$1 AND id<>$3`, [p.track, d.old, a.id]);
      return `трек снова ${d.old}`;
    }
    default:
      if (!logOnly) fail('Эту операцию нельзя отменить автоматически');
      return 'удалена только запись истории';
  }
}

module.exports = (r, { pool, tx, roles, wrap }) => {
  // предпросмотр: можно ли отменить и что произойдёт
  r.get('/audit/undo-info', roles('owner'), wrap(async (req, res) => res.json({ undo: UNDO_TEXT })));
  // отменить операции (новые первыми); каждая — в своей транзакции, ошибки возвращаются по каждой записи
  r.post('/audit/undo', roles('owner'), wrap(async (req, res) => {
    const ids = [...new Set((Array.isArray(req.body.ids) ? req.body.ids : [req.body.id]).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200).sort((x, y) => y - x);
    if (!ids.length) throw new HttpError(400, 'VALIDATION', 'Не выбраны записи');
    const results = [];
    for (const id of ids) {
      try {
        const text = await tx(async (c) => {
          const a = (await c.query('SELECT * FROM audit_log WHERE id=$1 FOR UPDATE', [id])).rows[0];
          if (!a) return 'запись уже удалена';
          const t = await undoOne(c, a, !!req.body.log_only);
          await c.query('DELETE FROM audit_log WHERE id=$1', [id]);
          return t;
        });
        results.push({ id, ok: true, text });
      } catch (e) { results.push({ id, ok: false, text: e.message }); }
    }
    console.log(`История операций: ${req.user.login} отменил ${results.filter((x) => x.ok).length} из ${ids.length}`);
    res.json({ results, done: results.filter((x) => x.ok).length });
  }));
};
module.exports.UNDO_TEXT = UNDO_TEXT;
