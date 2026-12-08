-- "Required only when the leave is longer than N" (D323). On a leave type whose attachment is required, an optional threshold
-- (in the type's own unit, days or hours) limits the requirement to requests longer than it, so a company can ask for a medical
-- certificate on sick leave over 2 days and nothing for shorter ones. Empty means every request needs the file.
ALTER TABLE leave_type ADD COLUMN attachment_after numeric(6,2) CHECK (attachment_after IS NULL OR attachment_after > 0);
ALTER TABLE leave_type ADD CONSTRAINT leave_type_attachment_after_needs_required CHECK (attachment_after IS NULL OR attachment = 'required');
