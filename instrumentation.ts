// No public endpoint and no dependency on a browser remaining open.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startDoctorAuditRecovery } = await import("./lib/doctor-revocation-worker");
    startDoctorAuditRecovery();
  }
}
