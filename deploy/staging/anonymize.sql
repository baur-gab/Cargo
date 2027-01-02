-- Обезличивание копии прода для стенда. Запускается над временной базой, к которой сайт стенда ещё не подключён:
--   psql -v ON_ERROR_STOP=1 -v pwhash=<bcrypt> -1 -f anonymize.sql
-- Остаются: коды клиентов, трек-коды, вес, суммы, даты, статусы. Убираются: имена, телефоны, пароли, Telegram, токены, свободный текст.

-- 1. Защита от новых полей: если в базе появилась текстовая колонка, которой нет в списке, копия не создаётся,
--    пока её не добавят сюда и не решат ниже, нужно ли её обезличивать.
CREATE TEMP TABLE known_cols(c text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO known_cols SELECT unnest(ARRAY[
  'app_settings.key','app_settings.value',
  'audit_log.action','audit_log.details','audit_log.entity','audit_log.entity_id',
  'branches.address','branches.name',
  'client_feedback.answer','client_feedback.source','client_feedback.text',
  'clients.first_name','clients.lang','clients.last_name','clients.password_hash','clients.phone','clients.telegram_bot',
  'clients.telegram_link_token','clients.telegram_username','clients.theme',
  'counters.name',
  'dev_tasks.author_name','dev_tasks.issue_url','dev_tasks.media_group','dev_tasks.photos','dev_tasks.status','dev_tasks.text',
  'error_log.ctx','error_log.details','error_log.fp','error_log.level','error_log.source','error_log.title',
  'imports.error_rows','imports.filename',
  'parcels.status','parcels.track',
  'payments.comment','payments.method',
  'photos.file','photos.ocr','photos.source','photos.tracks',
  'telegram_outbox.batch_id','telegram_outbox.error','telegram_outbox.status','telegram_outbox.text',
  'track_added.key','track_labels.key','track_labels.label',
  'users.full_name','users.login','users.password_hash','users.permissions','users.role',
  'weighing_history.reason','weighings.mode'
]);
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(table_name || '.' || column_name, ', ' ORDER BY table_name, column_name) INTO bad
    FROM information_schema.columns
   WHERE table_schema = 'public' AND data_type NOT IN ('integer','bigint','smallint','numeric','boolean','date','timestamp with time zone')
     AND table_name || '.' || column_name NOT IN (SELECT c FROM known_cols);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Новые колонки не описаны в deploy/staging/anonymize.sql: %', bad;
  END IF;
END $$;

-- 2. Таблицы, которые целиком не нужны (скрипт копирования их данные и не выгружает; здесь вторая страховка)
DELETE FROM telegram_outbox;
DELETE FROM staff_telegram;
DELETE FROM client_feedback;
DELETE FROM dev_tasks;
DELETE FROM error_log;
DELETE FROM audit_log;
DELETE FROM photos;           -- у посылок photo_id становится пустым (ON DELETE SET NULL)

-- 3. Клиенты и сотрудники. Префикс 799 не принадлежит ни одному мобильному оператору Казахстана.
--    Номер берётся из id, поэтому одинаковых номеров нет.
UPDATE clients SET
  first_name = 'Клиент ' || code, last_name = '',
  phone = '8 799 ' || substr(lpad(id::text, 7, '0'), 1, 3) || ' ' || substr(lpad(id::text, 7, '0'), 4, 2) || ' ' || substr(lpad(id::text, 7, '0'), 6, 2),
  password_hash = :'pwhash', pw_temp = false,
  telegram_chat_id = NULL, telegram_username = NULL, telegram_link_token = NULL, telegram_linked_at = NULL, telegram_bot = NULL;
UPDATE users SET login = 'tmp-' || id, full_name = 'Сотрудник ' || id, password_hash = :'pwhash';
UPDATE users SET login = role || '-' || id;
UPDATE users SET login = 'admin', full_name = 'Администратор стенда', active = true
 WHERE id = (SELECT min(id) FROM users WHERE role = 'owner');

-- 4. Свободный текст, куда могли вписать имя или телефон
UPDATE payments SET comment = '' WHERE comment <> '';
UPDATE weighing_history SET reason = 'правка' WHERE reason <> '';
UPDATE imports SET error_rows = '[]', filename = CASE WHEN filename = 'Кабинет клиента' THEN filename ELSE 'импорт-' || id || '.xlsx' END;
UPDATE track_labels SET label = 'Посылка';

-- 5. Настройки: оставляем только безопасные, остальное (токены, чаты, пароли) удаляем
DELETE FROM app_settings WHERE key !~ '^(migr_|tariff_|cab_|receive_|reminder|report_enabled$|report_time$|backup_keep$|no_overpay_since$|dev_errors_since$)';
INSERT INTO app_settings(key,value) VALUES ('client_initial_pw_hash', :'pwhash') ON CONFLICT (key) DO UPDATE SET value = excluded.value;
