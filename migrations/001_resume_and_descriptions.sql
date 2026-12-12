-- 001_resume_and_descriptions.sql — هجرة مخطط: أعمدة "كمّل من حيث وقفت" + وصف الأجزاء
-- بيتنفذ مرة واحدة على القاعدة البعيدة قبل نشر نسخة الكود الجديدة.

ALTER TABLE students ADD COLUMN last_part_id INTEGER;
ALTER TABLE students ADD COLUMN last_type TEXT;
ALTER TABLE students ADD COLUMN last_idx INTEGER;
ALTER TABLE parts ADD COLUMN description TEXT;
