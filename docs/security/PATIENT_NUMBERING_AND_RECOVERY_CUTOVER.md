# الترقيم الموحّد واستعادة النسخ وربط هوية المالك (`#636`)

توثّق هذه الورقة عقد الأمان والتشغيل لباب **الترقيم واستعادة النسخ** مع إبقاء بيانات العيادة الحالية وأرقامها مقفلةً افتراضيًا دون أي مساس.

## 1. الإقفال الافتراضي وشروط التفعيل (`Fail-Closed`)
يبقى تعديل بادئة ترقيم ملفات المرضى ورقم البداية **مقفلًا افتراضيًا (`503` / `403`)** في الكود التشغيلي ولا تغيّر دالة `ensureSchema()` مخطط القاعدة الملتزم (`schema/current-schema-contract.pg18.json`). لا يُفتح التعديل إلا عند تحقق الشروط الأربعة معًا لحظيًا داخل معاملة `READ COMMITTED`:
1. **تحقق هوية المالك (`owner_proof`)**: ارتباط الجلسة الحالية ونسخة بيانات الدخول الحالية بحساب المالك الموثّق عبر رمز لمرة واحدة قصير العمر (`60` ثانية كحد أقصى) من قاعدة `owner_proof` المستقلة (`evaluateOwnerAuthorityForSession` يُعيد `kind === "verified_owner"`). يُرفض غير المالك وأي مدير آخر بـ `403`.
2. **مخطط سياسة الترقيم المقيدة بالبادئة**: وجود `public.patient_numbering_policy` مع القيد `patient_numbering_managed_first_range` المحدود بـ `repeat('9', 19 - length(prefix))::bigint` بحيث لا يتجاوز طول `patient_number` عشرين حرفًا (`<= 20`).
3. **السجل الدائم المستقل (`numbering_authority` / `numbering_bridge`)**: اتصال نشط بقاعدة السجل الدائم المستقلة خارج جداول `public` وملفات النسخ الاحتياطية، يحفظ أعلى رقم صدر (`reserved_through`) لكل بادئة بـ `synchronous_commit = on`.
4. **حارس منع النسخة القديمة (`Old-Version Fence`)**: تفعيل المشغّلات الثلاثة (`patient_number_insert_begin`، `patient_number_guard`، `patient_number_insert_end`) على جدول `public.patients`.

إذا تعذّر إثبات أي شرط، يبقى التفعيل مقفلًا ويُسجَّل السبب في سجل التدقيق (`patient_numbering.activation_blocked`) وفي استجابة الواجهة والـ API.

## 2. عدم المساس بالأرقام التاريخية وتوحيد الإصدار
- اختيار بادئة جديدة ورقم بداية (مثل `BRW` + `7000`) يطبّق حصريًا على الملفات الجديدة، ولا يغيّر أي `patients.patient_number` سابق، ولا يمسّ `invoices.invoice_number` أو إيصالات القبض أو سندات الصرف.
- يمنع المشغّل `aqlan_guard_patient_number` أي `UPDATE` يحاول تعديل `patient_number` لمريض قائم برمز PostgreSQL `23514`.
- تمرّ كل مسارات إنشاء المرضى الأربعة في `lib/db.ts` (`createPatient`، `createPatientWithDuplicateReview`، `resolveVisitPatientDetailed`، `commitPatientImport`، `confirmBookingRequest`) عبر المخصّص الموحّد `resolvePatientNumberSql` (`public.aqlan_next_patient_number()`).

## 3. إعادة الطلب بعد ضياع الرد (`Idempotent Replay`)
- يدعم `POST /api/patients` كلاً من `requestId` في الجسم و`Idempotency-Key` في الترويسة بقفل استشاري داخل معاملة `READ COMMITTED` وإيصال غير قابل للتغيير في `audit_log`.
- عند ضياع الرد بعد الالتزام وإعادة إرسال نفس الطلب بنفس `requestId`، يُعاد المريض نفسه (`id` و`patientNumber`) دون حرق رقم جديد أو إنشاء ملف مكرر، وتُرفض الحمولة المختلفة بنفس المعرّف بـ `409`.

## 4. التحويل المعزول والاستعادة والتراجع (`Cutover & Rollback`)
- **التحويل (`Cutover`)**:
  1. تهيئة قاعدة `numbering_authority` المستقلة (`scripts/numbering-authority.mjs provision-local`).
  2. ربط قاعدة المصدر عبر `install-clinic-bridge` وتفعيل حارس `23514` ضد أي استعلام `INSERT` قديم لا يمرّ عبر `aqlan_next_patient_number()`.
  3. عند استعادة نسخة أقدم إلى قاعدة هدف معزولة، يُغلق الجيل القديم ذريًا عبر `cutover-generation` وتُربط قاعدة الهدف بالجيل الجديد، فيقفز المخصّص تلقائيًا فوق كل رقم صدر بعد أخذ النسخة الاحتياطية.
