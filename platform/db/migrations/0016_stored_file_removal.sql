-- Removal of stored files beyond documents (decision D160): the payslip files of an erased person and the report exports run from their
-- account, and report exports past a retention period. The table that tracked document files becomes the one place that tracks the removal
-- of ANY stored file: payroll_output and report_export rows are append-only or never deleted, so, like document versions, they stay and the
-- removal is recorded beside them.

ALTER TABLE document_file_removal RENAME TO stored_file_removal;
ALTER INDEX document_file_removal_pending_idx RENAME TO stored_file_removal_pending_idx;
ALTER TRIGGER document_file_removal_no_delete ON stored_file_removal RENAME TO stored_file_removal_no_delete;

ALTER TABLE stored_file_removal ADD COLUMN file_kind text NOT NULL DEFAULT 'document' CHECK (file_kind IN ('document', 'payslip', 'report_export'));
ALTER TABLE stored_file_removal ADD COLUMN source_id uuid;
UPDATE stored_file_removal SET source_id = document_version_id;
ALTER TABLE stored_file_removal ALTER COLUMN source_id SET NOT NULL;
-- a payslip or an export has no document; an aged export may belong to no person we are erasing
ALTER TABLE stored_file_removal ALTER COLUMN document_id DROP NOT NULL;
ALTER TABLE stored_file_removal ALTER COLUMN document_version_id DROP NOT NULL;
ALTER TABLE stored_file_removal ALTER COLUMN employee_id DROP NOT NULL;
ALTER TABLE stored_file_removal DROP CONSTRAINT document_file_removal_tenant_id_document_version_id_key;
ALTER TABLE stored_file_removal ADD CONSTRAINT stored_file_removal_source_uq UNIQUE (tenant_id, file_kind, source_id);
ALTER TABLE stored_file_removal ADD CONSTRAINT stored_file_removal_shape CHECK ((file_kind = 'document') = (document_id IS NOT NULL AND document_version_id IS NOT NULL));

-- report exports are a retention class of their own (no period set by default: nothing is purged until the company sets one)
ALTER TABLE purge_run DROP CONSTRAINT purge_run_data_class_check;
ALTER TABLE purge_run ADD CONSTRAINT purge_run_data_class_check CHECK (data_class IN ('outbox', 'notifications', 'employee_anonymisation', 'report_exports', 'time_attendance', 'payroll', 'audit_log'));
ALTER TABLE retention_policy DROP CONSTRAINT retention_policy_data_class_check;
ALTER TABLE retention_policy ADD CONSTRAINT retention_policy_data_class_check CHECK (data_class IN ('outbox', 'notifications', 'employee_anonymisation', 'report_exports', 'time_attendance', 'payroll', 'audit_log'));
