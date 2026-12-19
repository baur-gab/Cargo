// Нагрузка на сервер (только главный администратор): процессор, память, диск, история за сутки
// и сколько занимает распознавание фото (сканер / сверка с базой).
const express = require('express');
const os = require('os');
const fs = require('fs');
const { staff, roles } = require('./auth');

const HIST = [];            // точка раз в минуту, 24 часа
const MAX = 24 * 60;
const OCR = [];             // последние распознавания: { at, ocr_ms, db_ms }

const cpuTimes = () => os.cpus().reduce((a, c) => { const t = c.times; a.idle += t.idle; a.total += t.user + t.nice + t.sys + t.idle + t.irq; return a; }, { idle: 0, total: 0 });
let last = cpuTimes();
function cpuPercent() {
  const now = cpuTimes(), dt = now.total - last.total, di = now.idle - last.idle;
  last = now;
  return dt > 0 ? Math.round((1 - di / dt) * 1000) / 10 : 0;
}
function mem() {
  try {
    const m = Object.fromEntries(fs.readFileSync('/proc/meminfo', 'utf8').split('\n').map((l) => l.split(/:\s+/)).filter((x) => x[1]).map(([k, v]) => [k, parseInt(v, 10) * 1024]));
    if (m.MemTotal && m.MemAvailable != null) return { total: m.MemTotal, used: m.MemTotal - m.MemAvailable, swap_total: m.SwapTotal || 0, swap_used: (m.SwapTotal || 0) - (m.SwapFree || 0) };
  } catch {}
  return { total: os.totalmem(), used: os.totalmem() - os.freemem(), swap_total: 0, swap_used: 0 };
}
function disk() {
  try { const s = fs.statfsSync('/'); return { total: s.blocks * s.bsize, used: (s.blocks - s.bavail) * s.bsize }; } catch { return null; }
}
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

function sample() {
  const m = mem();
  HIST.push({ at: new Date().toISOString(), cpu: cpuPercent(), mem: pct(m.used, m.total), load: Math.round(os.loadavg()[0] * 100) / 100 });
  if (HIST.length > MAX) HIST.splice(0, HIST.length - MAX);
}
let timer = null;
function start() { if (!timer) { timer = setInterval(sample, 60e3); timer.unref(); setTimeout(sample, 5e3).unref(); } }

function ocrTiming(t) {
  if (!t) return;
  OCR.push({ at: new Date().toISOString(), ocr_ms: t.ocr_ms, db_ms: t.db_ms });
  if (OCR.length > 200) OCR.splice(0, OCR.length - 200);
}

const r = express.Router();
r.use(staff, roles('owner'));
r.get('/', async (req, res) => {
  // текущая загрузка процессора — замер за полсекунды
  const a = cpuTimes();
  await new Promise((ok) => setTimeout(ok, 500));
  const b = cpuTimes();
  const cpuNow = b.total - a.total > 0 ? Math.round((1 - (b.idle - a.idle) / (b.total - a.total)) * 1000) / 10 : 0;
  const m = mem(), d = disk(), recent = OCR.slice(-50);
  const avg = (k) => (recent.length ? Math.round(recent.reduce((s, x) => s + x[k], 0) / recent.length) : null);
  res.json({
    cpu: cpuNow, cores: os.cpus().length, cpu_model: os.cpus()[0]?.model || '', load: os.loadavg().map((x) => Math.round(x * 100) / 100),
    mem: { ...m, pct: pct(m.used, m.total) }, disk: d && { ...d, pct: pct(d.used, d.total) },
    uptime_s: Math.round(os.uptime()), app_uptime_s: Math.round(process.uptime()),
    history: HIST, ocr: { count: recent.length, avg_ocr_ms: avg('ocr_ms'), avg_db_ms: avg('db_ms'), last: OCR.slice(-10).reverse() },
  });
});

module.exports = { router: r, start, ocrTiming };
