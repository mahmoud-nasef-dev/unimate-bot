-- revert_comp_parts.sql — رجوع comp من 8 أجزاء لـ 3 أجزاء
-- (شغّله بعد التأكد إن أجزاء 4–8 فاضية — استعلام التحقق في الرد المكتوب)
-- آمن للتكرار: المسح بيمسح الموجود بس، والتحديثات عادية.

-- 1) مسح أجزاء 4–8 المسودة (لازم تكون فاضية — لو فيها محتوى الـ FK هيرفض)
DELETE FROM parts WHERE subject_code = 'comp' AND part_no BETWEEN 4 AND 8;

-- 2) عناوين الأجزاء الثلاثة الجديدة
UPDATE parts SET title = 'الأساسيات' WHERE subject_code = 'comp' AND part_no = 1;
UPDATE parts SET title = 'العتاد'    WHERE subject_code = 'comp' AND part_no = 2;
UPDATE parts SET title = 'البرمجة'   WHERE subject_code = 'comp' AND part_no = 3;

-- 3) وصف كل جزء = قائمة المواضيع الستة بتاعته
UPDATE parts SET description = 'إيه هو الكمبيوتر، التناظري والرقمي، البت والحالات، البوابات، الجمع الثنائي، جوه المعالج' WHERE subject_code = 'comp' AND part_no = 1;
UPDATE parts SET description = 'المعالج والساعة، الرام، التخزين، الماذربورد والممر، الـGPU، الكهربا والدخل والخرج' WHERE subject_code = 'comp' AND part_no = 2;
UPDATE parts SET description = 'أنظمة الأعداد، حل المشكلات، أول برنامج، الشروط، اللوبات، الدوال والمصفوفات' WHERE subject_code = 'comp' AND part_no = 3;
