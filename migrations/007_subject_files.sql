-- 007_subject_files.sql — ملف "ليلة الامتحان" لكل مادة (ملف على مستوى المادة مش الجزء)
-- الكابشن على القناة: <code>-all-review مثال: elec-all-review
-- بيتبعت مسودة ويتنشر بـ /publish <code> all

CREATE TABLE IF NOT EXISTS subject_files (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	subject_code   TEXT NOT NULL REFERENCES subjects(code),
	file_key       TEXT NOT NULL,
	file_id        TEXT NOT NULL,
	file_unique_id TEXT NOT NULL,
	status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','live')),
	created_at     TEXT NOT NULL DEFAULT (datetime('now')),
	UNIQUE(subject_code, file_key)
);
