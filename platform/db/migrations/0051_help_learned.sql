-- Help hub (D347): answers the chat found by looking in the company's own settings when the manual had none, kept so the next person who
-- asks the same thing gets them at once. Only the question's key words are kept (never the sentence, never who asked), and only answers
-- about company settings (leave kinds, shifts, holidays, rest days), never a person's own data.
CREATE TABLE help_learned (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  term_key    text NOT NULL CHECK (length(term_key) BETWEEN 2 AND 200),
  answer      jsonb NOT NULL,
  source      text NOT NULL,
  hits        integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, term_key),
  UNIQUE (tenant_id, id)
);
ALTER TABLE help_learned ENABLE ROW LEVEL SECURITY;
ALTER TABLE help_learned FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON help_learned TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON help_learned TO northgate_app;
