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
const labelKey = (track) => track.replace(/^[A-Z]{1,3}/, '');
// для запросов по посылкам p: название, которое дал клиент (LABEL — в SELECT)
const LABEL = `(SELECT l.label FROM track_labels l WHERE l.client_id=p.client_id AND l.key=regexp_replace(p.track,'^[A-Z]{1,3}','')) label`;
async function setLabel(clientId, track, raw) {
  const label = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (label) await pool.query('INSERT INTO track_labels(client_id,key,label) VALUES ($1,$2,$3) ON CONFLICT (client_id,key) DO UPDATE SET label=$3', [clientId, labelKey(track), label]);
  else await pool.query('DELETE FROM track_labels WHERE client_id=$1 AND key=$2', [clientId, labelKey(track)]);
  return label;
}
const SELF = 'Кабинет клиента'; // imports.filename для трек-кодов, которые клиент добавил сам
// статус и даты для клиента (решение владельца 2027-01-01): waiting «В ожидании» (клиент добавил сам, в импорте ещё нет) →
// in_transit «Склад Китай» (загружен через импорт) → on_stock «Склад Астана» → issued «Выдан».
// Для запросов по посылкам p с LEFT JOIN imports i. Дата Китая есть только у треков из импорта
const STAGE = `CASE WHEN p.status='in_transit' AND i.filename='${SELF}' THEN 'waiting' ELSE p.status END stage,
  (SELECT a.added_at FROM track_added a WHERE a.client_id=p.client_id AND a.key=regexp_replace(p.track,'^[A-Z]{1,3}','')) added_at,
  CASE WHEN i.filename<>'${SELF}' THEN p.shipped_at END china_at, p.received_at, p.issued_at`;
const markAdded = (c, clientId, track) => c.query(
  'INSERT INTO track_added(client_id,key) VALUES ($1,$2) ON CONFLICT (client_id,key) DO UPDATE SET added_at=now()', [clientId, labelKey(track)]);

async function addClientTrack(clientId, code, raw) {
  const track = normTrack(raw);
  if (!/^[A-Z0-9-]{6,40}$/.test(track)) throw new HttpError(400, 'VALIDATION', 'Трек-код: от 6 до 40 латинских букв и цифр');
  const n = (await pool.query(`SELECT count(*)::int n FROM parcels p JOIN imports i ON i.id=p.import_id WHERE p.client_id=$1 AND i.filename=$2 AND p.status='in_transit'`, [clientId, SELF])).rows[0].n;
  if (n >= 200) throw new HttpError(409, 'LIMIT', 'Слишком много ожидаемых трек-кодов. Дождитесь, пока часть придёт на склад');
  // трек уже есть в базе «В пути» и ничей — клиент забирает его. Неважно, откуда он взялся: файл из Китая, ручной ввод
  // или его раньше добавлял клиент, которого потом удалили (задача №11). Точное совпадение важнее, чем без/с буквами в начале
  const key = track.replace(/^[A-Z]{1,3}/, '');
  const free = (await pool.query(
    `SELECT p.id,p.track,i.filename FROM parcels p LEFT JOIN imports i ON i.id=p.import_id WHERE p.client_id IS NULL AND p.status='in_transit'
       AND (p.track=$1 OR ($2 AND regexp_replace(p.track,'^[A-Z]{1,3}','')=$3))`, [track, key.length >= 8, key])).rows;
  const mine = free.find((x) => x.track === track) || (free.length === 1 ? free[0] : null);
  if (mine) {
    const got = await tx(async (c) => {
      const u = await c.query("UPDATE parcels SET client_id=$2 WHERE id=$1 AND client_id IS NULL AND status='in_transit'", [mine.id, clientId]);
      if (u.rowCount) { await markAdded(c, clientId, mine.track); await audit(c, null, 'client.track_add', 'parcel', mine.track, { code: code, claimed: true }); }
      return u.rowCount;
    });
    if (got) return { ok: true, track: mine.track, in_transit: mine.filename !== SELF };
  }
  const ex = (await pool.query('SELECT client_id FROM parcels WHERE track=$1', [track])).rows[0];
  if (ex) throw new HttpError(409, 'TRACK_EXISTS', ex.client_id === clientId ? 'Этот трек-код уже есть в вашем списке' : 'Этот трек-код уже есть в базе. Если это ваш товар, напишите менеджеру');
  const branch = (await pool.query('SELECT id FROM branches WHERE active ORDER BY id LIMIT 1')).rows[0]?.id || null;
  await tx(async (c) => {
    const imp = (await c.query('INSERT INTO imports(filename,user_id,branch_id,total,ok) VALUES ($1,NULL,$2,1,1) RETURNING id', [SELF, branch])).rows[0];
    await c.query('INSERT INTO parcels(track,import_id,branch_id,client_id) VALUES ($1,$2,$3,$4)', [track, imp.id, branch, clientId]);
    await markAdded(c, clientId, track);
    await audit(c, null, 'client.track_add', 'parcel', track, { code: code });
  });
  return { ok: true, track };
}

// история клиента за 3 месяца (кабинет и клиентский бот): только выданные посылки; то, что в пути и на складе,
// клиент видит в «Мои посылки» (задачи №2 и №3 из бота доработок, 2026-12-23)
async function clientHistory(ids, limit = 60) {
  const { rows } = await pool.query(
    `SELECT p.issued_at at, p.track, ${LABEL} FROM parcels p WHERE p.client_id=ANY($1) AND p.status='issued' AND p.issued_at >= now() - interval '3 months'
      ORDER BY p.issued_at DESC, p.id DESC LIMIT $2`, [ids, limit]);
  return rows;
}

module.exports = { LABEL, STAGE, labelKey, setLabel, normTrack, SELF, addClientTrack, clientHistory };
