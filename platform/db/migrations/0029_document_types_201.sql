-- 201 file, Slice 1 (decision D269): document types as each company's own data, and rules that say who must have which.
--
-- 1. document_type: the company's catalogue. Every company starts with Ron's Part A checklist (2026-11-14): 42 types plus "other".
--    Each seeded type is marked counsel_confirmed = false and has no retention period: which documents are legally required, and for
--    how long they are kept, is for labor-law counsel to confirm (Part C, questions 5 and 6). Nothing in the product sets
--    counsel_confirmed yet.
--    The five codes documents were already filed under stay valid: contract, id_copy, medical and certificate are the matching
--    Part A types, and "other" stays as a type that is never a requirement.
--    A type's code never changes once created (documents point at it). A type is switched off with active = false, not deleted.
-- 2. document.doc_type now points at the company's own type, instead of a fixed list.
-- 3. document_requirement_rule: makes a type required (or not) for a company, an employment type, a position, or a combination.
--    The most specific matching rule wins; between equally specific rules that disagree, "required" wins. Without a matching rule
--    a type is required when its required_level is 'required'.
-- 4. seed_document_types_201(tenant): adds any missing Part A type to a company (never re-adds or changes one it has). Provisioning
--    calls it for each new company; this migration calls it for every existing one.

