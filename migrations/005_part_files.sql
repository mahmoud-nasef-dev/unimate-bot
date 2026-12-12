-- 005_part_files.sql — ملفات الجزء المتعددة (بدل الـ PDF الواحد في جدول videos)
-- كل ملف ليه مفتاح (file_key): pdf = المحتوى الأساسي، rev = المراجعة، وأي كلمة إنجليزي قصيرة تانية.
-- الكابشن على القناة: <code>-<part>-<key> مثال: elec-2-pdf أو elec-2-rev أو elec-2-laws

CREATE TABLE IF NOT EXISTS part_files (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	part_id        INTEGER NOT NULL REFERENCES parts(id),
	file_key       TEXT NOT NULL,
	file_id        TEXT NOT NULL,
	file_unique_id TEXT NOT NULL,
	status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','live')),
	created_at     TEXT NOT NULL DEFAULT (datetime('now')),
	UNIQUE(part_id, file_key)
);

-- نقل ملفات الـ PDF القديمة (idx = 0 في videos) للتصميم الجديد بمفتاح 'pdf'
-- عشان اللي اترفع قبل كده يفضل شغال من غير إعادة رفع.
INSERT INTO part_files (part_id, file_key, file_id, file_unique_id, status)
SELECT part_id, 'pdf', file_id, file_unique_id, status
FROM videos WHERE idx = 0
ON CONFLICT(part_id, file_key) DO UPDATE SET
	file_id = excluded.file_id,
	file_unique_id = excluded.file_unique_id,
	status = excluded.status;

-- مسح صفوف الـ PDF القديمة من videos (بقت في part_files)
DELETE FROM videos WHERE idx = 0;
