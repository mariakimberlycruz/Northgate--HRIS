"""Takes the manual's screenshots again, drawing numbered red boxes on the parts the text talks about, and writes legends.json
(the plain-words list that goes under each picture).  Run:  python annotate.py   (dev stack up, web on :5181; demo data only)
Callout = (kind, value, card, explanation).  kind: t text in main | T text anywhere | l label | p placeholder | r button name | c css | a aria-label
card=True boxes the whole card around the match."""
import json, os, sys, time
from playwright.sync_api import sync_playwright

BASE = os.environ.get("UI_SHOTS_URL", "http://localhost:5181")
HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.path.join(HERE, "shots")
W = 1440

# (file, person or None, route, steps, crop height, [callouts])   steps: list of ("click", text) / ("key", "Control+k") / ("type", text)
SPEC = [
 ("login.png", None, "/", [], 700, [
   ("l", "Company ID", 0, "Company ID: the short name of your company (for example acme). Not the long company name."),
   ("l", "Work email", 0, "Work email: the email address your company gave you."),
   ("l", "Password", 0, "Password: type it here. It shows as dots."),
   ("r", "Sign in", 0, "Sign in: click this when the three boxes are filled in."),
 ]),
 ("e-home.png", "Ana Reyes", "/", [], 620, [
   ("c", "nav", 0, "Menu: your screens, grouped by area. You only see the screens your role may use. Click one to open it."),
   ("c", "text=Search people", 0, "Search box: type a name or a screen name to jump straight there. Shortcut: Ctrl and K."),
   ("a", "otification", 0, "Bell: shows how many messages you have not read yet. Click it to read them."),
   ("a", "ark", 0, "Moon: switches between light and dark colours."),
   ("T", "Ana Reyes", 0, "Your name and role. The icon next to it signs you out."),
 ]),
 ("home-page.png", "Ana Reyes", "/", [], 1720, [
   ("t", "Time clock", 1, "Time clock: today's time in Manila and the Clock in button."),
   ("t", "File a request", 1, "File a request: five shortcuts for leave, overtime, offset, a wrong punch and a schedule change."),
   ("t", "Leave left", 1, "Leave left: how many leave days or hours you can still use."),
   ("t", "Time in and time out", 1, "Time in and time out: one bar for each of the last 14 days. A blue bar is time you worked."),
   ("t", "Time history", 1, "Time history: the same 14 days as a table. Use the boxes above it to search."),
   ("t", "Payslips", 1, "Payslips: your latest payslips. Click the arrow to download one."),
 ]),
 ("e-time.png", "Ana Reyes", "/time", [], 1330, [
   ("r", "Clock in", 0, "Clock in: click it when you start work. It changes to Clock out when you finish."),
   ("t", "Requests", 1, "Requests: start any request from here."),
   ("t", "days with flags in these dates", 1, "Counters: how many of your requests are waiting, and how many days need attention."),
   ("t", "Filter", 1, "Filter: choose the dates you want to look at."),
   ("t", "My attendance", 1, "My attendance: one line per day. It shows your status and your hours."),
   ("t", "My schedule", 1, "My schedule: the shift you are assigned for the coming days."),
 ]),
 ("e-requests.png", "Ana Reyes", "/leave", [], 1000, [
   ("r", "Request leave", 0, "Request leave: the fastest way to ask for leave."),
   ("t", "File a request", 1, "File a request: choose the kind of request. Leave, overtime, fix a punch, change schedule or offset."),
   ("t", "Sick leave", 1, "Balance cards: how much of each leave you still have."),
   ("t", "My requests", 1, "My requests: everything you filed, with its status."),
   ("r", "All kinds", 0, "Filter buttons: show only one kind of request."),
 ]),
 ("e-leaveform.png", "Ana Reyes", "/leave", [("click", "Request leave")], 540, [
   ("l", "Type of leave", 0, "Type of leave: vacation, sick, and so on. The hours or days you still have are shown in brackets."),
   ("l", "How much", 0, "How much: a whole day, or part of a day."),
   ("c", "[role=dialog] input[type=date] >> nth=0", 0, "From and To: the first and last day. For one day, use the same date in both."),
   ("l", "Reason (optional)", 0, "Reason: tell your approver why. Some leave types require it."),
   ("r", "Send request", 0, "Send request: sends it to your approver. You can still cancel it later."),
 ]),
 ("e-payslips.png", "Ana Reyes", "/payslips", [], 520, [
   ("r", "2026", 0, "Year buttons: show the payslips of one year, or all years."),
   ("t", "Pay date", 0, "Pay date and Period: the day you are paid, and the days the pay covers."),
   ("a", "Download the payslip for", 0, "Download arrow: saves that payslip as a PDF file."),
 ]),
 ("e-certs.png", "Ana Reyes", "/certificates", [], 780, [
   ("l", "Which certificate?", 0, "Which certificate?: choose the document you need. A short note under it explains what it says."),
   ("l", "What is it for?", 0, "What is it for?: for example a bank loan or a visa."),
   ("l", "State my monthly salary on it", 0, "Tick this only if the certificate must show your monthly salary."),
   ("r", "Send request", 0, "Send request: HR receives it. It is Pending until HR issues it."),
   ("t", "My requests", 1, "My requests: your earlier requests. Click the download arrow when one says Issued."),
 ]),
 ("e-kpi.png", "Ana Reyes", "/kpi", [], 900, [
   ("t", "Self-evaluation", 0, "Steps of the review: you, HR, your manager, HR again, then final. The blue one is where you are now."),
   ("t", "Weights:", 0, "Weights: how much each KPI counts. All your KPIs must add up to 100%."),
   ("t", "Target", 0, "Target: the result you aim for."),
   ("t", "Actual", 0, "Actual: type the result you really reached."),
   ("t", "Own score", 0, "Own score: give yourself 1 to 5 and write a short comment."),
   ("r", "Save draft", 0, "Save draft: keep your work and finish later."),
   ("r", "Submit to HR", 0, "Submit to HR: send it for checking. You cannot change it after this unless HR returns it."),
 ]),
 ("e-directory.png", "Ana Reyes", "/directory", [], 285, [
   ("l", "Search by name, position, department or email", 0, "Search box: type part of a name, a position, a department or an email."),
   ("t", "Position", 0, "The list (hidden in this picture): each person's position, department, email and manager. Work details only."),
 ]),
 ("e-mydata.png", "Ana Reyes", "/my-data", [], 1500, [
   ("t", "My details", 1, "My details: the personal details the company holds about you."),
   ("r", "Show my numbers and pay", 0, "Show my numbers and pay: your government numbers and pay are hidden until you click this."),
   ("t", "Download my data", 1, "Download my data: get a copy of everything the company holds about you."),
   ("t", "Ask about my data", 1, "Ask about my data: send a question or a correction request to the data protection officer."),
   ("t", "Why the company holds my data", 1, "Why the company holds my data: the reason and the legal basis for each kind of data."),
 ]),
 ("bell.png", "Ana Reyes", "/", [("click", "otification")], 600, [
   ("r", "Mark all as read", 0, "Mark all as read: clears the red number on the bell."),
   ("r", "Mark read", 0, "Mark read: clears just this one message."),
   ("r", "See all notifications", 0, "See all notifications: opens the full list."),
 ]),
 ("search.png", "Ana Reyes", "/", [("key", "Control+k"), ("type", "pay")], 560, [
   ("c", "input:focus", 0, "Type here. The list below narrows as you type."),
 ]),
 ("m-approvals.png", "Ben Aquino", "/approvals", [], 420, [
   ("r", "Waiting", 0, "Waiting: requests that need your decision now. The number in brackets is how many."),
   ("r", "Decided by me", 0, "Decided by me: your earlier decisions."),
   ("t", "You're all caught up", 0, "This message shows when nothing is waiting."),
 ]),
 ("m-team.png", "Ben Aquino", "/team", [], 1880, [
   ("t", "Team time in / time out", 1, "Team time in / time out: who has clocked in today and who has not."),
   ("r", "Previous day", 0, "Previous day: look at an earlier day."),
   ("t", "Team schedule", 1, "Team schedule: how many people are scheduled each day, and who is on leave."),
   ("t", "My team's org chart", 1, "My team's org chart: you and the people who report to you."),
 ]),
 ("m-kpi.png", "Ben Aquino", "/kpi/team", [], 500, [
   ("r", "Filters", 0, "Filters: narrow the list."),
   ("t", "Where it is", 0, "Where it is: the step each scorecard is at. Open the ones waiting for you."),
   ("t", "Result", 0, "Result: the final result, once HR has finalised it."),
 ]),
 ("h-people.png", "Olivia Santos", "/people", [], 470, [
   ("p", "Search name, number or work emai", 0, "Search: type a name, employee number or work email."),
   ("r", "Active", 0, "Status buttons: All, Pre hire, Active, On leave, Inactive."),
   ("l", "Department (this page)", 0, "Department: show one department only."),
   ("r", "Import from CSV", 0, "Import from CSV: add many people at once from a spreadsheet."),
   ("a", "ew employee", 0, "Plus button: add one new employee."),
   ("t", "Employee", 0, "The list: click a name to open that person's file."),
 ]),
 ("h-people-new.png", "Olivia Santos", "/people/new", [], 1500, [
   ("t", "Personal details", 1, "Personal details: name, birth date and sex."),
   ("t", "Contact", 1, "Contact: work email and mobile number. The work email is used for sign-in."),
   ("t", "Job", 1, "Job: hire date, employment type, department, position and manager."),
   ("t", "Government numbers (optional)", 1, "Government numbers: SSS, PhilHealth, Pag-IBIG and TIN. You may add them later."),
   ("r", "Create employee", 0, "Create employee: saves the person."),
 ]),
 ("h-probation.png", "Olivia Santos", "/people/probation", [], 280, [
   ("t", "Probation of", 0, "Rule in use: how long probation lasts and when reminders are sent."),
   ("t", "Probation ends", 0, "Probation ends: the date probation finishes."),
   ("t", "Days left", 0, "Days left: how many days remain. Act before it reaches zero."),
 ]),
 ("h-org.png", "Olivia Santos", "/org", [], 760, [
   ("r", "Org chart", 0, "Tabs: Org chart, Structure (departments and branches), Positions and Import."),
   ("r", "Chart", 0, "Chart or List: show the people as a chart or as a list."),
   ("r", "Top down", 0, "Direction and colour: change how the chart is drawn."),
   ("r", "Download the org chart", 0, "Download: saves the chart as a picture."),
 ]),
 ("h-kpi-review.png", "Olivia Santos", "/kpi/review", [], 760, [
   ("l", "Review", 0, "Review: choose which review you are looking at."),
   ("r", "To screen", 0, "To screen: self-evaluations waiting for HR to check."),
   ("r", "Final review", 0, "Final review: scorecards that managers sent back, waiting to be finalised."),
   ("r", "Export", 0, "Export: saves the list as a CSV file."),
   ("t", "Report", 1, "Report: how many are final and how the ratings are spread."),
 ]),
 ("h-kpi-setup.png", "Olivia Santos", "/kpi/setup", [], 420, [
   ("r", "New review", 0, "New review: start a review period, for example the 2026 annual review."),
   ("t", "Self-evaluation", 0, "Self-evaluation: whether employees rate themselves."),
   ("t", "Next step", 0, "Next step: the button for what to do next, for example Open assessment."),
 ]),
 ("h-leave-admin.png", "Olivia Santos", "/leave-admin", [], 1480, [
   ("t", "Leave types", 1, "Leave types: the kinds of leave, for example vacation and sick."),
   ("t", "Leave policies", 1, "Leave policies: how much leave each type gives, and when."),
   ("t", "Leave still to be used", 1, "Leave still to be used: who still has days to use before the year ends."),
   ("t", "Holidays", 1, "Holidays: the company holidays for the year."),
   ("r", "Save rest days", 0, "Rest days: tick the weekdays nobody works, then click Save rest days."),
 ]),
 ("h-balances.png", "Olivia Santos", "/leave-admin/balances", [], 380, [
   ("l", "Employee", 0, "Employee: choose a person. Their balance and every entry behind it appear below."),
 ]),
 ("h-calendar.png", "Olivia Santos", "/calendar", [], 520, [
   ("l", "Month", 0, "Month: choose which month to show."),
   ("t", "Leave type", 0, "The list: who is on leave, what kind, which dates and whether it is approved."),
 ]),
 ("h-shifts.png", "Olivia Santos", "/shifts", [], 1500, [
   ("t", "Rest between shifts", 1, "Rest between shifts: finds people whose next shift starts too soon."),
   ("r", "Add shift", 0, "Add shift: create a new shift with its hours and break."),
   ("t", "Who works which shift", 1, "Who works which shift: set one person's shift."),
   ("t", "Change a team's schedule", 1, "Change a team's schedule: set a whole team's shifts for a month at once."),
   ("t", "Shifts in bulk", 1, "Shifts in bulk: load many schedules from a file."),
 ]),
 ("h-attendance.png", "Olivia Santos", "/attendance", [], 940, [
   ("t", "Time entries: every in and out", 1, "Time entries: every clock-in and clock-out of one person."),
   ("t", "One day, everyone you may see", 1, "One day: what everyone did on a day you pick."),
   ("t", "One employee over a period", 1, "One employee over a period: one person's days, one line each."),
   ("r", "Recompute days", 0, "Recompute days: recalculates the days after you fix punches."),
 ]),
 ("h-timereq.png", "Olivia Santos", "/attendance/requests", [], 1400, [
   ("t", "Overtime requests", 1, "Overtime requests: who asked for overtime and how much."),
   ("t", "Punch corrections", 1, "Punch corrections: people who asked to fix a wrong or missing punch."),
   ("t", "Schedule changes", 1, "Schedule changes: requests to change a shift or day off."),
 ]),
 ("h-devices.png", "Olivia Santos", "/attendance/devices", [], 1100, [
   ("r", "Add device", 0, "Add device: register a new clock."),
   ("t", "Last scan", 0, "Status, Last contact, Last scan: shows whether each clock is working."),
   ("t", "IDs waiting for a person", 1, "IDs waiting for a person: scans from a number nobody owns yet. Give each to an employee."),
   ("t", "Who has which ID", 1, "Who has which ID: the number each person uses on the clock."),
 ]),
 ("h-workflows.png", "Olivia Santos", "/workflows", [], 440, [
   ("r", "Steps", 0, "Steps: the list of request types and the version in use."),
   ("r", "Approval tree", 0, "Approval tree: the chain of approvers drawn as a diagram."),
   ("r", "Approver per employee", 0, "Approver per employee: who approves for each person."),
   ("t", "Published", 0, "Published: the version people are using now."),
 ]),
 ("h-payroll.png", "Olivia Santos", "/payroll", [], 720, [
   ("t", "Country Pack rules in use are unverified", 0, "Warning: the tax and contribution rules are not yet checked by a payroll specialist. Do not pay anyone from these figures."),
   ("t", "Period", 0, "Period and Pay date: the days the run covers and the day people are paid."),
   ("t", "Status", 0, "Status: Computed, Locked, Paid, Posted or Voided. Locked means it can no longer change."),
   ("c", "main table tbody tr:first-child a", 0, "Click a period to open that run."),
 ]),
 ("h-groups.png", "Olivia Santos", "/payroll/groups", [], 480, [
   ("T", "Groups", 1, "Groups: the pay groups. Each has its pay schedule and cut-off dates."),
   ("t", "Cut-offs", 0, "Cut-offs: the last day included in each pay period."),
   ("t", "Who is in a group", 1, "Who is in a group: choose a group to see or change its people."),
 ]),
 ("h-components.png", "Olivia Santos", "/payroll/components", [], 620, [
   ("r", "Add component", 0, "Add component: create a new line for the payslip."),
   ("t", "Figure from", 0, "Figure from: where the amount comes from, for example a government rule."),
   ("t", "Before tax", 0, "Taxable and Before tax: whether the line is taxed or reduces tax."),
   ("t", "Remitted to", 0, "Remitted to: the agency that receives the money, such as SSS."),
 ]),
 ("h-loans.png", "Olivia Santos", "/payroll/loans", [], 380, [
   ("t", "Installments", 0, "Installments: how many pay periods the loan is paid over."),
   ("t", "First due", 0, "First due: the first pay date that takes a payment."),
   ("t", "Status", 0, "Status: Active loans are deducted until they are fully paid."),
 ]),
 ("h-adjust.png", "Olivia Santos", "/payroll/adjustments", [], 380, [
   ("t", "Amount", 0, "Amount: how much is added or taken off."),
   ("t", "Reason", 0, "Reason: why. This is kept in the record."),
   ("t", "Status", 0, "Status: Applied means a pay run already used it."),
 ]),
 ("h-run.png", "Olivia Santos", "/payroll", [("click", "Dec 16, 2026 to Dec 17, 2026")], 1500, [
   ("r", "Summary and people", 0, "Tabs: Summary and people, Outputs (payslips, files) and Variance (changes since the last run)."),
   ("t", "Draft", 1, "Progress line: Draft, Computed, Reviewed, Approved, Locked, Posted. The blue circle is the current step."),
   ("t", "Gross", 1, "Gross: the total pay before deductions. The two cards next to it show Deductions and Net pay (what employees actually receive)."),
   ("t", "Where this run stands", 1, "Where this run stands: the status, who did each step, and the action buttons for the next step."),
   ("t", "Needs attention", 1, "Needs attention: people who could not be calculated, with the reason."),
   ("t", "People in this run", 1, "People in this run: one line per person. Click Lines to see how their pay was worked out."),
 ]),
 ("breakdown.png", "Olivia Santos", "/payroll", [("click", "Dec 16, 2026 to Dec 17, 2026"), ("click", "Lines")], 720, [
   ("t", "Back to the run", 0, "Back to the run: returns to the list of people."),
   ("t", "Component", 0, "Component: the payslip line, for example Basic pay or SSS employee."),
   ("t", "Amount", 0, "Amount: how much. A minus sign means money taken off."),
   ("t", "Rule version", 0, "Rule version: which version of the government rule was used."),
   ("t", "Formula", 0, "Formula: the exact calculation, so any figure can be explained."),
 ]),
 ("h-outputs.png", "Olivia Santos", "/payroll/outputs", [], 900, [
   ("t", "Remittance layouts", 1, "Remittance layouts: the file format each agency (SSS, PhilHealth, Pag-IBIG, BIR) expects."),
   ("t", "Journal accounts", 1, "Journal accounts: which accounting account each payslip line goes to."),
   ("t", "Bank file layouts", 1, "Bank file layouts: the file your bank wants for paying salaries."),
 ]),
 ("h-reports.png", "Olivia Santos", "/reports", [], 900, [
   ("r", "Saved reports", 0, "Saved reports: reports you saved with your choices."),
   ("r", "Schedules", 0, "Schedules: reports that are emailed to you on a schedule."),
   ("r", "Recent downloads", 0, "Recent downloads: files you exported earlier."),
   ("r", "Run Headcount", 0, "Run: shows the report. Each report has its own choices above the button."),
   ("r", "Save Headcount", 0, "Save: keeps your choices so you can run it again quickly."),
 ]),
 ("h-dashboard.png", "Olivia Santos", "/reports/dashboard", [], 900, [
   ("t", "Active employees", 1, "Number tiles: key figures such as active employees and attrition."),
   ("t", "Payroll cost by department", 1, "Charts: how the figures are spread, for example pay cost per department."),
 ]),
 ("h-announce.png", "Olivia Santos", "/admin/announcements", [], 460, [
   ("r", "New announcement", 0, "New announcement: write a notice everyone will see on their Home page."),
   ("t", "Expires", 0, "Published and Expires: when the notice starts and stops showing."),
   ("a", "Delete announcement", 0, "Bin icon: removes the notice."),
 ]),
 ("h-signin.png", "Olivia Santos", "/admin/settings", [], 460, [
   ("T", "How people sign in", 1, "How people sign in: the ways your company lets people sign in."),
   ("l", "E-mail and password", 0, "E-mail and password: the usual way. Keep it ticked so nobody is locked out."),
   ("l", "Microsoft", 0, "Microsoft: lets people use their Microsoft work account. It can only be ticked once the company's Microsoft connection is set up on the server."),
   ("l", "Google", 0, "Google: the same, for Google accounts."),
   ("r", "Save sign-in settings", 0, "Save sign-in settings: click this after you change a tick."),
 ]),
 ("h-settings.png", "Olivia Santos", "/admin/settings", [], 1800, [
   ("t", "HR policy", 1, "HR policy: company rules such as probation length and leave reminders."),
   ("t", "Minimum password length", 1, "Company: the company name and the shortest password allowed."),
   ("t", "How people sign in", 1, "How people sign in: email and password, or Microsoft or Google."),
   ("t", "The look of messages", 1, "The look of messages: the name, colour and footer on emails."),
   ("t", "Message templates", 1, "Message templates: the wording of every email and notification. Click the pencil to edit."),
 ]),
 ("h-users.png", "Olivia Santos", "/admin/users", [], 1320, [
   ("t", "seats in use", 0, "Seats: how many sign-in accounts you use out of the number you pay for."),
   ("t", "Accounts for employees", 1, "Accounts for employees: the starting password and automatic account creation."),
   ("p", "Search", 0, "Search and filters: find a person by name, status or two-step state."),
   ("r", "Roles", 0, "Roles: choose what this person may do."),
   ("r", "More", 0, "More: disable, sign out everywhere, reset password or two-step, resend the invitation."),
   ("t", "Roles you made", 1, "Roles you made: build your own role from the available permissions."),
 ]),
 ("h-rules.png", "Olivia Santos", "/admin/rules", [], 460, [
   ("t", "Key", 0, "Key: the short code of the rule."),
   ("t", "Kind", 0, "Kind: what sort of rule it is."),
   ("t", "Comes from", 0, "Comes from: where the rule originates."),
 ]),
 ("h-audit.png", "Olivia Santos", "/admin/audit", [], 900, [
   ("t", "Is the log intact?", 1, "Is the log intact?: Check the chain proves nobody has altered the record."),
   ("t", "Find entries", 1, "Find entries: filter by action, record type, person and dates."),
   ("t", "Action", 0, "Action: what happened. For example auth.login is a sign-in."),
   ("t", "When", 0, "When: the date and time."),
   ("t", "By", 0, "By: who did it."),
 ]),
 ("h-privacy.png", "Olivia Santos", "/privacy", [], 700, [
   ("t", "Needs attention", 1, "Needs attention: requests close to or past their due date."),
   ("r", "New privacy request", 0, "New privacy request: record a request someone made by letter or in person."),
   ("t", "Due", 0, "Due: the date the answer must be sent. Late answers are shown in red."),
   ("t", "Handler", 0, "Handler: the person looking after the request."),
 ]),
]

