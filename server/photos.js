// Фото накладных: сохраняем то, что прислали на распознавание (сайт или бот), и привязываем к принятым посылкам.
// Файлы лежат на диске сервера (PHOTO_DIR, по умолчанию папка data/photos рядом с кодом), в базе — таблица photos.
// Автоудаление: только когда все посылки с фото выданы клиенту. Остальные фото хранятся, пока их не удалит главный администратор.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pool, audit } = require('./db');
const jwt = require('jsonwebtoken');
const { staff, roles, HttpError, SECRET } = require('./auth');

const DIR = process.env.PHOTO_DIR || path.join(__dirname, '../data/photos');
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

// запомнить, что распознал сканер (ошибка не мешает приёмке)
function saveOcr(photoId, out) {
  const o = { ok: !!out.ok, error: out.error || null, timing: out.timing || null, track: out.track || null, client_code: out.client_code ?? null, phone: out.phone || null,
    rows: (out.rows || []).map((x) => ({ track: x.track, client_code: x.client_code ?? null, phone: x.phone || null })) };
  pool.query('UPDATE photos SET ocr=$2 WHERE id=$1', [photoId, o]).catch((e) => console.error('OCR фото не сохранён:', e.message));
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

// фото, у которых все посылки выданы клиенту
async function cleanup() {
  const { rows } = await pool.query(`SELECT ph.id FROM photos ph
     WHERE EXISTS (SELECT 1 FROM parcels p WHERE p.photo_id=ph.id) AND NOT EXISTS (SELECT 1 FROM parcels p WHERE p.photo_id=ph.id AND p.status<>'issued')`);
  const n = await remove(rows.map((x) => x.id));
  if (n) console.log(`Фото удалено автоматически: ${n}`);
  return n;
}
function start() {
  const run = () => cleanup().catch((e) => console.error('Очистка фото:', e.message));
  setTimeout(run, 30e3); setInterval(run, 3600e3);
}

const r = express.Router();

// архив всех фото + manifest.csv/json. Ссылка одноразовая на 10 минут (обычная ссылка, чтобы браузер качал файл
// напрямую, без загрузки в память). Архив отдаём потоком без сжатия: на сервере мало памяти, а jpg и так сжаты.
r.get('/export.zip', wrap(async (req, res) => {
  let p;
  try { p = jwt.verify(String(req.query.t || ''), SECRET); } catch { throw new HttpError(401, 'AUTH', 'Ссылка устарела — нажмите «Скачать все (zip)» ещё раз'); }
  if (p.purpose !== 'photos-zip' || p.role !== 'owner') throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав');
  const { rows } = await pool.query(`SELECT ph.id,ph.file,ph.size,ph.source,ph.created_at,ph.ocr,u.full_name user_name,
      COALESCE((SELECT json_agg(json_build_object('track',p.track,'status',p.status,'client_code',c.code,'client_phone',c.phone) ORDER BY p.id)
        FROM parcels p LEFT JOIN clients c ON c.id=p.client_id WHERE p.photo_id=ph.id),'[]') parcels
     FROM photos ph LEFT JOIN users u ON u.id=ph.user_id ORDER BY ph.id`);
  const archiver = require('archiver');
  const zip = archiver('zip', { store: true });
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="expo-photos-${stamp}.zip"`);
  zip.on('warning', (e) => console.error('Архив фото:', e.message));
  zip.on('error', (e) => { console.error('Архив фото:', e.message); res.destroy(e); });
  res.on('close', () => { if (!res.writableFinished) zip.abort(); });
  zip.pipe(res);
  const items = [];
  for (const ph of rows) {
    const f = path.join(DIR, ph.file);
    const exists = fs.existsSync(f);
    const name = `photos/${ph.id}${path.extname(ph.file) || '.jpg'}`;
    if (exists) zip.file(f, { name, date: new Date(ph.created_at) });
    items.push({ id: ph.id, file: exists ? name : null, created_at: ph.created_at, source: ph.source, user: ph.user_name || null, size: ph.size,
      parcels: ph.parcels, ocr: ph.ocr || null });
  }
  const csvq = (v) => { const s = v == null ? '' : String(v); return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [['photo_id', 'file', 'created_at', 'source', 'user', 'tracks', 'client_codes', 'client_phones', 'statuses',
    'ocr_ok', 'ocr_error', 'ocr_track', 'ocr_client_code', 'ocr_phone', 'ocr_rows'].join(';')];
  for (const it of items) {
    const pc = it.parcels, o = it.ocr || {};
    lines.push([it.id, it.file, new Date(it.created_at).toISOString(), it.source, it.user,
      pc.map((x) => x.track).join(' '), pc.map((x) => x.client_code ?? '').join(' '), pc.map((x) => x.client_phone || '').join(' '), pc.map((x) => x.status).join(' '),
      it.ocr ? (o.ok ? 1 : 0) : '', o.error, o.track, o.client_code, o.phone,
      (o.rows || []).map((x) => `${x.track || ''}|${x.client_code ?? ''}|${x.phone || ''}`).join(' ')].map(csvq).join(';'));
  }
  zip.append('\ufeff' + lines.join('\r\n') + '\r\n', { name: 'manifest.csv' });
  zip.append(JSON.stringify({ exported_at: new Date().toISOString(), count: items.length,
    note: 'ocr — что распознал сканер (сохраняется с 19.12.2026, у более старых фото null); parcels — что фактически принято по фото',
    photos: items }, null, 1), { name: 'manifest.json' });
  await audit(pool, p.id, 'photo.export', 'photo', '', { photos: items.length });
  await zip.finalize();
}));

r.use(staff);

r.post('/export-link', roles('owner'), wrap(async (req, res) => {
  const t = jwt.sign({ purpose: 'photos-zip', id: req.user.id, role: req.user.role }, SECRET, { expiresIn: '10m' });
  res.json({ url: `/api/photos/export.zip?t=${encodeURIComponent(t)}` });
}));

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

module.exports = { router: r, save, saveOcr, link, cleanup, start, DIR };
