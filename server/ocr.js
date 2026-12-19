// Адаптер сервиса распознавания накладных (цифры под штрих-кодом + код EXPO).
// Сам распознаватель — Python-сервис в папке scanner/ (scanner/service.py).
const SCANNER_URL = (process.env.SCANNER_URL || 'http://127.0.0.1:8100').replace(/\/+$/, '');

async function recognize(file) {
  if (!file) return { ok: false, error: 'NO_IMAGE', message: 'Фото не получено' };
  let data;
  try {
    const fd = new FormData();
    fd.append('file', new Blob([file.buffer], { type: file.mimetype || 'image/jpeg' }), file.originalname || 'photo.jpg');
    const res = await fetch(`${SCANNER_URL}/scan`, { method: 'POST', body: fd, signal: AbortSignal.timeout(120000) });
    data = await res.json();
    if (!res.ok) console.error('Сканер: ошибка распознавания:', data?.error || res.status);
    if (!res.ok) return { ok: false, error: 'OCR_FAILED', message: 'Не удалось распознать фото. Введите коды вручную.', detail: String(data?.error || res.status).slice(0, 500) };
  } catch (e) {
    return { ok: false, error: 'OCR_UNAVAILABLE', detail: e.message, message: 'Сервис распознавания не запущен. Введите коды вручную.' };
  }
  const rows = (data.rows || []).map((r) => ({
    track: String(r.barcode || '').replace(/\s+/g, '').toUpperCase(),
    client_code: r.expo_code ? String(Number(r.expo_code)) : '',
    expo: r.expo_raw || '',
    phone: r.phone || '',
    status: r.status === 'ok' ? 'ok' : 'check',
    note: r.note || '',
  })).filter((r) => r.track || r.client_code);
  if (!rows.length) return { ok: false, error: 'NOTHING_FOUND', message: 'На фото не найдено ни штрих-кода, ни кода EXPO. Переснимите ближе или введите вручную.', rows: [] };
  const best = rows.find((r) => r.track && r.client_code) || rows[0];
  return { ok: true, track: best.track, client_code: best.client_code, status: best.status, note: best.note, rows };
}
module.exports = { recognize };
