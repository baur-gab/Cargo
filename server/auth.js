const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Секретный ключ для входа (подпись токенов). Стандартный ключ из кода виден в публичном репозитории,
// с ним любой может подделать вход главного администратора, поэтому он не используется никогда.
// Порядок: JWT_SECRET из окружения → файл data/jwt-secret (создаётся сам при первом запуске, общий для сайта и бота)
// → ключ, выведенный из DATABASE_URL (в нём пароль базы, если папка data недоступна для записи).
const DEFAULT_SECRETS = new Set(['', 'dev-secret-change-me', 'change-me', 'secret']);
const SECRET_FILE = process.env.JWT_SECRET_FILE || path.join(__dirname, '../data/jwt-secret');
function resolveSecret() {
  const env = String(process.env.JWT_SECRET || '').trim();
  if (env && !DEFAULT_SECRETS.has(env) && env.length >= 16) return { secret: env, source: 'env' };
  try {
    const s = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (s.length >= 32) return { secret: s, source: 'file' };
  } catch { /* файла ещё нет */ }
  try {
    fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
    const fd = fs.openSync(SECRET_FILE, 'wx', 0o600); // 'wx': если сайт и бот стартуют одновременно, файл создаст только один
    fs.writeSync(fd, crypto.randomBytes(48).toString('base64url'));
    fs.closeSync(fd);
  } catch (e) { if (e.code !== 'EEXIST') console.error('Не удалось создать', SECRET_FILE, e.message); }
  try {
    const s = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (s.length >= 32) return { secret: s, source: 'file' };
  } catch { /* папка недоступна */ }
  const db = String(process.env.DATABASE_URL || '');
  if (db && !/\/\/cargo:cargo@/.test(db)) return { secret: crypto.createHash('sha256').update('expo-jwt|' + db).digest('base64url'), source: 'database_url' };
  console.error('ВНИМАНИЕ: нет JWT_SECRET и не удалось сохранить ключ в data/jwt-secret — используется временный ключ до перезапуска');
  return { secret: crypto.randomBytes(48).toString('base64url'), source: 'random' };
}
const { secret: SECRET, source: SECRET_SOURCE } = resolveSecret();

const sign = (payload) => jwt.sign(payload, SECRET, { expiresIn: '12h' });

function authenticate(kind) {
  return (req, res, next) => {
    const h = req.headers.authorization || '';
    try {
      const p = jwt.verify(h.replace(/^Bearer /, ''), SECRET);
      if (p.kind !== kind) throw new Error('kind');
      req.user = p;
      next();
    } catch {
      res.status(401).json({ error: 'AUTH', message: 'Требуется вход' });
    }
  };
}

const roles = (...allowed) => (req, res, next) =>
  allowed.includes(req.user.role) ? next() : res.status(403).json({ error: 'FORBIDDEN', message: 'Недостаточно прав' });

class HttpError extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

// ---------- защита от подбора пароля ----------
// Неудачные входы считаем по логину (код клиента / телефон / логин сотрудника) и по IP.
// IP считаем только если он настоящий: запросы с 127.0.0.1 (бот, или nginx без X-Forwarded-For) по IP не ограничиваем,
// иначе одна блокировка закрыла бы вход всем сразу. Удачный вход сбрасывает счётчик логина.
const LOGIN_MAX = 8, IP_MAX = 30, WINDOW = 15 * 60e3;
const fails = new Map(); // ключ -> [время неудачных попыток]
const recent = (k, now) => (fails.get(k) || []).filter((t) => now - t < WINDOW);
const isLocal = (ip) => !ip || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
function loginKeys(scope, req, login) {
  const keys = [`${scope}:l:${String(login || '').trim().toLowerCase()}`];
  if (!isLocal(req.ip)) keys.push(`${scope}:ip:${req.ip}`);
  return keys;
}
function checkLoginLimit(scope, req, login) {
  const now = Date.now();
  for (const k of loginKeys(scope, req, login)) {
    const list = recent(k, now);
    if (list.length >= (k.includes(':ip:') ? IP_MAX : LOGIN_MAX)) {
      const mins = Math.max(1, Math.ceil((WINDOW - (now - list[0])) / 60e3));
      throw new HttpError(429, 'TOO_MANY_ATTEMPTS', `Слишком много неверных попыток входа. Попробуйте через ${mins} мин.`);
    }
  }
}
function loginFailed(scope, req, login) {
  const now = Date.now();
  for (const k of loginKeys(scope, req, login)) { const l = recent(k, now); l.push(now); fails.set(k, l); }
}
function loginOk(scope, req, login) { fails.delete(`${scope}:l:${String(login || '').trim().toLowerCase()}`); }
setInterval(() => { const now = Date.now(); for (const [k] of fails) { const l = recent(k, now); if (l.length) fails.set(k, l); else fails.delete(k); } }, 10 * 60e3).unref();

module.exports = { SECRET, SECRET_SOURCE, sign, staff: authenticate('staff'), client: authenticate('client'), roles, HttpError,
  checkLoginLimit, loginFailed, loginOk, isLocal };
