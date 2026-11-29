# ربط هوية المالك السيادية واستعادة الوصول (Owner Identity Enrollment & Recovery)

توثّق هذه الوثيقة معمارية ربط هوية المالك بحسابه القائم في **AQLAN Center Mini**، وآلية التشغيل، وخطوات استعادة الوصول عند الطوارئ دون منح صفة المالك تلقائيًا لأي مدير، وخطوات التجربة القابلة للتكرار.

---

## ١. المبادئ الأمنية الحاكمة

1. **عدم إنشاء حساب ثانٍ أو كلمة مرور ثانية**: يدخل المالك بحسابه الحالي المعتاد في العيادة، ويربط صفة المالك بهذا الحساب نفسه من بطاقة **«هوية المالك السيادية»** داخل `/settings`.
2. **عدم اشتقاق الملكية من الدور أو أقدمية التسجيل**:
   - امتلاك دور `admin` أو كون الحساب أول حساب مسجّل في جدول `users` (`id = 1`) **لا يمنح صفة المالك إطلاقًا**.
   - تبقى `isOwner = false` لجميع الحسابات ما لم يُثبت الربط الحي في قاعدة الإثبات المستقلة.
3. **استقلال مُصدر الرمز عن التطبيق**:
   - تعمل جهة الإثبات في مخطط/قاعدة مستقلة (`owner_proof`) مفصولة الصلاحيات عبر ثلاثة أدوار في PostgreSQL:
     - `proof_custodian` (`NOLOGIN`): مالك الجداول والدوال (`SECURITY DEFINER` مع `search_path = pg_catalog, pg_temp`). لا يملك أي حساب خدمي وصولًا مباشرًا للجداول (`42501`).
     - `proof_issuer`: مخصّص لأداة المشغّل المستقلة [owner-proof-authority.mjs](../../scripts/owner-proof-authority.mjs) خارج التطبيق لإصدار رمز لمرة واحدة (`owner_proof.issue`) أو إلغاء الربط (`owner_proof.revoke_binding`). لا يحتاج هذا الدور إلى `DATABASE_URL` الخاصة بالعيادة ولا إلى `SESSION_SECRET`.
     - `proof_redeemer`: الاتصال المحدود الوحيد الممنوح للتطبيق عبر `OWNER_PROOF_REDEEMER_URL` لاسترداد الرمز (`owner_proof.redeem`) والتحقق اللحظي من الربط (`owner_proof.current_binding` و`owner_proof.bound_owner_account`).
4. **ربط رباعي الأبعاد وقصير العمر ولمرة واحدة**:
   - الرمز العشوائي (`256-bit` / 64 خانة سداسية عشرية) صالح لمدة **١ إلى ٦٠ ثانية كحد أقصى** وفق ساعة قاعدة البيانات (`pg_catalog.clock_timestamp()`) حتى بعد انتظار أقفال الصفوف.
   - يُقيَّد الرمز بأربعة عناصر معًا: **`(clinic, environment, account_id, credential_version)`**.
   - لا يُخزَّن الرمز الخام في قاعدة البيانات ولا يُسجَّل في سجلات التطبيق أو جدول التدقيق؛ تُحفظ بصمة `SHA-256` فقط وتُتقاعد نهائيًا في `owner_proof.used_digests` فور الإصدار.
5. **سريان الإلغاء الفوري وغياب الخدمة الآمن (Fail-Closed)**:
   - لا تُخزَّن صفة المالك داخل كوكي الجلسة؛ يتحقق الخادم لحظيًا في كل طلب حساس بمستوى عزل `READ COMMITTED`. عند تشغيل `revoke` تسقط صلاحيات المالك فورًا عن الجلسات المفتوحة دون الحاجة لتسجيل الخروج.
   - عند غياب خدمة الإثبات أو تعذّر الوصول إليها، **يستمر تسجيل الدخول المعتاد والعمل السريري واليومي بصورة طبيعية**، بينما تُحجب صلاحيات المالك الحصرية وتعديلات الحسابات الإدارية احترازيًا (`403`).
6. **بقاء الترقيم المخصّص مقفلًا**:
   - لا تفعّل هذه الحزمة ترقيم ملفات المرضى المخصّص (`numberingActivationLocked: true`)؛ يبقى تفعيل الترقيم بوابة مستقلة لاحقة.

---

## ٢. خطوات ربط هوية المالك في التشغيل

### المتغيرات البيئية للتطبيق (اتصال المسترد فقط)
يُزوَّد خادم التطبيق بالمتغيرات الثلاثة التالية فقط (دون صلاحية `proof_issuer` إطلاقًا):

```bash
OWNER_PROOF_REDEEMER_URL="postgresql://<redeemer_user>:<password>@<proof-db-host>:5432/<proof_db>"
OWNER_PROOF_CLINIC="aqlan-center-mini"
OWNER_PROOF_ENVIRONMENT="staging" # أو المعرّف المطابق للبيئة المعنية
```

### خطوات الربط من الواجهة
1. يسجّل د. عقلان الدخول بحسابه المعتاد في التطبيق ويفتح صفحة **الإعدادات (`/settings`)**.
2. في بطاقة **«هوية المالك السيادية»**، يظهر **معرّف جلسة الربط** بصيغة:
   `aqlan-owner-target:v1:<clinic>:<environment>:<accountId>:<credentialVersion>`
3. من الطرفية المستقلة الخاصة بالمشغّل (المتصلة بقاعدة الإثبات بدور `proof_issuer` فقط)، يُصدر رمز لمرة واحدة صالح لـ٦٠ ثانية:
   ```bash
   OWNER_PROOF_ISSUER_URL="postgresql://<issuer_user>:<password>@<proof-db-host>:5432/<proof_db>" \
     node scripts/owner-proof-authority.mjs issue \
     --target "aqlan-owner-target:v1:<clinic>:<environment>:<accountId>:<credentialVersion>" \
     --ttl 60
   ```
