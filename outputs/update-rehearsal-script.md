# Rehearsal script: D339 to D341 (demo company, fake data only)

Open `http://localhost:5181`, sign in as the demo owner (details in `logs/demo-access-desktop.txt`).

1. **Weekend rule**: Payroll > Set-up > Pay groups > Add pay group. Cut-offs 10 and 25, weekend rule "previous workday". Save. Check the table shows the rule under the cut-offs.
2. **Moved cut-off**: Payroll > new run, open "Period from the pay calendar". Pick a month where the 10th or 25th is a Saturday or Sunday (for example Nov 2026: the 25th is a Wednesday, the 10th a Tuesday; try Jan 2027, where the 10th is a Sunday). The period should end on Friday the 8th.
3. **Month-end deductions**: Edit the group, set Deductions to "Last period of the month". Compute the first period: no late, undertime or absence lines. Compute the last period: they appear together.
4. **Leave rules**: Leave > Set-up, open a policy, set required use days to 5 with "forfeit", and a cash conversion limit. Check the "Leave still to be used" card.
5. **OJT**: People > OJT trainees, open Tina Villareal (EMP-000017), Print time card, choose 2 Nov to 18 Dec 2026. Expect total 281.68 h and "Missing time out" on 19 Nov. Press Print and look at the print preview (not checked yet).
6. **Report**: Reports > Statutory benefits. Run with and without the field rights, and confirm the masked columns.

Items to look at in step order that have not been seen on screen yet: the print preview in step 5, the "Period from the pay calendar" picker (the demo owner cannot prepare runs, so use a payroll officer account), and the "Cash conversion requests" card (only appears when a policy pays cash on request).
