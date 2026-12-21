"""The tutorial video script. A scene is (id, who, [(narration, action)]). who: card | emp | mgr | hr.
Narration is plain words, same as the manual. action(p) runs while the sentence is spoken; None = just keep the screen.
Cards are ("card", heading, small line)."""
import time
from helpers import nap

def T(p, s=0.0): nap(s)

# ---------- helpers for repeated moves ----------
def hl(*specs, **kw): return lambda p: p.hl(*specs, **kw)
def visit(route, label=None, then=None):
    def f(p):
        p.visit(route, label)
        if then: then(p)
    return f
def both(*fs):
    def f(p):
        for g in fs: g(p)
    return f
def scroll(y): return lambda p: p.scroll(y)
def key(k): return lambda p: p.key(k)
def clear(p): p.clear()

CARDS = {
 "c_intro": ("Northgate HRIS", "User tutorial  ·  People, time and pay in one place"),
 "c_p1": ("Part 1", "Welcome and getting started"),
 "c_p2": ("Part 2", "For every employee"),
 "c_p3": ("Part 3", "For managers"),
 "c_p4": ("Part 4", "For HR"),
 "c_p5": ("Part 5", "For payroll"),
 "c_p6": ("Part 6", "For administrators"),
 "c_p7": ("Part 7", "Privacy and help"),
 "c_outro": ("Thank you", "Read the user manual for every detail  ·  Ask your administrator for help"),
}

def card_scene(cid, sentences): return (cid, "card", [(s, None) for s in sentences])

