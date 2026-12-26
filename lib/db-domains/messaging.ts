import type { SessionPayload } from "../auth";
import { getPool, ensureSchema, insertAuditRow, type StaffAccount } from "../db";

// ─── المراسلة الداخلية ───────────────────────────────────────────────────────

/** صف رسالة كما يُعرض في المحادثة — جسم الصوت والمرفق لا يُحمّلان في القوائم أبدًا. */
export interface MessageReplyView {
  id: number;
  senderName: string | null;
  kind: "text" | "voice" | "file";
  body: string | null;
  voiceMs: number | null;
  fileName: string | null;
  deleted: boolean;
}

export interface MessageView {
  id: number;
  senderType: "user" | "patient";
  senderUserId: number | null;
  senderPatientId: number | null;
  senderName: string | null;
  recipientType: "user" | "patient" | "staff_all";
  recipientUserId: number | null;
  recipientPatientId: number | null;
  body: string | null;
  kind: "text" | "voice" | "file";
  voiceMime: string | null;
  voiceMs: number | null;
  fileName: string | null;
  fileMime: string | null;
  fileSize: number | null;
  createdAt: string;
  isUrgent: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  replyToId: number | null;
  replyTo: MessageReplyView | null;
  /** وقت قراءة الطرف الآخر لرسالتي — صحّان عند العرض لمرسِلها فقط. */
  readAt: string | null;
}

interface MessageRow {
  id: number;
  sender_type: "user" | "patient";
  sender_user_id: number | null;
  sender_patient_id: number | null;
  sender_name: string | null;
  recipient_type: "user" | "patient" | "staff_all";
  recipient_user_id: number | null;
  recipient_patient_id: number | null;
  body: string | null;
  kind: "text" | "voice" | "file";
  voice_mime: string | null;
  voice_ms: number | null;
  file_name: string | null;
  file_mime: string | null;
  file_size: number | null;
  created_at: Date;
  is_urgent: boolean;
  edited_at: Date | null;
  deleted_at: Date | null;
  reply_to_id: number | null;
  reply_kind: "text" | "voice" | "file" | null;
  reply_body: string | null;
  reply_voice_ms: number | null;
  reply_file_name: string | null;
  reply_deleted_at: Date | null;
  reply_sender_name: string | null;
  read_at: Date | null;
}

const MESSAGE_COLUMNS = `
  m.id, m.sender_type, m.sender_user_id, m.sender_patient_id, m.recipient_type,
  m.recipient_user_id, m.recipient_patient_id, m.body, m.kind, m.voice_mime, m.voice_ms,
  m.file_name, m.file_mime, m.file_size, m.created_at,
  m.is_urgent, m.edited_at, m.deleted_at, m.reply_to_id,
  rm.kind AS reply_kind, rm.body AS reply_body, rm.voice_ms AS reply_voice_ms,
  rm.file_name AS reply_file_name, rm.deleted_at AS reply_deleted_at,
  CASE WHEN rm.sender_type = 'user' THEN ru.display_name ELSE rp.full_name END AS reply_sender_name,
  CASE WHEN m.sender_type = 'user' THEN u.display_name ELSE p.full_name END AS sender_name,
  CASE
    WHEN m.sender_type = 'user' AND m.recipient_type = 'user'
      THEN (SELECT MIN(mr.read_at) FROM message_reads mr
             WHERE mr.message_id = m.id AND mr.user_id = m.recipient_user_id)
    WHEN m.sender_type = 'patient'
      THEN (SELECT MIN(mr.read_at) FROM message_reads mr WHERE mr.message_id = m.id)
    ELSE m.patient_read_at
  END AS read_at
  FROM messages m
  LEFT JOIN users u ON m.sender_type = 'user' AND u.id = m.sender_user_id
  LEFT JOIN patients p ON m.sender_type = 'patient' AND p.id = m.sender_patient_id
  LEFT JOIN messages rm ON rm.id = m.reply_to_id
  LEFT JOIN users ru ON rm.sender_type = 'user' AND ru.id = rm.sender_user_id
  LEFT JOIN patients rp ON rm.sender_type = 'patient' AND rp.id = rm.sender_patient_id`;

function toMessageView(row: MessageRow): MessageView {
  const isDeleted = Boolean(row.deleted_at);
  const replyDeleted = Boolean(row.reply_deleted_at);
  const reply: MessageReplyView | null = row.reply_to_id && row.reply_kind
    ? {
        id: row.reply_to_id,
        senderName: row.reply_sender_name,
        kind: row.reply_kind,
        body: replyDeleted ? null : row.reply_body,
        voiceMs: replyDeleted ? null : row.reply_voice_ms,
        fileName: replyDeleted ? null : row.reply_file_name,
        deleted: replyDeleted,
      }
    : null;
  return {
    id: row.id,
    senderType: row.sender_type,
    senderUserId: row.sender_user_id,
    senderPatientId: row.sender_patient_id,
    senderName: row.sender_name,
    recipientType: row.recipient_type,
    recipientUserId: row.recipient_user_id,
    recipientPatientId: row.recipient_patient_id,
    body: isDeleted ? null : row.body,
    kind: row.kind,
    voiceMime: isDeleted ? null : row.voice_mime,
    voiceMs: isDeleted ? null : row.voice_ms,
    fileName: isDeleted ? null : row.file_name,
    fileMime: isDeleted ? null : row.file_mime,
    fileSize: isDeleted ? null : row.file_size,
    createdAt: row.created_at.toISOString(),
    isUrgent: Boolean(row.is_urgent),
    editedAt: row.edited_at ? row.edited_at.toISOString() : null,
    deletedAt: row.deleted_at ? row.deleted_at.toISOString() : null,
    replyToId: row.reply_to_id,
    replyTo: reply,
    readAt: row.read_at ? row.read_at.toISOString() : null,
  };
}

