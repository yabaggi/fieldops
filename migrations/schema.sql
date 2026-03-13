-- FieldOps v2 - Minimal working schema
-- Run: wrangler d1 execute fieldops-db --file=migrations/0001_schema.sql

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ── SETTINGS (PIN auth + UI strings) ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value_en   TEXT NOT NULL,
  value_ar   TEXT NOT NULL DEFAULT ''
);

INSERT OR IGNORE INTO settings (key, value_en, value_ar) VALUES
  -- Auth PINs (change these before deploying!)
  ('pin.admin',               '1234',                     '1234'),
  ('pin.technician',          '5678',                     '5678'),
  -- App strings
  ('app.name',                'FieldOps',                 'عمليات الميدان'),
  ('app.tagline',             'Field Inspection',         'فحص ميداني'),
  ('login.title',             'Enter PIN',                'أدخل الرقم السري'),
  ('login.admin',             'Admin',                    'المشرف'),
  ('login.technician',        'Technician',               'الفني'),
  ('login.placeholder',       'PIN',                      'الرقم السري'),
  ('login.btn',               'Login',                    'دخول'),
  ('login.wrong',             'Wrong PIN',                'رقم سري خاطئ'),
  ('nav.orders',              'Work Orders',              'أوامر العمل'),
  ('nav.new',                 'New Order',                'أمر جديد'),
  ('nav.logout',              'Logout',                   'خروج'),
  ('order.ref',               'Reference',                'المرجع'),
  ('order.client',            'Client Name',              'اسم العميل'),
  ('order.phone',             'Phone',                    'الهاتف'),
  ('order.type',              'Work Type',                'نوع العمل'),
  ('order.address',           'Site Address',             'عنوان الموقع'),
  ('order.notes',             'Notes',                    'الملاحظات'),
  ('order.priority',          'Priority',                 'الأولوية'),
  ('order.status',            'Status',                   'الحالة'),
  ('order.technician',        'Technician',               'الفني'),
  ('order.photos',            'Photos',                   'الصور'),
  ('order.voice',             'Voice Notes',              'الملاحظات الصوتية'),
  ('order.location',          'Location',                 'الموقع'),
  ('order.created',           'Created',                  'تاريخ الإنشاء'),
  ('status.pending',          'Pending',                  'معلق'),
  ('status.in_progress',      'In Progress',              'قيد التنفيذ'),
  ('status.completed',        'Completed',                'مكتمل'),
  ('status.cancelled',        'Cancelled',                'ملغي'),
  ('priority.low',            'Low',                      'منخفض'),
  ('priority.medium',         'Medium',                   'متوسط'),
  ('priority.high',           'High',                     'عالي'),
  ('priority.urgent',         'Urgent',                   'عاجل'),
  ('btn.save',                'Save',                     'حفظ'),
  ('btn.cancel',              'Cancel',                   'إلغاء'),
  ('btn.delete',              'Delete',                   'حذف'),
  ('btn.photo',               'Take Photo',               'التقاط صورة'),
  ('btn.voice',               'Record Voice',             'تسجيل صوتي'),
  ('btn.location',            'Get Location',             'تحديد الموقع'),
  ('btn.contact',             'Pick Contact',             'اختر جهة اتصال'),
  ('btn.assign',              'Assign',                   'تعيين'),
  ('btn.update_status',       'Update Status',            'تحديث الحالة'),
  ('msg.no_orders',           'No work orders yet',       'لا توجد أوامر عمل'),
  ('msg.saved',               'Saved successfully',       'تم الحفظ بنجاح'),
  ('msg.error',               'Something went wrong',     'حدث خطأ'),
  ('msg.photo_too_large',     'Photo too large, retrying compression...', 'الصورة كبيرة جداً، جارٍ الضغط...'),
  ('msg.location_fetching',   'Getting location...',      'جارٍ تحديد الموقع...'),
  ('msg.recording',           'Recording...',             'جارٍ التسجيل...'),
  ('msg.unassigned',          'Unassigned',               'غير مُعيَّن'),
  ('admin.technicians',       'Technicians',              'الفنيون'),
  ('admin.add_tech',          'Add Technician',           'إضافة فني'),
  ('tech.name',               'Name',                     'الاسم'),
  ('tech.phone',              'Phone',                    'الهاتف'),
  ('tech.speciality',         'Speciality',               'التخصص');

