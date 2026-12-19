-- PROPOSED MIGRATION (DO NOT PLACE IN migrations/ UNTIL DOT ASSIGNS NUMBER 0151+)
-- Source: Aqlanf10/aqlan-center-classic@e98aa1ccf2def68a337d7f37c6f02720f0cb2d4b:migrations/0101_lab_dispatch_and_units.sql
-- Prerequisite: migrations/stage-recovery/0074_lab_work_intents.sql (must be applied first with Dot numbering coordination)
-- Purpose:
--   1. Allow independent multi-crown prescriptions ('multi_crown') alongside 'single' and 'bridge'.
--   2. Create lab_dispatch_task_grants for explicit, revocable courier print delegation scoped to an active task.
--   3. Auto-revoke task grants when the task is reassigned, marked private, completed, or cancelled.
-- Note:
--   Mini does not currently use Classic's durable staff_identity_current realm/generation/subject tables in
--   legacy session mode; the three UUID columns are preserved nullable or replaced by Coordinator review
--   depending on whether Mini adopts durable staff identity binding. Default proposal keeps Classic columns
--   for future compatibility, made nullable? Wait: keep NOT NULL only if Coordinator adds identity binding;
--   here we keep Classic's exact shape with an explicit coordination note.

-- Independent crowns can share a prescription, including upper and lower teeth.
-- Existing single-unit and bridge membership rules remain in force.
ALTER TABLE lab_work_intents DROP CONSTRAINT lab_work_intents_group_kind_check;
ALTER TABLE lab_work_intents ADD CONSTRAINT lab_work_intents_group_kind_check
  CHECK (group_kind IN ('single','bridge','multi_crown'));

CREATE FUNCTION aqlan_multi_crown_member_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM lab_work_intents WHERE id=NEW.intent_id AND group_kind='multi_crown') THEN
    IF NEW.source_category <> 'crown' OR NEW.quantity <> 1 THEN
      RAISE EXCEPTION 'independent crown requires one crown per source tooth';
    END IF;
    IF NEW.retired_revision IS NULL AND EXISTS (SELECT 1 FROM lab_work_members WHERE intent_id=NEW.intent_id
        AND id<>NEW.id AND tooth_code=NEW.tooth_code AND retired_revision IS NULL) THEN
      RAISE EXCEPTION 'duplicate active crown for one source tooth';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER lab_multi_crown_member BEFORE INSERT OR UPDATE ON lab_work_members
FOR EACH ROW EXECUTE FUNCTION aqlan_multi_crown_member_guard();

-- A grant is local to one assignment and revocable by owner/admin. Never replay it
-- from a backup or accept an editable task link as permission.
-- Coordination note for Dot: in Mini without Classic durable session realm/generation/subject
-- columns, consider adding `granted_by_user_id INTEGER NOT NULL REFERENCES users(id)` and making
-- realm_id/generation_id/subject_id optional or bound to user session generation.
CREATE TABLE lab_dispatch_task_grants (
  task_id integer NOT NULL REFERENCES hr_tasks(id) ON DELETE CASCADE,
  order_id integer NOT NULL REFERENCES lab_orders(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  realm_id uuid,
  generation_id uuid,
  subject_id uuid,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY(task_id,order_id,user_id)
);

CREATE FUNCTION aqlan_revoke_reassigned_lab_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.assignee_user_id IS DISTINCT FROM OLD.assignee_user_id OR NEW.assignee_staff_id IS DISTINCT FROM OLD.assignee_staff_id
    OR NEW.is_private OR NEW.status IN ('completed','cancelled') THEN
    DELETE FROM lab_dispatch_task_grants WHERE task_id=NEW.id;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER lab_dispatch_assignment_change AFTER UPDATE ON hr_tasks
FOR EACH ROW EXECUTE FUNCTION aqlan_revoke_reassigned_lab_dispatch();
