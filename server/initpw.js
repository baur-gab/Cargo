// Первичный пароль для клиентов, которых заводят сотрудники (приёмка, «Клиенты», импорт Excel).
// Главный администратор задаёт его в «Настройки»; в базе хранится только хеш. Клиент входит в кабинет
// по телефону и этому паролю («Действующий клиент») и сразу придумывает свой (pw_temp=true).
// Если первичный пароль не задан — как раньше: случайный пароль.
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const KEY = 'client_initial_pw_hash';

async function clientPassword(db, rounds = 10) {
  const h = (await db.query('SELECT value FROM app_settings WHERE key=$1', [KEY])).rows[0]?.value;
  if (h) return { hash: h, temp: true, plain: null };
  const plain = crypto.randomBytes(4).toString('hex');
  return { hash: bcrypt.hashSync(plain, rounds), temp: false, plain };
}
module.exports = { clientPassword, KEY };
