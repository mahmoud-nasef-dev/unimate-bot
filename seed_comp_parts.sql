-- seed_comp_parts.sql — مادة comp تبقى 8 أجزاء بدل 3 (بأسماء واضحة)
-- آمن للتكرار: الأجزاء 4-8 بتتعمل بس لو مش موجودة (مش بيرجع جزء منشور draft)،
-- والأسماء بتتحدث في كل التشغيلات.

INSERT INTO parts (subject_code, part_no, title, status) VALUES
	('comp', 4, 'الجزء 4', 'draft'),
	('comp', 5, 'الجزء 5', 'draft'),
	('comp', 6, 'الجزء 6', 'draft'),
	('comp', 7, 'الجزء 7', 'draft'),
	('comp', 8, 'الجزء 8', 'draft')
ON CONFLICT(subject_code, part_no) DO NOTHING;

UPDATE parts SET title = 'أساسيات الكمبيوتر والرقمنة' WHERE subject_code = 'comp' AND part_no = 1;
UPDATE parts SET title = 'العتاد Hardware'            WHERE subject_code = 'comp' AND part_no = 2;
UPDATE parts SET title = 'أنظمة الأعداد'              WHERE subject_code = 'comp' AND part_no = 3;
UPDATE parts SET title = 'حل المشكلات وأساسيات جافا'  WHERE subject_code = 'comp' AND part_no = 4;
UPDATE parts SET title = 'قراءة المدخلات والشروط'     WHERE subject_code = 'comp' AND part_no = 5;
UPDATE parts SET title = 'اللوبات'                    WHERE subject_code = 'comp' AND part_no = 6;
UPDATE parts SET title = 'الدوال'                     WHERE subject_code = 'comp' AND part_no = 7;
UPDATE parts SET title = 'المصفوفات'                  WHERE subject_code = 'comp' AND part_no = 8;
