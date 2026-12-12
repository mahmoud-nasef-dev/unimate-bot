-- seed_descriptions.sql — وصف سطر واحد لكل جزء (25 جزء — comp بقت 3)
-- آمن للتكرار: UPDATE عادي، مفيش INSERT.

UPDATE parts SET description = 'المنطق والبراهين: القضايا والعمليات المنطقية والتكافؤات وطرق الإثبات' WHERE subject_code = 'disc' AND part_no = 1;
UPDATE parts SET description = 'المجموعات والدوال والمتتابعات والمصفوفات والخوارزميات وأساسيات نظرية الأعداد' WHERE subject_code = 'disc' AND part_no = 2;
UPDATE parts SET description = 'مبادئ العد والتباديل والتوافيق ثم الرسوم البيانية وتمثيلها' WHERE subject_code = 'disc' AND part_no = 3;
UPDATE parts SET description = 'الجهد والتيار والمقاومة وقانون أوم والدوائر والمكثفات والملفات والمحولات' WHERE subject_code = 'elec' AND part_no = 1;
UPDATE parts SET description = 'الدايود والمقومات ومنابع التغذية ثم الترانزستور ثنائي القطب وتحييزه' WHERE subject_code = 'elec' AND part_no = 2;
UPDATE parts SET description = 'مضخمات الترانزستور وترانزستورات الأثر الميداني ثم مكبر العمليات وتطبيقاته' WHERE subject_code = 'elec' AND part_no = 3;
UPDATE parts SET description = 'إيه هو الكمبيوتر، التناظري والرقمي، البت والحالات، البوابات، الجمع الثنائي، جوه المعالج' WHERE subject_code = 'comp' AND part_no = 1;
UPDATE parts SET description = 'المعالج والساعة، الرام، التخزين، الماذربورد والممر، الـGPU، الكهربا والدخل والخرج' WHERE subject_code = 'comp' AND part_no = 2;
UPDATE parts SET description = 'أنظمة الأعداد، حل المشكلات، أول برنامج، الشروط، اللوبات، الدوال والمصفوفات' WHERE subject_code = 'comp' AND part_no = 3;
UPDATE parts SET description = 'مراجعة الجبر والدوال ثم النهايات والاتصال وقواعدهما' WHERE subject_code = 'math1' AND part_no = 1;
UPDATE parts SET description = 'التفاضل وقواعده والمشتقات العليا ونظرية القيمة المتوسطة ورسم المنحنى' WHERE subject_code = 'math1' AND part_no = 2;
UPDATE parts SET description = 'التكامل بالتعويض والأجزاء والكسور الجزئية وتطبيقات المساحات والحجوم' WHERE subject_code = 'math1' AND part_no = 3;
UPDATE parts SET description = 'مبادئ العد والتباديل والتوافيق ثم نظرية ذات الحدين' WHERE subject_code = 'math0' AND part_no = 1;
UPDATE parts SET description = 'المحددات والمصفوفات وخصائصها والعناصر المتممة وحل المعادلات' WHERE subject_code = 'math0' AND part_no = 2;
UPDATE parts SET description = 'الأعداد المركبة ثم المتجهات في الفراغ والخطوط والمستويات' WHERE subject_code = 'math0' AND part_no = 3;
UPDATE parts SET description = 'نظام الجودة في التعليم العالي: مفهومه ومبادئه وثقافة الجودة' WHERE subject_code = 'qual' AND part_no = 1;
UPDATE parts SET description = 'معايير الاعتماد المؤسسي والبرامجي وخطوات التقدم له وكيفية الاستعداد' WHERE subject_code = 'qual' AND part_no = 2;
UPDATE parts SET description = 'إدارة الجودة الشاملة ودور الطالب واعتماد الجامعات والميزة التنافسية' WHERE subject_code = 'qual' AND part_no = 3;
UPDATE parts SET description = 'ما هو التقرير الفني وأهدافه وأجزاؤه وتحليل جمهور القراء' WHERE subject_code = 'tw' AND part_no = 1;
UPDATE parts SET description = 'مبادئ التواصل الفعال وأسلوب الكتابة العلمية الواضحة' WHERE subject_code = 'tw' AND part_no = 2;
UPDATE parts SET description = 'خطوات كتابة التقرير وأنواع المقالات والمراجعة الأدبية وتجنب الانتحال' WHERE subject_code = 'tw' AND part_no = 3;
UPDATE parts SET description = 'ما المشروع وإدارة المشروعات ودورة حياته والفرق عن العمل التشغيلي' WHERE subject_code = 'pm' AND part_no = 1;
UPDATE parts SET description = 'القيمة التجارية وأنواع الهياكل التنظيمية وصلاحيات مدير المشروع' WHERE subject_code = 'pm' AND part_no = 2;
UPDATE parts SET description = 'تخطيط المشروع: هيكل تجزئة العمل والجدولة والمسار الحرج والتقديرات' WHERE subject_code = 'pm' AND part_no = 3;
UPDATE parts SET description = 'حل المشكلات والتفكير الإبداعي وتعريفه وطرق توليد الأفكار' WHERE subject_code = 'cre' AND part_no = 1;
UPDATE parts SET description = 'أدوات التفكير: العصف الذهني وقبعات التفكير الست' WHERE subject_code = 'cre' AND part_no = 2;
UPDATE parts SET description = 'بناء الفريق وتحليل الأسباب الجذرية بمخطط عظمة السمكة' WHERE subject_code = 'cre' AND part_no = 3;
