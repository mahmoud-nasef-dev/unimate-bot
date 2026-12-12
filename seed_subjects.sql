-- seed_subjects.sql — تسجيل المواد والأجزاء (خطوة المحتوى الأولية)
-- آمن للتكرار: المواد بتتحدث بالقيم دي، والأجزاء مش بتتلمس لو كانت موجودة بالفعل
-- (عشان لو جزء اتنشر live، إعادة التنفيذ مش ترجعه draft).

INSERT INTO subjects (code, title, active, order_index) VALUES
  ('disc',  'تراكيب محددة',                        1, 1),
  ('elec',  'مبادئ إلكترونيات',                     1, 2),
  ('comp',  'مقدمة في الحاسبات وبرمجة هيكلية',      1, 3),
  ('math1', 'رياضيات 1',                            1, 4),
  ('math0', 'رياضيات 0',                            1, 5),
  ('qual',  'مدخل لعلم الجودة',                     1, 6),
  ('tw',    'صياغة التقارير الفنية',                1, 7),
  ('pm',    'أساسيات إدارة المشروعات',              1, 8),
  ('cre',   'التفكير الإبداعي',                     1, 9)
ON CONFLICT(code) DO UPDATE SET
  title = excluded.title,
  active = excluded.active,
  order_index = excluded.order_index;

INSERT INTO parts (subject_code, part_no, title, status) VALUES
  ('disc',  1, 'الجزء 1', 'draft'),
  ('disc',  2, 'الجزء 2', 'draft'),
  ('disc',  3, 'الجزء 3', 'draft'),
  ('elec',  1, 'الجزء 1', 'draft'),
  ('elec',  2, 'الجزء 2', 'draft'),
  ('elec',  3, 'الجزء 3', 'draft'),
  ('comp',  1, 'الأساسيات',   'draft'),
  ('comp',  2, 'العتاد',      'draft'),
  ('comp',  3, 'البرمجة',     'draft'),
  ('math1', 1, 'الجزء 1', 'draft'),
  ('math1', 2, 'الجزء 2', 'draft'),
  ('math1', 3, 'الجزء 3', 'draft'),
  ('math0', 1, 'الجزء 1', 'draft'),
  ('math0', 2, 'الجزء 2', 'draft'),
  ('math0', 3, 'الجزء 3', 'draft'),
  ('qual',  1, 'الجزء 1', 'draft'),
  ('qual',  2, 'الجزء 2', 'draft'),
  ('qual',  3, 'الجزء 3', 'draft'),
  ('tw',    1, 'الجزء 1', 'draft'),
  ('tw',    2, 'الجزء 2', 'draft'),
  ('tw',    3, 'الجزء 3', 'draft'),
  ('pm',    1, 'الجزء 1', 'draft'),
  ('pm',    2, 'الجزء 2', 'draft'),
  ('pm',    3, 'الجزء 3', 'draft'),
  ('cre',   1, 'الجزء 1', 'draft'),
  ('cre',   2, 'الجزء 2', 'draft'),
  ('cre',   3, 'الجزء 3', 'draft')
ON CONFLICT(subject_code, part_no) DO NOTHING;
