-- The level of a position (decision D249). A position already points at a job grade, and the grade's rank is its level number
-- (Level 3); this adds the grade's level group, the Philippine usage: rank and file, supervisory, managerial, executive. A DBA position
-- on the grade "Supervisory 3" is then shown as Supervisory · Level 3 on the org chart. NULL = not set, so existing grades are unchanged.

ALTER TABLE job_grade ADD COLUMN category text
  CHECK (category IS NULL OR category IN ('rank_and_file', 'supervisory', 'managerial', 'executive'));
