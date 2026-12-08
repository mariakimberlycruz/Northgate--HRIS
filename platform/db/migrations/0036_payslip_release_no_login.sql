-- Payslip release e-mails for people with no sign-in account (decision D319, owner request 2026-12-08).
--
-- payslip_release_notice.user_id was NOT NULL because the release e-mail (D285) went through the in-app notification of a user. A person on
-- payroll with no active sign-in account is now e-mailed directly at the work e-mail on their employee record, with no in-app notice, so
-- there is no user to record. The row is still written in the same transaction as the queued e-mail, so such a person is told once per run
-- too. The table stays append-only and holds no pay figure.

ALTER TABLE payslip_release_notice ALTER COLUMN user_id DROP NOT NULL;
