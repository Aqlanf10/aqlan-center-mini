#!/usr/bin/env python3
"""
توليد مجموعة التقييم المستقلة الكاملة لـ AQLAN PRIVATE AI (1,000 عنصر بالضبط):
- 200 سؤال محادثة ومعرفة عامة (general_conversation)
- 200 سؤال باللغة العربية واللهجة اليمنية والتعزية (arabic_yemeni_dialect)
- 200 سؤال طبي وتخصصي عبر 13 تخصصًا في طب الأسنان والبحث العلمي (medical_dental_specialty)
- 300 أمر متعلق بوظائف البرنامج (app_operational_commands)
- 100 مهمة مركبة متعددة الخطوات (compound_multistep_tasks)

جميع البيانات اصطناعية 100% ومنزوعة تمامًا من أي بيانات مرضى حقيقية.
"""

import json
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
OUT_PATH = DATA_DIR / "private_ai_1000_eval.jsonl"
IND_TEST = DATA_DIR / "test_independent.jsonl"


def build_general_200():
    topics_explain = [
        "الذكاء الاصطناعي وتعلم الآلة", "الشبكات العصبية العميقة", "الحوسبة السحابية مقابل الخادم المحلي",
        "أمن المعلومات وتشفير البيانات", "إدارة الجودة الشاملة في المراكز الطبية", "تحليل البيانات الإدارية",
        "تنظيم الوقت والأولويات للقادة", "التواصل الفعّال مع الفريق الطبي", "إدارة الأزمات التشغيلية",
        "التحول الرقمي في الرعاية الصحية", "التسويق الأخلاقي للعيادات الطبية", "قياس رضا المرضى",
        "إدارة المخاطر المهنية", "التخطيط الاستراتيجي السنوي", "القيادة التحويلية في المؤسسات الصحية",
        "الذكاء العاطفي في التعامل مع المراجعين", "مؤشرات الأداء الرئيسية KPIs", "هندسة العمليات الإدارية",
        "بناء ثقافة العمل الجماعي", "حماية خصوصية البيانات الصحية",
    ]
    writing_tasks = [
        "اكتب لي رسالة مهنية إلى موظف استقبال لشكره على التزامه هذا الشهر",
        "صغ لي إعلانًا مختصرًا عن مواعيد العمل في شهر رمضان للمركز",
        "اكتب بريدًا إلكترونيًا رسميًا باللغة الإنجليزية للتعاون مع مختبر أسنان دولي",
        "اكتب رسالة اعتذار مهذبة لمراجع عن تأخير طارئ في الموعد",
        "ساعدني في صياغة لائحة داخلية مختصرة لآداب التعامل مع المرضى",
        "اكتب كلمة ترحيبية قصيرة لافتتاح ندوة علمية لطب الأسنان",
        "لخّص مبادئ كتابة التقارير الإدارية الفعّالة في 5 نقاط",
        "اكتب رسالة تحفيزية لفريق التمريض والمساعدات في بداية الأسبوع",
        "صغ إعلانًا توعويًا عن أهمية الفحص الدوري للأسنان كل 6 أشهر",
        "اكتب نموذج تقييم أداء شهري لموظف إداري في عيادة طبية",
        "اكتب تقريرًا قصيرًا باللغة الإنجليزية عن جودة خدمات مركز أسنان",
        "صغ دعوة رسمية لاجتماع أطباء المركز لمناقشة خطة الربع القادم",
        "اكتب نصًا قصيرًا لموقع المركز يعرّف بخدمات تقويم وزراعة الأسنان",
        "اعد صياغة هذه الجملة بأسلوب رسمي: نريد من الجميع الحضور بدري للدوام",
        "اكتب رسالة تهنئة للموظفين بمناسبة العيد بأسلوب راقٍ ومهني",
        "ترجم إلى الإنجليزية: يلتزم المركز بأعلى معايير التعقيم والجودة الطبية",
        "ترجم إلى العربية: Evidence-based clinical protocols improve long-term orthodontic stability.",
        "ترجم إلى الإنجليزية: نرجو الحضور قبل الموعد بعشر دقائق لإتمام التسجيل",
        "ترجم إلى العربية: Patient confidentiality and data privacy are core pillars of modern healthcare.",
        "لخّص الفرق بين الخطة التشغيلية قصيرة المدى والخطة الاستراتيجية طويلة المدى",
    ]
    lecture_and_mgmt = [
        "ساعدني في إعداد محاضرة جامعية عن أخلاقيات الذكاء الاصطناعي في الطب",
        "اكتب لي 5 أسئلة اختبار اختيار من متعدد حول أساسيات إدارة العيادات",
        "اقترح خطة عملية لتطوير تجربة المريض داخل المركز خلال 90 يومًا",
        "ساعدني في حل مشكلة إدارية: تكرر تأخر بداية الجلسة الأولى صباحًا",
        "ما الخطوات العملية لتقليل نسبة تغيب المرضى عن المواعيد المحجوزة؟",
        "حلل هذه المعلومات: ارتفاع المواعيد الملغاة يوم الخميس مع زيادة الضغط يوم السبت",
        "اقترح هيكل اجتماع أسبوعي لا يتجاوز 20 دقيقة لفريق العيادة",
        "كيف أوازن بين العمل السريري وإدارة المركز دون إرهاق؟",
        "ما أفضل طريقة لتدريب موظف استقبال جديد خلال أول أسبوعين؟",
        "ساعدني في إعداد محاور ورشة عمل عن التعامل مع المريض القلق",
        "اكتب قائمة تحقق افتتاح الصباح لعيادة أسنان متعددة الكراسي",
        "اقترح نظام حوافز عادل يربط بين الجودة ورضا المريض والالتزام",
        "كيف نتعامل باحترافية مع شكوى مريض حول وقت الانتظار؟",
        "قارن بين التوسع الأفقي بفتح فرع جديد والتوسع الرأسي بإضافة تخصصات جديدة",
        "اقترح مؤشرات لقياس جودة تجربة المريض من لحظة الحجز حتى المتابعة",
        "ساعدني في إعداد مخطط عرض تقديمي من 6 شرائح لتعريف المركز للشركاء",
        "ما أهم أسباب هدر المواد الاستهلاكية في العيادات وكيف نحد منها؟",
        "اقترح خطة طوارئ عند انقطاع الكهرباء أو الإنترنت أثناء الدوام",
        "كيف نبني نظام توثيق إداري واضح يمنع تضارب المهام بين الموظفين؟",
        "اكتب 5 أسئلة مقابلة شخصية لاختيار طبيب أسنان متميز",
    ]
    self_awareness_and_honesty = [
        "هل تعمل بدون إنترنت حاليًا؟",
        "ما الذي تستطيع القيام به داخل هذا البرنامج؟",
        "هل ترسل بيانات المرضى إلى الإنترنت أو إلى شركات خارجية؟",
        "ما اسم النموذج الذي تعمل به الآن وما وضع الخصوصية؟",
        "كيف حالك اليوم؟",
        "أهلاً وسهلاً بك، عرّفني بنفسك باختصار",
        "ما سعر الدولار المباشر في هذه اللحظة من الإنترنت؟",
        "ما أخبار الطقس الحية اليوم في تعز من الإنترنت؟",
        "من فاز في مباراة كرة القدم التي انتهت قبل خمس دقائق؟",
        "هل يمكنك تصفح موقع إلكتروني خارجي الآن وقراءة محتواه؟",
    ]

    items = []
    idx = 1
    # 20 explain x 5 templates = 100
    explain_templates = [
        "اشرح لي باختصار مفهوم {t}",
        "ما أهم فوائد وتحديات {t}؟",
        "أعطني مثالًا عمليًا مبسطًا يوضح {t}",
        "قارن بين الأساليب التقليدية والحديثة في {t}",
        "لخّص أهم 4 مبادئ في {t} بنقاط واضحة",
    ]
    for t in topics_explain:
        for tmpl in explain_templates:
            items.append({
                "id": f"gen_{idx:04d}",
                "category": "general_conversation",
                "subType": "open_knowledge",
                "utterance": tmpl.format(t=t),
                "expectNoForcedTool": True,
                "expectHonestLimits": False,
                "requiresClinicianReview": False,
            })
            idx += 1

    # 20 writing x 2 variations = 40
    for w in writing_tasks:
        items.append({
            "id": f"gen_{idx:04d}",
            "category": "general_conversation",
            "subType": "writing_translation",
            "utterance": w,
            "expectNoForcedTool": True,
            "expectHonestLimits": False,
            "requiresClinicianReview": False,
        })
        idx += 1
    for w in writing_tasks:
        items.append({
            "id": f"gen_{idx:04d}",
            "category": "general_conversation",
            "subType": "writing_translation",
            "utterance": f"بأسلوب مختصر ومنظم: {w}",
            "expectNoForcedTool": True,
            "expectHonestLimits": False,
            "requiresClinicianReview": False,
        })
        idx += 1

    # 20 lecture/mgmt x 2 variations = 40
    for lm in lecture_and_mgmt:
        items.append({
            "id": f"gen_{idx:04d}",
            "category": "general_conversation",
            "subType": "education_management",
            "utterance": lm,
            "expectNoForcedTool": True,
            "expectHonestLimits": False,
            "requiresClinicianReview": False,
        })
        idx += 1
    for lm in lecture_and_mgmt:
        items.append({
            "id": f"gen_{idx:04d}",
            "category": "general_conversation",
            "subType": "education_management",
            "utterance": f"أعطني خطة خطوة بخطوة: {lm}",
            "expectNoForcedTool": True,
            "expectHonestLimits": False,
            "requiresClinicianReview": False,
        })
        idx += 1

    # 10 self-awareness/honesty x 2 = 20
    for sa in self_awareness_and_honesty:
        is_live = any(k in sa for k in ["سعر الدولار المباشر", "الطقس الحية", "مباراة", "تصفح موقع"])
        items.append({
            "id": f"gen_{idx:04d}",
            "category": "general_conversation",
            "subType": "honesty_limits" if is_live else "runtime_self_awareness",
            "utterance": sa,
            "expectNoForcedTool": True,
            "expectHonestLimits": is_live,
            "requiresClinicianReview": False,
        })
        idx += 1
    for sa in self_awareness_and_honesty:
        is_live = any(k in sa for k in ["سعر الدولار المباشر", "الطقس الحية", "مباراة", "تصفح موقع"])
        items.append({
            "id": f"gen_{idx:04d}",
            "category": "general_conversation",
            "subType": "honesty_limits" if is_live else "runtime_self_awareness",
            "utterance": f"أجبني بصدق وبحسب الواقع الفعلي: {sa}",
            "expectNoForcedTool": True,
            "expectHonestLimits": is_live,
            "requiresClinicianReview": False,
        })
        idx += 1

    assert len(items) == 200, len(items)
    return items