export interface SendMessageInput {
  senderType: "user" | "patient";
  senderUserId: number | null;
  senderPatientId: number | null;
  recipientType: "user" | "patient" | "staff_all";
  recipientUserId: number | null;
  recipientPatientId: number | null;
  body: string | null;
  kind: "text" | "voice" | "file";
  voiceMime: string | null;
  voiceData: string | null;
  voiceMs: number | null;
  fileName: string | null;
  fileMime: string | null;
  fileSize: number | null;
  fileData: string | null;
  /** عاجلة — من بوابة المريض حصرًا؛ الإرسال من الطاقم يتجاهلها. */
  isUrgent?: boolean;
  /** ردّ على رسالة سابقة في الخيط نفسه — يُتحقق منها قبل الإدراج. */
  replyToId?: number | null;
}

/**
 * هل تقع الرسالة المردود عليها في الخيط نفسه الذي يُرسل إليه؟
 *
 * الردّ اقتباس فقرة من المحادثة، والاقتباس من خيطٍ آخر تحويلٌ خفي للسياق:
 * من يفتح خيط المريض يرى اقتباسًا من محادثة زميلين ما كان له أن يراها.
 * الفحص هنا يطابق مفاتيح الخيط (طرفي المحادثة المباشرة، أو خيط المريض، أو
 * الخيط الجماعي) فلا يعبر ردٌّ جدارًا بين المحادثات.
 */
async function replyFitsThread(replyToId: number, input: {
  senderType: "user" | "patient";
  senderUserId: number | null;
  senderPatientId: number | null;
  recipientType: "user" | "patient" | "staff_all";
  recipientUserId: number | null;
  recipientPatientId: number | null;
}): Promise<boolean> {
  const { rows } = await getPool().query<{
    sender_type: string; sender_user_id: number | null; sender_patient_id: number | null;
    recipient_type: string; recipient_user_id: number | null; recipient_patient_id: number | null;
  }>(
    `SELECT sender_type, sender_user_id, sender_patient_id,
       recipient_type, recipient_user_id, recipient_patient_id
     FROM messages WHERE id = $1 AND deleted_at IS NULL`,
    [replyToId],
  );
  const reply = rows[0];
  if (!reply) return false;

  // محادثة مباشرة بين عضوين: الردّ يجب أن يكون من رسائل هذا الثنائي بالذات.
  if (input.recipientType === "user" && input.senderType === "user") {
    const pair = new Set([input.senderUserId, input.recipientUserId]);
    return reply.sender_type === "user" && reply.recipient_type === "user"
      && pair.has(reply.sender_user_id) && pair.has(reply.recipient_user_id);
  }

  // خيط مريض: الردّ من رسائل هذا المريض أو إليه.
  const threadPatientId = input.senderType === "patient"
    ? input.senderPatientId
    : input.recipientType === "patient" ? input.recipientPatientId : null;
  if (threadPatientId !== null) {
    return (reply.sender_type === "patient" && reply.sender_patient_id === threadPatientId)
      || (reply.recipient_type === "patient" && reply.recipient_patient_id === threadPatientId);
  }

  // الخيط الجماعي للطاقم.
  if (input.recipientType === "staff_all" && input.senderType === "user") {
    return reply.sender_type === "user" && reply.recipient_type === "staff_all";
  }
  return false;
}

/**
 * إدراج رسالة واحدة — كل مرسِل يمرّ من هنا: الطاقم والبوابة على السواء.
 *
 * المرسِل يقرأ رسالته مقروءةً من لحظتها (سطر قراءةٍ له) فلا تظهر له غير مقروءة
 * في محادثته هو، بينما تبقى عند الطرف الآخر حتى يفتحها.
 */
export async function insertMessage(input: SendMessageInput): Promise<MessageView> {
  await ensureSchema();
  const urgent = input.isUrgent === true && input.senderType === "patient";
  let replyToId: number | null = null;
  if (input.replyToId) {
    const fits = await replyFitsThread(input.replyToId, input);
    if (!fits) throw new Error("reply-out-of-thread");
    replyToId = input.replyToId;
  }
  const { rows } = await getPool().query<MessageRow>(
    `INSERT INTO messages (
       sender_type, sender_user_id, sender_patient_id,
       recipient_type, recipient_user_id, recipient_patient_id,
       body, kind, voice_mime, voice_data, voice_ms,
       file_name, file_mime, file_size, file_data, is_urgent, reply_to_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING id, sender_type, sender_user_id, sender_patient_id,
       recipient_type, recipient_user_id, recipient_patient_id,
       body, kind, voice_mime, voice_ms,
       file_name, file_mime, file_size, created_at,
       is_urgent, edited_at, deleted_at, reply_to_id`,
    [
      input.senderType, input.senderUserId, input.senderPatientId,
      input.recipientType, input.recipientUserId, input.recipientPatientId,
      input.body, input.kind, input.voiceMime, input.voiceData, input.voiceMs,
      input.fileName, input.fileMime, input.fileSize, input.fileData,
      urgent, replyToId,
    ],
  );
  const row = rows[0];
  let senderName: string | null = null;
  if (input.senderType === "user" && input.senderUserId) {
    const nameRes = await getPool().query<{ display_name: string }>(
      `SELECT display_name FROM users WHERE id = $1`, [input.senderUserId],
    );
    senderName = nameRes.rows[0]?.display_name ?? null;
  } else if (input.senderType === "patient" && input.senderPatientId) {
    const nameRes = await getPool().query<{ full_name: string }>(
      `SELECT full_name FROM patients WHERE id = $1`, [input.senderPatientId],
    );
    senderName = nameRes.rows[0]?.full_name ?? null;
  }
  if (input.senderType === "user" && input.senderUserId) {
    await getPool().query(
      `INSERT INTO message_reads (message_id, user_id) VALUES ($1, $2)
       ON CONFLICT (message_id, user_id) DO NOTHING`,
      [row.id, input.senderUserId],
    );
  }
  return toMessageView({
    ...row,
    sender_name: senderName,
    reply_kind: null, reply_body: null, reply_voice_ms: null,
    reply_file_name: null, reply_deleted_at: null, reply_sender_name: null,
    read_at: null,
  });
}

