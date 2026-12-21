-- Two leave-cash settings that were fixed in code are now the company's to set (decision D344):
--   leave_type.convert_taxable        : whether leave paid out in cash (year end, final pay) counts as taxable income. A tax treatment is data
--                                       for the payroll specialist to set, not code. Defaults to taxable, so nothing changes until it is set.
--   hr_policy_setting.leave_cash_wait_days : after 1 January, how many days the leave expiry waits for the payroll run that closes the year to be
--                                       locked before it goes ahead anyway (0 = does not wait).
--   payroll_run.conv_taxable          : the leave types whose cash was set NOT taxable, copied onto the run when it is computed, so that a run
--                                       that is locked verifies the same later even if the setting is changed (null = all taxable, as before).

ALTER TABLE leave_type ADD COLUMN convert_taxable boolean NOT NULL DEFAULT true;
ALTER TABLE hr_policy_setting ADD COLUMN leave_cash_wait_days integer NOT NULL DEFAULT 45 CHECK (leave_cash_wait_days BETWEEN 0 AND 365);
ALTER TABLE payroll_run ADD COLUMN conv_taxable jsonb;
