// Единый формат телефона в базе: «8 7XX XXX XX XX» (решение владельца 2026-12-23).
// normPhone — только цифры, 11 знаков с 8 в начале (для сравнения); fmtPhone — как храним и показываем.
const normPhone = (s) => {
  let d = String(s ?? '').replace(/\D/g, '');
  if (d.length === 11 && (d[0] === '7' || d[0] === '8')) d = '8' + d.slice(1);
  else if (d.length === 10) d = '8' + d;
  return d;
};
const fmtPhone = (s) => {
  const d = normPhone(s);
  return /^8\d{10}$/.test(d) ? `${d[0]} ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7, 9)} ${d.slice(9)}` : String(s ?? '').trim();
};
module.exports = { normPhone, fmtPhone };