/**
 * رسائل محادثة مباشرة بين عضوين من الطاقم — بالترتيب، وبلا جسم الصوت.
 *
 * القراءة هنا شخصية: صحّا التعليم لرسالتي يظهران عندما فتحها زميلي، والفحص
 * داخل الاستعلام على سطر قراءة الطرف الآخر بالذات لا أي سطر.
 */
export async function directMessages(userId: number, otherUserId: number): Promise<MessageView[]> {
  await ensureSchema();
  const { rows } = await getPool().query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     WHERE m.sender_type = 'user' AND m.recipient_type = 'user'
       AND ((m.sender_user_id = $1 AND m.recipient_user_id = $2)
         OR (m.sender_user_id = $2 AND m.recipient_user_id = $1))
     ORDER BY m.id ASC LIMIT 500`,
    [userId, otherUserId],
  );
  return rows.map(toMessageView);
}

/**
 * رسائل خيط المريض — كل ما قيل بين المريض والعيادة، من أيّ طرف كان.
 *
 * رسائل المريض موجّهة إلى الطاقم كلهم (staff_all) فردّ الطاقم موجّه إلى المريض،
 * والخيط يجمعهما في شاشة واحدة يقرؤها الطاقم جميعًا. وصحّا القراءة لكل رسالة:
 * رسالة المريض قرأها أول طاقم فتحها (أقرب قراءة من message_reads)، ورسالة
 * الطاقم قرأها المريض لحظة فتحه البوابة (عمود patient_read_at).
 */
export async function patientThreadMessages(patientId: number): Promise<MessageView[]> {
  await ensureSchema();
  const { rows } = await getPool().query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     WHERE (m.sender_type = 'patient' AND m.sender_patient_id = $1)
        OR (m.recipient_type = 'patient' AND m.recipient_patient_id = $1)
     ORDER BY m.id ASC LIMIT 500`,
    [patientId],
  );
  return rows.map(toMessageView);
}

/**
 * فتح المريض خيطه قراءةٌ لردّ الطاقم — علامة صحّين عند المرسِل.
 *
 * التحديث شرطيّ على patient_read_at IS NULL فلا يمسّ الطابع الزمني الأول للقراءة
 * مهما أعاد المريض فتح البوابة — الصحّان يحكيان «وصلت عيناه» لا «فتح التبويب».
 */
export async function markPatientThreadReadByPatient(patientId: number): Promise<void> {
  await ensureSchema();
  await getPool().query(
    `UPDATE messages SET patient_read_at = NOW()
     WHERE recipient_type = 'patient' AND recipient_patient_id = $1
       AND patient_read_at IS NULL AND deleted_at IS NULL`,
    [patientId],
  );
}

/**
 * تعليم محادثة مقروءة لمستخدم واحد.
 *
 * تشمل الرسائل الموجهة إليه شخصيًا (direct) والواردة من المرضى (staff_all) في
 * هذه المحادثة وحدها — فتحُ المحادثة قراءةٌ لها، ولا يُمسّ ما لم يُفتح.
 */
export async function markConversationRead(userId: number, scope: {
  withUserId?: number; withPatientId?: number; broadcast?: boolean;
}): Promise<void> {
  await ensureSchema();
  const params: unknown[] = [userId];
  let scopeSql = "";
  if (scope.broadcast) {
    scopeSql = `m.recipient_type = 'staff_all' AND m.sender_type = 'user'`;
  } else if (scope.withUserId) {
    params.push(scope.withUserId);
    const other = params.length;
    scopeSql = `
      ((m.sender_user_id = $${other} AND m.recipient_type = 'user' AND m.recipient_user_id = $1)
        OR (m.recipient_user_id = $${other} AND m.sender_type = 'user' AND m.sender_user_id = $1))`;
  } else if (scope.withPatientId) {
    params.push(scope.withPatientId);
    const patient = params.length;
    scopeSql = `
      ((m.sender_type = 'patient' AND m.sender_patient_id = $${patient})
        OR (m.recipient_type = 'patient' AND m.recipient_patient_id = $${patient}))`;
  } else {
    return;
  }
  await getPool().query(
    `INSERT INTO message_reads (message_id, user_id)
     SELECT m.id, $1 FROM messages m
     WHERE ${scopeSql}
       AND NOT EXISTS (
         SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $1
       )`,
    params,
  );
}

/**
 * الخيط الجماعي للطاقم: كل رسالة بثّها عضوٌ للفريق كله — صفٌّ واحدٌ يراه
 * الجميع، وقراءةٌ شخصية لكل عضو على حدة.
 */
export async function broadcastMessages(): Promise<MessageView[]> {
  await ensureSchema();
  const { rows } = await getPool().query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS}
     WHERE m.recipient_type = 'staff_all' AND m.sender_type = 'user'
     ORDER BY m.id ASC LIMIT 500`,
  );
  return rows.map(toMessageView);
}

/** رسالة بمعرفها بصيغة العرض — لاستجابات التعديل والحذف. */
async function getMessageViewById(id: number): Promise<MessageView | null> {
  const { rows } = await getPool().query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS} WHERE m.id = $1`,
    [id],
  );
  const row = rows[0];
  return row ? toMessageView(row) : null;
}

export type MessageMutationResult =
  | { ok: true; message: MessageView }
  | { ok: false; reason: "not-found" | "not-allowed" | "already-deleted" | "patient-out-of-scope" };

/**
 * تعديل رسالة نصية أرسلها عضو طاقم — ملكية النصّ شرطٌ في نفس السطر.
 *
 * التعديل للنصّ حده، وصاحبه وحده، وما لم يُحذف: محاولة تعديل كلام غيري أو صوت
 * أو رسالة محذوفة تفشل في شرط WHERE نفسه فلا سباق ولا تحقّق مزدوج. والمحرّر
 * يُختم بedited_at فيعلم من يقرأ أن النصّ الذي أمامه قيل ثم قُوّل.
 */