CREATE TABLE document_type (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES tenant (id),
  code              text NOT NULL CHECK (code ~ '^[a-z0-9_]{2,40}$'),
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  category          text NOT NULL CHECK (category IN ('hiring', 'identity', 'government_tax', 'education', 'medical', 'family', 'employment', 'discipline', 'separation', 'other')),
  required_level    text NOT NULL CHECK (required_level IN ('required', 'if_applicable', 'optional')),
  has_expiry        boolean NOT NULL DEFAULT false,
  sensitive         boolean NOT NULL DEFAULT false,
  supplied_by       text CHECK (supplied_by IS NULL OR length(supplied_by) <= 80),
  -- months to keep after separation; blank until counsel confirms (Part C question 6)
  retention_months  integer CHECK (retention_months IS NULL OR retention_months BETWEEN 0 AND 1200),
  counsel_confirmed boolean NOT NULL DEFAULT false,
  -- "other" is a filing place, never a requirement
  in_checklist      boolean NOT NULL DEFAULT true,
  sort_order        integer NOT NULL DEFAULT 1000,
  is_seeded         boolean NOT NULL DEFAULT false,
  active            boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE FUNCTION document_type_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION 'A document type''s code does not change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_type_guard BEFORE UPDATE ON document_type FOR EACH ROW EXECUTE FUNCTION document_type_guard();

CREATE TABLE document_requirement_rule (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  document_type_id uuid NOT NULL,
  company_id       uuid,
  employment_type  text CHECK (employment_type IS NULL OR employment_type IN ('regular', 'probationary', 'project', 'casual', 'contractual')),
  position_id      uuid,
  requirement      text NOT NULL CHECK (requirement IN ('required', 'not_required')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, updated_by uuid, deleted_at timestamptz, version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, document_type_id) REFERENCES document_type (tenant_id, id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES company (tenant_id, id),
  FOREIGN KEY (tenant_id, position_id) REFERENCES position (tenant_id, id),
  UNIQUE (tenant_id, id),
  CHECK (company_id IS NOT NULL OR employment_type IS NOT NULL OR position_id IS NOT NULL)
);
-- one live rule per type and combination of conditions
CREATE UNIQUE INDEX document_requirement_rule_uq ON document_requirement_rule (
  tenant_id, document_type_id,
  COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(employment_type, ''),
  COALESCE(position_id, '00000000-0000-0000-0000-000000000000'::uuid)
) WHERE deleted_at IS NULL;
CREATE INDEX document_requirement_rule_type_idx ON document_requirement_rule (tenant_id, document_type_id) WHERE deleted_at IS NULL;

-- isolation, touch, grants ----------------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_type', 'document_requirement_rule'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON document_type, document_requirement_rule TO northgate_app;

-- the Part A catalogue ----------------------------------------------------------------------------------------------------------------
-- Levels follow Part A: "Required" and "Required by company policy" are 'required'; "Required for the role" is 'if_applicable' (a
-- position rule makes it required). Expiry is flagged for IDs, clearances and licenses (Part B). All unconfirmed by counsel.
CREATE FUNCTION seed_document_types_201(p_tenant uuid) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE added integer;
BEGIN
  INSERT INTO document_type (id, tenant_id, code, name, category, required_level, has_expiry, sensitive, supplied_by, in_checklist, sort_order, is_seeded)
  SELECT gen_random_uuid(), p_tenant, s.code, s.name, s.category, s.lvl, s.exp, s.sens, s.supplied, s.code <> 'other', s.ord, true
    FROM (VALUES
      ('application_resume',        'Application form or resume',                                  'hiring',         'required',      false, false, 'Applicant',      10),
      ('interview_assessment',      'Interview and assessment records',                            'hiring',         'optional',      false, false, 'HR',             20),
      ('job_offer',                 'Signed job offer',                                            'hiring',         'required',      false, false, 'HR, employee',   30),
      ('contract',                  'Signed employment contract',                                  'hiring',         'required',      false, false, 'HR, employee',   40),
      ('job_description',           'Job description',                                             'hiring',         'required',      false, false, 'HR',             50),
      ('psa_birth_certificate',     'PSA birth certificate',                                       'identity',       'required',      false, true,  'Employee',      110),
      ('id_copy',                   'Valid government-issued ID (copy)',                           'identity',       'required',      true,  true,  'Employee',      120),
      ('id_photo',                  'ID photo',                                                    'identity',       'optional',      false, false, 'Employee',      130),
      ('nbi_clearance',             'NBI clearance',                                               'identity',       'required',      true,  true,  'Employee',      140),
      ('police_barangay_clearance', 'Police or barangay clearance',                                'identity',       'optional',      true,  true,  'Employee',      150),
      ('sss_proof',                 'SSS number proof',                                            'government_tax', 'required',      false, true,  'Employee',      210),
      ('philhealth_proof',          'PhilHealth number proof',                                     'government_tax', 'required',      false, true,  'Employee',      220),
      ('pagibig_proof',             'Pag-IBIG number proof',                                       'government_tax', 'required',      false, true,  'Employee',      230),
      ('tin_proof',                 'TIN proof (BIR Form 1902 if newly registered)',               'government_tax', 'required',      false, true,  'Employee',      240),
      ('prev_employer_2316',        'Previous employer''s BIR Form 2316 for the same year',         'government_tax', 'if_applicable', false, true,  'Employee',      250),
      ('bir_2305',                  'BIR Form 2305 (update of exemption and employer information)', 'government_tax', 'if_applicable', false, true,  'Employee, HR',  260),
      ('diploma_tor',               'Diploma or transcript of records',                            'education',      'if_applicable', false, false, 'Employee',      310),
      ('coe_previous',              'Certificate of employment from previous employers',           'education',      'if_applicable', false, false, 'Employee',      320),
      ('professional_license',      'Professional license',                                        'education',      'if_applicable', true,  false, 'Employee',      330),
      ('certificate',               'Training and seminar certificates',                           'education',      'optional',      false, false, 'Employee',      340),
      ('medical',                   'Pre-employment medical or fit-to-work certificate',           'medical',        'required',      false, true,  'Employee, clinic', 410),
      ('health_declaration',        'Health declaration or special accommodation record',          'medical',        'optional',      false, true,  'Employee',      420),
      ('emergency_contact',         'Emergency contact form',                                      'family',         'required',      false, false, 'Employee',      510),
      ('dependent_certificates',    'Marriage or children''s birth certificates (dependents)',      'family',         'if_applicable', false, true,  'Employee',      520),
      ('probation_evaluation',      'Probationary and regularization evaluation',                  'employment',     'required',      false, false, 'Manager, HR',   610),
      ('regularization_notice',     'Regularization notice',                                       'employment',     'if_applicable', false, false, 'HR',            620),
      ('personnel_action_memo',     'Promotion, transfer and salary adjustment memos',             'employment',     'if_applicable', false, false, 'HR',            630),
      ('performance_review',        'Performance reviews',                                         'employment',     'optional',      false, false, 'Manager, HR',   640),
      ('handbook_acknowledgement',  'Signed handbook and policy acknowledgements',                 'employment',     'required',      false, false, 'Employee',      650),
      ('privacy_consent',           'Signed data privacy notice and consent forms',                'employment',     'required',      false, false, 'Employee',      660),
      ('asset_issuance',            'Company asset issuance and return forms',                     'employment',     'if_applicable', false, false, 'HR, IT',        670),
      ('notice_to_explain',         'Notice to explain',                                           'discipline',     'if_applicable', false, true,  'HR',            710),
      ('written_explanation',       'Employee''s written explanation',                             'discipline',     'if_applicable', false, true,  'Employee',      720),
      ('hearing_minutes',           'Hearing minutes',                                             'discipline',     'if_applicable', false, true,  'HR',            730),
      ('notice_of_decision',        'Notice of decision',                                          'discipline',     'if_applicable', false, true,  'HR',            740),
      ('resignation_termination',   'Resignation letter or termination notice',                    'separation',     'if_applicable', false, false, 'Employee, HR',  810),
      ('clearance_form',            'Clearance form',                                              'separation',     'if_applicable', false, false, 'HR',            820),
      ('exit_interview',            'Exit interview',                                              'separation',     'optional',      false, false, 'HR',            830),
      ('quitclaim',                 'Quitclaim or release',                                        'separation',     'if_applicable', false, false, 'HR, employee',  840),
      ('final_pay_computation',     'Final pay computation',                                       'separation',     'if_applicable', false, false, 'Payroll',       850),
      ('coe_issued',                'Certificate of employment (issued)',                          'separation',     'if_applicable', false, false, 'HR',            860),
      ('bir_2316_issued',           'BIR Form 2316 issued for the year',                           'separation',     'if_applicable', false, true,  'Payroll',       870),
      ('other',                     'Other document',                                              'other',          'optional',      false, false, NULL,            990)
    ) AS s(code, name, category, lvl, exp, sens, supplied, ord)
  ON CONFLICT (tenant_id, code) DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;
  RETURN added;
END $$;
GRANT EXECUTE ON FUNCTION seed_document_types_201(uuid) TO northgate_app;

DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenant LOOP
    PERFORM seed_document_types_201(t);
  END LOOP;
END $$;

-- documents point at the company's own type ------------------------------------------------------------------------------------------
ALTER TABLE document DROP CONSTRAINT document_doc_type_check;
ALTER TABLE document ADD CONSTRAINT document_doc_type_fk FOREIGN KEY (tenant_id, doc_type) REFERENCES document_type (tenant_id, code);
