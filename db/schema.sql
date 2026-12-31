CREATE TABLE IF NOT EXISTS branches (
  id serial PRIMARY KEY,
  name text NOT NULL,
  address text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  login text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  full_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','branch_admin','warehouse')),
  branch_id int REFERENCES branches(id),
  permissions jsonb NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS counters (
  name text PRIMARY KEY,
  last_value bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS clients (
  id serial PRIMARY KEY,
  code int NOT NULL UNIQUE,
  first_name text NOT NULL,
  last_name text NOT NULL,
  phone text NOT NULL,
  password_hash text NOT NULL,
  branch_id int REFERENCES branches(id),
  telegram_chat_id bigint,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clients_phone_idx ON clients(phone);

CREATE TABLE IF NOT EXISTS imports (
  id serial PRIMARY KEY,
  filename text NOT NULL,
  user_id int REFERENCES users(id),
  branch_id int REFERENCES branches(id),
  total int NOT NULL DEFAULT 0,
  ok int NOT NULL DEFAULT 0,
  duplicates int NOT NULL DEFAULT 0,
  errors int NOT NULL DEFAULT 0,
  error_rows jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS weighings (
  id serial PRIMARY KEY,
  client_id int NOT NULL REFERENCES clients(id),
  branch_id int NOT NULL REFERENCES branches(id),
  group_id int,
  mode text NOT NULL CHECK (mode IN ('single','batch')),
  items_count int NOT NULL,
  weight_kg numeric(10,3) NOT NULL CHECK (weight_kg > 0),
  user_id int REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS weighing_history (
  id serial PRIMARY KEY,
  weighing_id int NOT NULL REFERENCES weighings(id),
  old_weight numeric(10,3) NOT NULL,
  new_weight numeric(10,3) NOT NULL,
  reason text NOT NULL DEFAULT '',
  user_id int REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS issues (
  id serial PRIMARY KEY,
  client_id int NOT NULL REFERENCES clients(id),
  branch_id int NOT NULL REFERENCES branches(id),
  user_id int REFERENCES users(id),
  expected int NOT NULL,
  scanned int NOT NULL,
  override_by int REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- пакеты при выдаче: число и сумма (начисление клиенту, как вес)
ALTER TABLE issues ADD COLUMN IF NOT EXISTS bags int NOT NULL DEFAULT 0;
ALTER TABLE issues ADD COLUMN IF NOT EXISTS bag_fee numeric(12,2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS parcels (
  id serial PRIMARY KEY,
  track text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'in_transit' CHECK (status IN ('in_transit','on_stock','issued')),
  import_id int REFERENCES imports(id),
  branch_id int REFERENCES branches(id),
  client_id int REFERENCES clients(id),
  shipped_at timestamptz NOT NULL DEFAULT now(),
  received_at timestamptz,
  received_by int REFERENCES users(id),
  weighing_id int REFERENCES weighings(id),
  issue_id int REFERENCES issues(id),
  issued_at timestamptz,
  issued_by int REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS parcels_client_idx ON parcels(client_id);
CREATE INDEX IF NOT EXISTS parcels_status_idx ON parcels(status, branch_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  user_id int REFERENCES users(id),
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_entity_idx ON audit_log(entity, entity_id);
CREATE INDEX IF NOT EXISTS audit_created_idx ON audit_log(created_at DESC);

-- Telegram-бот приёмки: чат сотрудника, вошедшего в бот своим логином и паролем сайта
CREATE TABLE IF NOT EXISTS staff_telegram (
  chat_id bigint PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch_id int REFERENCES branches(id),
  linked_at timestamptz NOT NULL DEFAULT now()
);

-- Telegram клиентов: одноразовая ссылка для привязки и отметка «уже сообщили о посылке»
ALTER TABLE clients ADD COLUMN IF NOT EXISTS telegram_link_token text;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS telegram_username text;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS telegram_linked_at timestamptz;
ALTER TABLE parcels ADD COLUMN IF NOT EXISTS tg_notified_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS clients_tg_token_idx ON clients(telegram_link_token);

-- общие настройки (например, имя Telegram-бота, которое бот записывает при запуске)
CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value text NOT NULL
);

-- очередь сообщений клиентам в Telegram: сайт кладёт, бот отправляет
CREATE TABLE IF NOT EXISTS telegram_outbox (
  id bigserial PRIMARY KEY,
  batch_id text NOT NULL,
  client_id int REFERENCES clients(id) ON DELETE CASCADE,
  chat_id bigint NOT NULL,
  text text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  error text,
  user_id int REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS tg_outbox_pending_idx ON telegram_outbox(status, id);
CREATE INDEX IF NOT EXISTS tg_outbox_batch_idx ON telegram_outbox(batch_id);

-- Финансы: сумма за взвешивание считается по тарифу на момент взвешивания (тариф хранится в app_settings.tariff_per_kg, тенге)
ALTER TABLE weighings ADD COLUMN IF NOT EXISTS price_per_kg numeric(12,2);
ALTER TABLE weighings ADD COLUMN IF NOT EXISTS amount numeric(14,2);
CREATE TABLE IF NOT EXISTS payments (
  id serial PRIMARY KEY,
  client_id int NOT NULL REFERENCES clients(id),
  branch_id int REFERENCES branches(id),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL DEFAULT 'cash',
  comment text NOT NULL DEFAULT '',
  issue_id int REFERENCES issues(id),
  user_id int REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_client_idx ON payments(client_id);
-- напоминание клиенту: после скольких дней на складе уже напомнили об этой посылке (0 — ещё не напоминали)
ALTER TABLE parcels ADD COLUMN IF NOT EXISTS reminded_days int NOT NULL DEFAULT 0;

INSERT INTO counters(name,last_value) VALUES ('client_code',1000) ON CONFLICT DO NOTHING;
-- фамилия клиента больше не используется (только имя); столбец оставлен для старых данных
ALTER TABLE clients ALTER COLUMN last_name SET DEFAULT '';

-- пока один филиал: «Expo Cargo AST» (переименовываем стандартный «Астана №1», если его не переименовали вручную)
UPDATE branches SET name='Expo Cargo AST' WHERE name='Астана №1' AND (SELECT count(*) FROM branches)=1;
-- название бренда: «Expo Cargo» → «Expo Cargo AST» (2026-12-22)
UPDATE branches SET name='Expo Cargo AST' WHERE name='Expo Cargo';

-- фото накладных при приёмке: файл на диске сервера, здесь — запись о нём.
-- Фото удаляется само, когда все посылки с него выданы клиенту; главный администратор видит галерею и может удалить любые фото.
CREATE TABLE IF NOT EXISTS photos (
  id serial PRIMARY KEY,
  file text NOT NULL,
  size int NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'site',
  tracks text[] NOT NULL DEFAULT '{}',
  user_id int REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE parcels ADD COLUMN IF NOT EXISTS photo_id int REFERENCES photos(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS parcels_photo_idx ON parcels(photo_id);
-- быстрый поиск при распознавании фото: трек без букв в начале (сканер прочитал 5553… вместо JT5553…)
-- и клиент по последним 10 цифрам телефона (телефоны в базе записаны по-разному: 8 701…, +7 701…)
CREATE INDEX IF NOT EXISTS parcels_track_digits_idx ON parcels ((regexp_replace(track, '^[A-Z]{1,3}', '')));
CREATE INDEX IF NOT EXISTS parcels_track_pat_idx ON parcels (track text_pattern_ops);
CREATE INDEX IF NOT EXISTS parcels_track_rev_idx ON parcels (reverse(track) text_pattern_ops);
CREATE INDEX IF NOT EXISTS clients_phone10_idx ON clients ((right(regexp_replace(phone, '\D', '', 'g'), 10)));
-- что распознал сканер по этому фото (для выгрузки архивом и настройки сканера)
ALTER TABLE photos ADD COLUMN IF NOT EXISTS ocr jsonb;
-- через какого бота клиент подключил Telegram: NULL/'main' — общий бот, 'client' — отдельный бот для клиентов
ALTER TABLE clients ADD COLUMN IF NOT EXISTS telegram_bot text;

-- трек-коды без лишних символов (пробелы, невидимые символы из Excel): приводим к A-Z 0-9 -, если такой трек ещё не занят
WITH x AS (
  SELECT DISTINCT ON (n) id, n FROM (SELECT id, track, upper(regexp_replace(track, '[^A-Za-z0-9-]', '', 'g')) n FROM parcels) t
   WHERE track <> n AND n <> '' ORDER BY n, id)
UPDATE parcels p SET track = x.n FROM x WHERE p.id = x.id AND NOT EXISTS (SELECT 1 FROM parcels q WHERE q.track = x.n);

-- журнал ошибок системы: одинаковые ошибки (один отпечаток fp) копятся в одной строке со счётчиком
CREATE TABLE IF NOT EXISTS error_log (
  id serial PRIMARY KEY,
  fp text NOT NULL,
  source text NOT NULL,            -- site | browser | bot | scanner | backup
  level text NOT NULL DEFAULT 'error',
  title text NOT NULL,
  details text,
  ctx jsonb,
  count int NOT NULL DEFAULT 1,
  first_at timestamptz NOT NULL DEFAULT now(),
  last_at timestamptz NOT NULL DEFAULT now(),
  notified_at timestamptz,
  notified_count int NOT NULL DEFAULT 0,
  resolved_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS error_log_open_fp ON error_log(fp) WHERE resolved_at IS NULL;

-- 19.12.2026: владелец попросил снова включить автосоздание клиента при приёмке. Разовая миграция:
-- включаем один раз (по метке), дальше настройку можно выключить в «Настройки», и при перезапуске она не перезапишется
WITH m AS (INSERT INTO app_settings(key,value) VALUES ('migr_auto_create_on_20261219','1') ON CONFLICT (key) DO NOTHING RETURNING 1)
INSERT INTO app_settings(key,value) SELECT 'receive_auto_create','1' FROM m ON CONFLICT (key) DO UPDATE SET value='1';

-- 19.12.2026: владелец попросил дать пользователю Baur права главного администратора. Разовая миграция:
-- срабатывает, только если такой пользователь ровно один (по логину или имени Baur/Баур); после этого ставится метка.
DO $$
DECLARE n int; uid int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_settings WHERE key='migr_baur_owner_20261219') THEN
    SELECT count(*), min(id) INTO n, uid FROM users
     WHERE active AND (lower(login) ~ '^(baur|баур)' OR lower(trim(full_name)) ~ '^(baur|баур)');
    IF n = 1 THEN
      UPDATE users SET role='owner', branch_id=NULL WHERE id=uid AND role<>'owner';
      INSERT INTO audit_log(user_id,action,entity,entity_id,details) VALUES (NULL,'user.update','user',uid::text,'{"role":"owner"}');
      INSERT INTO app_settings(key,value) VALUES ('migr_baur_owner_20261219', uid::text);
    END IF;
  END IF;
END $$;

-- 19.12.2026: ложная посылка 818033253337 (это телефон отправителя с наклейки Yunda, сканер принял его за трек
-- и бот принял на EXPO744). Удаляем, только если она на складе, не взвешена, не выдана и не из импорта.
WITH d AS (DELETE FROM parcels WHERE track='818033253337' AND status='on_stock' AND weighing_id IS NULL AND issue_id IS NULL AND import_id IS NULL
             AND client_id IN (SELECT id FROM clients WHERE code=744) RETURNING track)
INSERT INTO audit_log(user_id,action,entity,entity_id,details) SELECT NULL,'parcel.correct','parcel',track,'{"deleted":true,"reason":"телефон отправителя распознан как трек"}' FROM d;

-- 19.12.2026: ложная посылка 7469428750036 — обрезанное чтение трека 777469428750036 с той же наклейки ZTO,
-- бот принял её на EXPO95. Удаляем, только если она на складе, не взвешена, не выдана, не из импорта и полный трек есть в базе.
WITH d AS (DELETE FROM parcels WHERE track='7469428750036' AND status='on_stock' AND weighing_id IS NULL AND issue_id IS NULL AND import_id IS NULL
             AND client_id IN (SELECT id FROM clients WHERE code=95) AND EXISTS (SELECT 1 FROM parcels WHERE track='777469428750036') RETURNING track)
INSERT INTO audit_log(user_id,action,entity,entity_id,details) SELECT NULL,'parcel.delete','parcel',track,'{"status":"on_stock","client_code":95,"reason":"обрезанное чтение трека 777469428750036"}' FROM d;

-- 19.12.2026: трек JT5553564540467 (EXPO140) записан без букв — штрих-код перечёркнут маркером, сканер взял цифры из текста.
-- Возвращаем буквы: пустую запись «в пути» из импорта с тем же треком убираем, приёмку переименовываем.
DELETE FROM parcels WHERE track='JT5553564540467' AND status='in_transit' AND client_id IS NULL AND weighing_id IS NULL
   AND EXISTS (SELECT 1 FROM parcels WHERE track='5553564540467');
WITH u AS (UPDATE parcels SET track='JT5553564540467' WHERE track='5553564540467'
             AND NOT EXISTS (SELECT 1 FROM parcels WHERE track='JT5553564540467') RETURNING track)
INSERT INTO audit_log(user_id,action,entity,entity_id,details) SELECT NULL,'parcel.correct','parcel',track,'{"status":"on_stock","reason":"трек был записан без букв (5553564540467)"}' FROM u;

-- предложения клиентов из Telegram-бота; бот сотрудников пересылает их владельцу (чат из вкладки «Ошибки»)
CREATE TABLE IF NOT EXISTS client_feedback (
  id serial PRIMARY KEY,
  client_id int REFERENCES clients(id) ON DELETE SET NULL,
  chat_id bigint,
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
-- «Отзывы и предложения» в кабинете клиента: откуда пришло и ответ администратора
ALTER TABLE client_feedback ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'bot';
ALTER TABLE client_feedback ADD COLUMN IF NOT EXISTS answer text;
ALTER TABLE client_feedback ADD COLUMN IF NOT EXISTS answered_at timestamptz;
ALTER TABLE client_feedback ADD COLUMN IF NOT EXISTS answered_by int REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS client_feedback_client_idx ON client_feedback(client_id);

-- данные кабинета клиента от владельца (2026-12-20), один раз; дальше меняются в «Настройки» → «Личный кабинет клиента»
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_settings WHERE key='migr_cab_data_20261220') THEN
    INSERT INTO app_settings(key,value) VALUES
      ('cab_china_address', E'收件人: 砂EXPO {код}\n电话：15147091119\n广东省广州市白云区江高镇南岗三元南路62号安托仓储7号仓1119- 砂EXPO {код}库房 {телефон}'),
      ('cab_wh_address', 'г. Астана, ул. Туркестана, дом 34Б'),
      ('cab_wh_map', 'https://go.2gis.com/XD3jD'),
      ('migr_cab_data_20261220', '1')
    ON CONFLICT (key) DO UPDATE SET value=excluded.value;
  END IF;
END $$;

-- старые выдачи, где скидку за наличные записало долгом (владелец 2026-12-20: «клиент в долгу не остаётся», закрыть скидкой), один раз.
-- Берутся клиенты, у которых есть оплата при выдаче, а по выданным товарам остался долг; долг закрывается строкой «скидка» на их последнюю выдачу с оплатой.
DO $$ DECLARE r record; v_n int := 0; v_s numeric := 0; BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_settings WHERE key='migr_old_disc_20261220') THEN
    FOR r IN
      WITH t AS (SELECT COALESCE((SELECT value::numeric FROM app_settings WHERE key='tariff_per_kg'),0) tr),
        wa AS (SELECT w.id, w.client_id, COALESCE(w.amount, round(w.weight_kg*(SELECT tr FROM t))) amt, (SELECT count(*) FROM parcels p WHERE p.weighing_id=w.id) n FROM weighings w),
        ch AS (SELECT wa.client_id, wa.amt/wa.n amt FROM wa JOIN parcels p ON p.weighing_id=wa.id WHERE wa.n>0 AND p.status='issued'
               UNION ALL SELECT client_id, amt FROM wa WHERE n=0),
        cs AS (SELECT client_id, sum(amt) s FROM ch GROUP BY client_id),
        pa AS (SELECT client_id, sum(amount) s FROM payments GROUP BY client_id)
      SELECT cs.client_id, round(cs.s - COALESCE(pa.s,0)) debt,
             (SELECT x.issue_id FROM payments x WHERE x.client_id=cs.client_id AND x.issue_id IS NOT NULL AND x.method<>'discount' ORDER BY x.id DESC LIMIT 1) iss
        FROM cs LEFT JOIN pa ON pa.client_id=cs.client_id
       WHERE round(cs.s - COALESCE(pa.s,0)) >= 1
         AND EXISTS (SELECT 1 FROM payments x WHERE x.client_id=cs.client_id AND x.issue_id IS NOT NULL AND x.method<>'discount')
    LOOP
      INSERT INTO payments(client_id,branch_id,amount,method,comment,issue_id)
        SELECT r.client_id, i.branch_id, r.debt, 'discount', 'скидка: исправление старых выдач', r.iss FROM issues i WHERE i.id=r.iss;
      INSERT INTO audit_log(action,entity,entity_id,details)
        VALUES ('finance.discount','client',r.client_id::text, jsonb_build_object('amount',r.debt,'issue_id',r.iss,'old_fix',true,'payment_id',currval('payments_id_seq')));
      v_n := v_n + 1; v_s := v_s + r.debt;
    END LOOP;
    INSERT INTO app_settings(key,value) VALUES ('migr_old_disc_20261220', v_n || ' клиентов, ' || v_s || ' тг');
  END IF;
END $$;

-- каждый запуск: треки «Ожидается» (клиент добавил сам), которые в файле из Китая записаны иначе (с буквами JT/YT/SF… или без них),
-- привязываются к товару из файла и становятся «В пути» (то же делает загрузка файла). Только при однозначном совпадении.
WITH m AS (
  SELECT s.id sid, s.client_id cid, min(x.id) xid
    FROM parcels s JOIN imports si ON si.id=s.import_id AND si.filename='Кабинет клиента'
    JOIN parcels x ON regexp_replace(x.track,'^[A-Z]{1,3}','')=regexp_replace(s.track,'^[A-Z]{1,3}','') AND x.id<>s.id
    JOIN imports xi ON xi.id=x.import_id AND xi.filename<>'Кабинет клиента'
   WHERE s.status='in_transit' AND s.client_id IS NOT NULL AND x.status='in_transit' AND x.client_id IS NULL
     AND length(regexp_replace(s.track,'^[A-Z]{1,3}',''))>=8
   GROUP BY s.id, s.client_id HAVING count(*)=1),
 u AS (UPDATE parcels x SET client_id=m.cid FROM m WHERE x.id=m.xid RETURNING x.track),
 d AS (DELETE FROM parcels s USING m WHERE s.id=m.sid RETURNING s.import_id),
 di AS (DELETE FROM imports i WHERE i.id IN (SELECT import_id FROM d) AND i.filename='Кабинет клиента')
SELECT track FROM u;

-- 2026-12-23: единый формат телефонов «8 7XX XXX XX XX» (решение владельца). Каждый запуск приводит к нему все номера,
-- которые распознаются как 11-значный номер (с +7/7/8 в начале или 10 цифр без кода). Остальные не трогаем.
UPDATE clients c SET phone = substr(d,1,1)||' '||substr(d,2,3)||' '||substr(d,5,3)||' '||substr(d,8,2)||' '||substr(d,10,2)
  FROM (SELECT id, CASE WHEN length(x)=11 AND left(x,1) IN ('7','8') THEN '8'||substr(x,2) WHEN length(x)=10 THEN '8'||x END d
          FROM (SELECT id, regexp_replace(phone,'\D','','g') x FROM clients) q) n
 WHERE n.id=c.id AND n.d IS NOT NULL
   AND c.phone <> substr(d,1,1)||' '||substr(d,2,3)||' '||substr(d,5,3)||' '||substr(d,8,2)||' '||substr(d,10,2);

-- 2026-12-23: временный пароль из 4 цифр (выдаёт бот). После входа с ним кабинет сразу просит придумать новый.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS pw_temp boolean NOT NULL DEFAULT false;

-- 2026-12-23: тема кабинета клиента (light/dark) хранится в профиле, одна на всех устройствах
ALTER TABLE clients ADD COLUMN IF NOT EXISTS theme text;
-- язык кабинета клиента: ru или kk (NULL — ещё не выбирал)
ALTER TABLE clients ADD COLUMN IF NOT EXISTS lang text;

-- бот доработок: баги и идеи тестировщика, владелец подтверждает, подтверждённые уходят в приватный GitHub
CREATE TABLE IF NOT EXISTS dev_tasks (
  id serial PRIMARY KEY,
  author_chat bigint NOT NULL,
  author_name text NOT NULL DEFAULT '',
  text text NOT NULL DEFAULT '',
  photos text[] NOT NULL DEFAULT '{}',
  media_group text,
  status text NOT NULL DEFAULT 'new',      -- new / approved / rejected / done
  notified boolean NOT NULL DEFAULT false,
  owner_msg_id bigint,
  issue_number int,
  issue_url text,
  decided_at timestamptz,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ошибки системы → «Бот доработок»: каждая новая ошибка становится задачей с кнопками «В работу» / «Отклонить».
-- Старые ошибки из журнала не присылаем: только те, что случились после включения
ALTER TABLE dev_tasks ADD COLUMN IF NOT EXISTS error_id int;
CREATE UNIQUE INDEX IF NOT EXISTS dev_tasks_error_idx ON dev_tasks(error_id) WHERE error_id IS NOT NULL;
INSERT INTO app_settings(key,value) VALUES ('dev_errors_since', now()::text) ON CONFLICT (key) DO NOTHING;

-- название посылки, которое клиент дал сам («кроссовки»). Хранится по клиенту и номеру без букв в начале, а не в parcels:
-- так название переживает импорт из Китая (JT123… вместо 123…) и не достаётся другому клиенту, если товар перенесли
CREATE TABLE IF NOT EXISTS track_labels (
  client_id int NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  key text NOT NULL,
  label text NOT NULL,
  PRIMARY KEY (client_id, key)
);

-- когда клиент сам добавил трек-код. По клиенту и номеру без букв в начале, как названия: дата переживает импорт (JT123… вместо 123…)
-- и не показывается другому клиенту, если товар перенесли
CREATE TABLE IF NOT EXISTS track_added (
  client_id int NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  key text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, key)
);
-- один раз: даты уже добавленных трек-кодов берём из истории операций и из самих записей клиента
WITH m AS (INSERT INTO app_settings(key,value) VALUES ('migr_track_added_20270101','1') ON CONFLICT (key) DO NOTHING RETURNING 1),
 s AS (
  SELECT c.id client_id, regexp_replace(a.entity_id,'^[A-Z]{1,3}','') key, a.created_at at
    FROM audit_log a JOIN clients c ON c.code::text=a.details->>'code' WHERE a.action='client.track_add' AND a.entity_id IS NOT NULL
  UNION ALL
  SELECT p.client_id, regexp_replace(p.track,'^[A-Z]{1,3}',''), i.created_at
    FROM parcels p JOIN imports i ON i.id=p.import_id AND i.filename='Кабинет клиента' WHERE p.client_id IS NOT NULL)
INSERT INTO track_added(client_id,key,added_at) SELECT client_id,key,max(at) FROM s WHERE EXISTS (SELECT 1 FROM m) GROUP BY 1,2 ON CONFLICT DO NOTHING;

-- дата, которую администратор выбрал при импорте: с неё трек-коды загрузки числятся на складе в Китае
ALTER TABLE imports ADD COLUMN IF NOT EXISTS ship_date date;