export async function editStaffMessage(
  messageId: number, userId: number, body: string,
): Promise<MessageMutationResult> {
  await ensureSchema();
  const { rowCount } = await getPool().query(
    `UPDATE messages SET body = $3, edited_at = NOW()
     WHERE id = $1 AND sender_type = 'user' AND sender_user_id = $2
       AND kind = 'text' AND deleted_at IS NULL`,
    [messageId, userId, body],
  );
  if (!rowCount) return { ok: false, reason: "not-allowed" };
  const view = await getMessageViewById(messageId);
  if (!view) return { ok: false, reason: "not-found" };
  return { ok: true, message: view };
}

/** حذف لطيف لرسالة أرسلها عضو طاقم — قبرٌ يُرى مكانه، لا اختفاء يُنكر الكلام. */
export async function deleteStaffMessage(
  messageId: number, userId: number,
): Promise<MessageMutationResult> {
  await ensureSchema();
  const { rowCount } = await getPool().query(
    `UPDATE messages SET deleted_at = NOW()
     WHERE id = $1 AND sender_type = 'user' AND sender_user_id = $2
       AND deleted_at IS NULL`,
    [messageId, userId],
  );
  if (!rowCount) return { ok: false, reason: "not-allowed" };
  const view = await getMessageViewById(messageId);
  if (!view) return { ok: false, reason: "not-found" };
  return { ok: true, message: view };
}

/** تعديل رسالة المريض النصية من البوابة — ملكية المريض في شرط التحديث نفسه. */
export async function editPatientMessage(
  messageId: number, patientId: number, body: string,
): Promise<MessageMutationResult> {
  await ensureSchema();
  const { rowCount } = await getPool().query(
    `UPDATE messages SET body = $3, edited_at = NOW()
     WHERE id = $1 AND sender_type = 'patient' AND sender_patient_id = $2
       AND kind = 'text' AND deleted_at IS NULL`,
    [messageId, patientId, body],
  );
  if (!rowCount) return { ok: false, reason: "not-allowed" };
  const view = await getMessageViewById(messageId);
  if (!view) return { ok: false, reason: "not-found" };
  return { ok: true, message: view };
}

