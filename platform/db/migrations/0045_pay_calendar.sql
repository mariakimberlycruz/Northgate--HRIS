-- D339: the pay calendar of a pay group (cut-off days, what to do when one falls on a non-working day, pay date offset) and when
-- late, undertime and absence deductions are taken. Defaults keep every existing group exactly as it was.
ALTER TABLE pay_group
  ADD COLUMN cutoff_days          integer[],
  ADD COLUMN cutoff_weekend_rule  text    NOT NULL DEFAULT 'none' CHECK (cutoff_weekend_rule IN ('none', 'previous_workday', 'next_workday')),
  ADD COLUMN cutoff_skip_holidays boolean NOT NULL DEFAULT false,
  ADD COLUMN pay_day_offset       integer NOT NULL DEFAULT 0 CHECK (pay_day_offset BETWEEN 0 AND 31),
  ADD COLUMN deduction_timing     text    NOT NULL DEFAULT 'each_period' CHECK (deduction_timing IN ('each_period', 'last_period_of_month')),
  ADD CONSTRAINT pay_group_cutoff_days_ck CHECK (cutoff_days IS NULL OR (cardinality(cutoff_days) BETWEEN 1 AND 2 AND cutoff_days[1] BETWEEN 1 AND 31 AND (cardinality(cutoff_days) = 1 OR (cutoff_days[2] BETWEEN 2 AND 31 AND cutoff_days[2] > cutoff_days[1]))));

-- What the pay calendar said about a run when it was prepared or last computed, so a later change to the group cannot change how a
-- locked run is checked: whether the period is the last of its month, where that month's deductions start, and when they are taken.
ALTER TABLE payroll_run
  ADD COLUMN period_month      text,
  ADD COLUMN month_last        boolean,
  ADD COLUMN month_start       date,
  ADD COLUMN deduction_timing  text CHECK (deduction_timing IS NULL OR deduction_timing IN ('each_period', 'last_period_of_month'));