SCENES = [
 card_scene("c_intro", ["Welcome to Northgate H R I S. This video shows you how to use the system, one part at a time, in the same order as the user manual.",
                        "Everything you see here uses made-up demo data. Nobody real is shown."]),
 card_scene("c_p1", ["Part one. Welcome and getting started."]),

 ("what", "emp", [
   ("Northgate H R I S is the place where your company keeps everything about its people, their time and their pay.", visit("/")),
   ("Employees clock in, ask for leave and read their payslips.", hl(("t", "Time clock", True), ("t", "File a request", True))),
   ("Managers approve requests and see who is at work. H R keeps the records. Payroll works out the pay. Administrators decide who can see and do what.", clear),
   ("You only see the menus your job needs. If a screen in this video is missing for you, your role does not include it.", hl(("c", "nav"))),
   ("Four rules always apply. Nobody approves their own request. One person prepares a pay run and a different person approves it. Private details stay hidden until you give a reason. And every change is recorded in an audit record nobody can edit.", clear),
 ]),

 ("signin", "emp0", [
   ("Open the address your company gave you in your web browser. You will see the sign-in page.", None),
   ("Type your Company I D. This is the short name of your company, not the long company name.", lambda p: p.type("l", "Company ID", p.vals["company"])),
   ("Then type your work email, and your password. The password shows as dots, so nobody can read it.", lambda p: (p.type("l", "Work email", p.vals["email"]), p.type("l", "Password", p.vals["password"], delay=0.09))),
   ("Click Sign in.", lambda p: (p.hl(("r", "Sign in")), nap(0.8), p.click("r", "Sign in", wait=0.5), p.settle(2.0))),
   ("Your company may also allow Continue with Microsoft or Continue with Google. Those two buttons show only after you type the Company I D, and only if your company turned them on. The email on that account must match your work email in the system.", None),
   ("H R, payroll, owner and privacy users also type a six digit code from an authenticator app. The first time, the page shows a setup key to type into the app, and recovery codes. Write the recovery codes down and keep them safe. Never share your password or your code with anyone.", None),
 ]),

 ("tour", "emp", [
   ("Every screen has the same frame. On the left is the menu. It lists your screens, grouped by area.", hl(("c", "nav"))),
   ("At the top is the search box. Hold the Control key and press K to open it, then type a name or a screen. Here we type pay, and the Payslips screen is offered.", lambda p: (p.key("Control+k", 1.0), p.pg.keyboard.type("pay", delay=150), nap(1.2))),
   ("Press Escape to close it. The bell shows how many messages you have not read.", lambda p: (p.key("Escape", 0.6), p.hl(("a", "otification")))),
   ("Click the bell to read your notifications. You can mark them as read.", lambda p: (p.click("a", "otification", wait=1.4))),
   ("The moon icon switches between light and dark colours. Your name is at the top right, with the sign-out icon beside it.", lambda p: (p.key("Escape", 0.5), p.hl(("a", "ark"), ("T", "Ana Reyes")))),
 ]),

 card_scene("c_p2", ["Part two. For every employee."]),

 ("home", "emp", [
   ("Home is your day on one page. It opens first every time you sign in.", visit("/", "Home")),
   ("The Time clock card shows today's time in Manila, and the Clock in button.", hl(("t", "Time clock", True))),
   ("File a request has shortcuts for overtime, offset, leave, a wrong punch and a schedule change.", hl(("t", "File a request", True))),
   ("Leave left shows how much leave you can still use.", hl(("t", "Leave left", True))),
   ("Each blue bar is a day you worked. Below it, the Time history table shows the same days.", lambda p: (p.hl(("t", "Time in and time out", True)), p.scroll(520))),
   ("Your latest payslips are at the bottom, with a download arrow.", lambda p: (p.scroll(1100), p.hl(("t", "Payslips", True)))),
 ]),

 ("clock", "emp", [
   ("Click Time clock in the menu. This screen shows your clock, your attendance and your schedule.", lambda p: (p.top(), p.visit("/time", "Time clock"))),
   ("When you start work, click Clock in. The same button becomes Clock out when you finish. The time comes from the company server, so it cannot be changed. We will not click it in this demo.", hl(("r", "Clock in"))),
   ("To look at older days, use the Filter. Choose a From and a To date, or use the shortcuts like Last seven days.", hl(("t", "Filter", True))),
   ("My attendance shows one line for each day. Present means you worked. Missing punch means a time in or a time out is missing. Absent means no punches and no approved leave.", lambda p: (p.scroll(420), p.hl(("t", "My attendance", True)))),
   ("My schedule shows the shift you are assigned for the coming days.", hl(("t", "My schedule", True))),
 ]),

 ("requests", "emp", [
   ("Click Requests in the menu. Here you ask for things and follow what happened to each request.", lambda p: (p.top(), p.visit("/leave", "Requests"))),
   ("Choose the kind of request. Leave, overtime, fix a punch, change schedule, or offset. Offset means using time off you earned from overtime.", hl(("t", "File a request", True))),
   ("Your balances show how much leave you still have.", hl(("t", "Sick leave", True))),
   ("To ask for leave, click Request leave.", lambda p: (p.click("r", "Request leave", wait=1.2))),
   ("Choose the type of leave and how much, a whole day or part of a day. Then set the From and To dates. For one day, use the same date twice.", hl(("l", "Type of leave"), ("l", "How much"), ("c", "[role=dialog] input[type=date] >> nth=0"))),
   ("Write a reason if you want to. Some leave types need a file, such as a medical certificate. Then you click Send request. We will cancel instead, so nothing is sent.", lambda p: (p.type("l", "Reason (optional)", "Family event", delay=0.06), p.hl(("r", "Send request")))),
   ("Your request goes to your manager. Its status shows Waiting, Approved, Rejected, Cancelled or Expired. To take back a request that is still waiting, click the x beside it.", lambda p: (p.clear(), p.key("Escape", 0.9), p.scroll(520), p.hl(("t", "My requests", True)))),
 ]),

 ("payslips", "emp", [
   ("Payslips shows every payslip that has been released to you, newest first. You can only see your own.", lambda p: (p.top(), p.visit("/payslips", "Payslips"))),
   ("Use the year buttons to choose a year. Click the download arrow to save a payslip.", hl(("a", "Download the payslip for"))),
   ("A payslip shows what you earned, each deduction, and your net pay. Net pay is the money you receive. A new payslip appears only after payroll finishes the pay run.", None),
 ]),

 ("certs", "emp", [
   ("Use Certificates to ask for a Certificate of Employment or another certificate.", visit("/certificates", "Certificates")),
   ("Choose which certificate you need. A short note explains what it says.", hl(("l", "Which certificate?"))),
   ("Write what it is for, for example a bank loan or a visa. Tick the salary box only if the certificate must show your salary.", lambda p: (p.type("l", "What is it for?", "a bank loan", delay=0.06), p.hl(("l", "State my monthly salary on it")))),
   ("Then click Send request. It stays Pending until H R issues it. When it says Issued, a download arrow appears.", hl(("r", "Send request"))),
 ]),

 ("kpi", "emp", [
   ("A K P I is a work goal you are measured on. You enter your own goals and your own results. Then H R and your manager check them.", visit("/kpi", "My KPIs")),
   ("The steps of the review are shown at the top. The blue one is where you are now.", hl(("t", "Self-evaluation"))),
   ("Each K P I has a weight, and all your weights must add up to one hundred percent.", hl(("t", "Weights:"))),
   ("Type the actual result you reached, give yourself a score from one to five, and add a comment.", hl(("t", "Actual"), ("t", "Own score"))),
   ("Click Save draft to keep working later. Click Submit to H R when you are done. When the review is final, click Acknowledge. K P I results do not change your pay.", hl(("r", "Save draft"), ("r", "Submit to HR"))),
 ]),

 ("dir", "emp", [
   ("Directory is the company phone book. Type part of a name, position, department or email.", visit("/directory", "Directory", then=lambda p: p.hl(("l", "Search by name")))),
   ("You see only work details, never salary or government numbers.", clear),
 ]),

 ("mydata", "emp", [
   ("The law says you may know what personal information the company keeps about you. My data shows it.", visit("/my-data", "My data")),
   ("Your government numbers and pay stay hidden until you click Show my numbers and pay.", hl(("r", "Show my numbers and pay"))),
   ("You can download a copy of your data, or ask a question or request a correction. The data protection officer answers within the time the law allows.", lambda p: (p.scroll(500), p.hl(("t", "Download my data", True), ("t", "Ask about my data", True)))),
 ]),

 card_scene("c_p3", ["Part three. For managers."]),

 ("approvals", "mgr", [
   ("Approvals is your inbox. When someone on your team asks for leave, overtime, a punch fix, a schedule change or a K P I goal, it arrives here.", visit("/approvals", "Approvals")),
   ("The Waiting tab shows requests that need your decision. Decided by me keeps your history. Here, nothing is waiting, so it says you are all caught up.", hl(("r", "Waiting"), ("r", "Decided by me"))),
   ("To decide, open the request and read who asked, the dates, the reason and any file. Then click Approve, or click Reject and write why. If you are away, choose a delegate so requests do not wait.", clear),
   ("You can never approve your own request. And if nobody decides in time, the request expires.", None),
 ]),

 ("team", "mgr", [
   ("My team shows how your people are doing today and this month.", visit("/team", "My team")),
   ("Team time in and time out shows who has clocked in today. Use Previous day to look at an earlier day.", hl(("t", "Team time in / time out", True))),
   ("Team schedule shows how many people are scheduled each day, and who is on leave.", lambda p: (p.scroll(520), p.hl(("t", "Team schedule", True)))),
   ("And your org chart shows you and the people who report to you.", lambda p: (p.scroll(1100), p.hl(("t", "My team's org chart", True)))),
 ]),

 ("teamkpi", "mgr", [
   ("After H R checks an employee's own scores, the scorecard comes to you under Team K P Is.", visit("/kpi/team", "Team KPIs")),
   ("Open it, give each K P I a score and a comment, and click Submit to H R. H R then makes it final.", hl(("t", "Where it is"))),
 ]),

 card_scene("c_p4", ["Part four. For H R."]),

 ("people", "hr", [
   ("Open People, then Employees. This is the list of everyone in the company.", visit("/people", "People", then=lambda p: p.visit("/people", "Employees"))),
   ("Search by name, number or work email. Use the status buttons and the department filter to shorten the list.", hl(("p", "Search name, number or work emai"), ("r", "Active"), ("l", "Department (this page)"))),
   ("Click a name to open the person's file. It has four tabs: Personal, Employment history, Compensation history and Documents.", lambda p: (p.clear(), p.click("c", "main table tbody tr:first-child a", wait=2.0))),
   ("Government numbers, bank account and salary are hidden. You must click Reveal and give a reason, and the look-up is recorded.", lambda p: p.scroll(300)),
   ("To add a person, click the plus button on the Employees screen. Fill in personal details, contact, job and government numbers, then click Create employee.", lambda p: (p.visit("/people/new"), p.hl(("t", "Personal details", True), ("t", "Job", True)))),
   ("To add many people at once, use Import from C S V. The system first does a trial run and lists every problem row. Nothing is saved until the trial run is clean and you confirm.", visit("/people", "Employees", then=lambda p: p.hl(("r", "Import from CSV")))),
 ]),

 ("probation", "hr", [
   ("Probation lists people whose probation, the first months of a new job, is ending soon. H R and the manager get a reminder before the end date.", visit("/people/probation", "Probation")),
   ("Organization holds the company structure: departments, branches, positions and the org chart.", visit("/org", "Organization", then=lambda p: p.hl(("r", "Org chart"), ("r", "Structure"), ("r", "Positions")))),
 ]),

 ("kpiadmin", "hr", [
   ("In K P I setup, add the standard K P Is your company uses, then click New review to start a review period.", visit("/kpi/setup", "KPI setup", then=lambda p: p.hl(("r", "New review")))),
   ("Click Open assessment so employees can type their results.", None),
   ("In K P I scorecards, under To screen, tick an employee and click Send to managers. Or return it to the employee and write why.", visit("/kpi/review", "KPI scorecards", then=lambda p: p.hl(("r", "To screen"), ("r", "Final review")))),
   ("When managers have scored, open Final review and click Finalize. The scorecard is locked. Export saves the list as a C S V file.", hl(("r", "Export"))),
 ]),

 ("leaveadmin", "hr", [
   ("Under Time and leave, Leave setup is where you decide the leave rules.", visit("/leave-admin", "Time and leave", then=lambda p: p.visit("/leave-admin", "Leave setup"))),
   ("Leave types are the kinds of leave, for example vacation and sick. Use the plus button to add one.", hl(("t", "Leave types", True))),
   ("A leave policy says how much of a type people earn, and when. You can change or remove a policy from its row.", hl(("t", "Leave policies", True))),
   ("Holidays and rest days are set further down.", lambda p: (p.scroll(700), p.hl(("t", "Holidays", True)))),
   ("Balances and ledger shows one person's balance and every entry behind it. To add or remove leave by hand, make an adjustment. A reason is required.", visit("/leave-admin/balances", "Balances and ledger")),
   ("Leave calendar shows who is on leave, for the team or the whole company.", visit("/calendar", "Leave calendar")),
 ]),

 ("attend", "hr", [
   ("A shift is a work schedule, for example seven A M to three P M with a break. Open Shifts and schedules to create shifts and say who works which one.", visit("/shifts", "Shifts and schedules", then=lambda p: p.hl(("r", "Add shift")))),
   ("You can also set a whole team's schedule for a month at once.", lambda p: (p.scroll(700), p.hl(("t", "Change a team's schedule", True)))),
   ("Attendance shows what people did. You can look at one person's every in and out, one day for everyone, or one person over a period.", visit("/attendance", "Attendance", then=lambda p: p.hl(("t", "Time entries: every in and out", True), ("t", "One day, everyone you may see", True)))),
   ("Time requests lists overtime and punch fix requests. They are decided in the Approvals inbox.", visit("/attendance/requests", "Time requests")),
   ("Biometric devices are fingerprint or face clocks. Register each clock, load its scans, and give each employee the I D they use on the clock.", visit("/attendance/devices", "Biometric devices", then=lambda p: p.hl(("r", "Add device")))),
 ]),

 ("workflows", "hr", [
   ("An approval workflow is the chain of people who must say yes to a request. Open Approval workflows to see the chain for each kind of request.", visit("/workflows", "Approval workflows", then=lambda p: p.hl(("r", "Steps"), ("r", "Approval tree"), ("r", "Approver per employee")))),
   ("Some employment types, such as O J T trainees, send punch fixes to H R instead of their manager. You change this in Company settings.", clear),
 ]),

 card_scene("c_p5", ["Part five. For payroll."]),

 ("payrules", "hr", [
   ("Read this first. The government rates for S S S, Phil Health, Pag ibig and tax are kept in the Country Pack. A payroll specialist must check each rule.", visit("/payroll", "Payroll")),
   ("Until then, a yellow bar says the rules are unverified. Do not pay anyone from figures marked unverified.", hl(("t", "Country Pack rules in use are unverified"))),
 ]),

 ("payflow", "hr", [
   ("A pay run is one payroll for one group of people and one period. It moves through fixed steps: Draft, Computed, Reviewed, Approved, Locked and Posted.", lambda p: (p.click("c", "main table tbody tr a >> text=Dec 16, 2026 to Dec 17, 2026", wait=1.5), p.settle(1.0))),
   ("The progress line shows where the run is. The person who prepares the run cannot be the person who approves it.", hl(("t", "Draft", True))),
   ("Compute works out everyone's pay. Problems are listed under Needs attention. Then the preparer marks the run as reviewed.", lambda p: (p.scroll(450), p.hl(("t", "Needs attention", True)))),
   ("A different person approves the run and then locks it. A locked run is frozen for ever. Mark as paid and Post come after that.", lambda p: (p.top(), p.hl(("t", "Where this run stands", True)))),
 ]),

 ("paysetup", "hr", [
   ("Before the first run, set up pay. Pay groups are people paid on the same schedule, for example twice a month.", visit("/payroll/groups", "Pay groups")),
   ("Components are the lines of a payslip, such as basic pay, S S S or tax. Each government component names the rule it uses.", visit("/payroll/components", "Components")),
   ("Loans are money lent to an employee, taken from pay a little each period. Adjustments are one time additions or deductions.", visit("/payroll/loans", "Loans")),
 ]),

 ("payrun", "hr", [
   ("On Pay runs, choose the pay group, the period and the pay date, then click Start run. Open the run and click Compute.", visit("/payroll", "Pay runs")),
   ("To see why a person got an amount, open the run and click Lines beside their name.", lambda p: (p.click("c", "main table tbody tr a >> text=Dec 16, 2026 to Dec 17, 2026", wait=1.5), p.settle(1.0), p.scroll(1000), p.hl(("t", "People in this run", True)))),
   ("The pay breakdown shows every earning and deduction, the rule version used and the exact formula. Use it to explain any figure to an employee.", lambda p: (p.click("t", "Lines", wait=1.8), p.settle(1.0), p.hl(("t", "Component"), ("t", "Rule version"), ("t", "Formula")))),
   ("After a run is locked, Outputs creates the payslips, the payroll register, the bank file, the accounting journal and the government files.", visit("/payroll/outputs", "Statutory and bank outputs")),
   ("A locked run cannot be edited. To fix a mistake, make an adjustment in the next run.", clear),
 ]),

 card_scene("c_p6", ["Part six. For administrators."]),

 ("reports", "hr", [
   ("Reports has ready-made reports such as headcount, leave, attendance and payroll cost. Pick one, choose its options and click Run. You can export it, save your choices, or have it emailed on a schedule.", visit("/reports", "Administration", then=lambda p: p.visit("/reports", "Reports"))),
   ("The Dashboard shows the main numbers and charts at a glance.", visit("/reports/dashboard", "Dashboard")),
   ("Announcements lets you write a notice that everyone sees on their Home page.", visit("/admin/announcements", "Announcements", then=lambda p: p.hl(("r", "New announcement")))),
 ]),

 ("settings", "hr", [
   ("Company settings holds the rules for the whole company: probation length, reminders, leave rules, and the shortest password allowed. Change a box, then click the Save button of that card.", visit("/admin/settings", "Company settings")),
   ("The card How people sign in decides which sign-in ways your company allows. Email and password is the usual way.", lambda p: p.hl(("T", "How people sign in", True))),
   ("Microsoft and Google can be turned on only after your I T team has connected them on the server. Until then, the screen says Not set up on this server yet. Make sure each person's work email matches their Microsoft or Google account.", hl(("l", "E-mail and password"), ("l", "Microsoft"), ("l", "Google"))),
   ("Click Save sign-in settings after you change a tick.", hl(("r", "Save sign-in settings"))),
 ]),

 ("users", "hr", [
   ("A user is a person who can sign in. A role is a set of things they may do. One person can have several roles.", visit("/admin/users", "Users and roles")),
   ("To invite a person, click the plus button. The invitation is sent by email and is never shown on screen.", hl(("t", "seats in use"))),
   ("Click Roles to change what a person may do. Click More to disable an account, sign it out everywhere, reset a password or two-step, or resend the invitation.", hl(("r", "Roles"), ("r", "More"))),
 ]),

 ("logs", "hr", [
   ("Rules and Country Pack shows the government rules in use, and whether each one is verified.", visit("/admin/rules", "Rules and Country Pack")),
   ("The Audit log is a record of every change, with who, what and when. Click Check the chain to prove nobody has tampered with it.", visit("/admin/audit", "Audit log", then=lambda p: p.hl(("t", "Is the log intact?", True)))),
   ("Integrations lets other systems talk to this one. A key or secret is shown only once, so copy it straight away.", None),
 ]),

 card_scene("c_p7", ["Part seven. Privacy and help."]),

 ("privacy", "hr", [
   ("Under the Data Privacy Act, people may ask what data the company holds about them. They may ask for a copy, a correction or deletion. The Privacy screen handles those requests.", visit("/privacy", "Privacy")),
   ("Each request has a due date. Late answers are shown in red.", hl(("t", "Needs attention", True))),
   ("Retention shows how long each kind of data is kept. The breach register records any data leak, and the law gives seventy two hours to report it. Deleting a person's data is permanent.", clear),
 ]),

 card_scene("c_outro", ["That is the whole system. If something looks wrong, refresh the page. If it is still wrong, tell your administrator the name of the screen and what you clicked.",
                        "The user manual has every screen in detail, with numbered pictures. Thank you for watching."]),
]
