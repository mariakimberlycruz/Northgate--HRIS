-- Block 4: workflow and approvals engine (BRS C4).
-- Definitions are versioned JSON; an instance pins the version it started with. Every transition is an append-only
-- workflow_action row (and also a hash-chained audit_log entry, written by the application in the same transaction).

CREATE TABLE workflow_definition (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,62}$'),
  version       integer NOT NULL CHECK (version >= 1),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  definition    jsonb NOT NULL,
  published_at  timestamptz,
  published_by  uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_by    uuid,
  deleted_at    timestamptz,
  version_no    integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key, version)
);
-- at most one published version per key
CREATE UNIQUE INDEX workflow_definition_published_uq ON workflow_definition (tenant_id, key) WHERE status = 'published';

-- A published definition never changes; it can only be retired. Statuses only move forward.
CREATE FUNCTION workflow_definition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (NEW.definition IS DISTINCT FROM OLD.definition OR NEW.key <> OLD.key OR NEW.version <> OLD.version) THEN
    RAISE EXCEPTION 'workflow_definition % is immutable once published', OLD.id USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status <> OLD.status AND NOT ((OLD.status = 'draft' AND NEW.status = 'published') OR (OLD.status = 'published' AND NEW.status = 'retired')) THEN
    RAISE EXCEPTION 'workflow_definition status cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  NEW.version_no := OLD.version_no + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER workflow_definition_guard BEFORE UPDATE ON workflow_definition FOR EACH ROW EXECUTE FUNCTION workflow_definition_guard();

CREATE TABLE workflow_instance (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES tenant (id),
  definition_id       uuid NOT NULL,
  definition_key      text NOT NULL,
  definition_version  integer NOT NULL,
  entity_type         text NOT NULL CHECK (length(entity_type) BETWEEN 1 AND 64),
  entity_id           uuid NOT NULL,
  requester_user_id   uuid NOT NULL,
  -- the request data the conditions are evaluated against; ids and non-sensitive values only
  payload             jsonb NOT NULL DEFAULT '{}',
  status              text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'in_progress', 'approved', 'rejected', 'cancelled', 'expired')),
  completed_at        timestamptz,
  outcome_reason      text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  updated_by          uuid,
  deleted_at          timestamptz,
  version             integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, definition_id) REFERENCES workflow_definition (tenant_id, id),
  FOREIGN KEY (tenant_id, requester_user_id) REFERENCES app_user (tenant_id, id),
  UNIQUE (tenant_id, id)
);
-- one open request per business entity; a closed one can be resubmitted
CREATE UNIQUE INDEX workflow_instance_open_uq ON workflow_instance (tenant_id, entity_type, entity_id)
  WHERE status IN ('pending', 'in_progress');
CREATE INDEX workflow_instance_requester_idx ON workflow_instance (tenant_id, requester_user_id);

CREATE TABLE workflow_step (
  id                       uuid PRIMARY KEY,
  tenant_id                uuid NOT NULL REFERENCES tenant (id),
  instance_id              uuid NOT NULL,
  step_key                 text NOT NULL,
  position                 integer NOT NULL,
  parallel_group           text,
  approver                 jsonb NOT NULL,
  sla_hours                integer,
  on_timeout               text NOT NULL DEFAULT 'none' CHECK (on_timeout IN ('escalate', 'expire', 'none')),
  status                   text NOT NULL DEFAULT 'waiting'
                           CHECK (status IN ('waiting', 'active', 'approved', 'rejected', 'skipped', 'expired', 'cancelled')),
  skip_reason              text,
  activated_at             timestamptz,
  due_at                   timestamptz,
  reminded_at              timestamptz,
  escalation_level         integer NOT NULL DEFAULT 0,
  escalation_stage         text NOT NULL DEFAULT 'primary' CHECK (escalation_stage IN ('primary', 'manager', 'hr', 'owner')),
  escalation_anchor_user   uuid,
  decided_by               uuid,
  decided_at               timestamptz,
  decision_comment         text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid,
  updated_by               uuid,
  deleted_at               timestamptz,
  version                  integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES workflow_instance (tenant_id, id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, instance_id, step_key)
);
CREATE INDEX workflow_step_due_idx ON workflow_step (due_at) WHERE status = 'active';

CREATE TABLE workflow_task (
  id                      uuid PRIMARY KEY,
  tenant_id               uuid NOT NULL REFERENCES tenant (id),
  instance_id             uuid NOT NULL,
  step_id                 uuid NOT NULL,
  assignee_user_id        uuid NOT NULL,
  source                  text NOT NULL CHECK (source IN ('primary', 'delegate', 'escalation')),
  delegated_from_user_id  uuid,
  status                  text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'superseded')),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  updated_by              uuid,
  deleted_at              timestamptz,
  version                 integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES workflow_instance (tenant_id, id),
  FOREIGN KEY (tenant_id, step_id) REFERENCES workflow_step (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_user_id) REFERENCES app_user (tenant_id, id)
);
CREATE INDEX workflow_task_assignee_idx ON workflow_task (tenant_id, assignee_user_id) WHERE status = 'pending';

-- Immutable history of every transition (BRS C4).
CREATE TABLE workflow_action (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES tenant (id),
  instance_id           uuid NOT NULL,
  step_key              text,
  actor_user_id         uuid,
  on_behalf_of_user_id  uuid,
  action                text NOT NULL CHECK (action IN (
                          'submit', 'activate', 'approve', 'reject', 'cancel', 'skip', 'escalate', 'reassign',
                          'remind', 'expire', 'condition_error', 'auto_approve')),
  instance_status       text NOT NULL,
  reason                text,
  details               jsonb NOT NULL DEFAULT '{}',
  occurred_at           timestamptz NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES workflow_instance (tenant_id, id)
);
CREATE INDEX workflow_action_instance_idx ON workflow_action (tenant_id, instance_id, id);
CREATE TRIGGER workflow_action_no_change BEFORE UPDATE OR DELETE ON workflow_action FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER workflow_action_no_truncate BEFORE TRUNCATE ON workflow_action FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Date-ranged substitutes: while active, the delegate also receives the delegator's approval tasks.
CREATE TABLE workflow_delegation (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  delegator_user_id  uuid NOT NULL,
  delegate_user_id   uuid NOT NULL,
  workflow_key       text,
  starts_at          timestamptz NOT NULL,
  ends_at            timestamptz NOT NULL,
  revoked_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_by         uuid,
  deleted_at         timestamptz,
  version            integer NOT NULL DEFAULT 1,
  CHECK (ends_at > starts_at),
  CHECK (delegator_user_id <> delegate_user_id),
  FOREIGN KEY (tenant_id, delegator_user_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, delegate_user_id) REFERENCES app_user (tenant_id, id)
);
CREATE INDEX workflow_delegation_delegator_idx ON workflow_delegation (tenant_id, delegator_user_id) WHERE revoked_at IS NULL;

-- Row-level security (enabled and forced), touch triggers and grants.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['workflow_definition', 'workflow_instance', 'workflow_step', 'workflow_task', 'workflow_action', 'workflow_delegation'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['workflow_instance', 'workflow_step', 'workflow_task', 'workflow_delegation'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON workflow_definition, workflow_instance, workflow_step, workflow_task, workflow_delegation TO northgate_app;
GRANT SELECT, INSERT ON workflow_action TO northgate_app;
