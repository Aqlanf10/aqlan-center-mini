// No public endpoint and no dependency on a browser remaining open.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ startDoctorAuditRecovery }, { startStaffAuditRecovery }] = await Promise.all([
      import("./lib/doctor-revocation-worker"),
      import("./lib/staff-revocation-worker"),
    ]);
    startDoctorAuditRecovery();
    startStaffAuditRecovery();
  }
}
