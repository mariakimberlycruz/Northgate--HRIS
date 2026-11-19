-- An employee's approvers in order (decision D242). D199 gave one named approver per employee in place of their direct manager; now
-- there may be several, one after the other (a supervisor first, then a manager, ...). Each row is one place in the chain: position 1
-- approves first, the next only sees the request once the one before has approved. One chain for every kind of request
-- (workflow_key NULL) or one per kind; a kind's own chain wins. Existing rows are position 1, so a one-person chain works as before.

ALTER TABLE approver_override ADD COLUMN position smallint NOT NULL DEFAULT 1 CHECK (position BETWEEN 1 AND 10);

DROP INDEX approver_override_one_live;
-- one live approver per employee, kind of request ('*' = all kinds) and place in the chain
CREATE UNIQUE INDEX approver_override_one_live ON approver_override (tenant_id, employee_id, COALESCE(workflow_key, '*'), position) WHERE deleted_at IS NULL;