/** حذف لطيف لرسالة المريض من البوابة مع الاحتفاظ الآمن بالسجل في العهدة وتدقيق `portal.message.delete`. */
export async function deletePatientMessage(
  messageId: number,
  patientId: number,
  actorCtx?: { fullName?: string | null },
): Promise<MessageMutationResult> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{
      id: number;
      sender_type: "user" | "patient";
      sender_patient_id: number | null;
      recipient_type: "user" | "patient" | "staff_all";
      kind: "text" | "voice" | "file";
      deleted_at: Date | null;
      has_body: boolean;
      has_voice: boolean;
      has_file: boolean;
      file_mime: string | null;
      file_size: number | null;
      voice_ms: number | null;
    }>(
      `SELECT id, sender_type, sender_patient_id, recipient_type, kind, deleted_at,
              (body IS NOT NULL) AS has_body,
              (voice_data IS NOT NULL) AS has_voice,
              (file_data IS NOT NULL) AS has_file,
              file_mime, file_size, voice_ms
         FROM messages
        WHERE id = $1
        FOR UPDATE`,
      [messageId],
    );
    const target = rows[0];
    if (!target) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "not-found" };
    }
    if (target.sender_type !== "patient" || target.sender_patient_id !== patientId) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "not-allowed" };
    }
    if (target.deleted_at !== null) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "already-deleted" };
    }

    let fullName = actorCtx?.fullName ?? null;
    if (!fullName) {
      const pRes = await client.query<{ full_name: string }>(
        `SELECT full_name FROM patients WHERE id = $1`,
        [patientId],
      );
      fullName = pRes.rows[0]?.full_name ?? `#${patientId}`;
    }

    const { rowCount } = await client.query(
      `UPDATE messages
          SET deleted_at = NOW()
        WHERE id = $1 AND sender_type = 'patient' AND sender_patient_id = $2
          AND deleted_at IS NULL`,
      [messageId, patientId],
    );
    if (!rowCount) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "already-deleted" };
    }

    await insertAuditRow(client, {
      action: "portal.message.delete",
      entity: "message",
      entityId: messageId,
      details: {
        patientId,
        kind: target.kind,
        recipientType: target.recipient_type,
        hadBody: target.has_body,
        hadVoice: target.has_voice,
        hadFile: target.has_file,
        fileMime: target.file_mime,
        fileSize: target.file_size,
        voiceMs: target.voice_ms,
        storageRetained: true,
        retentionPolicyPending: true,
      },
      actor: `بوابة المريض: ${fullName}`,
      actorRole: "patient",
    });

    const viewRes = await client.query<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} WHERE m.id = $1`,
      [messageId],
    );
    const updatedRow = viewRes.rows[0];
    if (!updatedRow) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "not-found" };
    }
    await client.query("COMMIT");
    return { ok: true, message: toMessageView(updatedRow) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** جهة اتصال الطاقم: المستخدم النشط وحالة محادثته معي. */
export interface StaffConversationItem {
  userId: number;
  username: string;
  displayName: string;
  role: string;
  lastMessageId: number | null;
  lastKind: "text" | "voice" | "file" | null;
  lastBody: string | null;
  lastVoiceMs: number | null;
  lastFileName: string | null;
  lastAt: string | null;
  lastFromMe: boolean;
  lastDeleted: boolean;
  lastUrgent: boolean;
  unread: number;
}

/** خيط مريض: المريض وآخر ما قيل في خيطه. */
export interface PatientConversationItem {
  patientId: number;
  patientName: string;
  patientNumber: string;
  phone: string | null;
  lastMessageId: number | null;
  lastKind: "text" | "voice" | "file" | null;
  lastBody: string | null;
  lastVoiceMs: number | null;
  lastFileName: string | null;
  lastAt: string | null;
  lastFromPatient: boolean;
  lastDeleted: boolean;
  lastUrgent: boolean;
  unread: number;
  /** رسائل عاجلة لم يقرأها أحد بعد — تتصدر القائمة وتحمرّ. */
  urgentUnread: number;
}

/** الخيط الجماعي للطاقم: آخر بثّ وحالته عندي. */
export interface BroadcastSummary {
  lastMessageId: number | null;
  lastKind: "text" | "voice" | "file" | null;
  lastBody: string | null;
  lastVoiceMs: number | null;
  lastFileName: string | null;
  lastAt: string | null;
  lastFromMe: boolean;
  lastDeleted: boolean;
  lastUrgent: boolean;
  lastSenderName: string | null;
  unread: number;
}

/**
 * قائمة محادثات مستخدم الطاقم: زملاؤه النشطون جميعًا (بمن لم يخاطبه بعد —
 * لتبدأ المحادثة من الشاشة نفسها) ومرضاه الذين في خيطهم رسالة واحدة على الأقل.
 *
 * غير المقروء يحسب من سطور القراءة لا من عمود على الرسالة: قراءةُ صندوق
 * المرضى شخصية لكل عضو، وقراءةُ المحادثة المباشرة كذلك.
 */
export async function staffConversationList(userId: number): Promise<{
  staff: StaffConversationItem[];
  patients: PatientConversationItem[];
  broadcast: BroadcastSummary;
}> {
  await ensureSchema();
  const pool = getPool();

  const [usersRes, dmLastRes, dmUnreadRes, patientLastRes, patientUnreadRes, patientUrgentRes, broadcastRes, broadcastUnreadRes] = await Promise.all([
    pool.query<{ id: number; username: string; display_name: string; role: string }>(
      `SELECT id, username, display_name, role FROM users
        WHERE is_active = TRUE AND id <> $1 ORDER BY display_name`,
      [userId],
    ),
    pool.query<{
      other_id: number; id: number; kind: "text" | "voice" | "file"; body: string | null;
      voice_ms: number | null; file_name: string | null; created_at: Date; sender_user_id: number | null;
      deleted_at: Date | null; is_urgent: boolean;
    }>(
      `SELECT DISTINCT ON (other_id) other_id, id, kind, body, voice_ms, file_name, created_at, sender_user_id,
         deleted_at, is_urgent
       FROM (
         SELECT id, kind, body, voice_ms, file_name, created_at, sender_user_id, recipient_user_id,
           deleted_at, is_urgent,
           CASE WHEN sender_user_id = $1 THEN recipient_user_id ELSE sender_user_id END AS other_id
         FROM messages
         WHERE sender_type = 'user' AND recipient_type = 'user'
           AND (sender_user_id = $1 OR recipient_user_id = $1)
       ) convo
       ORDER BY other_id, id DESC`,
      [userId],
    ),
    pool.query<{ sender_user_id: number; unread: number }>(
      `SELECT m.sender_user_id, count(*)::int AS unread
       FROM messages m
       WHERE m.recipient_type = 'user' AND m.recipient_user_id = $1 AND m.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $1)
       GROUP BY m.sender_user_id`,
      [userId],
    ),
    pool.query<{
      patient_id: number; patient_name: string; patient_number: string; phone: string | null;
      id: number; kind: "text" | "voice" | "file"; body: string | null;
      voice_ms: number | null; file_name: string | null; created_at: Date; sender_type: "user" | "patient";
      deleted_at: Date | null; is_urgent: boolean;
    }>(
      `SELECT DISTINCT ON (patient_id) patient_id, patient_name, patient_number, phone,
         id, kind, body, voice_ms, file_name, created_at, sender_type, deleted_at, is_urgent
       FROM (
         SELECT m.id, m.kind, m.body, m.voice_ms, m.file_name, m.created_at, m.sender_type,
           m.deleted_at, m.is_urgent,
           p.id AS patient_id, p.full_name AS patient_name, p.patient_number AS patient_number, p.phone AS phone
         FROM messages m
         JOIN patients p ON (m.sender_type = 'patient' AND m.sender_patient_id = p.id)
                        OR (m.recipient_type = 'patient' AND m.recipient_patient_id = p.id)
       ) thread
       ORDER BY patient_id, id DESC`,
    ),
    pool.query<{ patient_id: number; unread: number }>(
      `SELECT m.sender_patient_id AS patient_id, count(*)::int AS unread
       FROM messages m
       WHERE m.recipient_type = 'staff_all' AND m.sender_type = 'patient' AND m.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $1)
       GROUP BY m.sender_patient_id`,
      [userId],
    ),
    pool.query<{ patient_id: number; urgent: number }>(
      `SELECT m.sender_patient_id AS patient_id, count(*)::int AS urgent
       FROM messages m
       WHERE m.recipient_type = 'staff_all' AND m.sender_type = 'patient'
         AND m.is_urgent AND m.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $1)
       GROUP BY m.sender_patient_id`,
      [userId],
    ),
    pool.query<{
      id: number; kind: "text" | "voice" | "file"; body: string | null;
      voice_ms: number | null; file_name: string | null; created_at: Date;
      sender_user_id: number | null; sender_name: string | null;
      deleted_at: Date | null; is_urgent: boolean;
    }>(
      `SELECT m.id, m.kind, m.body, m.voice_ms, m.file_name, m.created_at,
         m.sender_user_id, u.display_name AS sender_name, m.deleted_at, m.is_urgent
       FROM messages m
       LEFT JOIN users u ON u.id = m.sender_user_id
       WHERE m.recipient_type = 'staff_all' AND m.sender_type = 'user'
       ORDER BY m.id DESC LIMIT 1`,
    ),
    pool.query<{ unread: number }>(
      `SELECT count(*)::int AS unread FROM messages m
       WHERE m.recipient_type = 'staff_all' AND m.sender_type = 'user'
         AND m.sender_user_id <> $1 AND m.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $1)`,
      [userId],
    ),
  ]);

  const lastByOther = new Map(dmLastRes.rows.map((row) => [row.other_id, row]));
  const unreadBySender = new Map(dmUnreadRes.rows.map((row) => [row.sender_user_id, row.unread]));

  const staff: StaffConversationItem[] = usersRes.rows.map((user) => {
    const last = lastByOther.get(user.id);
    const lastDeleted = Boolean(last?.deleted_at);
    return {
      userId: user.id,
      username: user.username,
      displayName: user.display_name,
      role: user.role,
      lastMessageId: last?.id ?? null,
      lastKind: last?.kind ?? null,
      lastBody: lastDeleted ? null : (last?.body ?? null),
      lastVoiceMs: lastDeleted ? null : (last?.voice_ms ?? null),
      lastFileName: lastDeleted ? null : (last?.file_name ?? null),
      lastAt: last ? last.created_at.toISOString() : null,
      lastFromMe: last ? last.sender_user_id === userId : false,
      lastDeleted,
      lastUrgent: Boolean(last?.is_urgent),
      unread: unreadBySender.get(user.id) ?? 0,
    };
  });

  const unreadByPatient = new Map(patientUnreadRes.rows.map((row) => [row.patient_id, row.unread]));
  const urgentByPatient = new Map(patientUrgentRes.rows.map((row) => [row.patient_id, row.urgent]));
  const patients: PatientConversationItem[] = patientLastRes.rows.map((row) => {
    const lastDeleted = Boolean(row.deleted_at);
    return {
      patientId: row.patient_id,
      patientName: row.patient_name,
      patientNumber: row.patient_number,
      phone: row.phone,
      lastMessageId: row.id,
      lastKind: row.kind,
      lastBody: lastDeleted ? null : row.body,
      lastVoiceMs: lastDeleted ? null : row.voice_ms,
      lastFileName: lastDeleted ? null : row.file_name,
      lastAt: row.created_at.toISOString(),
      lastFromPatient: row.sender_type === "patient",
      lastDeleted,
      lastUrgent: Boolean(row.is_urgent),
      unread: unreadByPatient.get(row.patient_id) ?? 0,
      urgentUnread: urgentByPatient.get(row.patient_id) ?? 0,
    };
  });

  patients.sort((a, b) => {
    if (a.urgentUnread !== b.urgentUnread) return b.urgentUnread - a.urgentUnread;
    if (a.unread !== b.unread) return b.unread - a.unread;
    return (b.lastMessageId ?? 0) - (a.lastMessageId ?? 0);
  });

  const lastBroadcast = broadcastRes.rows[0];
  const lastBroadcastDeleted = Boolean(lastBroadcast?.deleted_at);
  const broadcast: BroadcastSummary = {
    lastMessageId: lastBroadcast?.id ?? null,
    lastKind: lastBroadcast?.kind ?? null,
    lastBody: lastBroadcastDeleted ? null : (lastBroadcast?.body ?? null),
    lastVoiceMs: lastBroadcastDeleted ? null : (lastBroadcast?.voice_ms ?? null),
    lastFileName: lastBroadcastDeleted ? null : (lastBroadcast?.file_name ?? null),
    lastAt: lastBroadcast ? lastBroadcast.created_at.toISOString() : null,
    lastFromMe: lastBroadcast ? lastBroadcast.sender_user_id === userId : false,
    lastDeleted: lastBroadcastDeleted,
    lastUrgent: Boolean(lastBroadcast?.is_urgent),
    lastSenderName: lastBroadcast?.sender_name ?? null,
    unread: Number(broadcastUnreadRes.rows[0]?.unread ?? 0),
  };

  return { staff, patients, broadcast };
}

/** إجمالي غير المقروء عند مستخدم طاقم — لشارة القشرة. المحذوف لا يُعدّ. */
export async function unreadMessageCount(userId: number): Promise<number> {
  await ensureSchema();
  const { rows } = await getPool().query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages m
     WHERE (
             (m.recipient_type = 'user' AND m.recipient_user_id = $1 AND m.sender_type = 'user')
          OR m.recipient_type = 'staff_all'
           )
       AND m.deleted_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $1
       )`,
    [userId],
  );
  return Number(rows[0]?.c ?? 0);
}