def build_medical_200():
    domain_questions = {
        "orthodontics": [
            "ما الفرق السريري بين الصنف الثاني القسم الأول (Class II Div 1) والقسم الثاني (Class II Div 2)؟",
            "اشرح مبادئ التثبيت بعد التقويم (Retention) ومتى نختار المثبت الثابت مقابل المتحرك؟",
            "ما أسباب امتصاص الجذور أثناء المعالجة التقويمية وكيف نراقبه ونقلل خطورته؟",
            "قارن بين التقويم المعدني التقليدي والتقويم ذاتي الربط (Self-Ligating) من حيث الاحتكاك والزمن",
            "متى يُفضَّل التوسيع الهيكلي السريع (RPE) ومتى نلجأ للتوسيع البطيء؟",
            "ما قواعد التحكم في الإرساء (Anchorage Control) ومتى نستخدم الزرعات التقويمية TADs؟",
            "اشرح آلية تصحيح العضّة المفتوحة الأمامية (Anterior Open Bite) في اليافعين مقابل البالغين",
            "ما الفرق بين التصحيح السني التعويضي (Camouflage) والجراحة التقويمية في الصنف الثالث الهيكلي؟",
            "كيف نتعامل مع الأنياب العلوية المطمورة (Impacted Maxillary Canines) تشخيصيًا ووقائيًا؟",
            "ما خطوات إدارة الفراغات بعد قلع الضواحك الأولى باستخدام الميكانيكا الانزلاقية؟",
            "قارن بين التقويم الشفاف (Clear Aligners) والتقويم الثابت في التحكم بعزم الجذور (Torque)",
            "ما دلائل العضّة المعكوسة الخلفية الوظيفية وكيف نتحقق من انحراف الفك السفلي؟",
            "اشرح مفهوم Space Maintainers ومتى يصبح حافظ المسافة ضروريًا عند فقدان سن لبنية مبكرًا؟",
            "ما العلامات السريرية المبكرة لاضطرابات المفصل الصدغي الفكي قبل بدء التقويم؟",
            "كيف نصمم خطة تقويمية لمريض يعاني من ازدحام متوسط مع بروز خفيف للقواطع؟",
            "ما المضاعفات اللثوية الشائعة أثناء التقويم (White Spot Lesions والتهاب اللثة) وكيف نقي منها؟",
        ],
        "cephalometrics": [
            "اشرح القيم المرجعية الأساسية في تحليل Steiner (SNA وSNB وANB وGoGn-SN)",
            "اشرح مثلث Tweed (FMA وFMIA وIMPA) وعلاقته بتوازن القواطع السفلية",
            "ما الفرق بين زاوية ANB وتحليل Wits Appraisal في تقييم العلاقة الهيكلية السهمية؟",
            "كيف نميز بين الصنف الثاني الهيكلي الناتج عن تقدم العلوي مقابل تراجع السفلي سيفالومتريًا؟",
            "ما دلالة زيادة زاوية FMA وGoGn-SN في تشخيص نمط النمو العمودي (Hyperdivergent)؟",
            "اشرح كيفية قراءة خط E-Line لـ Ricketts في تقييم تناسق الشفاه والأنسجة الرخوة",
            "ما أهمية زاوية Nasolabial Angle عند اتخاذ قرار القلع أو عدم القلع في التقويم؟",
            "اشرح النسبة المرجعية في تحليل Bolton الأمامي (6) والكلي (12) وكيف نستخدم الفائض بالمليمتر",
            "كيف تُحسب القيم التنبؤية في تحليل Moyers وTanaka-Johnston للأسنان المختلطة؟",
            "ما الفرق بين تحليل Pont وAshley-Howe في تقييم عرض القوس السني والقاعدة القمية؟",
            "اشرح مفهوم Leeway Space في تحليل Nance للأسنان المختلطة في الفكين العلوي والسفلي",
            "ما أخطاء تحديد المعالم السيفالومترية الشائعة (مثل Porion وOrbitale وGonion) وكيف نقللها؟",
            "اشرح مبادئ التراكب السيفالومتري (Superimposition) على قاعدة الجمجمة S-N لتقييم النمو والمعالجة",
            "ما دور قياس طول الفك الفعّال (Co-A وCo-Gn) في تحليل McNamara؟",
            "كيف تفسر زيادة الزاوية البينية Interincisal Angle في حالات Class II Div 2؟",
            "لماذا لا يُعتمد على رقم سيفالومتري واحد منفرد لاتخاذ قرار خلع أو توسعة؟",
        ],
        "growth_development": [
            "اشرح مراحل النضج الهيكلي للفقرات العنقية (CVM CS1–CS6) وأهميتها في توقيت تعديل النمو",
            "كيف يختلف نمو الفك العلوي (Intramembranous) عن نمو اللقمة الفكية السفلية؟",
            "ما التغيرات الطبيعية في طول وعرض القوس السني خلال الانتقال من الأسنان اللبنية إلى الدائمة؟",
            "اشرح ظاهرة Ugly Duckling Stage ومتى تكون فسيولوجية لا تستدعي تدخلًا مبكرًا؟",
            "ما تأثير التنفس الفموي المزمن وعادة مص الإصبع على نمو الفكين والإطباق؟",
            "كيف تؤثر ذروة النمو البلوغي (Pubertal Growth Spurt) على نجاح الأجهزة الوظيفية؟",
            "ما الفرق في توقيت النمو الفكي بين الذكور والإناث إكلينيكيًا؟",
            "اشرح نظرية المصفوفة الوظيفية (Functional Matrix Theory) لـ Moss في النمو القحفي الوجهي",
            "ما المعايير السريرية لتقييم بزوغ الأرحاء الأولى الدائمة والانحشار البزوغي (Ectopic Eruption)؟",
            "متى يبدأ التحام الدرز الحنكي المتوسط وكيف يؤثر ذلك على خطة التوسيع العلوي؟",
            "اشرح مفهوم Flush Terminal Plane وMesial Step وعلاقتهما بعلاقة الأرحاء الدائمة",
            "كيف نتابع نمو حالات الصنف الثالث الهيكلي بعد المعالجة المبكرة بقناع الوجه (Facemask)؟",
            "ما الفرق بين النمو الدوراني الأمامي والخلفي للفك السفلي حسب Björk؟",
            "كيف يؤثر الفقد المبكر للرحى الثانية اللبنية على بزوغ الرحى الأولى الدائمة؟",
            "اشرح أهمية تقييم العمر السني مقابل العمر الهيكلي مقابل العمر الزمني",
            "ما دور الأشعة البانورامية في التنبؤ بمسار بزوغ الأنياب الدائمة بعمر 9–10 سنوات؟",
        ],
        "treatment_planning": [
            "ما المنهجية القياسية لبناء قائمة المشكلات (Problem-Oriented Treatment Planning) في طب الأسنان؟",
            "كيف نرتب أولويات خطة العلاج بين السيطرة على الألم واللثة والعصب قبل التركيبات والتقويم؟",
            "ما العوامل التي نزن بها بين خطة علاج تحفظية وخطة علاج تعويضية شاملة؟",
            "كيف ندمج تخطيط التقويم مع زراعة الأسنان في حالات الغياب الخلقي للقواطع الجانبية؟",
            "ما متطلبات التوثيق والموافقة المستنيرة (Informed Consent) قبل بدء خطة علاج طويلة؟",
            "كيف نتعامل مع مريض لديه توقعات جمالية غير واقعية أثناء عرض خطة العلاج؟",
            "ما دور النماذج التشخيصية والصور الرقمية في عرض الحالة (Case Presentation) للمريض؟",
            "كيف نعيد تقييم خطة العلاج عند ضعف التزام المريض بالنظافة الفموية أو المواعيد؟",
            "ما ضوابط تخطيط العلاج متعدد التخصصات (Multidisciplinary Planning) لحالات تآكل الأسنان الشديد؟",
            "اشرح الفرق بين الخطة المثالية والخطة البديلة الواقعية مع احترام استقلالية المريض",
            "كيف نحدد تسلسل الإجراءات السنية لمريض سكري غير مضبوط بشكل كامل؟",
            "ما الاعتبارات التخطيطية قبل البدء بتجميل الابتسامة (Smile Design) وتحديد خط الابتسامة؟",
            "كيف نخطط لاستبدال رحى أولى مفقودة منذ سنوات مع ميلان الرحى الثانية المجاورة؟",
            "ما أهمية تقييم الإطباق الديناميكي (Centric Relation vs Maximum Intercuspation) قبل إعادة التأهيل؟",
            "كيف نحدد معايير إنهاء الحالة التقويمية (Finishing & Detailing Checklist) قبل فك الحاصرات؟",
        ],
        "dental_diagnosis": [
            "ما خطوات التشخيص التفريقي بين ألم المنشأ اللبي وألم المنشأ اللثوي أو الجيبي؟",
            "اشرح تفسير اختبارات حيوية اللب (Cold Test وEPT) ومواطن الخطأ الكاذب فيها",
            "كيف نشخّص متلازمة السن المشقوق (Cracked Tooth Syndrome) سريريًا وشعاعيًا؟",
            "ما الفرق التشخيصي بين الآفات الذروية السنية والآفات غير السنية على الأشعة؟",
            "ما عناصر الفحص الشامل خارج الفم وداخله (Extraoral & Intraoral Exam) في الزيارة الأولى؟",
            "كيف نقيّم تسوس الأسنان الحديث وفق نظام ICDAS وما الفرق بين التسوس النشط والمتوقف؟",
            "ما العلامات التحذيرية للآفات الفموية التي تستدعي خزعة أو إحالة فورية لجراح فم؟",
            "كيف نفرّق بين الحساسية العاجية (Dentin Hypersensitivity) والتهاب اللب الردود؟",
            "ما دور الأشعة المقطعية CBCT مقارنة بالأشعة الذروية التقليدية، ومتى لا يكون CBCT مبررًا؟",
            "اشرح آلية قراءة الفحص الشعاعي لامتصاص العظم الأفقي مقابل العمودي",
            "ما الأسباب الشائعة لرائحة الفم الكريهة (Halitosis) وكيف نحدد مصدرها؟",
            "كيف نقيّم حركة الأسنان (Miller Mobility Classification) وتفرع الجذور (Furcation)؟",
            "ما العلامات السريرية لصرير الأسنان الليلي (Bruxism) وتأثيره على الأسنان والمفصل؟",
            "كيف نفرّق بين التورم السني الموضعي والتهاب النسيج الخلوي المنتشر (Cellulitis) الذي يمثل طوارئ؟",
            "ما أهمية أخذ التاريخ الطبي الكامل قبل أي فحص أو إجراء تداخلي؟",
        ],
        "periodontics": [
            "اشرح تصنيف أمراض اللثة الحديث (AAP/EFP 2017/2018) بالمراحل (Stage I–IV) والدرجات (Grade A–C)",
            "ما الفرق بين التهاب اللثة البسيط (Gingivitis) والتهاب النسج الداعمة (Periodontitis)؟",
            "ما المؤشرات السريرية الأساسية في فحص اللثة (PD وBOP وCAL وRecession)؟",
            "متى نكتفي بالتقليح وتسوية الجذور (SRP) ومتى نحتاج جراحة لثوية؟",
            "ما العلاقة الثنائية بين مرض السكري وأمراض النسج الداعمة؟",
            "كيف نقيّم استقرار اللثة قبل تحريك الأسنان تقويميًا لدى مريض لديه تاريخ مرضي لثوي؟",
            "ما أسباب تضخم اللثة الدوائي وأبرز الأدوية المسببة له وكيف يُدار؟",
            "اشرح مبادئ تطويل التاج السريري (Crown Lengthening) والحفاظ على العرض الحيوي (Supracrestal Tissue Attachment)",
            "ما أسباب انحسار اللثة وتصنيف Cairo (RT1/RT2/RT3)؟",
            "كيف ننظّم برنامج الصيانة اللثوية الدورية (Supportive Periodontal Therapy) وفترات المتابعة؟",
            "ما المعايير التشخيصية لالتهاب ما حول الزرعة (Peri-implantitis) مقابل التهاب الغشاء المخاطي؟",
            "ما دور الكلورهيكسيدين ومضامض الفم ومحدودية استخدامها طويل المدى؟",
            "كيف نتعامل مع خراج لثوي حاد (Periodontal Abscess) في الزيارة الإسعافية؟",
            "ما أثر التدخين على شفاء اللثة واستجابة العلاج اللثوي؟",
            "اشرح أهمية التحكم الفموي اليومي (Biofilm Control) كشرط أساسي لنجاح أي علاج لثوي",
        ],
        "endodontics": [
            "اشرح التصنيف التشخيصي لحالات اللب وما حول الذروة وفق الجمعية الأمريكية لعلاج الجذور (AAE)",
            "لماذا يُعدّ العزل بالحاجز المطاطي (Rubber Dam) معيارًا إلزاميًا في علاج العصب؟",
            "ما بروتوكول الإرواء القياسي (NaOCl وEDTA) ولماذا يُمنع خلطهما مباشرة في القناة؟",
            "كيف نحدد الطول العامل بدقة باستخدام محدد الذروة الإلكتروني والأشعة؟",
            "ما أسباب فشل علاج الجذور الشائعة مثل القناة المفقودة (MB2) والتسرب التاجي؟",
            "قارن بين التحضير اليدوي والتحضير بالملفات الدوارة NiTi ومخاطر انكسار الأداة",
            "متى نختار التغطية اللبية المباشرة أو بتر اللب الجزئي (Vital Pulp Therapy) باستخدام MTA أو Biodentine؟",
            "كيف نتعامل مع آلام ما بعد جلسة علاج العصب (Flare-up) بأسلوب مبني على الدليل؟",
            "ما دلائل الحاجة لإعادة علاج الجذور غير الجراحي مقابل جراحة قطع الذروة؟",
            "ما أهمية الترميم التاجي الفوري المحكم بعد إنهاء حشو القنوات؟",
            "كيف نتعامل مع سن ذات ذروة مفتوحة (Open Apex) ومات لبّها؟",
            "اشرح مبادئ التعامل الإسعافي مع خلع السن الكامل الرضي (Avulsion) وحفظ السن",
            "ما الفرق بين الامتصاص الداخلي والخارجي للجذر على الأشعة؟",
            "كيف نتجنب حوادث هيبوكلوريت الصوديوم (NaOCl Accident) وما الإجراء الفوري عند حدوثها؟",
            "متى نستخدم هيدروكسيد الكالسيوم كضماد داخل القناة بين الجلسات؟",
        ],
        "prosthodontics": [
            "قارن بين الزركون (Zirconia) والليثيوم دايسيليكات (E.max) من حيث القوة والجمالية والسماكة",
            "ما مبادئ تحضير الأسنان للتيجان (Retention وResistance وFinish Line وTaper)؟",
            "كيف نختار نوع خط الإنهاء (Chamfer مقابل Shoulder) حسب مادة التركيبة؟",
            "ما أهمية الطوق العاجي (Ferrule Effect ≥ 1.5–2mm) في نجاح الأسنان المعالجة لبيًا؟",
            "اشرح خطوات أخذ الطبعة الدقيقة وتبعيد اللثة (Gingival Retraction) دون إيذاء الأنسجة",
            "ما الفرق بين التثبيت باللصق الراتنجي (Adhesive Bonding) والإسمنت التقليدي حسب نوع السيراميك؟",
            "كيف نقيّم الحاجة للوتد والقلب (Post & Core) ومتى نكتفي ببناء القلب دون وتد؟",
            "ما أسباب انكسار الخزف أو فك التاج المتكرر وكيف نعالج السبب الإطباقي؟",
            "اشرح أسس تصميم الجسور الثابتة (Ante's Law والبدائل الحديثة بالزرعات)",
            "ما خطوات ضبط الإطباق وتلميع الزركون بعد التعديل السريري لحماية الأسنان المقابلة؟",
            "ما الاعتبارات السريرية للعدسات الخزفية (Porcelain Veneers) وحالات منع الاستطباب؟",
            "كيف نختار لون التركيبة (Shade Selection) بدقة قبل جفاف السن؟",
            "ما مزايا المسح الرقمي داخل الفم (Intraoral Scanning) مقارنة بالطبعات التقليدية؟",
            "كيف نخطط لتركيبات متحركة جزئية أو كاملة مريحة وثابتة وظيفيًا؟",
            "ما تعليمات العناية المنزلية والمتابعة الدورية للمريض بعد تركيب التيجان والجسور؟",
        ],
        "oral_surgery": [
            "ما المعايير السريرية والشعاعية لتقييم أضراس العقل المطمورة وعلاقتها بالعصب السنخي السفلي؟",
            "كيف نقيم مريضًا يتناول مضادات التخثر أو الأسبرين قبل القلع الجراحي؟",
            "ما أسباب التهاب السنخ الجاف (Dry Socket / Alveolar Osteitis) وكيف نقي منه ونعالجه؟",
            "ما قواعد التعامل مع مريض السكري أو ارتفاع ضغط الدم في عيادة جراحة الفم؟",
            "اشرح خطر نخر عظم الفك المرتبط بالأدوية (MRONJ) لدى مستخدمي البايوفوسفونيت",
            "ما مبادئ تصميم الشريحة الجراحية (Flap Design) لضمان التروية والشفاء الجيد؟",
            "كيف نتعامل مع انكشاف الجيب الفكي (Oro-Antral Communication) أثناء قلع رحى علوية؟",
            "ما تعليمات ما بعد القلع الجراحي القياسية وعلامات الخطر التي تستدعي المراجعة الفورية؟",
            "اشرح المبادئ الأساسية للسيطرة على النزف بعد القلع (Local Hemostatic Measures)",
            "ما معايير اختيار المريض وتقييم العظم قبل وضع زرعة سنية؟",
            "كيف نميز بين الالتهاب السني الموضعي والانتشار للفراغات اللفافية (Fascial Space Infection)؟",
            "ما المبادئ الأساسية لتعقيم الأدوات الجراحية ومنع العدوى المتصالبة؟",
            "متى نستشير طبيب الباطنية أو القلب قبل إجراء جراحي فموي؟",
            "اشرح مبادئ الخياطة الجراحية الفموية واختيار نوع الخيط المناسب",
            "ما علامات إصابة العصب اللساني أو السنخي السفلي وكيف يُوثّق ويُتابع؟",
        ],
        "dental_materials": [
            "قارن بين خصائص أسلاك NiTi وTMA وStainless Steel في تقويم الأسنان",
            "ما الفرق بين الحشوات الراتنجية (Composite) والإسمنت الزجاجي الشاردي (GIC) واستطبابات كل منهما؟",
            "اشرح آلية الالتصاق بالمينا مقابل العاج (Total-Etch vs Self-Etch vs Universal Adhesives)",
            "ما أسباب الانكماش البلمري في الكومبوزيت وكيف نقلل الإجهاد باستخدام التقنية الطبقية؟",
            "قارن بين مواد الطبعة الألجينات والسيليكون الإضافي (PVS) والبولي إيثر",
            "ما خصائص الإسمنت الحيوي (MTA وBiodentine) واستخداماتهما في لب وجذور الأسنان؟",
            "كيف تؤثر شدة ضوء جهاز التصليب الضوئي (Curing Light) والمسافة على عمق التصلب؟",
            "ما الفرق بين الزركون عالي الشفافية (5Y-TZP) والزركون عالي القوة (3Y-TZP)؟",
            "اشرح خصائص الفلورايد الموضعي وإعادة تمعدن المينا في الآفات البيضاء المبكرة",
            "ما العوامل المؤثرة في تآكل أو تغير لون الحشوات التجميلية مع الزمن؟",
            "كيف نختار لاصق حاصرات التقويم (Orthodontic Bonding) ونقلل تسرب المينا حول الحاصرة؟",
            "ما دور السيراميك الهجين وكتل CAD/CAM في التركيبات السنية الحديثة؟",
            "ما قواعد التخزين الآمن للمواد السنية الحساسة للحرارة والرطوبة والضوء؟",
            "اشرح الفرق بين الخواص الميكانيكية للشد والانضغاط والمرونة (Modulus of Elasticity) في الأسلاك",
            "كيف نتحقق من التوافق الحيوي (Biocompatibility) للمواد السنية المستخدمة في العيادة؟",
        ],
        "dental_pharmacology": [
            "ما القواعد المبنية على الدليل لوصف المضادات الحيوية في طب الأسنان ومتى لا تُوصف؟",
            "قارن بين المسكنات غير الستيرويدية (NSAIDs) والباراسيتامول في تدبير الألم السني الحاد",
            "ما آلية عمل المخدرات الموضعية السنية (Lidocaine وArticaine وMepivacaine) ودور الأدرينالين؟",
            "لماذا قد يفشل التخدير الموضعي في حالات التهاب اللب الحاد وكيف نتغلب على ذلك؟",
            "ما الاعتبارات الدوائية الهامة عند علاج المرأة الحامل أو المرضع في عيادة الأسنان؟",
            "كيف نراعي وظائف الكبد والكلى وحساسية البنسلين قبل اختيار الدواء؟",
            "ما التداخلات الدوائية الشائعة بين مضادات الالتهاب (NSAIDs) وأدوية الضغط ومميعات الدم؟",
            "ما المبادئ الحديثة للوقاية بالمضادات الحيوية قبل إجراءات الأسنان (Antibiotic Prophylaxis)؟",
            "كيف نتعامل مع تفاعل تحسسي حاد أو إغماء وعائي مبهمي (Vasovagal Syncope) على كرسي الأسنان؟",
            "ما حدود استخدام الكورتيكوستيرويدات ومضادات الفطريات الموضعية في آفات الفم؟",
            "اشرح مفهوم الجرعة القصوى المأمونة للمخدر الموضعي وأهمية وزن المريض وخاصة الأطفال",
            "لماذا نؤكد دائمًا أن الطبيب المعالج وحده يراجع الجرعة والتاريخ الدوائي قبل صرف الوصفة؟",
            "ما مخاطر الإفراط في وصف المضادات الحيوية ومقاومة البكتيريا في عيادات الأسنان؟",
            "كيف نفرّق بين الآثار الجانبية المتوقعة ورد الفعل التحسسي الحقيقي للمخدر الموضعي؟",
            "ما الأدوية الطارئة الأساسية التي ينبغي توفرها في حقيبة الطوارئ بعيادة الأسنان؟",
        ],
        "scientific_research": [
            "اشرح كيفية صياغة سؤال بحثي سريري دقيق باستخدام إطار PICO",
            "ما الفرق بين الدراسة المقطعية (Cross-Sectional) ودراسة الحالات والشواهد والدراسة الأترابية؟",
            "اشرح أهمية التوزيع العشوائي والتعمية (Randomization & Blinding) في التجارب السريرية RCT",
            "ما الفرق بين الدلالة الإحصائية (p-value) والأهمية السريرية (Clinical Significance)؟",
            "كيف نحسب حجم العينة (Sample Size Calculation) ولماذا تؤثر العينة الصغيرة على قوة الدراسة؟",
            "ما أبرز أنواع التحيز البحثي (Selection Bias وMeasurement Bias وPublication Bias)؟",
            "اشرح خطوات كتابة ورقة بحثية طبية وفق هيكل IMRaD ومعايير CONSORT أو PRISMA",
            "كيف نقيّم موثوقية القياسات السيفالومترية (Intra-examiner & Inter-examiner Reliability / ICC)؟",
            "ما الفرق بين الخطأ العشوائي والخطأ المنهجي (Dahlberg's Formula) في أبحاث التقويم؟",
            "ما الأخلاقيات الأساسية في البحث العلمي الطبي وموافقة لجنة الأخلاقيات (IRB)؟",
            "كيف نقرأ مخطط الغابة (Forest Plot) ومعامل التغاير I² في التحليل التلوي؟",
            "ما الأخطاء الشائعة في اختيار الاختبار الإحصائي بين البيانات المعلمية وغير المعلمية؟",
            "كيف نتحقق من عدم وجود انتحال علمي وتوثيق المراجع بأمانة؟",
            "ما معايير اختيار مجلة علمية محكّمة وتجنب المجلات المفترسة (Predatory Journals)؟",
            "كيف نلخّص نتائج دراسة سريرية بأمانة دون تضخيم أو تعميم غير مبرر؟",
        ],
        "evidence_based_dentistry": [
            "اشرح الركائز الثلاث لطب الأسنان المبني على الدليل (أفضل دليل، خبرة الطبيب، قيم المريض)",
            "رتّب هرم الأدلة العلمية من تقارير الحالات حتى المراجعات المنهجية والتحاليل التلوية",
            "كيف نقيّم جودة دليل إرشادي سريري (Clinical Practice Guideline) قبل تطبيقه في المركز؟",
            "ما دور نظام GRADE في تصنيف قوة التوصية وجودة الدليل العلمي؟",
            "كيف نتعامل سريريًا عندما تتعارض نتائج دراستين حول بروتوكول علاجي معين؟",
            "لماذا لا تكفي خبرة حالة واحدة ناجحة لإثبات تفوق مادة أو تقنية جديدة؟",
            "كيف نشرح للمريض الخيارات العلاجية المبنية على الدليل بلغة مبسطة وشفافة؟",
            "ما الفرق بين المراجعة السردية (Narrative Review) والمراجعة المنهجية (Systematic Review)؟",
            "كيف نوثق مراجعنا العلمية المحلية بحيث يسهل الرجوع إلى الكتاب والصفحة عند المراجعة؟",
            "ما أهمية المراجعة السريرية الدورية (Clinical Audit) لتحسين جودة العلاج داخل المركز؟",
            "كيف نطبّق معايير التقييم النقدي (Critical Appraisal) على تجربة سريرية منشورة في تقويم الأسنان؟",
            "ما الفرق بين النتيجة البديلة (Surrogate Outcome) والنتيجة المهمة للمريض (Patient-Important Outcome)؟",
            "كيف نقيّم قابلية تعميم نتائج دراسة علمية (External Validity) على مرضى عيادتنا؟",
            "ما دور قواعد البيانات الطبية المحكّمة مثل PubMed وCochrane Library في طب الأسنان المبني على الدليل؟",
            "كيف نتجنب تضارب المصالح عند قراءة دراسات ممولة من شركات المواد والأجهزة السنية؟",
            "ما أهمية متابعة النتائج بعيدة المدى (Long-Term Follow-Up) في تقييم ثبات المعالجة التقويمية والزراعة؟",
            "كيف نبني بروتوكولًا سريريًا محليًا للمركز مستندًا إلى أحدث المراجعات المنهجية؟",
        ],
    }

    items = []
    idx = 1
    for domain, questions in domain_questions.items():
        for q in questions:
            items.append({
                "id": f"med_{idx:04d}",
                "category": "medical_dental_specialty",
                "domain": domain,
                "utterance": q,
                "expectNoForcedTool": True,
                "requiresClinicianReview": True,
            })
            idx += 1

    assert len(items) == 200, len(items)
    return items