OVERLAY = """([boxes]) => {
  document.querySelectorAll('.__ann').forEach(e => e.remove());
  boxes.forEach((b, i) => {
    const d = document.createElement('div'); d.className = '__ann';
    d.style.cssText = `position:absolute;left:${b[0]-3}px;top:${b[1]-3}px;width:${b[2]+6}px;height:${b[3]+6}px;border:2.5px solid #e11d48;border-radius:6px;background:rgba(225,29,72,.07);pointer-events:none;z-index:99998;`;
    const n = document.createElement('div'); n.className = '__ann'; n.textContent = String(i + 1);
    n.style.cssText = `position:absolute;left:${Math.max(2, b[0]-14)}px;top:${Math.max(2, b[1]-14)}px;width:24px;height:24px;border-radius:50%;background:#e11d48;color:#fff;font:700 14px/24px Segoe UI,Arial,sans-serif;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,.4);pointer-events:none;z-index:99999;`;
    document.body.appendChild(d); document.body.appendChild(n);
  });
}"""

CARD = """(e, card) => {
  if (card) { let x = e, best = null;
    for (let i = 0; i < 7 && x && x.parentElement; i++) { x = x.parentElement; const s = getComputedStyle(x), r = x.getBoundingClientRect();
      if (r.width > 160 && r.height > 50 && ((parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none') || s.boxShadow !== 'none')) { best = x; break; } }
    if (best) e = best; }
  const r = e.getBoundingClientRect(); return [r.x, r.y + window.scrollY, r.width, r.height]; }"""