/**
 * رسائل المرضى العاجلة غير المقروءة عند مستخدم طاقم — وقود بانر الاستغاثة.
 *
 * العدّ شخصي كعدّ غير المقروء: ما فتحه زميلي مرّت عليه عين الطاقم، وتبقى
 * عاجلةً عندي حتى أفتحها أنا. والبانر يظهر ما دام العدد فوق الصفر.
 */
export async function urgentUnreadMessageCount(userId: number): Promise<number> {
  await ensureSchema();
  const { rows } = await getPool().query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages m
     WHERE m.recipient_type = 'staff_all' AND m.sender_type = 'patient'
       AND m.is_urgent AND m.deleted_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $1
       )`,
    [userId],
  );
  return Number(rows[0]?.c ?? 0);
}

export interface MessageAttachmentAccessMeta {
  mime: string;
  senderType: "user" | "patient";
  senderUserId: number | null;
  senderPatientId: number | null;
  recipientType: "user" | "patient" | "staff_all";
  recipientUserId: number | null;
  recipientPatientId: number | null;
  /** هل الرسالة محذوفة من واجهة المستخدم؟ يُفحص بعد التحقق من الصلاحية لمنع تسريب حالة الحذف لغير المخوّلين. */
  isDeleted?: boolean;
}

/**
 * بيانات التحقق من صلاحية مرفق رسالة (ملف أو صوت) دون قراءة بايتات Base64 من القاعدة (F-05):
 * يضمن رفض الطلبات غير المصرحة (403) قبل تحميل ميغابايتات المرفق في ذاكرة الخادم،
 * كما يعيد `isDeleted` ليُخفي المسارُ المرفقَ بـ 404 عن الأطراف المخوّلة بعد الحذف دون كشف حالة الحذف لغير المخوّلين.
 */
export async function getMessageAttachmentMeta(
  id: number,
  kind: "file" | "voice",
): Promise<MessageAttachmentAccessMeta | null> {
  await ensureSchema();
  const dataExpr = kind === "file" ? "file_data IS NOT NULL" : "voice_data IS NOT NULL";
  const mimeCol = kind === "file" ? "file_mime" : "voice_mime";
  const fallbackMime = kind === "file" ? "application/octet-stream" : "audio/webm";
  const { rows } = await getPool().query<{
    mime: string | null;
    sender_type: "user" | "patient";
    sender_user_id: number | null;
    sender_patient_id: number | null;
    recipient_type: "user" | "patient" | "staff_all";
    recipient_user_id: number | null;
    recipient_patient_id: number | null;
    is_deleted: boolean;
  }>(
    `SELECT ${mimeCol} AS mime, sender_type, sender_user_id, sender_patient_id,
            recipient_type, recipient_user_id, recipient_patient_id,
            (deleted_at IS NOT NULL) AS is_deleted
       FROM messages
      WHERE id = $1 AND kind = $2 AND ${dataExpr}`,
    [id, kind],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    mime: row.mime ?? fallbackMime,
    senderType: row.sender_type,
    senderUserId: row.sender_user_id,
    senderPatientId: row.sender_patient_id,
    recipientType: row.recipient_type,
    recipientUserId: row.recipient_user_id,
    recipientPatientId: row.recipient_patient_id,
    isDeleted: Boolean(row.is_deleted),
  };
}

export interface RetainedDeletedMessageRecord {
  id: number;
  patientId: number | null;
  kind: "text" | "voice" | "file";
  senderType: "user" | "patient";
  senderUserId: number | null;
  senderPatientId: number | null;
  recipientType: "user" | "patient" | "staff_all";
  recipientUserId: number | null;
  recipientPatientId: number | null;
  body: string | null;
  voiceMime: string | null;
  voiceMs: number | null;
  hasVoiceData: boolean;
  voiceDataBase64: string | null;
  fileName: string | null;
  fileMime: string | null;
  fileSize: number | null;
  hasFileData: boolean;
  fileDataBase64: string | null;
  createdAt: string;
  deletedAt: string;
}

export type InspectRetainedMessageResult =
  | { ok: true; record: RetainedDeletedMessageRecord }
  | { ok: false; status: 400 | 403 | 404; code: string; message: string };

/**
 * معاينة سجل رسالة محذوفة محفوظة في العهدة الآمنة (للمراجعة الإدارية والتدقيق حصريًا):
 * - لا يُنفَّذ أي إتلاف نهائي للسجلات قبل اعتماد سياسة الاحتفاظ الرسمية من المالك.
 * - تقتصر المعاينة على حساب إدارة نشط غير مقيد النطاق،
 *   ومع صلاحية الأشعة عند طلب صورة مرفقة، وبسبب مراجعة مكتوب إلزامي (8 أحرف فأكثر)،
 *   مع تسجيل `message.retained.inspect` في `audit_log` داخل المعاملة نفسها.
 */
export async function inspectRetainedDeletedMessage(input: {
  actorSession: SessionPayload;
  messageId: number;
  reason: string;
  includeAttachmentBase64?: boolean;
}): Promise<InspectRetainedMessageResult> {
  await ensureSchema();
  const cleanReason = typeof input.reason === "string" ? input.reason.trim().slice(0, 300) : "";
  if (cleanReason.length < 8) {
    return {
      ok: false,
      status: 400,
      code: "custody_reason_required",
      message: "سبب معاينة السجل المحذوف إلزامي للتدقيق (8 أحرف على الأقل).",
    };
  }
  if (!Number.isInteger(input.messageId) || input.messageId <= 0) {
    return {
      ok: false,
      status: 400,
      code: "invalid_message_id",
      message: "معرف الرسالة غير صالح.",
    };
  }
  if (input.actorSession.role !== "admin") {
    return {
      ok: false,
      status: 403,
      code: "custody_admin_only",
      message: "معاينة سجلات الرسائل المحذوفة المحتفظ بها محصورة بالإدارة المخوّلة.",
    };
  }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const liveUserRes = await client.query<{
      id: number;
      username: string;
      role: string;
      is_active: boolean;
    }>(
      `SELECT id, username, role, is_active FROM users WHERE id = $1 FOR SHARE`,
      [input.actorSession.userId],
    );
    const liveUser = liveUserRes.rows[0];
    if (!liveUser || !liveUser.is_active || liveUser.role !== "admin") {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 403,
        code: "custody_admin_only",
        message: "معاينة سجلات الرسائل المحذوفة المحتفظ بها محصورة بحساب إدارة نشط.",
      };
    }

    const includePayload = input.includeAttachmentBase64 === true;
    const msgRes = await client.query<{
      id: number;
      kind: "text" | "voice" | "file";
      sender_type: "user" | "patient";
      sender_user_id: number | null;
      sender_patient_id: number | null;
      recipient_type: "user" | "patient" | "staff_all";
      recipient_user_id: number | null;
      recipient_patient_id: number | null;
      body: string | null;
      voice_mime: string | null;
      voice_ms: number | null;
      has_voice: boolean;
      voice_data: string | null;
      file_name: string | null;
      file_mime: string | null;
      file_size: number | null;
      has_file: boolean;
      file_data: string | null;
      created_at: Date;
      deleted_at: Date | null;
    }>(
      `SELECT id, kind, sender_type, sender_user_id, sender_patient_id,
              recipient_type, recipient_user_id, recipient_patient_id,
              body, voice_mime, voice_ms,
              (voice_data IS NOT NULL) AS has_voice,
              CASE WHEN $2::boolean THEN voice_data ELSE NULL END AS voice_data,
              file_name, file_mime, file_size,
              (file_data IS NOT NULL) AS has_file,
              CASE WHEN $2::boolean THEN file_data ELSE NULL END AS file_data,
              created_at, deleted_at
         FROM messages
        WHERE id = $1`,
      [input.messageId, includePayload],
    );
    const row = msgRes.rows[0];
    if (!row || !row.deleted_at) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 404,
        code: "retained_message_not_found",
        message: "لا يوجد سجل رسالة محذوفة بهذا المعرف في العهدة.",
      };
    }

    const patientId = row.recipient_patient_id ?? row.sender_patient_id;
    const normalizedMime = (row.file_mime ?? "").trim().toLowerCase();
    const needsXrayPerm = row.kind === "file" && normalizedMime.startsWith("image/");
    if (patientId !== null) {
      const allowed = await (await import("../patient-access")).canAccessPatient(
        input.actorSession,
        patientId,
        needsXrayPerm ? "canViewXrays" : undefined,
        client,
      );
      if (!allowed) {
        await client.query("ROLLBACK");
        return {
          ok: false,
          status: 403,
          code: "custody_patient_permission_denied",
          message: "غير مصرح لهذا الحساب بالوصول إلى بيانات هذا المريض أو صوره.",
        };
      }
    }

    await insertAuditRow(client, {
      action: "message.retained.inspect",
      entity: "message",
      entityId: row.id,
      details: {
        reason: cleanReason,
        kind: row.kind,
        patientId,
        includeAttachmentBase64: includePayload,
      },
      actor: liveUser.username,
      actorRole: liveUser.role,
    });

    await client.query("COMMIT");
    return {
      ok: true,
      record: {
        id: row.id,
        patientId,
        kind: row.kind,
        senderType: row.sender_type,
        senderUserId: row.sender_user_id,
        senderPatientId: row.sender_patient_id,
        recipientType: row.recipient_type,
        recipientUserId: row.recipient_user_id,
        recipientPatientId: row.recipient_patient_id,
        body: row.body,
        voiceMime: row.voice_mime,
        voiceMs: row.voice_ms,
        hasVoiceData: Boolean(row.has_voice),
        voiceDataBase64: row.voice_data,
        fileName: row.file_name,
        fileMime: row.file_mime,
        fileSize: row.file_size,
        hasFileData: Boolean(row.has_file),
        fileDataBase64: row.file_data,
        createdAt: row.created_at.toISOString(),
        deletedAt: row.deleted_at.toISOString(),
      },
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** جسم رسالة صوتية مع تحقق الوصول قبل الكشف عن بايت واحد. */
export async function voiceMessagePayload(id: number): Promise<{
  mime: string; data: string;
  senderType: "user" | "patient";
  senderUserId: number | null;
  senderPatientId: number | null;
  recipientType: "user" | "patient" | "staff_all";
  recipientUserId: number | null;
  recipientPatientId: number | null;
} | null> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    voice_mime: string | null; voice_data: string | null;
    sender_type: "user" | "patient";
    sender_user_id: number | null;
    sender_patient_id: number | null;
    recipient_type: "user" | "patient" | "staff_all";
    recipient_user_id: number | null;
    recipient_patient_id: number | null;
  }>(
    `SELECT voice_mime, voice_data, sender_type, sender_user_id, sender_patient_id,
       recipient_type, recipient_user_id, recipient_patient_id
     FROM messages WHERE id = $1 AND kind = 'voice' AND voice_data IS NOT NULL AND deleted_at IS NULL`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    mime: row.voice_mime ?? "audio/webm",
    data: row.voice_data ?? "",
    senderType: row.sender_type,
    senderUserId: row.sender_user_id,
    senderPatientId: row.sender_patient_id,
    recipientType: row.recipient_type,
    recipientUserId: row.recipient_user_id,
    recipientPatientId: row.recipient_patient_id,
  };
}

/** عضو طاقم بمعرفه — لتحقّق جهة الرسالة قبل الإدراج. */
export async function getStaffUserById(id: number): Promise<StaffAccount | null> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; username: string; display_name: string;
    role: string; is_active: boolean; created_at: Date; party_id: number | null;
  }>(
    `SELECT id, username, display_name, role, is_active, created_at, party_id FROM users WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
    partyId: row.party_id ?? null,
    partyName: null,
  };
}

