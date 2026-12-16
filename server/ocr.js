// Адаптер сервиса распознавания накладных (цифры под штрих-кодом + код EXPO).
// Следующий этап: подключить реальный движок. Контракт ответа остаётся прежним.
async function recognize(file) {
  if (!file) return { ok: false, error: 'NO_IMAGE', message: 'Фото не получено' };
  return { ok: false, error: 'OCR_NOT_CONFIGURED', message: 'Сервис распознавания ещё не подключён. Введите коды вручную.' };
}
module.exports = { recognize };
