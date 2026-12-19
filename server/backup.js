// Резервная копия базы: раз в сутки (пока компьютер включён) pg_dump в папку backups, хранятся последние N копий.
// Если компьютер был выключен, копия делается при следующем запуске, когда последней больше суток.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { pool } = require('./db');

const ROOT = path.resolve(__dirname, '../../..'); // папка Cargo
const PG_DUMP = process.env.PG_DUMP || path.join(ROOT, 'tools/pgsql/bin', process.platform === 'win32' ? 'pg_dump.exe' : 'pg_dump');
const DIR = process.env.BACKUP_DIR || path.join(ROOT, 'backups');
const DB = process.env.DATABASE_URL || 'postgres://cargo:cargo@localhost:5432/cargo';
let running = null;

async function keepN() {
  const v = (await pool.query("SELECT value FROM app_settings WHERE key='backup_keep'")).rows[0]?.value;
  return Math.max(3, Math.min(365, Number(v) || 30));
}
function list() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter((f) => /^cargo-.*\.dump$/.test(f))
    .map((f) => { const s = fs.statSync(path.join(DIR, f)); return { name: f, size: s.size, at: s.mtime }; })
    .sort((a, b) => b.at - a.at);
}
function make(reason = 'auto') {
  if (running) return running;
  running = (async () => {
    if (!fs.existsSync(PG_DUMP)) throw new Error('Не найдена программа pg_dump: ' + PG_DUMP);
    fs.mkdirSync(DIR, { recursive: true });
    const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
    const name = `cargo-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.dump`;
    const tmp = path.join(DIR, name + '.part');
    await new Promise((ok, fail) => execFile(PG_DUMP, ['--format=custom', '--no-owner', `--file=${tmp}`, `--dbname=${DB}`], { timeout: 10 * 60000, windowsHide: true },
      (e, so, se) => (e ? fail(new Error(String(se || e.message).trim())) : ok())));
    fs.renameSync(tmp, path.join(DIR, name));
    const n = await keepN();
    for (const f of list().slice(n)) fs.unlinkSync(path.join(DIR, f.name));
    await pool.query("INSERT INTO app_settings(key,value) VALUES ('backup_last',$1) ON CONFLICT (key) DO UPDATE SET value=$1", [new Date().toISOString()]);
    await pool.query("DELETE FROM app_settings WHERE key='backup_error'");
    await pool.query("INSERT INTO audit_log(user_id,action,entity,entity_id,details) VALUES (NULL,'backup.create','backup',$1,$2)", [name, { reason }]);
    console.log('Резервная копия базы:', path.join(DIR, name));
    return name;
  })().finally(() => { running = null; });
  return running;
}
function start() {
  const tick = async () => {
    try {
      const last = list()[0];
      if (!last || Date.now() - last.at > 24 * 3600e3) await make('auto');
    } catch (e) {
      console.error('Резервная копия не сделана:', e.message);
      require('./errors').log({ source: 'backup', title: `Резервная копия базы не сделана: ${e.message}`, details: e.stack });
      await pool.query("INSERT INTO app_settings(key,value) VALUES ('backup_error',$1) ON CONFLICT (key) DO UPDATE SET value=$1", [`${new Date().toISOString()} ${e.message}`]).catch(() => {});
    }
  };
  setTimeout(tick, 20000); // через 20 с после запуска, потом раз в час проверяем
  setInterval(tick, 3600e3).unref();
}
module.exports = { start, make, list, DIR };