4. يُلصق الرمز المكوّن من 64 خانة في حقل **«رمز ربط المالك لمرة واحدة»** داخل البطاقة العربية ويُضغط **«ربط صفة المالك»** قبل انتهاء الـ٦٠ ثانية.

---

## ٣. استعادة الوصول عند الطوارئ (دون منح دور المالك تلقائيًا لأي مدير)

صُمّمت آلية الاستعادة بحيث **لا يوجد أي مسار تلقائي أو يدوي يمنح صفة المالك لأول مدير أو لأي مدير آخر عند الطوارئ**:

### الحالة أ: نسيان كلمة مرور المالك أو تغييرها
1. عند تغيير كلمة مرور حساب المالك (سواء عبر `/account` أو عبر أداة الطوارئ المستقلة `node scripts/reset-password.mjs <username> <new-password>`):
   - تتغيّر `credential_version` فورًا، فتتوقف صلاحيات المالك الحصرية تلقائيًا عن العمل (`state = "credential_rotated_self"`)؛ **وبذلك لو أعاد مشغّل أو شخص آخر تعيين كلمة المرور فلن يرث صفة المالك أبدًا**.
   - وفي الوقت نفسه، يبقى `bound_owner_account` محجوزًا لمعرّف حساب المالك في `owner_proof.scopes`، فلا يستطيع أي مدير آخر تعطيل حساب المالك أو الاستحواذ على الربط.
2. لاستعادة صفة المالك بعد تسجيل المالك دخوله بكلمته الجديدة:
   - أولًا يُلغى الربط القديم عبر أداة الإصدار المستقلة:
     ```bash
     OWNER_PROOF_ISSUER_URL="postgresql://..." \
       node scripts/owner-proof-authority.mjs revoke --clinic <clinic> --environment <env>
     ```
   - ثانيًا يضغط المالك **«تحديث حالة الإثبات»** في بطاقة `/settings` لقراءة `credentialVersion` الجديدة.
   - ثالثًا يُصدر رمز جديد لمرة واحدة عبر `issue --target ...` ويُربط الحساب من البطاقة.

### الحالة ب: الاشتباه بتسرّب جلسة مفتوحة أو الرغبة بإيقاف فوري لصلاحيات المالك
- يُشغَّل أمر الإلغاء فورًا من أداة الإصدار المستقلة:
  ```bash
  OWNER_PROOF_ISSUER_URL="postgresql://..." \
    node scripts/owner-proof-authority.mjs revoke --clinic <clinic> --environment <env>
  ```
- يسري الإلغاء في اللحظة نفسها على جميع الجلسات المفتوحة دون انتظار انتهاء صلاحية الكوكي، دون أن ينتقل دور المالك لأي مدير آخر.

### الحالة ج: توقّف قاعدة `owner_proof` أو فقدانها الكامل
1. **أثناء التوقّف**: يستمر تسجيل الدخول المعتاد للأطباء والاستقبال والمديرين بلا انقطاع، وتُقفل فقط العمليات السيادية الحصرية للمالك وتعديلات الحسابات الإدارية (`403`). لا يُرقّى أي حساب `admin` إلى مالك تلقائيًا تحت أي ظرف.
2. **إعادة التهيئة في قاعدة إثبات جديدة**:
   - تُنشأ قاعدة PostgreSQL فارغة ومستقلة، ويُطبَّق عليها المخطط [owner-proof-authority.sql](../../schema/owner-proof-authority.sql) مع إنشاء دوري `proof_issuer` و`proof_redeemer`.
   - تبدأ القاعدة الجديدة في حالة `unbound` (بلا مالك مفترض)، ثم يُصدر رمز جديد لحساب المالك الفعلي ويُربط من بطاقة `/settings`.

---

## ٤. خطوات التجربة القابلة للتكرار (للمراجعة المستقلة)

تعمل الأوامر التالية على شجرة نظيفة من هذا الالتزام ضد قاعدة PostgreSQL 18 محلية معزولة وتطبيق مبني بالكامل (دون أي اتصال ببيانات العيادة):

```bash
# 1) فحص الأنواع وقواعد ESLint وحراس الأجسام والمال والوحدات
npm run typecheck
npm run lint
npm run ci:scan:body
npm run scan:money
npx vitest run __tests__/owner-identity-enrollment.test.ts __tests__/http-permissions.test.ts __tests__/settings-ui.test.ts

# 2) فحص سلطة owner_proof المستقلة وتنافس الاتصالات والأدوار على PostgreSQL 18 معزولة
TEST_DATABASE_URL="postgresql://ci:ci@127.0.0.1:5432/aqlan_p1_test?sslmode=disable" \
  npx vitest run --config vitest.config.postgres.mts __tests__/postgres/owner-identity-authority.test.ts

# 3) بناء التطبيق الإنتاجي وتشغيل تجربة المتصفح والـHTTP الكاملة على التطبيق المبني
npm run build

# أ) بروفة مستقلة كاملة بقواعد معزولة في الذاكرة ومتصفح Chromium (بأمر واحد):
node scripts/rehearse-owner-identity-e2e.mjs

# ب) أو عبر بوابة اختبارات الأمن على خادم PostgreSQL 18 معزول:
TEST_DATABASE_URL="postgresql://ci:ci@127.0.0.1:5432/aqlan_p1_test?sslmode=disable" \
  npx vitest run --config vitest.config.security.mts __tests__/security-http/owner-identity-enrollment-ui.test.ts
```
