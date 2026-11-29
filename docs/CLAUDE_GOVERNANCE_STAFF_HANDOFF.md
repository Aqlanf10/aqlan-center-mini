# تسليم حوكمة الموظفين إلى Dot

تتبع هذه المقارنة مصدر كل مجموعة وموضع تطبيقها على حسابات الموظفين الحالية. مرجع الفحص هو `c6288c1b3` من فرع الصلاحيات. يبدأ كل اختبار تشغيلي من حساب مسجّل حقيقي في قاعدة اختبار اصطناعية. يحدد جرد الفرع صفحة التشغيل، والمفتاح الفردي، وطلب HTTP، وحدود البيانات التي يستطيع الموظف قراءتها أو تغييرها. [جرد العمليات الفعلية](STAFF_ACCESS_INVENTORY.md)

## المراجع وتاريخ النقل

| المرجع | ما يثبته سجل Git |
|---|---|
| `e01d667f5`، مرشح Claude، وأصله `8586f991` من #506 | دمج `c6c88612` وإعادة فصل أجزاء 0079 والتقويم. في هذا المرجع ملفا `docs/review/governance-candidate-separation-20261119.md` و`docs/security/staff-cutover/HANDOFF.md`، وخريطة M2 بصيغة JSON. |
| `06bd492ed`، الفرع المختلط اللاحق | ينحدر من `e01d667f5` ويضيف 120 التزامًا بحسب `git rev-list --count e01d667f..06bd492e`. يضم أيضًا تغييرات تقويم وسيفالومتري وذكاء اصطناعي وسياسات مالية. جرى الرجوع إلى `CLAUDE_HANDOVER_INVENTORY.md` و`TECHNICAL_DEBT_REGISTER.md` في هذا الالتزام للتعرّف على الملفات، ثم فحص الكود. |
| #586، الرأس `b40218366` في جرد الفرع المختلط | احتوى تجربة مجمّعة لسياسة الاستقبال. يصف سجل التسليم إزالة الحزمة من التجريبية؛ ثم استعادة أجزاء من سياق المريض والحجز والتحصيل في #600/#606. التزام `06bd492ed` هو رأس المقارنة اللاحق. |
| `456747b3d`، نسخة Dot المنشورة التي يبنى عليها العمل | السلف المشترك مع `e01d667f5` هو `c6c886121`. السلف المشترك مع `06bd492ed` هو `6633e4415`. سجل Dot يحتوي `c61d00ec8` للاستقبال، و`0d7983b29` للمختبر، و`2e3e3683b` لتقارير السنتين، و`675ecdd6f` للتحصيل وطباعة سند الموظف. |
| `c6288c1b3`، الفرع الجاري | `456747b3d` سلف مباشر بالمعنى التاريخي لهذا الفرع. انتقلت حراسة الحسابات الحالية، ثم أعمال خصوصية المريض والحجز والتسجيل وتصحيح الفواتير عبر التزامات محددة. يظهر الرقم الفعلي للهجرة الفردية في `migrations/0146_staff_access.sql`. |

## الهوية والاتصال والحماية

| مجموعة المصدر | السلوك الموجود في النسخة الحالية | التبعية والجزء المتبقي |
|---|---|---|
| M0/M1، دليل الموظفين والمحرر، إثبات المالك، التفويض والسحب | يربط `lib/staff-access-owner.ts` المالك بحساب قائم بواسطة معرّف وبصمة سجل خارج طلبات المستخدم. يربط `lib/staff-access-store.ts` تعديل المنح بمراجعة النسخة، والاعتماد، والنشاط، والمفتاح الحقيقي المحدد. يحفظ المنحة والتدقيق في معاملة. حسابان لهما الدور نفسه قد يختلفان في عملية واحدة. |`lib/staff-capability-catalogue.ts` القديم يحتوي أسماء تأسيسية. التسجيل الفعلي في `lib/staff-access-actions.ts`. الوثيقة القديمة أو لقب المدير لا يثبت ملكية المركز. انظر `__tests__/postgres/staff-access-editor.test.ts` و`__tests__/security-http/staff-access-journey.test.ts`. |
| الجلسات الموحّدة، مصدر الجهاز، مجالات السجل | يحفظ `lib/session.ts` قناة الجلسة الموقعة ويربطها بسجل الموظف، بما فيه تغيير كلمة السر أو تعطيل الموظف. يفرض الممر `proxy.ts` الطرق المسماة ويتحقق الكاتب من الحساب والمورد. التزام `7080b08d4` يطابق اختيار الجلسة عند البوابة والمعالج. | مسار Claude الهيكلي `lib/staff-operation-runtime.ts` وقراءات `canonical-*` وملف `__tests__/fixtures/staff-identity/frozen-0076.sql` يخص إصدار هوية آخر. لا تتحول قاعدة الحسابات أو ملفات الارتباط عند منح إجراء فردي هنا. |
| D1، B2، M4/M5 | غطت بروفة الفرع `7bae099f4` ترقية 0146، وضع الصيانة والاستعادة على قواعد مؤقتة. | وثيقة Claude `D1_LEGACY_INITIALIZATION_FENCE.md` تناقش سياج تهيئة قاعدة الاستعادة. `B2_PER_ACCOUNT_BINDING.md` يسمي claims v3 نموذجًا معزولًا. تغيير الهوية وإصدار claims وتسجيل 0076 في التهيئة يحتاج بروفة مستقلة للربط والقفل والترقية والرجوع، مع تجنّب التأثير على الحسابات القائمة. |
| المشغّل، القوالب، الشروط | يحمل كل إجراء واجهته ونطاقه وقاعدة إرثه، ويعاد فحص منح الكتابة عند قفل الحساب. إلغاء الفاتورة يحتاج منحًا صريحًا من المالك، وكذلك يبقى التصدير الجديد دون إرث افتراضي. | لم يثبت عقد في هذه المراجعة لوقت انتهاء المنح الفردية، ولا وجود لمنحة عامة لتغيير الدور أو كشف سائر المجالات. يبقى إنشاء حسابات الهوية الجديدة وصلاحيات الاستعادة خارج محرر الموظفين. |

## المقارنة التشغيلية