- **التراجع (`Rollback`)**:
  - قبل إصدار أي أرقام ببادئة مخصّصة غير `P`، يدعم `scripts/numbering-authority.mjs rollback-clinic-bridge` مزامنة `patient_number_seq` مع أعلى موضع في السجل المستقل ثم إزالة طبقة الجسر والمشغّلات لإعادة مخطط `public` إلى مطابقة حرفية (`0` فروق) مع `schema/current-schema-contract.pg18.json`.
  - بعد إصدار ملفات فعلية ببادئة مخصّصة (مثل `BRW-07000`)، يُرفض التراجع الآلي إلى عدّاد `P` القديم (`55000`) منعًا لخلط السلاسل.

## 5. خطوات التحقق المطلوبة على الاستينج (`Staging Verification Runbook`)
> [!IMPORTANT]
> لا تُشغَّل خطوات التهيئة الكتابية إلا على قواعد معزولة أو بعد استيفاء شروط البنية التحتية في الاستينج. الفحص التالي للقراءة فقط ولا يفعّل الترقيم ولا يمسّ بيانات أو حسابات حقيقية:

1. **فحص جاهزية قواعد الاستينج (قراءة فقط — `verify-prereqs`)**:
   ```bash
   node scripts/numbering-authority.mjs verify-prereqs \
     --clinic-url "$STAGING_DATABASE_URL" \
     --authority-url "$STAGING_NUMBERING_AUTHORITY_OPERATOR_URL" \
     --owner-proof-url "$STAGING_OWNER_PROOF_REDEEMER_URL" \
     --lineage "<staging-lineage>" \
     --json
   ```
   - تأكّد أن النتيجة تعيد `distinctFromClinic: true` لكل من `authority` و`ownerProof`، وأن `clinic.dblinkAvailable === true`، وأن `authoritySchemaPresent === true` و`ownerProofSchemaPresent === true` مع خلو مخطط `public` في القاعدتين المستقلتين (`*PublicEmpty === true`).
2. **التحقق من سياسة TLS عبر الشهادة الجذرية (عند الربط البعيد)**:
   - تحقّق من ضبط `PGSSL_ROOT_CERT_PEM` أو `PGSSL_ROOT_CERT` مع `sslmode=verify-full` لروابط `OWNER_PROOF_REDEEMER_URL` و`OWNER_PROOF_ISSUER_URL` و`reserverUrl` داخل `dblink` حتى لا يُفتح أي اتصال بعيد غير موثّق أو بصيغة `sslmode=disable`.
3. **بروفة ربط هوية المالك لحساب تجريبي على الاستينج (دون حساب ثانٍ)**:
   - سجّل الدخول بالحساب المقصود فقط (وليس حسابًا ثانيًا)، انسخ معرّف الهدف (`aqlan-owner-target:v1:...`) من بطاقة هوية المالك في `/settings`، وأصدر رمزًا قصير العمر (`60` ثانية) عبر `scripts/owner-proof-authority.mjs issue --ttl 60`، ثم تحقّق من قبوله لهذا الحساب ورفضه لأي مدير آخر بـ `403`، ثم اختبر `revoke` لإثبات سقوط الصلاحية الحصرية في الجلسة نفسها.
4. **بروفة التحويل ومنع النسخة/الجيل القديم ثم استعادة نسخة أقدم**:
   - تحقّق قبل التحويل من تغطية السجل المستقل لأعلى رقم تاريخي محلي (`next_available('P') > committed_consumed('P')`).
   - نفّذ `cutover-generation` من جيل الانتقال إلى الجيل المستهدف وتحقق من رفض أي عملية إصدار من الجيل القديم برمز `55000` ومنع أي `INSERT` قديم لا يمرّ عبر `aqlan_next_patient_number()` برمز `23514`.
   - عند استعادة نسخة أقدم مأخوذة قبل تغيير البادئة أو بعده إلى قاعدة معزولة، مرّر `--sync-choice-from-authority` إذا كانت النسخة الأقدم لا تحتوي صف `patient_numbering_policy` المحدَّث بعد التحقق التلقائي من تغطية الأرقام المحلية في السجل المستقل.

## 6. الشروط التي تتطلّب تحققًا مباشرًا على بيئة الاستينج الفعلية
رغم إغلاق كل المسارات والتحقّقات برمجيًا وإثباتها على `PostgreSQL 18 + dblink` وعلى التطبيق المبني، تبقى الشروط البنيوية الآتية خارج نطاق البروفة المعزولة ولا يجوز إعلان جاهزية التفعيل الحي قبل فحصها مباشرة على الاستينج:
1. **توفر إضافة `dblink` (`pg_available_extensions`) وصلاحية إنشائها** على خدمة PostgreSQL الخاصة بالاستينج في Railway.
2. **توفر قاعدتَي PostgreSQL مستقلتين فعليًا** على الاستينج (`owner_proof` و`numbering_authority`) غير مدمجتين مع قاعدة العيادة وخارج نطاق النسخ الاحتياطي التلقائي للعيادة، مع شهادة TLS الجذرية (`PGSSL_ROOT_CERT_PEM`).
3. **ضبط متغيرات البيئة الحية (`OWNER_PROOF_REDEEMER_URL` و`OWNER_PROOF_CLINIC` و`OWNER_PROOF_ENVIRONMENT`)** على خدمة التطبيق في الاستينج دون تعديل الحسابات أو الأسرار القائمة.

