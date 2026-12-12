-- 008_channel_ok.sql — اشتراك إجباري في قناة البوت @UniMate_Channel
-- 0 = لسه اتحققش، 1 = مشترك (أو الأدمنز/تم التخطي). مرة واحدة لكل طالب.

ALTER TABLE students ADD COLUMN channel_ok INTEGER NOT NULL DEFAULT 0;