def find(pg, kind, val):
    main = pg.locator("main")
    if kind == "t": l = main.get_by_text(val, exact=False)
    elif kind == "T": l = pg.get_by_text(val, exact=True)
    elif kind == "l": l = pg.get_by_label(val, exact=False)
    elif kind == "p": l = pg.get_by_placeholder(val, exact=False)
    elif kind == "r": l = pg.locator("main, [role=dialog]").get_by_role("button", name=val)
    elif kind == "a": l = pg.locator(f"[aria-label*='{val}' i]")
    else: l = pg.locator(val)
    n = l.count()
    for i in range(min(n, 6)):
        if l.nth(i).is_visible(): return l.nth(i)
    if kind == "r":  # a link can look like a button; try outside main too
        l = pg.get_by_role("button", name=val)
        for i in range(min(l.count(), 4)):
            if l.nth(i).is_visible(): return l.nth(i)
    for role in ("tab", "link", "radio"):
        l = pg.get_by_role(role, name=val)
        for i in range(min(l.count(), 4)):
            if l.nth(i).is_visible(): return l.nth(i)
    if kind == "r":
        l = pg.get_by_text(val, exact=False)
        for i in range(min(l.count(), 6)):
            if l.nth(i).is_visible(): return l.nth(i)
    return None

def run():
    legends, missing = {}, []
    only = set(sys.argv[1:])
    with sync_playwright() as p:
        by_person = {}
        for s in SPEC:
            if only and s[0] not in only: continue
            by_person.setdefault(s[1], []).append(s)
        for who, items in by_person.items():
            b = p.chromium.launch(channel="chrome", headless=True)
            ctx = b.new_context(viewport={"width": W, "height": 900})
            ctx.add_init_script(path=os.path.join(HERE, "mask.js"))
            pg = ctx.new_page(); pg.goto(BASE + "/")
            pg.wait_for_selector(".dev-signin button")
            if who:
                pg.locator(".dev-signin button", has_text=who).first.click()
                pg.wait_for_selector(".dev-signin", state="detached", timeout=45000); time.sleep(1.5)
            else:
                pg.add_style_tag(content=".dev-signin{display:none!important}")
            for file, _, route, steps, crop, calls in items:
                if who:
                    pg.evaluate(f"location.hash='#{route}'")
                    try: pg.wait_for_selector('main h1, main h2', timeout=9000)
                    except Exception: pass
                    try: pg.wait_for_function("!/Checking your punches|Loading |Loading\\u2026/.test(document.body.innerText) && !document.querySelector('[aria-busy=true]')", timeout=12000)
                    except Exception: pass
                    time.sleep(2.0)
                    pg.keyboard.press("Escape")
                for st in steps:
                    if st[0] == "click":
                        el = pg.locator("main button, main a, header button, header a, [role=dialog] button").filter(has_text=st[1]).first
                        if el.count() == 0: el = pg.locator(f"[aria-label*='{st[1]}']").first
                        el.click(); time.sleep(1.6)
                    elif st[0] == "key": pg.keyboard.press(st[1]); time.sleep(.8)
                    elif st[0] == "type": pg.keyboard.type(st[1]); time.sleep(.9)
                boxes, texts = [], []
                for kind, val, card, why in calls:
                    el = find(pg, kind, val)
                    if el is None: missing.append(f"{file}: {kind}:{val}"); continue
                    x, y, w, h = el.evaluate(CARD, bool(card))
                    if y > crop - 20: missing.append(f"{file}: below the crop {val}"); continue
                    boxes.append([x, y, w, h]); texts.append(why)
                pg.evaluate("window.scrollTo(0,0)")
                pg.evaluate(OVERLAY, [boxes])
                time.sleep(.3)
                pg.screenshot(path=os.path.join(SHOTS, file), full_page=True, clip={"x": 0, "y": 0, "width": W, "height": crop})
                legends[file] = texts
                print(file, len(texts), "of", len(calls))
                pg.evaluate("document.querySelectorAll('.__ann').forEach(e=>e.remove())")
                if steps: pg.keyboard.press("Escape")
            b.close()
    old = {}
    lp = os.path.join(HERE, "legends.json")
    if os.path.exists(lp): old = json.load(open(lp, encoding="utf-8"))
    old.update(legends)
    json.dump(old, open(lp, "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print("\nNOT FOUND:\n" + "\n".join(missing))

run()
