import { checksumOf, type MigrationFile } from "./migration-files";

export const OWNER_USER_TRASH_GUARD_SQL = `-- 0176: archived account tombstones: preserve disabled identity, reject resurrection and staff relinking.
CREATE FUNCTION public.aqlan_owner_trashed_user(v_user_id integer) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.hr_settings hst,
      jsonb_array_elements(COALESCE(hst.value->'items', '[]'::jsonb)) item
     WHERE hst.key = 'owner_hr_trash_bin_v1'
       AND item->>'entityKind' = 'user'
       AND item->>'restoredAt' IS NULL
       AND item->>'entityId' = v_user_id::text
  );
$$;
CREATE FUNCTION public.aqlan_guard_trashed_user_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF public.aqlan_owner_trashed_user(OLD.id) THEN
    RAISE EXCEPTION 'owner_user_in_trash' USING ERRCODE='23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER owner_trashed_user_update_guard BEFORE UPDATE OR DELETE ON public.users
FOR EACH ROW EXECUTE FUNCTION public.aqlan_guard_trashed_user_update();
CREATE FUNCTION public.aqlan_guard_hr_link_trashed_user() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    PERFORM id FROM public.users WHERE id=NEW.user_id FOR SHARE;
    IF public.aqlan_owner_trashed_user(NEW.user_id) THEN
      RAISE EXCEPTION 'owner_user_in_trash' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER owner_trashed_user_hr_link_guard BEFORE INSERT OR UPDATE OF user_id ON public.hr_staff
FOR EACH ROW EXECUTE FUNCTION public.aqlan_guard_hr_link_trashed_user();
`;
export const OWNER_USER_TRASH_GUARD_MIGRATION: MigrationFile = { version: "0176", name: "owner_user_trash_guard", filename: "0176_owner_user_trash_guard.sql", sql: OWNER_USER_TRASH_GUARD_SQL, checksum: checksumOf(OWNER_USER_TRASH_GUARD_SQL) };