| مجموعة Claude ودليلها في مرجعها | المنقول أو الموجود على Dot | ما يحتاج عملًا مستقلًا |
|---|---|---|
| التسجيل والحجز والمواعيد والانتظار. شرائح M2 الأولى، `canonical-appointments.ts` و`canonical-waiting-list.ts` | `1fd75ddcb` للتسجيل والحجز. `66864b559` لإنشاء انتظار وتعديل التفضيلات أو الإغلاق. وصول المريض وحجز موعد قريب له تحقّق من المريض والتعارضات والتأكيد في `e5c269a97`. | قراءة جدول القسم كله، معالجة الطلبات، إلغاء موعد، تذكير العودة وحجب الطبيب إجراءات أخرى. منحة حجز مريض أو قراءة صفوفه وحدها لا تفتحها. |
| #584/#585 وإعادة التسجيل والرصيد السابق. `0010b0d40` ثم `bc6206aff` في الفرع المختلط | `61ebb8867` يربط مفتاح الإعادة والهوية والرصيد والتدقيق في المعاملة، ويحافظ على نسخة الرسالة الأصلية. يستطيع الاستقبال إضافة دين سابق عندما يسمح الإعداد من دون اشتراط التحصيل. يشهد `__tests__/postgres/patient-registration-replay.test.ts` على إعادة التنفيذ والتعارض. | الرصيد السابق عند التسجيل أو إضافته لاحقًا يخضع لشروطه. لا يفتح للمستخدم تحصيل أو استرداد أو تعديل أرصدة أخرى. |
| الاستقبال، مصروفات المركز، صورة المريض، ملفه الطبي، الوردية. #586، #600/#606، و`bc6206aff` / `c05e817d6` / `77f73f857` | في Dot `c61d00ec8` نقل مساحات الاستقبال المحدودة، والتحصيل المرتبط بالمريض، والمنع المبكر للمصروف. مسارات المطابقة وحسابات المختبر تتحقق من التقارير المالية. طباعة ملف المريض تتطلب الطبيب أو الإدارة وتراعي حق المريض والمال. `de3f07735` يطبّق خصوصية التاريخ والتشخيص والعلامات والخط الزمني. | فتح الوردية أو عرض وردية الموظف لا يعطيه تجميع دخل المركز، أو بطاقات الدفع للآخرين، أو أصل مستند سريري. راجع الفروع الفعلية في `app/api/shifts/route.ts` و`app/print/dossier/[id]/page.tsx`. |
| العائلات والضامن والإحالات. الشرحتان 72 و73 في `canonical-families.ts` و`canonical-referrals.ts` | توجد طرق العائلات والأعضاء والضامن والإحالات في النسخة الحالية، وتحتفظ بأحكامها الخاصة. | لم يثبت تحويل كامل بربط مستقل لكل دور وموظف. تحتاج العائلة تقاطع نطاق كل عضو، وفصل جوال الضامن والرصيد؛ وتحتاج الإحالات فصل المحيل والمحال إليه عن صلاحية حجز الموعد. |
| كتابة الملف الطبي والتوقيع والملحق والمخطط والجذور وملف الزيارة. 74–87، ومنها `canonical-visit-documentation.ts` | `8d9cbf024` يربط عرض المخطط والمستندات، رفعها والوصفة. يعيد كاتب الوصفة التحقق من ارتباط الطبيب. تبقى الإجراءات المستقلة للزيارات والملحق والقياسات محروسة بمساراتها الأصلية. | لا تغطي منحة عرض مخطط الأسنان تعديله أو توقيع زيارة، ولا يغطي منع المستندات كل عمليات الجذور أو الدمج والحذف وتغيير مسؤول الحالة. |
| الطلبات المخبرية والتتبّع والدليل والتصحيح والترحيل والتكلفة. الشرائح 66–71؛ `canonical-lab-*.ts`. الطلب المجمّع في 0136 على `e96923461` | `0d7983b29` يقيّد القوائم والمال على Dot. `d879a362b` و`07c782a5d` يربطان طلبًا غير مسعّر، تتبعه، وإلغاء المعلّق أو المرسل كلًا على حدة. `d9b3f3572` لطباعة إرسالية المريض دون حقول الحسابات. `finance.lab-price-list.view` لقراءة قائمة محددة. | عرض الأسعار، تعديل الأسعار، إدارة دليل المختبر، تصحيح إرسالية بعد الإرسال، قيد مستحق للمورد وربط التسوية، والطلب المجمّع ذات صلاحيات وآثار مختلفة. تحتاج 0074/0136 وفحص الأرشيف والترقية عند استيراد البيانات المرتبطة بها. |
| دفتر المريض والصندوق والسندات. 88–91 في `canonical-payment-reads.ts` و`canonical-payment-writes.ts` | `10ee26b27` وما تلاه يفصل رصيد مريض واحد، إنشاء فاتورة، قبضًا في وردية صالحة وطباعة سند الموظف أو غيره، مع مطابقة مصدر السند. `3e0f1803d` يعيد التحقق عند جدولة التحصيل وإعادة طلب مالي. | قراءة صفحة مالية أو التحصيل من مريض لا يفوّضان استردادًا أو إبطالًا أو تصحيح سند موجود. إجمالي اليوم وسندات جميع الموظفين، إقفال وردية، كشف عائلة، وطباعة التقارير لها فحوص إضافية. |
| الفاتورة والأرشفة وإضافة الخدمة. 92–93c. `canonical-invoice-{reads,writes,add-service,corrections}.ts` | إصدار فاتورة قائم. `f3e5c15e8` و`c6288c1b3` لتصحيح موثق يُبقي الأصل والسندات وجدول السداد، ووسم المسدّد يدويًا دون إنشاء حركة نقدية. الإلغاء منفصل في `lib/invoice-cancellation.ts` ويحترم تسوية الأموال والفترة والروابط السريرية والأجر المُعتمد. يحتفظ سجل المريض بالرقم والبنود وبمرشح للسجل الملغى. | مراجعة الإلغاء منفصلة عن إخفاء فاتورة بالأرشفة أو استعادتها. الهجرتان `0081_invoice_archive.sql` و`0082_invoice_service_additions.sql` وطرقهما موجودة في Claude وغائبة من سجل `456747b3d`. الإضافة لسند قائم تحتاج حراسة المصدر السريري والروابط والتسعير والأثر المحاسبي؛ لا تستبدل بإنشاء فاتورة أخرى تلقائيًا. |
| خطط العلاج وعناصرها ومقترحاتها، مراجعة المال والتذكير. 36–50 و94a–94e | محررات وخطط Dot موجودة؛ الشروط المالية والسريرية للكاتب الأصلي مستمرة. تصحيح الفاتورة يعيد التحقق من بنود العمل المرتبطة. | لا تغطي صلاحية إصدار الفاتورة استبدال الخطة أو قبول اقتراح أو التصديق المالي أو التوقيع. يلزم فصل قراءة الخطة السريرية عن سعرها وعن إقرار الاتفاق والتذكير. |
| #536، 95a–95d ومحفوظات الاتفاقات السابقة. `d0c55a5a` و`e96923461`، وملفات `docs/review/work-*-slice95*.md` | تقرأ المسارات الأصلية وثائق المريض التاريخية وتصححها بحسب صلاحياتها. أعيد استخدام كاتب الاتفاق من داخل تصحيح الفاتورة فقط عندما يخدم الفاتورة الجاري استبدالها. | 13 طريقة لقراءة التاريخ، اقتراح العلاج القديم، إصدار/تصحيح وثيقة تاريخية، إبطال علاج أو ترتيب رصيد قديم، تحولت في جدول المصدر المختلط. إضافة دين سابق لا تمنح تلقائيًا هذه الأفعال. |
| الحسابات والمال والتقارير. #583، شرائح #541 في `e96923461`، وإصلاح #611/#612 | `2e3e3683b` يحمل تقرير مصروفات سنتين مع مرشحات التقرير. `7080b08d4` لحق تقرير الصرف ومطابقة الطباعة لحق التقرير. ملخص الإيراد المحدد وتصديره CSV عمليتان منفصلتان. قائمة الأسعار منفصلة عن كشف الحسابات. | 0128 لأوامر المصروف، 0129 لمراجعة عدّ افتتاح الوردية، و0133 لسحب طلب مصروف، من سجل الفرع المختلط. هذه تغيّر جداول وكتّابًا؛ لا تثبت بمجرد عرض تقرير. لا يُضاف حساب ترحيل أو احتساب تلقائي إلى النسخة الجارية بطريق المنح الفردية. |
| المخزون والمشتريات والعهد. M3a `a05f41efa` و`lib/inventory-domain/canonical-operation.ts` في Claude | `7fd81d432` يحمل تطبيق المشتريات التشغيلي بفحص تفعيل التكامل. `c7c23bc9f` يربط عرض المرجع، إنشاء وتعديل وتعطيل الصنف، مشتريات مسجلة، وقراءة إيصالات المخزون بحساب الموظف. | اعتماد أمر، تسلّم مخزني، مراجعة حجر، فاتورة مورّد، صرف عهدة، قبولها وإرجاعها أو استعمالها ليست أمر شراء الصنف البسيط. تظل وراء بوابة `inventoryIntegrationEnabled()` وحراس المشتريات. مقترحات 0083–0086 مرتبطة ببروفة M4؛ لا يُفعّل التكامل بمجرد منحة. |
| الموارد البشرية والعمولات. جداول 0045–0050 و0056–0058 و#539 و`9bf7ccdad` | السجل الأصلي للموظفين والعقود والحضور والرواتب قائم. يوجد منح فردي لدليل مختصر، قراءة إجازات ضمن نطاقها وطلب إجازة. يحمي 0145 تصنيف الخدمة المفوترة. إقفال الأجور وتصحيح فاتورة أو إلغاؤها لها ضوابط منفصلة. | اعتماد راتب أو مراجعة عقد أو طباعة الأجور لا تُشتق من منح دليل الموظفين. `e381a3f46` أخرج سياسة المواد والرواتب المؤجلة من Dot. 0126، والمقترحان 0134/0141، وربط `netEarnedMinor` وحساب استهلاك 2400 ريال في TD-10 تحتاج قرارًا ماليًا مستقلًا وبيانات افتتاحية معتمدة قبل تغيير أي كشف أجور. |
| الترقيم واستعادة أعلى رقم محجوز. 0080، `1ad84c0c2` و#602 `96d9ab1e7` | يضم Dot نماذج معزولة للتحقق من البادئة بطول 1–6 ومن الشاهد المستقل في `lib/patient-numbering-policy.ts` و`lib/restore/numbering-*.ts`. الالتزام `7387378db` يثبت مراجعة سياسة الحجز. | ربط البادئة بمولّد حي وترحيل الأرقام أو تعديل الرقم الحالي، تحتاج قرارات ومراجعة استعادة وإصدار منفصلة. لا تستدعي إعادة تسجيل مريض برمز الإعادة تفعيل 0080 أو إعادة ترقيم السجلات. |
| تقويم Claude والسيفالومتري والذكاء الاصطناعي | استمرت مساحة Dot المنشورة ومرفقاتها ومخارجها. يصف `183468053` مخارج Dot، و`084854b55` يطبّق حماية حقل الصورة ونطاق المريض على ما هو موجود. مسارات الاستدعاء الداخلية القائمة تخضع لنفس المنع عند سحب القراءة. | استُبعدت هندسة تقويم Claude وسيفالومتريه، بما فيها 0079، المحركات العلمية، مصمم العرض والاستوديو. استُبعدت حزمة نماذج الذكاء الاصطناعي وموازنتها وهجرة 0142. قيد الخصوصية على قارئ موجود لا يضيف محركًا أو قناة نموذج جديدة. |

