-- 002_errors_table.sql — جدول تسجيل أخطاء تليجرام والـ Worker
-- بيتنفذ مرة واحدة. CREATE TABLE IF NOT EXISTS عشان التكرار آمن.

CREATE TABLE IF NOT EXISTS errors (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL DEFAULT (datetime('now')),
  context     TEXT,
  error_code  INTEGER,
  description TEXT,
  payload     TEXT
);