-- ── TECHNICIANS ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS technicians (
  id          TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(8)))),
  name_en     TEXT NOT NULL,
  name_ar     TEXT,
  phone       TEXT,
  speciality  TEXT,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Seed one default technician
INSERT OR IGNORE INTO technicians (id, name_en, name_ar, phone, speciality) VALUES
  ('tech-001', 'Ahmed Al-Rashid', 'أحمد الراشد', '+966501234567', 'HVAC'),
  ('tech-002', 'Mohammed Hassan', 'محمد حسن',    '+966507654321', 'Electrical');

-- ── WORK ORDERS ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS work_orders (
  id             TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(8)))),
  ref            TEXT NOT NULL UNIQUE,
  client_name    TEXT NOT NULL,
  client_phone   TEXT,
  type_en        TEXT NOT NULL,
  type_ar        TEXT,
  site_address   TEXT,
  site_lat       REAL,
  site_lng       REAL,
  notes          TEXT,
  status         TEXT NOT NULL DEFAULT 'pending'
                   CHECK(status IN ('pending','in_progress','completed','cancelled')),
  priority       TEXT NOT NULL DEFAULT 'medium'
                   CHECK(priority IN ('low','medium','high','urgent')),
  technician_id  TEXT REFERENCES technicians(id) ON DELETE SET NULL,
  photo_count    INTEGER NOT NULL DEFAULT 0,
  voice_count    INTEGER NOT NULL DEFAULT 0,
  created_by     TEXT,   -- 'admin' or technician id
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wo_status   ON work_orders(status);
CREATE INDEX IF NOT EXISTS idx_wo_created  ON work_orders(created_at DESC);

-- WO ref counter
CREATE TABLE IF NOT EXISTS wo_counter (
  id      INTEGER PRIMARY KEY DEFAULT 1,
  counter INTEGER NOT NULL DEFAULT 1000
);
INSERT OR IGNORE INTO wo_counter (id, counter) VALUES (1, 1000);

-- ── PHOTOS (D1 BLOB - no R2) ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS photos (
  id             TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(8)))),
  work_order_id  TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  data           TEXT NOT NULL,          -- base64 JPEG, max ~0.8 MB
  caption        TEXT,
  size_bytes     INTEGER NOT NULL,
  width          INTEGER,
  height         INTEGER,
  lat            REAL,
  lng            REAL,
  tag            TEXT DEFAULT 'general'
                   CHECK(tag IN ('general','before','after','defect','document')),
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_photos_wo ON photos(work_order_id);

CREATE TRIGGER IF NOT EXISTS trg_photo_insert
AFTER INSERT ON photos
BEGIN
  UPDATE work_orders SET photo_count = photo_count + 1, updated_at = datetime('now')
  WHERE id = NEW.work_order_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_photo_delete
AFTER DELETE ON photos
BEGIN
  UPDATE work_orders SET photo_count = photo_count - 1, updated_at = datetime('now')
  WHERE id = OLD.work_order_id;
END;

-- ── VOICE NOTES (D1 BLOB) ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS voice_notes (
  id             TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(8)))),
  work_order_id  TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  data           TEXT NOT NULL,          -- base64 audio (webm/ogg), max ~1 MB
  duration_sec   INTEGER,
  size_bytes     INTEGER NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_voice_wo ON voice_notes(work_order_id);

CREATE TRIGGER IF NOT EXISTS trg_voice_insert
AFTER INSERT ON voice_notes
BEGIN
  UPDATE work_orders SET voice_count = voice_count + 1, updated_at = datetime('now')
  WHERE id = NEW.work_order_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_voice_delete
AFTER DELETE ON voice_notes
BEGIN
  UPDATE work_orders SET voice_count = voice_count - 1, updated_at = datetime('now')
  WHERE id = OLD.work_order_id;
END;

