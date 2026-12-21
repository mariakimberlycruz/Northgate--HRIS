-- Help hub: the knowledge base behind the Help screen (manual, search and the quick-answer chat).
-- Every company holds its own copy of the built-in topics (tenant_id + RLS like every table). The rows are filled from the manual text
-- shipped with the system (platform/portal/src/help-content.ts) the first time somebody opens Help, and refilled when that text changes.
-- Nothing a person types into the chat is stored.

CREATE TABLE help_topic (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  key            text NOT NULL,
  part           integer NOT NULL,
  part_title     text NOT NULL,
  article_key    text NOT NULL,
  article_title  text NOT NULL,
  title          text NOT NULL,
  -- who the topic is written for: all, employee, manager, hr, payroll, admin, dpo (used to put the reader's own topics first)
  roles          text[] NOT NULL,
  sort           integer NOT NULL,
  -- what is shown: paragraphs, steps, tables and pictures
  blocks         jsonb NOT NULL,
  -- the same words as plain text, for search
  body_text      text NOT NULL,
  content_version text NOT NULL,
  search         tsvector GENERATED ALWAYS AS (setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', article_title), 'B') || setweight(to_tsvector('english', body_text), 'C')) STORED,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key),
  UNIQUE (tenant_id, id)
);
CREATE INDEX help_topic_search_idx ON help_topic USING gin (search);
CREATE INDEX help_topic_sort_idx ON help_topic (tenant_id, sort);

ALTER TABLE help_topic ENABLE ROW LEVEL SECURITY;
ALTER TABLE help_topic FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON help_topic TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON help_topic TO northgate_app;
