-- The demo company mark (decision D166). The demo cleanup bypasses the database guards, so it must be able to tell a demo company from a real one
-- without trusting a name: a company is a demo only if it was created as one. The mark is set when the company is created and can never be
-- added to an existing company or taken off a demo one by the application roles (a person with owner-level database access can, with the
-- triggers off, which is the same access the cleanup itself needs).
ALTER TABLE tenant ADD COLUMN is_demo boolean NOT NULL DEFAULT false;

CREATE FUNCTION tenant_demo_mark_is_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_demo IS DISTINCT FROM OLD.is_demo THEN
    RAISE EXCEPTION 'The demo mark of a company is set when it is created and cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_demo_mark_fixed BEFORE UPDATE ON tenant FOR EACH ROW EXECUTE FUNCTION tenant_demo_mark_is_fixed();