## الأرشفة وإضافة الخدمة في فرع Dot المستقل

المصدر المقابل لعمل Claude هو `codex/invoice-archive-add-service` عند `df369d0d25f55f45b20e01135a77e73ceeda2929`. يسجل `docs/review/invoice-archive-add-service/RESUME.md` نقطة توقف محلية قبل رحلة HTTP والمتصفح والبناء الشامل. لم يُرفق طلب دمج بذلك الرأس في سجل الاستئناف. تختلف نسختا الكاتبين `lib/invoice-archive-db.ts` و`lib/invoice-add-service-db.ts` بينه وبين `e01d667f5` بإضافة 182 سطرًا وحذف 65 عند المقارنة باتجاه Claude.

يسجل Dot حالة يجب حسمها عند الأرشفة. قد تُسترد دفعة أو تُقفل الفترة بعد المعاينة، فيرفض الخادم الأرشفة دون إثبات رفض نهائي قابل للإعادة بالمفتاح نفسه. يبقى طلب الواجهة في سجل العملية غير المحسومة، وقد يتغير سبب الرفض قبل وصول نسخة متأخرة من الطلب. يوثّق المصدر ضرورة ربط الرفض النهائي بالموظف والجسم والمفتاح، واختبار الإعادة والإغلاق والاسترداد دون تغيير رصيد أو إنشاء حدث أرشفة. يسجل بناء Claude في شريحة 93c معالجة الرفض الدائم على أصله الخاص. يلزم ترحيل مُراجع إلى سجل Dot الفعلي، ومطابقة قارئ النسخة السابقة، وقياس المخرجات على النسخة المركّبة لكل من الإضافة والأرشفة. تبقى سياسة أرشفة غير المسدد وقرار الفترة المقفلة في وثائق Dot، مع إبقاء رقم الفاتورة الأصلية وحركة النقد عند كل إجراء.

تحديث بعد لقطة الطرق. أضاف `85f0755c9` و`612941974` قراءة وتعديل وسوم المريض في مساحة الموظف والطريقة المخصصة في `app/api/patients/[id]/tags/route.ts`، مع فحص منح الكتابة داخل المعاملة. هذه إضافة أحدث من المرجعين، لذلك لا تظهر كطريقة محوّلة في جدول M2 التاريخي.

## أدلة المقارنة والتحقق

في `e01d667f5` يحتوي ملف `docs/security/staff-cutover/M2_ROUTE_CAPABILITY_MAP.json` على 386 زوجًا لطريقة ومسار. يسجل 189 محوّلًا، و155 مقترح ربط قائم، و23 للمالك، و12 مستبعدًا، و4 للدخول، و3 ذاتية. في `06bd492ed` بلغ العدد 399 زوجًا، منها 204 محوّلة، و147 قائمة، و25 للمالك، و15 مستبعدة، و4 للدخول و4 ذاتية. الأعداد من JSON الفعلي. وصف `M2_ROUTE_CAPABILITY_MAP.md` في المرجع الأول يحتوي عدًّا أقدم. تغيرت بعض الطرق بين المرجعين، لذلك لا يساوي الفرق بين عدد المحوّل في النسختين عدد التحويلات الجديدة.

يستخدم اختبار `__tests__/postgres/invoice-revision.test.ts` مالكًا تجريبيًا مربوطًا وحساب مساعد له زيارة اليوم. يثبت منع التصحيح خارج المريض، ومنع وسم السداد قبل المنح، والتصحيح مع جدول السداد وبقاء الأصل، ثم سحب التصحيح ورفض إعادة طلبه، ومنع وسم السداد في الفترة المقفلة وعدم إنشاء سند عند الوسم المسموح. نجح ملف التصحيح وملف تدقيق الحالة على PostgreSQL 18.6، بمجموع 52 اختبارًا. ونجح ملفا صلاحيات المالية والتصحيح بالوحدة بمجموع عشرة اختبارات. الأرقام تخص هذين التشغيلين فقط. توجد أدلة الرحلات والإلغاء والترقية والرجوع في ملفات الاختبارات المشار إليها عند كل مجموعة. [جرد طرق الفرع ونتائجها المتوقعة](STAFF_ACCESS_INVENTORY.md)

## دليل الطرق

يجمع الملحق 401 زوجًا مختلفًا. يظهر كل زوج في خريطة واحدة على الأقل. يشمل كل زوج ظهر في خريطة M2 بأحد المرجعين. كل صف يطابق طريقة واحدة ومسارًا واحدًا، ويشير عمود Dot إلى وجود تعريف الطريقة في ملف المسار عند `456747b3d`. يحيل عمود الفرع الجاري إلى التسجيل عند `c6288c1b3`. يفحص العمودان وجود الكود؛ تتطلب نتيجة HTTP فعلية هويةً وموردًا وحالةً ملائمة. يعني «حراسة المسار» أن جرد الموظفين لا يثبت تحويل الطريقة بكاملها إلى مفتاح فردي. وقد يكون لبعض الحقول أو الفروع حراس أضيق. تعني «إسقاط منفصل» أن الموظف مُنح استجابةً محددة في مسار مختلف، مثل رصيد مريض أو صفوف مواعيده. تعني «مستبعد من النقل» أن كود Dot الموروث يستمر بحدوده الخاصة.

تقرأ حالة المصدر كالتالي. **حوّل** تعني `canonical-done` في المرجع المحدد. **قائم** تعني `existing` في الخريطة. **مالك** و**ذاتي** و**دخول** و**مستبعد** تنقل تصنيف المصدر حرفيًا. **غائب** يعني أن الزوج لا يظهر في خريطة ذلك المرجع. يمكن إعادة استخراج التصنيفات التالية محليًا بالأمر الآتي.

```sh
git show e01d667f:docs/security/staff-cutover/M2_ROUTE_CAPABILITY_MAP.json | jq 'group_by(.status) | map({status: .[0].status, count: length})'
git show 06bd492e:docs/security/staff-cutover/M2_ROUTE_CAPABILITY_MAP.json | jq 'group_by(.status) | map({status: .[0].status, count: length})'
```