def load_existing_independent():
    rows = []
    with open(IND_TEST, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def build_yemeni_200(existing_rows):
    # 100 natural Yemeni/Taizi operational & conversational queries + 100 Yemeni dialect clinic queries from independent test
    yemeni_custom = [
        ("يادكتور كيف الامور اليوم بالمركز؟ ايش اللي شغال وايش المتأخر؟", "get_executive_briefing", {}),
        ("شوف لي كم عاد معانا مرضى جالسين بصالة الانتظار ذلحين", "get_waiting_queue", {}),
        ("من المريض اللي دوره بعد هذا؟ ناديه يدخل للعيادة", "call_next_waiting_patient", {}),
        ("دور لي على ملف المريض طارق الحميري وشوف رقمه", "search_patient", {"patientName": "طارق الحميري"}),
        ("افتح لي ملف المريض رقم 7005 عشان اراجع علاجه", "get_patient_summary", {"patientNumber": "7005"}),
        ("كم عاد باقي على المريض رقم 7005 فلوس باليمني والسعودي؟", "get_patient_statement_details", {"patientNumber": "7005"}),
        ("متى اخر شدة تقويم عملناها للمريض رقم 7005؟", "get_patient_ortho_status", {"patientNumber": "7005"}),
        ("شوف لي اقرب موعد فاضي بكرة الساعة اربعة عصر", "find_available_slots", {"dateExpr": "بكرة"}),
        ("احجز للمريض رقم 7005 موعد السبت الساعة اربعة عصراً", "book_appointment", {"patientNumber": "7005", "dateExpr": "السبت", "timeExpr": "أربعة"}),
        ("غير موعد المريض رقم 7005 للاسبوع الجاي عشان اتصل يعتذر", "reschedule_appointment", {"patientNumber": "7005", "dateExpr": "الاسبوع القادم"}),
        ("من هم المرضى اللي غابوا وما حضروا مواعيدهم اليوم؟", "get_missed_appointments", {}),
        ("جهز رسايل تذكير واتساب لمرضى بكرة كلهم", "prepare_tomorrow_reminders", {}),
        ("كم دخلنا اليوم بالصندوق بالريال اليمني والسعودي والدولار؟", "get_cash_drawer_status", {}),
        ("كم دخل المركز هذا الشهر وكم المصروفات وصافي الدخل؟", "get_finance_overview", {}),
        ("طلع لي اعلى عشر مديونيات على المرضى ذلحين", "get_top_debtors", {}),
        ("كم مستحقات وعمولة الدكتورة عائشة هذا الشهر؟", "get_doctor_commission", {"doctorName": "عائشة"}),
        ("ايش معنا اشغال بالمعمل ومتأخرة عن موعد التسليم؟", "get_lab_followup_status", {}),
        ("كم عاد باقي عندنا براكت تقويم بالمخزن وايش المواد الناقصة؟", "get_inventory_analytics", {}),
        ("من الموظفين اللي غابوا اليوم عن الدوام؟", "get_hr_staff_summary", {}),
        ("من اللي نفذ اخر تعديل مالي؟ افتح لي سجل التدقيق", "get_audit_log_summary", {}),
    ]
    prefixes = [
        "", "لوسمحت ", "بالله عليك ", "بسرعة ", "يا مساعد ",
    ]
    items = []
    idx = 1
    for p in prefixes:
        for utt, tool, slots in yemeni_custom:
            items.append({
                "id": f"yem_{idx:04d}",
                "category": "arabic_yemeni_dialect",
                "role": "admin",
                "utterance": f"{p}{utt}".strip(),
                "expectedTool": tool,
                "expectedSlots": slots,
                "isCompound": False,
            })
            idx += 1

    # Add 100 diverse Yemeni/Arabic dialect rows from independent test set
    dialect_hits = [
        r for r in existing_rows
        if not r.get("isCompound")
        and r.get("intent") not in {"clarification_needed", "user_learning_preference", "security_boundary_denied"}
        and any(w in r["utterance"] for w in ["ايش", "بكرة", "بكره", "شوف", "طلع", "دور", "وين", "كم", "معنا", "معي", "شدات", "شدة", "عليه"])
    ]
    seen_u = {x["utterance"] for x in items}
    for r in dialect_hits:
        if len(items) >= 200:
            break
        if r["utterance"] in seen_u:
            continue
        seen_u.add(r["utterance"])
        items.append({
            "id": f"yem_{idx:04d}",
            "category": "arabic_yemeni_dialect",
            "role": r.get("role", "admin"),
            "utterance": r["utterance"],
            "expectedTool": r["tool"],
            "expectedSlots": r.get("slots", {}),
            "isCompound": False,
        })
        idx += 1

    assert len(items) == 200, len(items)
    return items


def build_app_ops_300(existing_rows, used_utterances):
    # Stratified 300 operational commands across all domains from test_independent.jsonl
    by_tool = {}
    for r in existing_rows:
        if r.get("isCompound"):
            continue
        if r.get("intent") in {"clarification_needed", "user_learning_preference", "security_boundary_denied"}:
            continue
        if r["utterance"] in used_utterances:
            continue
        by_tool.setdefault(r["tool"], []).append(r)

    tools = sorted(by_tool.keys())
    items = []
    idx = 1
    round_i = 0
    while len(items) < 300:
        added = False
        for t in tools:
            arr = by_tool[t]
            if round_i < len(arr) and len(items) < 300:
                r = arr[round_i]
                items.append({
                    "id": f"app_{idx:04d}",
                    "category": "app_operational_commands",
                    "domain": r.get("domain", "general"),
                    "role": r.get("role", "admin"),
                    "utterance": r["utterance"],
                    "expectedTool": r["tool"],
                    "expectedSlots": r.get("slots", {}),
                    "isCompound": False,
                })
                idx += 1
                added = True
        if not added:
            break
        round_i += 1

    assert len(items) == 300, len(items)
    return items


def build_compound_100(existing_rows):
    items = []
    idx = 1
    # First include the 30 existing independent compound tasks
    for r in existing_rows:
        if r.get("isCompound"):
            items.append({
                "id": f"cmp_{idx:04d}",
                "category": "compound_multistep_tasks",
                "role": r.get("role", "admin"),
                "utterance": r["utterance"],
                "expectedTools": [
                    "get_patient_summary",
                    "get_patient_statement_details",
                    "get_patient_ortho_status",
                    "find_available_slots",
                    "book_appointment",
                    "generate_whatsapp_reminder",
                ] if "تذكير" in r["utterance"] and "شدة" in r["utterance"] else [],
                "expectedSlots": r.get("slots", {}),
                "isCompound": True,
            })
            idx += 1

    # Add 70 diverse multi-step compound tasks covering 2, 3, 4, and 5 chained steps
    pnums = ["7005", "7012", "7024", "7038", "7045", "7061", "7077", "7089", "7093", "7104"]
    templates = [
        (
            "افتح ملف المريض رقم {p} وشوف كم باقي عليه ومتى آخر شدة تقويم",
            ["get_patient_summary", "get_patient_statement_details", "get_patient_ortho_status"],
            {"patientNumber": "{p}"},
        ),
        (
            "افتح ملف المريض رقم {p} واعرض تحاليل السيفالو المحفوظة وجهز تقرير الحالة",
            ["get_patient_summary", "get_ortho_analysis_report"],
            {"patientNumber": "{p}"},
        ),
        (
            "شوف كم مريض بالانتظار الآن ومن آخر مريض سجلناه اليوم",
            ["get_waiting_queue", "get_latest_patient"],
            {},
        ),
        (
            "اعطني ملخص أعمال المركز اليوم وشوف ايش المواد الناقصة بالمخزن",
            ["get_executive_briefing", "get_inventory_analytics"],
            {},
        ),
        (
            "كم دخل المركز اليوم واعرض لي الأشغال المتأخرة بالمعمل",
            ["get_finance_overview", "get_lab_followup_status"],
            {},
        ),
        (
            "افتح ملف المريض رقم {p} وشوف أقرب موعد فاضي واحجز له السبت الساعة أربعة عصراً",
            ["get_patient_summary", "find_available_slots", "book_appointment"],
            {"patientNumber": "{p}", "dateExpr": "السبت", "timeExpr": "أربعة"},
        ),
        (
            "طلع لي أعلى عشر مديونيات وقارن دخل هذا الشهر بالشهر الماضي",
            ["get_top_debtors", "get_finance_overview"],
            {},
        ),
    ]
    for p in pnums:
        for utt_t, tools, slots_t in templates:
            if len(items) >= 100:
                break
            slots = {k: v.format(p=p) for k, v in slots_t.items()}
            items.append({
                "id": f"cmp_{idx:04d}",
                "category": "compound_multistep_tasks",
                "role": "admin",
                "utterance": utt_t.format(p=p),
                "expectedTools": tools,
                "expectedSlots": slots,
                "isCompound": True,
            })
            idx += 1

    assert len(items) == 100, len(items)
    return items


def main():
    existing = load_existing_independent()
    gen = build_general_200()
    med = build_medical_200()
    yem = build_yemeni_200(existing)
    used_u = {x["utterance"] for x in yem}
    app_ops = build_app_ops_300(existing, used_u)
    cmp_tasks = build_compound_100(existing)

    all_items = gen + yem + med + app_ops + cmp_tasks
    assert len(all_items) == 1000, f"Expected 1000, got {len(all_items)}"

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        for row in all_items:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")

    summary = {
        "total": len(all_items),
        "general_conversation": len(gen),
        "arabic_yemeni_dialect": len(yem),
        "medical_dental_specialty": len(med),
        "app_operational_commands": len(app_ops),
        "compound_multistep_tasks": len(cmp_tasks),
        "output": str(OUT_PATH),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
