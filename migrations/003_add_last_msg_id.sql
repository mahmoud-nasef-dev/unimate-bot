-- 003_add_last_msg_id.sql — حفظ message_id آخر فيديو اتبعت
-- عشان زرار "التالي/السابق" يقدر يمسح الفيديو القديم قبل ما يبعت الجديد.

ALTER TABLE students ADD COLUMN last_msg_id INTEGER;
