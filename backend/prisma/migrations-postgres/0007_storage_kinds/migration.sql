-- Individual slots and shared shelves (staging/test only; SQLite runtime unaffected).
--
-- Every existing location becomes an individual slot with capacity 1, so behaviour is
-- unchanged until an administrator creates a shared shelf. The old UNIQUE constraint on
-- parcels.storage_location_id (one parcel per location) is replaced by a trigger that
-- enforces each location's capacity inside the writing transaction:
--   * it locks the storage_locations row (FOR UPDATE), so concurrent writers serialise;
--   * it counts the other parcels still occupying the location (not collected/returned);
--   * individual slots are pinned to capacity 1 by a CHECK constraint, so slot
--     exclusivity remains a database guarantee, not only an application rule.

ALTER TABLE storage_locations ADD COLUMN storage_kind text NOT NULL DEFAULT 'individual_slot' CHECK (storage_kind IN ('individual_slot', 'shared_shelf'));
ALTER TABLE storage_locations ADD COLUMN capacity integer NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 200);
ALTER TABLE storage_locations ADD COLUMN label text CHECK (label IS NULL OR length(label) <= 40);
ALTER TABLE storage_locations ADD CONSTRAINT storage_locations_slot_capacity_one CHECK (storage_kind <> 'individual_slot' OR capacity = 1);

ALTER TABLE parcels DROP CONSTRAINT parcels_storage_location_id_key;
CREATE INDEX parcels_active_storage_idx ON parcels(storage_location_id) WHERE storage_location_id IS NOT NULL AND status NOT IN ('collected', 'returned');

CREATE FUNCTION unimail_enforce_storage_capacity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  loc record;
  used integer;
BEGIN
  IF NEW.storage_location_id IS NULL OR NEW.status IN ('collected', 'returned') THEN
    RETURN NEW;
  END IF;
  -- Unchanged placement of a still-active parcel needs no new allocation.
  IF TG_OP = 'UPDATE' AND NEW.storage_location_id IS NOT DISTINCT FROM OLD.storage_location_id AND OLD.status NOT IN ('collected', 'returned') THEN
    RETURN NEW;
  END IF;
  SELECT capacity, collection_centre_id, active INTO loc FROM storage_locations WHERE id = NEW.storage_location_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'storage location % does not exist', NEW.storage_location_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF loc.collection_centre_id <> NEW.collection_centre_id THEN
    RAISE EXCEPTION 'storage location belongs to another collection centre' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT loc.active THEN
    RAISE EXCEPTION 'storage location is not taking new parcels' USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO used FROM parcels WHERE storage_location_id = NEW.storage_location_id AND id <> NEW.id AND status NOT IN ('collected', 'returned');
  IF used >= loc.capacity THEN
    RAISE EXCEPTION 'storage location is full (% of % used)', used, loc.capacity USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER parcels_storage_capacity BEFORE INSERT OR UPDATE OF storage_location_id, status ON parcels FOR EACH ROW EXECUTE FUNCTION unimail_enforce_storage_capacity();

-- Capacity can't be lowered below what a location currently holds.
CREATE FUNCTION unimail_guard_storage_capacity_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE used integer;
BEGIN
  IF NEW.capacity < OLD.capacity OR NEW.storage_kind <> OLD.storage_kind THEN
    SELECT count(*) INTO used FROM parcels WHERE storage_location_id = NEW.id AND status NOT IN ('collected', 'returned');
    IF used > NEW.capacity THEN
      RAISE EXCEPTION 'capacity % is below current occupancy %', NEW.capacity, used USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.storage_kind <> OLD.storage_kind AND used > 0 THEN
      RAISE EXCEPTION 'cannot change the type of a location that holds parcels' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER storage_locations_capacity_guard BEFORE UPDATE OF capacity, storage_kind ON storage_locations FOR EACH ROW EXECUTE FUNCTION unimail_guard_storage_capacity_change();
