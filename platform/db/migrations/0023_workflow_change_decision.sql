-- An approver may change their own final decision while the request's day is still ahead (decision D223). The history stays append-only:
-- the change is one more row in workflow_action ('change_decision', with the old and new outcome in details), next to the original decision.

ALTER TABLE workflow_action DROP CONSTRAINT workflow_action_action_check;
ALTER TABLE workflow_action ADD CONSTRAINT workflow_action_action_check CHECK (action IN (
  'submit', 'activate', 'approve', 'reject', 'cancel', 'skip', 'escalate', 'reassign',
  'remind', 'expire', 'condition_error', 'auto_approve', 'change_decision'));
