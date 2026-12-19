-- PROPOSAL ONLY — DO NOT PLACE IN migrations/ UNTIL DOT ASSIGNS A MIGRATION NUMBER.
-- Parity domain: HR Staff Service Lifecycle & Security Login Suspension
-- Base Mini commit: 23f482569bad1d7760a951044116c181a395f02c
-- Prerequisite: Coordinate with Dot on numbering (also depends conceptually on 0107 hr_staff_account_links / hr_staff_party_links if present).
--
-- Design guarantees:
-- 1. Security login suspension (`user_access_suspensions`) is completely independent from HR employment status (`hr_staff.work_status`), contracts, salary, payroll, and `parties`.
-- 2. HR service termination (`hr_service_terminations`) records clinic-timezone `effective_date` and `effective_at`. Future effective dates MUST NOT block login/sessions prematurely; real-time enforcement checks `effective_at <= clock_timestamp()` without relying on Cron.
-- 3. Neither table ever deletes historical records; closures record lifted_at/reactivated_at + actor + mandatory reason.

CREATE TABLE IF NOT EXISTS user_access_suspensions (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  suspended_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  suspended_by TEXT NOT NULL CHECK (length(btrim(suspended_by)) > 0),
  suspended_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  lifted_at TIMESTAMPTZ,
  lifted_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  lifted_by TEXT,
  lift_reason TEXT CHECK (lift_reason IS NULL OR length(btrim(lift_reason)) BETWEEN 3 AND 500),
  CHECK ((lifted_at IS NULL) = (lifted_by_user_id IS NULL)),
  CHECK (lifted_at IS NULL OR lifted_at >= suspended_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS user_access_suspensions_open_user_idx
  ON user_access_suspensions(user_id)
  WHERE lifted_at IS NULL;

CREATE TABLE IF NOT EXISTS hr_service_terminations (
  id BIGSERIAL PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES hr_staff(id) ON DELETE RESTRICT,
  effective_date DATE NOT NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  recorded_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  recorded_by TEXT NOT NULL CHECK (length(btrim(recorded_by)) > 0),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  reactivated_at TIMESTAMPTZ,
  reactivated_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  reactivated_by TEXT,
  reactivation_reason TEXT CHECK (reactivation_reason IS NULL OR length(btrim(reactivation_reason)) BETWEEN 3 AND 500),
  CHECK ((reactivated_at IS NULL) = (reactivated_by_user_id IS NULL)),
  CHECK (reactivated_at IS NULL OR reactivated_at >= recorded_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS hr_service_terminations_open_staff_idx
  ON hr_service_terminations(staff_id)
  WHERE reactivated_at IS NULL;

-- Proposed audit actions to register in Coordinator-owned lib/audit.ts:
--   "user.access.suspend"
--   "user.access.unsuspend"
--   "hr.staff.terminate"
--   "hr.staff.reactivate"
