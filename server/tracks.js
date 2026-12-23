// трек-коды, которые клиент добавляет сам (кабинет и клиентский бот)
const { pool, tx, audit } = require('./db');
const { HttpError } = require('./auth');

const { kzFix } = require('./kzlayout');
const RU_KEYS = 'ЙЦУКЕНГШЩЗФЫВАПРОЛДЯЧСМИТЬ', EN_KEYS = 'QWERTYUIOPASDFGHJKLZXCVBNM';
const HOMO = { А: 'A', В: 'B', Е: 'E', Ё: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', І: 'I', Ј: 'J' };
const normTrack = (s) => {
  let t = kzFix(String(s ?? '').normalize('NFKC')).toUpperCase();
  if (/[А-ЯЁІЈ]/.test(t) && /\d/.test(t)) {
    const mixed = /[A-Z]/.test(t);
    t = [...t].map((ch) => (mixed ? HOMO[ch] : EN_KEYS[RU_KEYS.indexOf(ch)]) ?? ch).join('');
  }
  return t.replace(/[^A-Z0-9-]/g, '');
};
const SELF = 'Кабинет клиента'; // imports.filename для трек-кодов, которые клиент добавил сам

async function addClientTrack(clientId, code, raw) {
  const track = normTrack(raw);
  if (!/^[A-Z0-9-]{6,40}$/.test(track)) throw new HttpError(400, 'VALIDATION', 'Трек-код: от 6 до 40 латинских букв и цифр');
  const n = (await pool.query(`SELECT count(*)::int n FROM parcels p JOIN imports i ON i.id=p.import_id WHERE p.client_id=$1 AND i.filename=$2 AND p.status='in_transit'`, [clientId, SELF])).rows[0].n;
  if (n >= 200) throw new HttpError(409, 'LIMIT', 'Слишком много ожидаемых трек-кодов. Дождитесь, пока часть придёт на склад');
  // трек уже пришёл в файле из Китая (точно так же или без/с буквами в начале) и ещё ничей — клиент забирает его, статус «В пути»
  const key = track.replace(/^[A-Z]{1,3}/, '');
  const china = key.length >= 8 ? (await pool.query(
    `SELECT p.id,p.track FROM parcels p JOIN imports i ON i.id=p.import_id WHERE i.filename<>$2 AND p.client_id IS NULL AND p.status='in_transit'
       AND (p.track=$1 OR regexp_replace(p.track,'^[A-Z]{1,3}','')=$3)`, [track, SELF, key])).rows : [];
  if (china.length === 1) {
    await tx(async (c) => {
      await c.query('UPDATE parcels SET client_id=$2 WHERE id=$1 AND client_id IS NULL', [china[0].id, clientId]);
      await audit(c, null, 'client.track_add', 'parcel', china[0].track, { code: code, claimed: true });
    });
    return { ok: true, track: china[0].track, in_transit: true };
  }
  const ex = (await pool.query('SELECT client_id FROM parcels WHERE track=$1', [track])).rows[0];
  if (ex) throw new HttpError(409, 'TRACK_EXISTS', ex.client_id === clientId ? 'Этот трек-код уже есть в вашем списке' : 'Этот трек-код уже есть в базе. Если это ваш товар, напишите менеджеру');
  const branch = (await pool.query('SELECT id FROM branches WHERE active ORDER BY id LIMIT 1')).rows[0]?.id || null;
  await tx(async (c) => {
    const imp = (await c.query('INSERT INTO imports(filename,user_id,branch_id,total,ok) VALUES ($1,NULL,$2,1,1) RETURNING id', [SELF, branch])).rows[0];
    await c.query('INSERT INTO parcels(track,import_id,branch_id,client_id) VALUES ($1,$2,$3,$4)', [track, imp.id, branch, clientId]);
    await audit(c, null, 'client.track_add', 'parcel', track, { code: code });
  });
  return { ok: true, track };
}

// история клиента за 3 месяца (кабинет и клиентский бот): только поступление на склад и выдача,
// без взвешиваний, оплат и скидок (решение владельца 2026-12-23, задача №2 из бота доработок)
async function clientHistory(ids, limit = 60) {
  const { rows } = await pool.query(
    `SELECT at, k, track FROM (
       SELECT id, received_at at, 'in' k, track FROM parcels WHERE client_id=ANY($1) AND received_at >= now() - interval '3 months'
       UNION ALL SELECT id, issued_at, 'out', track FROM parcels WHERE client_id=ANY($1) AND issued_at >= now() - interval '3 months'
     ) x ORDER BY at DESC, k DESC, id DESC LIMIT $2`, [ids, limit]);
  return rows;
}

module.exports = { normTrack, SELF, addClientTrack, clientHistory };
