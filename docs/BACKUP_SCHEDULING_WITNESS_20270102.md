# Scheduled backup witness and readiness candidate (handoff 02 / 05)

This candidate changes **no Railway settings**, adds no migration, and does not activate or invoke an actual backup/restore. Keep the production scheduler unchanged pending a separately authorized operational rollout. Classic is not edited.

## Evidence at 2027-01-01

- Mini Railway production runner `backup-cron-runner`: Alpine 3.22, `0 0 * * *` (03:00 Asia/Aden), restart NEVER. Its command uses a shell and BusyBox wget to POST to the existing web endpoint using the dedicated bearer variable; actual token values were not retrieved or compared.
- Read-only RailQL range 2026-12-04 00:00 UTC to 2027-01-01 22:38 UTC, no retention clamp: 29 starting-container lines, zero other runner log entries, zero matching web edge requests for `/api/internal/backup/run` despite 190,663 total edge requests to web. The Jan 1 start appeared at 00:04:37 UTC but no matching endpoint request. Source deployment status SUCCESS is not a per-run archive receipt.
- The break is localized **before an observed inbound request**. These observations cannot distinguish command launch, process/output capture, shell/wget failure or networking. The source already authorizes dedicated Bearer POST, checks configuration and time, verifies archives, writes metadata/day claim and reports failures; an HTTP 200 may also mean `ran:false`.
- Both Mini and Classic previously hardcoded the backup readiness result as successful and described encryption without evidence in that result. Candidate Mini checks separate local verified archive, due scheduled-run evidence and isolated restore evidence. It reports **aggregate** statuses only, without sensitive IDs/digests/paths or expanding operator authorization. A missing/corrupt record is not green; local file presence/size plus historical verification is not a current re-hash or evidence of external storage/device download. A local download or provider snapshot is not inferred from this history.

## Runner candidate, separate deployment decision

The repository-owned `scripts/run-backup-scheduler.mjs` has no default target. An operator-approved isolated deployment must explicitly supply the dedicated `BACKUP_RUN_URL` (HTTPS exact route, no redirects) and `INTERNAL_BACKUP_RUN_TOKEN` variable. It emits fixed start/outcome codes and only safe verified evidence, rejects malformed/oversized responses and timeouts, never prints response bodies or headers, and exits nonzero on failed/unconfirmed responses. Idempotent/not-due responses are skips, not new verified backups. Replication status is independent.

**Before considering production configuration changes:**

1. Exercise the runner in a disposable environment with mock HTTP/TLS responses, confirm start/finish logging and nonzero exit on transport, authentication, invalid response and failure. Inspect startup/command/DNS/egress with test secrets only. Do not call the production backup endpoint for a diagnostic.
2. Rehearse full scheduled archive creation and verification on an isolated synthetic target. Prove `ran:true`, `backup.status:verified`, `triggerType:scheduled`, matching digest/size/time, and durable schedule-day claim. Verify repetition produces only a skip, not a new claim or archive.
3. Obtain separate authorization for production scheduler replacement and schedule/retention policy. Existing `runBackupRetention` can remove older app archives; do not trigger the live engine under the no-deletion instruction. No change to Railway provider snapshots and no transfer of any patient material.
4. Configure an independent read-only watchdog using due-day evidence and a bounded grace period after the configured local deadline; alert once per missed day/status transition even if the runner never starts. The readiness warning and runner exit status are observable evidence but do not by themselves send notifications. Do not say the unattended alert is working until an isolated failure/absence trigger demonstrably notifies the intended authorized operator.
5. Production acceptance is a genuinely new scheduled verified archive with durable claim and independently confirmed availability, not a successful container start, deployment, HTTP 200, or synthetic test. No production success is claimed by this PR.

Tests use synthetic metadata, placeholder files and mocked runner network responses. They do not exercise patient data, modify live retention, or replace operational evidence.
