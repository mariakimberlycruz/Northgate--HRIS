-- Whether a person clocks in and out (decision D194). On by default, so everyone already on file keeps punching. HR turns it off for
-- people who do not keep time (for example some managers or field staff paid by output), one at a time on the record, on the hire
-- import, or in bulk. When it is off, the web clock is hidden and a punch is refused; leave, overtime and corrections are unchanged.
-- The employee table already carries tenant_id and row-level security; a new column needs nothing more.

ALTER TABLE employee ADD COLUMN clocks_in_out boolean NOT NULL DEFAULT true;
