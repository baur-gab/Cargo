// Фото накладных: сохраняем то, что прислали на распознавание (сайт или бот), и привязываем к принятым посылкам.
// Файлы лежат на диске сервера (PHOTO_DIR, по умолчанию папка data/photos рядом с кодом), в базе — таблица photos.
// Автоудаление: когда все посылки с фото выданы клиенту; фото без принятых посылок — через UNLINKED_DAYS дней.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pool, audit } = require('./db');
const { staff, roles, HttpError } = require('./auth');

const DIR = process.env.PHOTO_DIR || path.join(__dirname, '../data/photos');
const UNLINKED_DAYS = 7;
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// сохранить фото; ошибка сохранения не должна мешать распознаванию и приёмке
async function save(file, userId, source = 'site') {
  if (!file?.buffer?.length) return null;
  try {
    const d = new Date(), sub = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const ext = /png/.test(file.mimetype || '') ? '.png' : /webp/.test(file.mimetype || '') ? '.webp' : '.jpg';
    const name = `${sub}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
    await fs.promises.mkdir(path.join(DIR, sub), { recursive: true });
    await fs.promises.writeFile(path.join(DIR, name), file.buffer);
    const { rows } = await pool.query('INSERT INTO photos(file,size,source,user_id) VALUES ($1,$2,$3,$4) RETURNING id', [name, file.buffer.length, source, userId]);
    return rows[0].id;
  } catch (e) {
    console.error('Фото не сохранено:', e.message);
    return null;
  }
}

// привязать фото к принятой посылке
async function link(q, photoId, parcelId, track) {
  if (!photoId) return;
  const ok = await q.query('UPDATE photos SET tracks=array_append(tracks,$2) WHERE id=$1 AND NOT ($2=ANY(tracks)) RETURNING id', [photoId, track]);
  const exists = ok.rows[0] || (await q.query('SELECT id FROM photos WHERE id=$1', [photoId])).rows[0];
  if (exists) await q.query('UPDATE parcels SET photo_id=$2 WHERE id=$1', [parcelId, photoId]);
}

async function remove(ids) {
  if (!ids.length) return 0;
  const { rows } = await pool.query('DELETE FROM photos WHERE id=ANY($1) RETURNING file', [ids]);
  for (const r of rows) await fs.promises.unlink(path.join(DIR, r.file)).catch(() => {});
  return rows.length;
}

// фото, у которых все посылки выданы, и старые фото без принятых посылок
async function cleanup() {
  const { rows } = await pool.query(`SELECT ph.id FROM photos ph
     WHERE (EXISTS (SELECT 1 FROM parcels p WHERE p.photo_id=ph.id) AND NOT EXISTS (SELECT 1 FROM parcels p WHERE p.photo_id=ph.id AND p.status<>'issued'))
        OR (NOT EXISTS (SELECT 1 FROM parcels p WHERE p.photo_id=ph.id) AND ph.created_at < now() - make_interval(days => $1))`, [UNLINKED_DAYS]);
  const n = await remove(rows.map((x) => x.id));
  if (n) console.log(`Фото удалено автоматически: ${n}`);
  return n;
}
function start() {
  const run = () => cleanup().catch((e) => console.error('Очистка фото:', e.message));
  setTimeout(run, 30e3); setInterval(run, 3600e3);
}

const r = express.Router();
r.use(staff);

// сам файл: главный администратор и администратор филиала (из истории трека)
r.get('/:id/file', roles('owner', 'branch_admin'), wrap(async (req, res) => {
  const ph = (await pool.query('SELECT file FROM photos WHERE id=$1', [Number(req.params.id) || 0])).rows[0];
  if (!ph) throw new HttpError(404, 'NOT_FOUND', 'Фото не найдено');
  const f = path.join(DIR, ph.file);
  if (!fs.existsSync(f)) throw new HttpError(404, 'NOT_FOUND', 'Файл фото не найден');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(f);
}));

// галерея — только главный администратор
r.get('/', roles('owner'), wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().toUpperCase();
  const limit = Math.min(Number(req.query.limit) || 60, 200), offset = Number(req.query.offset) || 0;
  const { rows } = await pool.query(`SELECT ph.id,ph.size,ph.source,ph.created_at,u.full_name user_name,
      COALESCE((SELECT json_agg(json_build_object('track',p.track,'status',p.status,'code',c.code) ORDER BY p.id) FROM parcels p LEFT JOIN clients c ON c.id=p.client_id WHERE p.photo_id=ph.id),'[]') parcels
     FROM photos ph LEFT JOIN users u ON u.id=ph.user_id
    WHERE ($1='' OR EXISTS (SELECT 1 FROM parcels p LEFT JOIN clients c ON c.id=p.client_id WHERE p.photo_id=ph.id AND (p.track LIKE '%'||$1||'%' OR c.code::text=$1)))
    ORDER BY ph.id DESC LIMIT $2 OFFSET $3`, [q, limit, offset]);
  const t = (await pool.query('SELECT count(*)::int n, COALESCE(sum(size),0)::bigint bytes FROM photos')).rows[0];
  res.json({ photos: rows, total: t.n, bytes: Number(t.bytes) });
}));

r.delete('/', roles('owner'), wrap(async (req, res) => {
  let ids;
  if (req.body?.all === true) ids = (await pool.query('SELECT id FROM photos')).rows.map((x) => x.id);
  else ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean);
  if (!ids.length) throw new HttpError(400, 'VALIDATION', 'Не выбрано ни одного фото');
  const n = await remove(ids);
  await audit(pool, req.user.id, 'photo.delete', 'photo', '', { deleted: n, all: req.body?.all === true });
  res.json({ deleted: n });
}));

module.exports = { router: r, save, link, cleanup, start, DIR };