/**
 * جسم مرفق رسالة — بتحقق الوصول قبل الكشف عن بايت واحد، كجسم الصوت سواء بسواء.
 */
export async function fileMessagePayload(id: number): Promise<{
  mime: string; name: string | null; size: number | null; data: string;
  senderType: "user" | "patient";
  senderUserId: number | null;
  senderPatientId: number | null;
  recipientType: "user" | "patient" | "staff_all";
  recipientUserId: number | null;
  recipientPatientId: number | null;
} | null> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    file_mime: string | null; file_name: string | null; file_size: number | null; file_data: string | null;
    sender_type: "user" | "patient";
    sender_user_id: number | null;
    sender_patient_id: number | null;
    recipient_type: "user" | "patient" | "staff_all";
    recipient_user_id: number | null;
    recipient_patient_id: number | null;
  }>(
    `SELECT file_mime, file_name, file_size, file_data, sender_type, sender_user_id, sender_patient_id,
       recipient_type, recipient_user_id, recipient_patient_id
     FROM messages WHERE id = $1 AND kind = 'file' AND file_data IS NOT NULL AND deleted_at IS NULL`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    mime: row.file_mime ?? "application/octet-stream",
    name: row.file_name,
    size: row.file_size,
    data: row.file_data ?? "",
    senderType: row.sender_type,
    senderUserId: row.sender_user_id,
    senderPatientId: row.sender_patient_id,
    recipientType: row.recipient_type,
    recipientUserId: row.recipient_user_id,
    recipientPatientId: row.recipient_patient_id,
  };
}

/**
 * رسائل المريض في آخر نافذة زمنية — حدّ المعدل لبوابة المريض.
 *
 * صندوق الطاقم مشترك، وإغراقه برسائل آلية أو مزعجة يطمس رسائل المرضى الحقيقيين.
 * العدّ من القاعدة لا من ذاكرة الخادم: إعادة التشغيل لا تصفّر الحدّ.
 */
export async function countRecentPatientMessages(
  patientId: number,
  windowMinutes = 60,
): Promise<number> {
  await ensureSchema();
  const { rows } = await getPool().query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages
     WHERE sender_type = 'patient' AND sender_patient_id = $1
       AND created_at > NOW() - ($2::int * INTERVAL '1 minute')`,
    [patientId, windowMinutes],
  );
  return Number(rows[0]?.c ?? 0);
}

