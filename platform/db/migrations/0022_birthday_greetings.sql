-- Birthday greetings (decision D209). A birth date is personal information and stays out of the directory; a birthday is only
-- announced for a person who switched it on themselves (opt-in, off by default), and only the day is shown, never the year or age.
-- celebrate_birthday_at records when they agreed. The employee and announcement tables already carry tenant_id and row-level
-- security; new columns need nothing more.

ALTER TABLE employee ADD COLUMN celebrate_birthday boolean NOT NULL DEFAULT false;
ALTER TABLE employee ADD COLUMN celebrate_birthday_at timestamptz;

-- An announcement written by a person ('manual') or posted by the system on someone's birthday ('birthday'). occasion_key makes the
-- daily job safe to run again: one birthday announcement per person per year.
ALTER TABLE announcement ADD COLUMN kind text NOT NULL DEFAULT 'manual' CHECK (kind IN ('manual', 'birthday'));
ALTER TABLE announcement ADD COLUMN subject_employee_id uuid;
ALTER TABLE announcement ADD COLUMN occasion_key text;
ALTER TABLE announcement ADD CONSTRAINT announcement_subject_fk FOREIGN KEY (tenant_id, subject_employee_id) REFERENCES employee (tenant_id, id);
CREATE UNIQUE INDEX announcement_occasion_uq ON announcement (tenant_id, occasion_key) WHERE occasion_key IS NOT NULL;