| الطريقة والمسار | Claude | المختلط | Dot | الفرع عند المراجعة | القدرات ونطاقها في خريطة المصدر |
|---|---|---|---|---|---|
| `GET /api/accounting` | قائم | قائم | موجود | حراسة المسار | `reports.financial.view` |
| `POST /api/accounting` | قائم | قائم | موجود | حراسة المسار | `finance.journal.post` |
| `GET /api/ai/aqlan-assistant` | غائب | مستبعد | غائب | الطريقة غائبة | — |
| `POST /api/ai/aqlan-assistant` | غائب | مستبعد | غائب | الطريقة غائبة | — |
| `PUT /api/ai/aqlan-assistant` | غائب | مستبعد | غائب | الطريقة غائبة | — |
| `POST /api/ai/chat` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `POST /api/ai/confirmation` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `GET /api/appointments` | حوّل | حوّل | موجود | إسقاط منفصل، مواعيد المريض | موعد |
| `POST /api/appointments` | حوّل | حوّل | موجود | `appointments.create`، مع شروط الحجز | `appointments.create` موعد |
| `DELETE /api/appointments/[id]` | حوّل | حوّل | موجود | حراسة المسار | `appointments.cancel` موعد |
| `PATCH /api/appointments/[id]` | قائم | قائم | موجود | `appointments.arrive` عند الوصول | `appointments.edit` موعد |
| `GET /api/appointments/availability` | قائم | قائم | موجود | حراسة المسار | موعد |
| `GET /api/appointments/mine` | حوّل | حوّل | موجود | حراسة المسار | موعد |
| `GET /api/audit` | قائم | قائم | موجود | حراسة المسار | `audit.view` |
| `POST /api/auth/login` | دخول | دخول | موجود | جلسة الحساب الحالي | — |
| `POST /api/auth/logout` | دخول | دخول | موجود | إنهاء جلسة الحساب الحالي | — |
| `GET /api/auth/me` | دخول | دخول | موجود | ترطيب الحساب الحالي | — |
| `POST /api/auth/password` | ذاتي | ذاتي | موجود | حراسة المسار | — |
| `POST /api/auth/setup` | دخول | دخول | موجود | حراسة المسار | — |
| `GET /api/backup` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `GET /api/backup/documents` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `GET /api/backup/full` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `GET /api/booking-requests` | حوّل | حوّل | موجود | حراسة المسار | `appointments.create` |
| `PATCH /api/booking-requests/[id]` | حوّل | حوّل | موجود | حراسة المسار | — |
| `PATCH /api/cases/[id]` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `GET /api/ceph-reference-sets` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.xrays.view` |
| `DELETE /api/ceph/[id]` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ceph.analyze` مريض |
| `GET /api/ceph/[id]` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.xrays.view` مريض |
| `PATCH /api/ceph/[id]` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ceph.analyze` مريض |
| `POST /api/ceph/[id]/ai-analyze` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `POST /api/ceph/[id]/complete` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ceph.analyze` مريض |
| `POST /api/ceph/[id]/duplicate` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ceph.analyze` مريض |
| `GET /api/ceph/compare` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.xrays.view` مريض |
| `GET /api/ceph/superimpose` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.xrays.view` مريض |
| `GET /api/display/notice` | حوّل | حوّل | موجود | حراسة المسار | `settings.view` |
| `PATCH /api/display/notice` | حوّل | حوّل | موجود | حراسة المسار | `settings.operational.edit` |
| `DELETE /api/documents/[id]` | حوّل | حوّل | موجود | حراسة المسار | `patients.documents.delete` مريض |
| `GET /api/documents/[id]` | حوّل | حوّل | موجود | `clinical.documents.view` للملف داخل النطاق | `clinical.xrays.view` مريض |
| `GET /api/executive` | قائم | قائم | موجود | حراسة المسار | `(reports.financial.view أو finance.commissions.view-own)` |
| `GET /api/executive/operations` | قائم | قائم | موجود | حراسة المسار | `finance.profits.view` |
| `GET /api/executive/pulse` | قائم | قائم | موجود | حراسة المسار | `finance.profits.view` |
| `GET /api/expense-attachments/[id]` | قائم | قائم | موجود | حراسة المسار | `finance.expenses.view` |
| `DELETE /api/expenses` | قائم | قائم | موجود | حراسة المصروف والمنع الخاص بالاستقبال | `finance.expenses.void` |
| `GET /api/expenses` | قائم | قائم | موجود | حراسة المصروف والمنع الخاص بالاستقبال | `finance.expenses.view` |
| `POST /api/expenses` | قائم | قائم | موجود | حراسة المصروف والمنع الخاص بالاستقبال | `finance.expenses.create` |
| `GET /api/expenses/[id]/attachments` | قائم | قائم | موجود | حراسة المسار | `finance.expenses.view` |
| `POST /api/expenses/[id]/attachments` | قائم | قائم | موجود | حراسة المسار | `finance.expenses.create` |
| `POST /api/expenses/attempts/retire` | غائب | قائم | غائب | الطريقة غائبة | `finance.expenses.create` |
| `POST /api/expenses/quote` | قائم | قائم | موجود | حراسة المسار | `finance.expenses.create` |
| `GET /api/export` | مالك | مالك | موجود | حراسة المسار | `clinic.data.export` |
| `GET /api/families` | حوّل | حوّل | موجود | حراسة المسار | `patients.edit` مريض |
| `POST /api/families` | حوّل | حوّل | موجود | حراسة المسار | `patients.edit` مريض |
| `GET /api/families/[id]` | حوّل | حوّل | موجود | حراسة المسار | مريض |
| `PATCH /api/families/[id]` | حوّل | حوّل | موجود | حراسة المسار | `patients.edit` مريض |
| `PUT /api/families/[id]/guarantor` | حوّل | حوّل | موجود | حراسة المسار | `patients.edit` مريض |
| `POST /api/families/[id]/members` | حوّل | حوّل | موجود | حراسة المسار | `patients.edit` مريض |
| `DELETE /api/families/[id]/members/[patientId]` | حوّل | حوّل | موجود | حراسة المسار | `patients.edit` مريض |
| `GET /api/finance/commission-overrides` | قائم | قائم | موجود | حراسة المسار | `finance.commissions.manage-rates` |
| `POST /api/finance/commission-overrides` | قائم | قائم | موجود | حراسة المسار | `finance.commissions.manage-rates` |
| `GET /api/finance/commission-participations` | غائب | قائم | غائب | الطريقة غائبة | `finance.commissions.manage-rates` |
| `POST /api/finance/commission-participations` | غائب | قائم | غائب | الطريقة غائبة | `finance.commissions.manage-rates` |
| `GET /api/finance/commissions` | قائم | قائم | موجود | حراسة المسار | `(finance.commissions.view-all أو finance.commissions.view-own)` |
| `GET /api/finance/debts` | حوّل | حوّل | موجود | حراسة المسار | `finance.patient-ledger.view` مريض |
| `DELETE /api/finance/expense-categories` | قائم | قائم | موجود | حراسة المسار | `settings.finance.edit` |
| `GET /api/finance/expense-categories` | قائم | قائم | موجود | حراسة المسار | `finance.expenses.view` |
| `PATCH /api/finance/expense-categories` | قائم | قائم | موجود | حراسة المسار | `settings.finance.edit` |
| `POST /api/finance/expense-categories` | قائم | قائم | موجود | حراسة المسار | `settings.finance.edit` |
| `GET /api/finance/fx` | قائم | قائم | موجود | حراسة المسار | `finance.reconciliation.view` |
| `POST /api/finance/fx` | قائم | قائم | موجود | حراسة المسار | `finance.fx.manage` |
| `GET /api/finance/lab-accounting` | قائم | قائم | موجود | منع الاستقبال قبل قراءة حسابات المختبر | `finance.reconciliation.view` |
| `PATCH /api/finance/lab-accounting` | قائم | قائم | موجود | منع الاستقبال قبل قراءة حسابات المختبر | `finance.reconciliation.manage` |
| `GET /api/finance/lab-reconciliation` | قائم | قائم | موجود | حراسة المسار | `finance.reconciliation.view` |
| `POST /api/finance/lab-reconciliation` | قائم | قائم | موجود | حراسة المسار | `finance.reconciliation.manage` |
| `GET /api/finance/reconciliation` | قائم | قائم | موجود | منع الاستقبال قبل قراءة التسوية | `finance.reconciliation.view` |
| `GET /api/finance/report` | قائم | قائم | موجود | ملخص الإيراد فقط، القراءة والتصدير منفصلان | `reports.financial.view` |
| `GET /api/hr/attendance` | قائم | قائم | موجود | حراسة المسار | `hr.attendance.record` |
| `POST /api/hr/attendance` | قائم | قائم | موجود | حراسة المسار | `hr.attendance.record` |
| `GET /api/hr/attendance/corrections` | قائم | قائم | موجود | حراسة المسار | `hr.attendance.correct` |
| `POST /api/hr/attendance/corrections` | قائم | قائم | موجود | حراسة المسار | `hr.attendance.correct` |
| `GET /api/hr/contracts` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `POST /api/hr/contracts` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `GET /api/hr/contracts/[id]` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `PATCH /api/hr/contracts/[id]` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `POST /api/hr/contracts/[id]` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `GET /api/hr/directory` | قائم | قائم | موجود | `hr.directory.view` لدليل محدود | `hr.directory.view` |
| `GET /api/hr/identity-preview` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `POST /api/hr/identity-preview` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `GET /api/hr/leaves` | قائم | قائم | موجود | `hr.leaves.view` ضمن نطاق الموظف | `hr.leaves.request` |
| `POST /api/hr/leaves` | قائم | قائم | موجود | `hr.leaves.request` | `hr.leaves.request` |
| `GET /api/hr/leaves/[id]` | قائم | قائم | موجود | `hr.leaves.view` ضمن نطاق الموظف | `hr.leaves.request` |
| `PATCH /api/hr/leaves/[id]` | قائم | قائم | موجود | حراسة المسار | `hr.leaves.approve` |
| `GET /api/hr/leaves/balances` | قائم | قائم | موجود | `hr.leaves.view` ضمن نطاق الموظف | `hr.leaves.request` |
| `POST /api/hr/leaves/balances` | قائم | قائم | موجود | حراسة المسار | `hr.leaves.request` |
| `GET /api/hr/payroll/disburse` | قائم | قائم | موجود | حراسة المسار | `hr.payroll.manage` |
| `POST /api/hr/payroll/disburse` | قائم | قائم | موجود | حراسة المسار | `hr.payroll.manage` |
| `GET /api/hr/payroll/history-preview` | قائم | قائم | موجود | حراسة المسار | `hr.payroll.manage` |
| `GET /api/hr/payroll/periods` | قائم | قائم | موجود | حراسة المسار | `hr.payroll.manage` |
| `POST /api/hr/payroll/periods` | قائم | قائم | موجود | حراسة المسار | `hr.payroll.manage` |
| `GET /api/hr/payroll/runs` | قائم | قائم | موجود | حراسة المسار | `hr.payroll.manage` |
| `POST /api/hr/payroll/runs` | قائم | قائم | موجود | حراسة المسار | `hr.payroll.manage` |
| `GET /api/hr/reports` | قائم | قائم | موجود | حراسة المسار | `hr.reports.view` |
| `GET /api/hr/schedules` | قائم | قائم | موجود | حراسة المسار | `hr.directory.view` |
| `POST /api/hr/schedules` | قائم | قائم | موجود | حراسة المسار | `hr.schedules.manage` |
| `GET /api/hr/schedules/[id]` | قائم | قائم | موجود | حراسة المسار | `hr.directory.view` |
| `PATCH /api/hr/schedules/[id]` | قائم | قائم | موجود | حراسة المسار | `hr.schedules.manage` |
| `GET /api/hr/settings` | قائم | قائم | موجود | حراسة المسار | `hr.settings.edit` |
| `PATCH /api/hr/settings` | قائم | قائم | موجود | حراسة المسار | `hr.settings.edit` |
| `GET /api/hr/settings/history` | قائم | قائم | موجود | حراسة المسار | `hr.settings.edit` |
| `GET /api/hr/staff` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `POST /api/hr/staff` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `GET /api/hr/staff/[id]` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `PATCH /api/hr/staff/[id]` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `GET /api/hr/staff/[id]/history` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `POST /api/hr/staff/[id]/history` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `GET /api/hr/staff/[id]/schedule-history` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `POST /api/hr/staff/[id]/schedule-history` | قائم | قائم | موجود | حراسة المسار | `hr.staff.manage` |
| `GET /api/inventory` | قائم | قائم | موجود | `inventory.references.view` | `inventory.references.view` |
| `POST /api/inventory` | قائم | قائم | موجود | `inventory.items.create` | `inventory.items.create` |
| `GET /api/inventory/[id]` | قائم | قائم | موجود | حراسة المسار | `inventory.references.view` |
| `PATCH /api/inventory/[id]` | قائم | قائم | موجود | تعديل الصنف أو تفعيله | `inventory.items.create` |
| `POST /api/inventory/[id]/movements` | قائم | قائم | موجود | `inventory.purchases.record` للشراء المحدد | `inventory.reconcile` |
| `GET /api/inventory/patient-cost` | قائم | قائم | موجود | حراسة المسار | `inventory.costs.view` مريض |
| `GET /api/inventory/procurement` | حوّل | حوّل | موجود | حراسة المشتريات وبوابة تفعيل التكامل | — |
| `POST /api/inventory/procurement` | حوّل | حوّل | موجود | حراسة المشتريات وبوابة تفعيل التكامل | — |
| `GET /api/inventory/value` | قائم | قائم | موجود | حراسة المسار | `inventory.costs.view` |
| `GET /api/invoices` | حوّل | حوّل | موجود | حراسة المسار | `finance.invoices.view` مريض |
| `POST /api/invoices` | حوّل | حوّل | موجود | `finance.invoices.create` | `finance.invoices.create` مريض |
| `GET /api/invoices/[id]` | حوّل | حوّل | موجود | مراجعتان محدودتان للإلغاء والوسم فقط وفق `view` | `finance.invoices.view` مريض |
| `PATCH /api/invoices/[id]` | حوّل | حوّل | موجود | `finance.invoices.cancel` / `finance.invoices.mark-paid` وفق الحالة | `finance.invoices.create` مريض |
| `GET /api/invoices/[id]/add-service` | حوّل | حوّل | غائب | الطريقة غائبة | `finance.invoices.create` مريض |
| `POST /api/invoices/[id]/add-service` | حوّل | حوّل | غائب | الطريقة غائبة | `finance.invoices.create` مريض |
| `PUT /api/invoices/[id]/add-service` | حوّل | حوّل | غائب | الطريقة غائبة | `finance.invoices.create` مريض |
| `GET /api/invoices/[id]/archive` | حوّل | حوّل | غائب | الطريقة غائبة | `finance.invoices.view` مريض |
| `POST /api/invoices/[id]/archive` | حوّل | حوّل | غائب | الطريقة غائبة | `finance.invoices.cancel` مريض |
| `GET /api/invoices/[id]/correct` | حوّل | حوّل | موجود | `finance.invoices.correct` | `finance.invoices.correct` مريض |
| `POST /api/invoices/[id]/correct` | حوّل | حوّل | موجود | `finance.invoices.correct` | `finance.invoices.correct` مريض |
| `GET /api/invoices/archive` | حوّل | حوّل | غائب | الطريقة غائبة | `finance.invoices.view` مريض |
| `POST /api/invoices/clinical-preview` | حوّل | حوّل | موجود | حراسة المسار | `finance.invoices.create` مريض |
| `GET /api/lab` | حوّل | حوّل | موجود | إسقاط منفصل، طلبات مريض بلا سعر | `clinical.lab.view` مريض |
| `POST /api/lab` | حوّل | حوّل | موجود | `lab.orders.create` في `view=operations` | `clinical.lab.order` مريض |
| `DELETE /api/lab/[id]` | حوّل | حوّل | موجود | حراسة المسار | `clinical.lab.cancel` مريض |
| `PATCH /api/lab/[id]` | حوّل | حوّل | موجود | تتبّع أو إلغاء محدد في `view=operations` | `clinical.lab.order` مريض |
| `GET /api/lab/backlog` | حوّل | حوّل | موجود | حراسة المسار | `clinical.lab.view` مريض |
| `GET /api/lab/pricing` | حوّل | حوّل | موجود | `finance.lab-price-list.view` للقائمة | `clinical.lab.view + finance.cost-prices.view` |
| `POST /api/lab/pricing` | حوّل | حوّل | موجود | حراسة المسار | `finance.lab-prices.edit` |
| `DELETE /api/lab/pricing/[id]` | حوّل | حوّل | موجود | حراسة المسار | `finance.lab-prices.edit` |
| `PUT /api/lab/pricing/[id]` | حوّل | حوّل | موجود | حراسة المسار | `finance.lab-prices.edit` |
| `GET /api/lab/services` | حوّل | حوّل | موجود | حراسة المسار | `clinical.lab.view` |
| `POST /api/lab/services` | حوّل | حوّل | موجود | حراسة المسار | `finance.lab-prices.edit` |
| `DELETE /api/lab/services/[id]` | حوّل | حوّل | موجود | حراسة المسار | `finance.lab-prices.edit` |
| `GET /api/lab/services/[id]` | حوّل | حوّل | موجود | حراسة المسار | `clinical.lab.view` |
| `PATCH /api/lab/services/[id]` | حوّل | حوّل | موجود | حراسة المسار | `finance.lab-prices.edit` |
| `GET /api/lab/work-intents/capability` | حوّل | حوّل | غائب | الطريقة غائبة | `clinical.lab.order` |
| `GET /api/laboratories` | حوّل | حوّل | موجود | حراسة المسار | `clinical.lab.view` |
| `POST /api/laboratories` | حوّل | حوّل | موجود | حراسة المسار | `clinical.laboratories.manage` |
| `DELETE /api/laboratories/[id]` | حوّل | حوّل | موجود | حراسة المسار | `clinical.laboratories.manage` |
| `GET /api/laboratories/[id]` | حوّل | حوّل | موجود | حراسة المسار | `clinical.lab.view` |
| `PATCH /api/laboratories/[id]` | حوّل | حوّل | موجود | حراسة المسار | `clinical.laboratories.manage` |
| `DELETE /api/messages` | قائم | قائم | موجود | حراسة المسار | `messages.use` |
| `GET /api/messages` | قائم | قائم | موجود | حراسة المسار | `messages.use` |
| `PATCH /api/messages` | قائم | قائم | موجود | حراسة المسار | `messages.use` |
| `POST /api/messages` | قائم | قائم | موجود | حراسة المسار | `messages.use` |
| `GET /api/messages/outbound` | قائم | قائم | موجود | حراسة المسار | `messages.use` |
| `POST /api/messages/outbound` | قائم | قائم | موجود | حراسة المسار | `messages.use` |
| `DELETE /api/opening-balances` | قائم | قائم | موجود | سياسة الرصيد السابق وشرط الإضافة أو التعديل | `finance.opening-balances.manage` |
| `GET /api/opening-balances` | قائم | قائم | موجود | سياسة الرصيد السابق وشرط الإضافة أو التعديل | `finance.reconciliation.view` |
| `POST /api/opening-balances` | قائم | قائم | موجود | سياسة الرصيد السابق وشرط الإضافة أو التعديل | `finance.opening-balances.manage` |
| `GET /api/opening-balances/access` | ذاتي | ذاتي | موجود | حراسة المسار | — |
| `GET /api/ortho` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ortho.view` مريض |
| `POST /api/ortho` | قائم | قائم | موجود | مستبعد من النقل | `clinical.ortho.edit` مريض |
| `GET /api/ortho/[id]` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ortho.view` مريض |
| `PATCH /api/ortho/[id]` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ortho.edit` مريض |
| `POST /api/ortho/[id]` | قائم | قائم | موجود | مستبعد من النقل | `clinical.ortho.edit` مريض |
| `GET /api/ortho/[id]/assessment` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ortho.view` مريض |
| `POST /api/ortho/[id]/assessment` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ortho.edit` مريض |
| `GET /api/ortho/[id]/followup-coverage` | حوّل | حوّل | غائب | الطريقة غائبة | `finance.agreements.manage` مريض |
| `POST /api/ortho/[id]/followup-coverage` | حوّل | حوّل | غائب | الطريقة غائبة | `finance.agreements.manage` مريض |
| `PUT /api/ortho/[id]/followup-coverage` | حوّل | حوّل | غائب | الطريقة غائبة | `finance.agreements.manage` مريض |
| `GET /api/ortho/[id]/strategy` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ortho.view` مريض |
| `POST /api/ortho/[id]/strategy` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ortho.edit` مريض |
| `POST /api/ortho/adjustments/[id]/billing-decision` | حوّل | حوّل | موجود | مستبعد من النقل | مريض |
| `POST /api/ortho/baseline` | قائم | قائم | موجود | مستبعد من النقل | `clinical.ortho.edit` مريض |
| `GET /api/ortho/billing-decisions` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ortho.view` مريض |
| `GET /api/ortho/followups` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.ortho.view` مريض |
| `GET /api/ortho/my-permissions` | غائب | ذاتي | موجود | مستبعد من النقل | — |
| `POST /api/ortho/presentation/[patientId]` | غائب | قائم | موجود | مستبعد من النقل | `clinical.ortho.view` مريض |
| `GET /api/ortho/workspace/[patientId]` | غائب | قائم | موجود | مستبعد من النقل | `clinical.ortho.view` مريض |
| `PUT /api/ortho/workspace/[patientId]` | غائب | قائم | موجود | مستبعد من النقل | `clinical.ortho.edit` مريض |
| `GET /api/parties` | قائم | قائم | موجود | حراسة المسار | `(finance.suppliers.view أو finance.payments.view أو inventory.references.view)` |
| `POST /api/parties` | قائم | قائم | موجود | حراسة المسار | `finance.parties.manage` |
| `PATCH /api/parties/[id]` | قائم | قائم | موجود | حراسة المسار | `finance.parties.manage` |
| `GET /api/party-openings` | قائم | قائم | موجود | حراسة المسار | `finance.opening-balances.manage` |
| `PATCH /api/party-openings` | قائم | قائم | موجود | حراسة المسار | `finance.opening-balances.manage` |
| `POST /api/party-openings` | قائم | قائم | موجود | حراسة المسار | `finance.opening-balances.manage` |
| `GET /api/patients` | حوّل | حوّل | موجود | إسقاط منفصل، هوية مريض برقم دقيق | مريض |
| `POST /api/patients` | حوّل | حوّل | موجود | `patients.create`، التسجيل وإعادة الطلب | `patients.create` |
| `DELETE /api/patients/[id]` | حوّل | حوّل | موجود | حراسة المسار | `patients.delete` مريض |
| `GET /api/patients/[id]` | حوّل | حوّل | موجود | حراسة المسار | مريض |
| `PATCH /api/patients/[id]` | حوّل | حوّل | موجود | حراسة المسار | `patients.edit` مريض |
| `GET /api/patients/[id]/arrival-panel` | حوّل | حوّل | موجود | حراسة المسار | مريض |
| `GET /api/patients/[id]/cases` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/patients/[id]/cases` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `GET /api/patients/[id]/ceph` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.xrays.view` مريض |
| `POST /api/patients/[id]/ceph` | حوّل | حوّل | موجود | مستبعد من النقل | `clinical.xrays.upload` مريض |
| `GET /api/patients/[id]/chart` | حوّل | حوّل | موجود | `clinical.chart.view` | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/patients/[id]/chart` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `GET /api/patients/[id]/clinical-context` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `GET /api/patients/[id]/contact` | حوّل | حوّل | موجود | حراسة المسار | مريض |
| `POST /api/patients/[id]/contact` | حوّل | حوّل | موجود | حراسة المسار | `patients.edit` مريض |
| `GET /api/patients/[id]/debt-repayments` | حوّل | حوّل | موجود | حراسة المسار | `finance.patient-ledger.view` مريض |
| `POST /api/patients/[id]/debt-repayments` | حوّل | حوّل | موجود | حراسة المسار | `finance.payments.collect` مريض |
| `POST /api/patients/[id]/debt-repayments/[arrangementId]/collect` | حوّل | حوّل | موجود | `finance.payments.collect` مع شروط القسط | `finance.payments.collect` مريض |
| `GET /api/patients/[id]/diagnoses` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/patients/[id]/diagnoses` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `GET /api/patients/[id]/documents` | حوّل | حوّل | موجود | `clinical.documents.view` | `clinical.xrays.view` مريض |
| `POST /api/patients/[id]/documents` | حوّل | حوّل | موجود | `clinical.documents.upload` | `clinical.xrays.upload` مريض |
| `GET /api/patients/[id]/endo` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/patients/[id]/endo` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `PATCH /api/patients/[id]/endo/[treatmentId]` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `PATCH /api/patients/[id]/endo/[treatmentId]/crown` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `PUT /api/patients/[id]/endo/[treatmentId]/visits` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `POST /api/patients/[id]/endo/[treatmentId]/visits/[endoVisitId]/addenda` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `GET /api/patients/[id]/family` | حوّل | حوّل | موجود | حراسة المسار | مريض |
| `GET /api/patients/[id]/historical-documents` | قائم | حوّل | موجود | حراسة المسار | مريض |
| `POST /api/patients/[id]/historical-documents` | قائم | حوّل | موجود | حراسة المسار | `patients.history.record` مريض |
| `POST /api/patients/[id]/historical-documents/[documentId]/correct` | قائم | حوّل | موجود | حراسة المسار | `patients.history.correct` مريض |
| `POST /api/patients/[id]/historical-documents/preview` | قائم | حوّل | موجود | حراسة المسار | `patients.history.record` مريض |
| `GET /api/patients/[id]/intake-history` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/patients/[id]/intake-history` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `GET /api/patients/[id]/ledger` | حوّل | حوّل | موجود | إسقاط منفصل، الرصيد الأدنى بحسب العملة | `finance.patient-ledger.view` مريض |
| `GET /api/patients/[id]/legacy` | قائم | حوّل | موجود | حراسة المسار | مريض |
| `GET /api/patients/[id]/legacy-balance-arrangement` | حوّل | حوّل | موجود | حراسة المسار | `finance.patient-ledger.view` مريض |
| `PATCH /api/patients/[id]/legacy-balance-arrangement` | قائم | حوّل | موجود | حراسة المسار | `finance.legacy.record` مريض |
| `POST /api/patients/[id]/legacy-balance-arrangement` | قائم | حوّل | موجود | حراسة المسار | `finance.legacy.record` مريض |
| `GET /api/patients/[id]/legacy-onboarding` | قائم | حوّل | موجود | حراسة المسار | مريض |
| `GET /api/patients/[id]/legacy-treatments` | قائم | حوّل | موجود | حراسة المسار | مريض |
| `POST /api/patients/[id]/legacy-treatments` | قائم | حوّل | موجود | حراسة المسار | `finance.legacy.record` مريض |
| `GET /api/patients/[id]/legacy-treatments/[agreementId]/void` | قائم | حوّل | موجود | حراسة المسار | `finance.legacy.void` مريض |
| `POST /api/patients/[id]/legacy-treatments/[agreementId]/void` | قائم | حوّل | موجود | حراسة المسار | `finance.legacy.void` مريض |
| `POST /api/patients/[id]/legacy-treatments/preview` | قائم | حوّل | موجود | حراسة المسار | `finance.legacy.record` مريض |
| `GET /api/patients/[id]/materials` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `GET /api/patients/[id]/medical-history` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/patients/[id]/medical-history` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `POST /api/patients/[id]/merge` | حوّل | حوّل | موجود | حراسة المسار | `patients.merge` مريض |
| `GET /api/patients/[id]/number` | حوّل | حوّل | غائب | الطريقة غائبة | `patients.number.manage` مريض |
| `PATCH /api/patients/[id]/number` | حوّل | غائب | غائب | الطريقة غائبة | `patients.number.manage` مريض |
| `PUT /api/patients/[id]/photo` | حوّل | حوّل | موجود | حراسة المسار | `patients.edit` مريض |
| `GET /api/patients/[id]/plans` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.view` مريض |
| `GET /api/patients/[id]/prescriptions` | قائم | قائم | موجود | `clinical.prescriptions.view` | `clinical.prescriptions.write` مريض |
| `GET /api/patients/[id]/problems` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/patients/[id]/problems` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `GET /api/patients/[id]/referrals` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/patients/[id]/referrals` | حوّل | حوّل | موجود | حراسة المسار | `clinical.referrals.manage` مريض |
| `GET /api/patients/[id]/responsibility` | حوّل | حوّل | غائب | الطريقة غائبة | `clinical.case-responsibility.change` مريض |
| `PATCH /api/patients/[id]/responsibility` | حوّل | حوّل | غائب | الطريقة غائبة | `clinical.case-responsibility.change` مريض |
| `GET /api/patients/[id]/return-booking-context` | حوّل | حوّل | غائب | الطريقة غائبة | مريض |
| `GET /api/patients/[id]/statement` | حوّل | حوّل | غائب | الطريقة غائبة | `finance.patient-ledger.view` مريض |
| `GET /api/patients/[id]/timeline` | حوّل | حوّل | موجود | حراسة المسار | مريض |
| `GET /api/patients/[id]/treatment-financial-context` | حوّل | حوّل | موجود | حراسة المسار | `finance.patient-ledger.view` مريض |
| `GET /api/patients/[id]/vitals` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/patients/[id]/vitals` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `GET /api/patients/[id]/workflow` | حوّل | حوّل | موجود | حراسة المسار | مريض |
| `POST /api/patients/import` | مالك | مالك | موجود | حراسة المسار | `clinic.data.import` |
| `POST /api/patients/import/legacy` | مالك | مالك | موجود | حراسة المسار | `clinic.data.import` |
| `GET /api/payables` | قائم | قائم | موجود | حراسة المسار | `finance.suppliers.view` |
| `POST /api/payables` | قائم | قائم | موجود | حراسة المسار | `finance.payables.record` |
| `GET /api/payments` | حوّل | حوّل | موجود | حراسة المسار | `finance.payments.view` مريض |
| `POST /api/payments` | حوّل | حوّل | موجود | `finance.payments.collect` للقبض | مريض |
| `POST /api/payments/[id]/correct` | حوّل | حوّل | موجود | حراسة المسار | `finance.payments.void` |
| `POST /api/payments/attempts/retire` | حوّل | حوّل | موجود | سحب محاولة القبض تحت `finance.payments.collect` | `finance.payments.collect` مريض |
| `PUT /api/plan-items/[id]/case` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `DELETE /api/plan-items/[id]/dependencies` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `POST /api/plan-items/[id]/dependencies` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `GET /api/plan-templates` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.view` |
| `POST /api/planned-visits/[id]/rebook` | حوّل | حوّل | موجود | حراسة المسار | `appointments.create` مريض |
| `POST /api/planned-visits/[id]/schedule` | حوّل | حوّل | موجود | حراسة المسار | `appointments.create` مريض |
| `GET /api/plans` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو finance.invoices.view أو finance.patient-ledger.view)` مريض |
| `POST /api/plans` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `PATCH /api/plans/[id]` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `POST /api/plans/[id]` | حوّل | حوّل | موجود | يتحقق فرع التحصيل من `finance.payments.collect` | `finance.payments.collect` مريض |
| `GET /api/plans/[id]/agreement-amendment` | حوّل | حوّل | موجود | حراسة المسار | `finance.agreements.manage` مريض |
| `POST /api/plans/[id]/agreement-amendment` | حوّل | حوّل | موجود | حراسة المسار | `finance.agreements.manage` مريض |
| `PUT /api/plans/[id]/agreement-amendment` | حوّل | حوّل | موجود | حراسة المسار | `finance.agreements.manage` مريض |
| `POST /api/plans/[id]/consent` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `POST /api/plans/[id]/financial-approval` | حوّل | حوّل | موجود | حراسة المسار | `finance.invoices.create` مريض |
| `DELETE /api/plans/[id]/items` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `PATCH /api/plans/[id]/items` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `POST /api/plans/[id]/items` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `GET /api/plans/[id]/reconcile` | حوّل | حوّل | موجود | حراسة المسار | `finance.agreements.manage` مريض |
| `POST /api/plans/[id]/reconcile` | حوّل | حوّل | موجود | حراسة المسار | `finance.agreements.manage` مريض |
| `PUT /api/plans/[id]/reconcile` | حوّل | حوّل | موجود | حراسة المسار | `finance.agreements.manage` مريض |
| `GET /api/plans/proposals` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `POST /api/plans/proposals` | حوّل | حوّل | موجود | حراسة المسار | `clinical.plans.edit` مريض |
| `POST /api/plans/reminders` | حوّل | حوّل | موجود | حراسة المسار | `appointments.create` مريض |
| `POST /api/prescriptions` | قائم | قائم | موجود | `clinical.prescriptions.issue` مع هوية الطبيب | `clinical.prescriptions.write` مريض |
| `POST /api/prescriptions/[id]/void` | قائم | قائم | موجود | حراسة المسار | `clinical.prescriptions.write` مريض |
| `POST /api/print-log` | ذاتي | ذاتي | موجود | للإيصال فقط، `print-own` أو `print-others` حسب المُصدر | — |
| `PATCH /api/problems/[id]` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `GET /api/provider-blocks` | حوّل | حوّل | موجود | حراسة المسار | موعد |
| `POST /api/provider-blocks` | حوّل | حوّل | موجود | حراسة المسار | `appointments.schedule.manage` موعد |
| `DELETE /api/provider-blocks/[id]` | حوّل | حوّل | موجود | حراسة المسار | `appointments.schedule.manage` موعد |
| `GET /api/recall` | حوّل | حوّل | موجود | حراسة المسار | مريض |
| `POST /api/recall` | حوّل | حوّل | موجود | حراسة المسار | `appointments.create` مريض |
| `PATCH /api/referrals/[id]` | حوّل | حوّل | موجود | حراسة المسار | `clinical.referrals.manage` مريض |
| `POST /api/referrals/[id]/transition` | حوّل | حوّل | موجود | حراسة المسار | `clinical.referrals.manage` مريض |
| `GET /api/referrals/mine` | حوّل | حوّل | موجود | حراسة المسار | `clinical.referrals.manage` |
| `GET /api/report` | قائم | قائم | موجود | حراسة المسار | `reports.operational.view` |
| `GET /api/reports` | قائم | قائم | موجود | حراسة المسار | `reports.financial.view` |
| `GET /api/reports/daily-clinic` | قائم | قائم | موجود | حراسة المسار | `reports.operational.view` |
| `DELETE /api/reports/saved` | قائم | قائم | موجود | حراسة المسار | `reports.operational.view` |
| `GET /api/reports/saved` | قائم | قائم | موجود | حراسة المسار | `reports.operational.view` |
| `PATCH /api/reports/saved` | قائم | قائم | موجود | حراسة المسار | `reports.operational.view` |
| `POST /api/reports/saved` | قائم | قائم | موجود | حراسة المسار | `reports.operational.view` |
| `DELETE /api/service-materials` | قائم | قائم | موجود | حراسة المسار | `settings.operational.edit` |
| `GET /api/service-materials` | قائم | قائم | موجود | حراسة المسار | `finance.cost-prices.view` |
| `POST /api/service-materials` | قائم | قائم | موجود | حراسة المسار | `settings.operational.edit` |
| `GET /api/services` | قائم | قائم | موجود | حراسة المسار | `finance.service-prices.view` |
| `POST /api/services` | قائم | قائم | موجود | حراسة المسار | `finance.service-prices.edit` |
| `PATCH /api/services/[id]` | قائم | قائم | موجود | حراسة المسار | `finance.service-prices.edit` |
| `POST /api/services/prices` | قائم | قائم | موجود | حراسة المسار | `finance.service-prices.edit` |
| `POST /api/services/provisional` | قائم | قائم | موجود | حراسة المسار | `finance.service-prices.edit` |
| `GET /api/settings` | حوّل | حوّل | موجود | حراسة المسار | `settings.view` |
| `PATCH /api/settings` | حوّل | حوّل | موجود | حراسة المسار | `(settings.operational.edit أو settings.finance.edit)` |
| `POST /api/settings` | حوّل | حوّل | موجود | حراسة المسار | `(settings.operational.edit أو settings.finance.edit)` |
| `GET /api/settings/ai` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `PUT /api/settings/ai` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `GET /api/settings/ai/providers` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `POST /api/settings/ai/providers` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `DELETE /api/settings/ai/providers/[id]` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `PUT /api/settings/ai/providers/[id]` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `POST /api/settings/ai/providers/[id]/test` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `POST /api/settings/ai/providers/reorder` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `POST /api/settings/ai/test` | مستبعد | مستبعد | موجود | مستبعد من النقل | — |
| `GET /api/settings/appointment-services` | قائم | قائم | موجود | عرض/إنشاء/تعديل خدمة الموعد بحسب الطريقة والحقول | `settings.view` |
| `POST /api/settings/appointment-services` | قائم | قائم | موجود | عرض/إنشاء/تعديل خدمة الموعد بحسب الطريقة والحقول | `settings.operational.edit` |
| `PATCH /api/settings/appointment-services/[id]` | قائم | قائم | موجود | عرض/إنشاء/تعديل خدمة الموعد بحسب الطريقة والحقول | `settings.operational.edit` |
| `GET /api/settings/backup` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `DELETE /api/settings/backup/archive/[backupId]` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `GET /api/settings/backup/config` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `POST /api/settings/backup/config` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `GET /api/settings/backup/restore` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `POST /api/settings/backup/restore` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `GET /api/settings/backup/run` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `POST /api/settings/backup/run` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `GET /api/settings/display/announcements` | قائم | قائم | موجود | حراسة المسار | `settings.view` |
| `POST /api/settings/display/announcements` | قائم | قائم | موجود | حراسة المسار | `settings.operational.edit` |
| `DELETE /api/settings/display/announcements/[id]` | قائم | قائم | موجود | حراسة المسار | `settings.operational.edit` |
| `PATCH /api/settings/display/announcements/[id]` | قائم | قائم | موجود | حراسة المسار | `settings.operational.edit` |
| `PATCH /api/settings/display/announcements/reorder` | قائم | قائم | موجود | حراسة المسار | `settings.operational.edit` |
| `GET /api/settings/history` | قائم | قائم | موجود | حراسة المسار | `audit.view` |
| `GET /api/settings/login-photo` | مالك | مالك | موجود | حراسة المسار | `settings.integrations.change` |
| `PATCH /api/settings/login-photo` | مالك | مالك | موجود | حراسة المسار | `settings.integrations.change` |
| `POST /api/settings/login-photo` | مالك | مالك | موجود | حراسة المسار | `settings.integrations.change` |
| `GET /api/settings/material-rates` | قائم | قائم | موجود | حراسة المسار | `settings.view` |
| `POST /api/settings/material-rates` | قائم | قائم | موجود | حراسة المسار | `settings.operational.edit` |
| `GET /api/settings/messaging` | مالك | مالك | موجود | حراسة المسار | `settings.integrations.change` |
| `PUT /api/settings/messaging` | مالك | مالك | موجود | حراسة المسار | `settings.integrations.change` |
| `POST /api/settings/messaging/test` | مالك | مالك | موجود | حراسة المسار | `settings.integrations.change` |
| `GET /api/settings/ortho-privacy` | غائب | مالك | غائب | الطريقة غائبة | `settings.security.change` |
| `PUT /api/settings/ortho-privacy` | غائب | مالك | غائب | الطريقة غائبة | `settings.security.change` |
| `GET /api/settings/patient-numbering` | قائم | قائم | غائب | الطريقة غائبة | `settings.operational.edit` |
| `PATCH /api/settings/patient-numbering` | قائم | غائب | غائب | الطريقة غائبة | `settings.operational.edit` |
| `POST /api/settings/production-backup` | مالك | مالك | موجود | حراسة المسار | `clinic.backup.manage` |
| `GET /api/settings/readiness` | قائم | قائم | موجود | حراسة المسار | `audit.view` |
| `GET /api/settings/reset` | مالك | مالك | موجود | حراسة المسار | `clinic.reset` |
| `POST /api/settings/reset` | مالك | مالك | موجود | حراسة المسار | `clinic.reset` |
| `GET /api/shifts` | حوّل | حوّل | موجود | حراسة الوردية وإسقاط الاستقبال | `finance.shifts.view` |
| `PATCH /api/shifts` | حوّل | حوّل | موجود | حراسة الوردية وإسقاط الاستقبال | `finance.shifts.operate` |
| `POST /api/shifts` | حوّل | حوّل | موجود | حراسة الوردية وإسقاط الاستقبال | `finance.shifts.operate` |
| `POST /api/shifts/opening-corrections` | غائب | حوّل | غائب | الطريقة غائبة | `finance.shifts.review-opening` |
| `GET /api/shifts/opening-reviews` | غائب | حوّل | غائب | الطريقة غائبة | `finance.shifts.view` |
| `POST /api/shifts/opening-reviews` | غائب | حوّل | غائب | الطريقة غائبة | `finance.shifts.review-opening` |
| `GET /api/tasks` | قائم | قائم | موجود | حراسة المسار | `tasks.use` |
| `POST /api/tasks` | قائم | قائم | موجود | حراسة المسار | `tasks.use` |
| `GET /api/tasks/[id]` | قائم | قائم | موجود | حراسة المسار | `tasks.use` |
| `PATCH /api/tasks/[id]` | قائم | قائم | موجود | حراسة المسار | `tasks.use` |
| `POST /api/tasks/[id]/checklist` | قائم | قائم | موجود | حراسة المسار | `tasks.use` |
| `POST /api/tasks/[id]/comments` | قائم | قائم | موجود | حراسة المسار | `tasks.use` |
| `DELETE /api/tasks/[id]/links` | قائم | قائم | موجود | حراسة المسار | `tasks.use` |
| `POST /api/tasks/[id]/links` | قائم | قائم | موجود | حراسة المسار | `tasks.use` |
| `GET /api/users` | قائم | قائم | موجود | حراسة المسار | `staff.view` |
| `POST /api/users` | قائم | قائم | موجود | حراسة المسار | `staff.accounts.create` |
| `PATCH /api/users/[id]` | قائم | قائم | موجود | حراسة المسار | `staff.profile.edit` |
| `GET /api/visits` | حوّل | حوّل | موجود | إسقاط منفصل، زيارات المريض | مريض |
| `POST /api/visits` | حوّل | حوّل | موجود | حراسة المسار | `visits.manage` مريض |
| `DELETE /api/visits/[id]` | حوّل | حوّل | موجود | حراسة المسار | `visits.delete` مريض |
| `PATCH /api/visits/[id]` | حوّل | حوّل | موجود | حراسة المسار | `visits.manage` مريض |
| `GET /api/visits/[id]/billing-preview` | حوّل | حوّل | موجود | حراسة المسار | `finance.invoices.view` مريض |
| `GET /api/visits/[id]/clinical` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/visits/[id]/clinical` | حوّل | حوّل | موجود | حراسة المسار | `clinical.visits.document` مريض |
| `GET /api/visits/[id]/financial-context` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.visits.document أو finance.invoices.view)` مريض |
| `GET /api/visits/[id]/lab-work-command` | حوّل | حوّل | غائب | الطريقة غائبة | `clinical.lab.order` مريض |
| `GET /api/visits/[id]/materials` | حوّل | حوّل | موجود | حراسة المسار | `(clinical.plans.view أو clinical.visits.document أو clinical.xrays.view)` مريض |
| `POST /api/visits/[id]/next` | حوّل | حوّل | موجود | حراسة المسار | `appointments.create` مريض |
| `POST /api/visits/[id]/reception-handoff` | قائم | قائم | موجود | حراسة المسار | `visits.manage` مريض |
| `GET /api/visits/[id]/walkout` | حوّل | حوّل | موجود | حراسة المسار | `finance.invoices.view` مريض |
| `GET /api/visits/readiness` | حوّل | حوّل | موجود | حراسة المسار | مريض |
| `GET /api/waiting-list` | حوّل | حوّل | موجود | إسقاط منفصل، انتظار المريض | موعد |
| `POST /api/waiting-list` | حوّل | حوّل | موجود | `waiting.entries.create` | `appointments.edit` موعد |
| `GET /api/waiting-list/[id]` | حوّل | حوّل | موجود | حراسة المسار | موعد |
| `PATCH /api/waiting-list/[id]` | حوّل | حوّل | موجود | `waiting.entries.edit-preferences` أو `waiting.entries.close` للفرع المحدد | `appointments.edit` موعد |
