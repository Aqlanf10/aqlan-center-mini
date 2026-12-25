export const STAFF_ACCESS_SYNC_CHANNEL = "aqlan-staff-access-sync";

/**
 * يبثّ إشعارًا محليًا فوريًا بين تبويبات المتصفح بعد حفظ أي تعديل على الصلاحيات
 * أو إظهار وإخفاء الوحدات، لتتزامن الجلسات المفتوحة فورًا بالإضافة إلى المزامنة الدورية.
 */
export function notifyStaffAccessUpdated(staffId?: number): void {
  try {
    if (typeof window !== "undefined" && typeof Event !== "undefined") {
      window.dispatchEvent(new Event(STAFF_ACCESS_SYNC_CHANNEL));
    }
  } catch {
    // Ignore window event errors in non-browser environments.
  }
  try {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(STAFF_ACCESS_SYNC_CHANNEL);
    channel.postMessage({ type: "permissions-updated", staffId: staffId ?? null, at: Date.now() });
    channel.close();
  } catch {
    // قد لا يكون BroadcastChannel متاحًا في بعض البيئات المقيدة.
  }
}
