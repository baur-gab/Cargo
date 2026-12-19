const jwt = require('jsonwebtoken');
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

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

module.exports = { SECRET, sign, staff: authenticate('staff'), client: authenticate('client'), roles, HttpError };
