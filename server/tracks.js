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
  // трек уже есть в базе «В пути» и ничей — клиент забирает его. Неважно, откуда он взялся: файл из Китая, ручной ввод
  // или его раньше добавлял клиент, которого потом удалили (задача №11). Точное совпадение важнее, чем без/с буквами в начале
  const key = track.replace(/^[A-Z]{1,3}/, '');
  const free = (await pool.query(
    `SELECT id,track FROM parcels WHERE client_id IS NULL AND status='in_transit'
       AND (track=$1 OR ($2 AND regexp_replace(track,'^[A-Z]{1,3}','')=$3))`, [track, key.length >= 8, key])).rows;
  const mine = free.find((x) => x.track === track) || (free.length === 1 ? free[0] : null);
  if (mine) {
    const got = await tx(async (c) => {
      const u = await c.query("UPDATE parcels SET client_id=$2 WHERE id=$1 AND client_id IS NULL AND status='in_transit'", [mine.id, clientId]);
      if (u.rowCount) await audit(c, null, 'client.track_add', 'parcel', mine.track, { code: code, claimed: true });
      return u.rowCount;
    });
    if (got) return { ok: true, track: mine.track, in_transit: true };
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

// история клиента за 3 месяца (кабинет и клиентский бот): только выданные посылки; то, что в пути и на складе,
// клиент видит в «Мои посылки» (задачи №2 и №3 из бота доработок, 2026-12-23)
async function clientHistory(ids, limit = 60) {
  const { rows } = await pool.query(
    `SELECT issued_at at, track FROM parcels WHERE client_id=ANY($1) AND status='issued' AND issued_at >= now() - interval '3 months'
      ORDER BY issued_at DESC, id DESC LIMIT $2`, [ids, limit]);
  return rows;
}

module.exports = { normTrack, SELF, addClientTrack, clientHistory };
