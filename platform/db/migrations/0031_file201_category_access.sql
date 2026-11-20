-- 201 file, Slice 3 (decision D269): which roles may open which category of 201 document.
--
-- document_category_access: one row per category and role key. A person who is not the employee themself sees a document only when
-- they reach the employee's record (employee.read at full level) AND one of their roles is listed for the document type's category.
-- The employee always sees their own documents. Only the company owner changes these rows.
-- Defaults (Part B: medical, discipline and government ID documents only to roles that need them; managers see none):
--   identity, government_tax, separation  -> owner, hr_admin, payroll_officer   (payroll files government numbers and final pay)
--   every other category                  -> owner, hr_admin
-- Payroll approver, auditor, data protection officer, manager and employee roles have no category by default.

CREATE TABLE document_category_access (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  category   text NOT NULL CHECK (category IN ('hiring', 'identity', 'government_tax', 'education', 'medical', 'family', 'employment', 'discipline', 'separation', 'other')),
  role_key   text NOT NULL CHECK (role_key ~ '^[a-z0-9_]{1,64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  UNIQUE (tenant_id, category, role_key)
);
ALTER TABLE document_category_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_category_access FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_category_access TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, DELETE ON document_category_access TO northgate_app;

CREATE FUNCTION seed_document_category_access_201(p_tenant uuid) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE added integer;
BEGIN
  -- only for a company that has no rows yet: once the owner has changed them, nothing is put back
  IF EXISTS (SELECT 1 FROM document_category_access WHERE tenant_id = p_tenant) THEN RETURN 0; END IF;
  INSERT INTO document_category_access (id, tenant_id, category, role_key)
  SELECT gen_random_uuid(), p_tenant, c.category, r.role_key
    FROM unnest(ARRAY['hiring', 'identity', 'government_tax', 'education', 'medical', 'family', 'employment', 'discipline', 'separation', 'other']) AS c(category)
    CROSS JOIN unnest(ARRAY['owner', 'hr_admin', 'payroll_officer']) AS r(role_key)
   WHERE r.role_key <> 'payroll_officer' OR c.category IN ('identity', 'government_tax', 'separation');
  GET DIAGNOSTICS added = ROW_COUNT;
  RETURN added;
END $$;
GRANT EXECUTE ON FUNCTION seed_document_category_access_201(uuid) TO northgate_app;

DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenant LOOP
    PERFORM seed_document_category_access_201(t);
  END LOOP;
END $$;
