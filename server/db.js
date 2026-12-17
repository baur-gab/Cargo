const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgres://cargo:cargo@localhost:5432/cargo' });

async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

async function audit(q, userId, action, entity, entityId, details = {}) {
  await q.query('INSERT INTO audit_log(user_id,action,entity,entity_id,details) VALUES ($1,$2,$3,$4,$5)',
    [userId, action, entity, String(entityId ?? ''), details]);
}

async function init() {
  await pool.query(fs.readFileSync(path.join(__dirname, '../db/schema.sql'), 'utf8'));
  const { rows } = await pool.query('SELECT count(*)::int n FROM users');
  if (rows[0].n === 0) {
    const login = process.env.ADMIN_LOGIN || 'admin';
    const pass = process.env.ADMIN_PASSWORD || 'admin123';
    await pool.query("INSERT INTO users(login,password_hash,full_name,role) VALUES ($1,$2,'Главный администратор','owner')",
      [login, bcrypt.hashSync(pass, 10)]);
    const b = await pool.query("INSERT INTO branches(name,address) VALUES ('Expo Cargo','') RETURNING id");
    console.log(`Создан главный администратор: ${login} / ${pass} (смените пароль). Филиал: Expo Cargo (#${b.rows[0].id})`);
  }
}

module.exports = { pool, tx, audit, init };
