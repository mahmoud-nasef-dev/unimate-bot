CREATE TABLE students (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_id         INTEGER NOT NULL UNIQUE,
  name          TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen     TEXT,
  current_subject TEXT,
  current_part  INTEGER,
  deleted_at    TEXT,
  blocked_at    TEXT,
  channel_ok    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE subjects (
  code        TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1,
  order_index INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE parts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_code TEXT NOT NULL REFERENCES subjects(code),
  part_no      INTEGER NOT NULL,
  title        TEXT,
  release_date TEXT,
  status       TEXT NOT NULL DEFAULT 'draft',
  UNIQUE(subject_code, part_no)
);
CREATE TABLE videos (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  part_id        INTEGER NOT NULL REFERENCES parts(id),
  idx            INTEGER NOT NULL,
  title          TEXT,
  file_id        TEXT NOT NULL,
  file_unique_id TEXT NOT NULL,
  duration       INTEGER,
  status         TEXT NOT NULL DEFAULT 'draft',
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(part_id, idx),
  UNIQUE(file_unique_id)
);
CREATE TABLE part_files (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  part_id        INTEGER NOT NULL REFERENCES parts(id),
  file_key       TEXT NOT NULL,
  file_id        TEXT NOT NULL,
  file_unique_id TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','live')),
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(part_id, file_key)
);
CREATE TABLE subject_files (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_code   TEXT NOT NULL REFERENCES subjects(code),
  file_key       TEXT NOT NULL,
  file_id        TEXT NOT NULL,
  file_unique_id TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','live')),
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(subject_code, file_key)
);
CREATE TABLE admin_state (
  tg_id      INTEGER PRIMARY KEY,
  action     TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE watch_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id),
  video_id   INTEGER,
  part_id    INTEGER,
  event      TEXT NOT NULL,
  ts         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_we_student ON watch_events(student_id, ts);
CREATE INDEX idx_we_part ON watch_events(part_id, event);
CREATE TABLE feedback (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id),
  part_id    INTEGER NOT NULL REFERENCES parts(id),
  answer     TEXT NOT NULL,
  ts         TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(student_id, part_id)
);
CREATE TABLE admins (
  tg_id    INTEGER PRIMARY KEY,
  name     TEXT,
  role     TEXT NOT NULL DEFAULT 'admin',
  added_at TEXT NOT NULL DEFAULT (datetime('now'))
);
