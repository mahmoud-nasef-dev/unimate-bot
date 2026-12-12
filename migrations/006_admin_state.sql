-- 006_admin_state.sql — حالة الخطوة المنتظرة للوحة الأدمن
-- (تاريخ الجزء / tg_id أدمن جديد — الأدمن بيكتبهم كرسالة عادية بعد ما يختار من اللوحة)

CREATE TABLE IF NOT EXISTS admin_state (
	tg_id      INTEGER PRIMARY KEY,
	action     TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
