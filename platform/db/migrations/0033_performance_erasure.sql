-- KPI scorecards and erasure (Block K5, D313). A finalized scorecard is locked (0032, D308); erasing a person must still blank the text
-- written on it (comments, own KPI titles, details, check-in notes). The erasure sets app.perf_erasure for its own transaction only, and the
-- lock lets that transaction through; scores and weights stay, anonymous, for the company's totals (addendum A1 5.5).

CREATE OR REPLACE FUNCTION perf_reopening(p_scorecard uuid) RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.perf_reopen', true), '') = p_scorecard::text
       OR coalesce(current_setting('app.perf_erasure', true), '') = 'on' $$;

-- check-in notes are blanked on erasure (they were insert-only before)
GRANT UPDATE ON perf_check_in TO northgate_app;
