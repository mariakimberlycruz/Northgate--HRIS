// The process diagrams in the Help hub: for each kind of user, how their everyday jobs move through the system. They follow the user manual.
// A step marked `dynamic` depends on something the company sets up itself (who approves, the leave rules, the shifts, the pay rules), so
// it can differ from one company to the next; the note says where that is set.

export type Actor = "you" | "manager" | "approver" | "hr" | "payroll" | "owner" | "dpo" | "system";
export interface FlowStep {
  who: Actor;
  text: string;
  /** Set by the company: where, in plain words. The step is drawn with a dashed border and a "Set by your company" tag. */
  dynamic?: string;
  /** A branch drawn under the step ("If rejected: ..."). */
  or?: string;
}
export interface Flow { id: string; title: string; goal: string; steps: FlowStep[]; /** The manual chapter that explains it. */ chapter: string }
export interface RoleFlows { id: string; label: string; blurb: string; flows: Flow[] }

export const ACTOR_LABEL: Record<Actor, string> = { you: "You", manager: "Manager", approver: "Approver", hr: "HR", payroll: "Payroll", owner: "Owner / admin", dpo: "Data protection officer", system: "System" };

const APPROVER = "Who approves is set in Approval workflows (HR). It can be your manager, HR, or a chain of people.";

export const ROLE_FLOWS: RoleFlows[] = [
  {
    id: "employee", label: "Employee", blurb: "What you do every day: clock in, ask for things, read your payslip, enter your KPIs.",
    flows: [
      { id: "clock", title: "Clock in and out", goal: "Your time is recorded for pay.", chapter: "clock", steps: [
        { who: "you", text: "Click Clock in when you start and Clock out when you finish (web, phone or the office device)." },
        { who: "system", text: "Saves the punch and works out late, undertime and overtime.", dynamic: "Your shift, grace minutes and overtime rules are set by HR (Shifts, Company settings)." },
        { who: "you", text: "A punch missing or wrong? File Fix a punch with the right time and a reason." },
        { who: "approver", text: "Approves or rejects the fix.", dynamic: APPROVER },
        { who: "system", text: "Your time record is updated and feeds payroll." },
      ] },
      { id: "leave", title: "Ask for leave, overtime or a schedule change", goal: "A request decided by the right people, with a trace.", chapter: "requests", steps: [
        { who: "you", text: "Requests > pick the kind > fill in dates and reason (attach a file if asked) > Send request." },
        { who: "system", text: "Checks your balance and the rules, then routes the request.", dynamic: "Leave kinds, balances, minimum use and files needed are set by HR (Leave setup)." },
        { who: "approver", text: "Decides in order: first approver, then the next, if the chain has more.", dynamic: APPROVER, or: "Rejected: you see the reason. Nobody decided in time: it expires, file it again." },
        { who: "system", text: "Approved: the balance is updated and the leave shows on the calendar. You are notified at every step." },
      ] },
      { id: "payslip", title: "Read your payslip", goal: "Know what you were paid and why.", chapter: "payslips", steps: [
        { who: "payroll", text: "Runs payroll; a different person approves and locks it." },
        { who: "system", text: "Creates your payslip and sends you a notification and an email." },
        { who: "you", text: "Payslips > open the month > see the breakdown, or download the PDF." },
      ] },
      { id: "cert", title: "Ask for a certificate", goal: "A Certificate of Employment or another document.", chapter: "certs", steps: [
        { who: "you", text: "Certificates > choose which one, say what it is for > Send request." },
        { who: "hr", text: "Checks and issues the certificate.", dynamic: "The kinds of certificate and who issues them are set by HR (Certificate types)." },
        { who: "you", text: "Status becomes Issued. Click the download arrow." },
      ] },
      { id: "kpi", title: "Enter and submit your KPIs", goal: "Your own goals and results, checked by HR and your manager.", chapter: "kpi", steps: [
        { who: "you", text: "My KPIs > add each goal with its weight (total 100%) and target." },
        { who: "approver", text: "Your manager approves the goals.", dynamic: APPROVER },
        { who: "you", text: "When the review opens, type your actual results, a score of 1 to 5 and a comment > Submit to HR.", dynamic: "HR chooses the review dates and who rates themselves (KPI setup)." },
        { who: "hr", text: "Checks your scores and sends them to your manager." },
        { who: "manager", text: "Scores each KPI and sends it back to HR." },
        { who: "hr", text: "Finalizes the scorecard (locked). You open it and click Acknowledge." },
      ] },
    ],
  },
  {
    id: "manager", label: "Manager", blurb: "Everything an employee does, plus your team's requests and KPIs.",
    flows: [
      { id: "approve", title: "Decide a request from your team", goal: "Nobody waits, nobody approves their own request.", chapter: "approvals", steps: [
        { who: "system", text: "A request arrives in your Approvals inbox and you get a notification.", dynamic: "It reaches you because the company's workflow names you (HR sets this)." },
        { who: "manager", text: "Open it, read who asked, the dates or hours, the reason and any file." },
        { who: "manager", text: "Approve, or Reject with a reason. Away? Choose a delegate.", or: "Nobody decides in time: the request expires and the employee files it again." },
        { who: "system", text: "Passes it to the next approver, or finishes it and tells the employee." },
      ] },
      { id: "teamkpi", title: "Score your team's KPIs", goal: "A fair review, finalized by HR.", chapter: "teamkpi", steps: [
        { who: "hr", text: "Sends the scorecard to you after checking the employee's own scores." },
        { who: "manager", text: "Team KPIs > open it > score each KPI and comment > Submit to HR." },
        { who: "hr", text: "Finalizes it. The scorecard is locked." },
      ] },
      { id: "team", title: "See who is in today", goal: "Know your team's day at a glance.", chapter: "team", steps: [
        { who: "manager", text: "My team shows who is in, late, absent or on leave today." },
        { who: "system", text: "Built from the punches, leave and schedules of your direct reports only." },
      ] },
    ],
  },
  {
    id: "hr", label: "HR", blurb: "Employee records, leave, shifts, KPI reviews and approval workflows.",
    flows: [
      { id: "hire", title: "Add a new employee", goal: "A complete record and a way to sign in.", chapter: "people", steps: [
        { who: "hr", text: "People > Employees > plus button > fill in the form > Create employee." },
        { who: "system", text: "Saves the record; private details are encrypted. If allowed, emails an invitation.", dynamic: "How people may sign in is chosen by the owner (Company settings)." },
        { who: "you", text: "The new person sets their own password and, for some roles, a second code." },
        { who: "hr", text: "Later changes (transfer, promotion, leaving) are saved with a date; old data is kept." },
      ] },
      { id: "probation", title: "Probation to regular", goal: "No probation end is missed.", chapter: "probation", steps: [
        { who: "system", text: "Lists people whose probation is ending and reminds HR and the manager before the end date." },
        { who: "hr", text: "Confirms the decision and records the change in the employment history." },
      ] },
      { id: "leavesetup", title: "Set up leave", goal: "Leave rules that match your company.", chapter: "leaveadmin", steps: [
        { who: "hr", text: "Leave setup: kinds of leave, yearly credits, minimum use, conversion to cash.", dynamic: "Every rule here is yours to set. Employees' requests follow it automatically." },
        { who: "system", text: "Applies the rules to balances and requests, and keeps the leave calendar." },
      ] },
      { id: "workflow", title: "Choose who approves what", goal: "The right people decide each kind of request.", chapter: "workflows", steps: [
        { who: "hr", text: "Approval workflows > pick the request kind > set the chain of approvers.", dynamic: "This is where the approver in every other diagram is decided." },
        { who: "system", text: "Routes each new request along the chain you set." },
      ] },
      { id: "kpicycle", title: "Run a KPI review", goal: "From goals to a locked scorecard.", chapter: "kpiadmin", steps: [
        { who: "hr", text: "KPI setup: add the KPI library, create a review with dates, Open assessment." },
        { who: "you", text: "Employees type their results and submit to HR." },
        { who: "hr", text: "KPI scorecards > send to managers (or return to the employee with a reason)." },
        { who: "manager", text: "Scores and submits back." },
        { who: "hr", text: "Finalize (locked) and export the list." },
      ] },
    ],
  },
  {
    id: "payroll", label: "Payroll", blurb: "Prepare the pay run. A different person approves it, and then it is locked.",
    flows: [
      { id: "setup", title: "Set up pay", goal: "The right rules before the first run.", chapter: "setup", steps: [
        { who: "payroll", text: "Pay groups, pay calendar, pay items and statutory rules are set up.", dynamic: "Statutory rates and brackets are company/country data, not fixed in the system. Each rule must be verified by a payroll specialist." },
        { who: "system", text: "Shows a yellow Rules unverified bar until every rule in use is verified." },
      ] },
      { id: "run", title: "Run payroll", goal: "Accurate pay, with two people and a lock.", chapter: "flow", steps: [
        { who: "payroll", text: "1 Start the run: pay group, period and pay date." },
        { who: "system", text: "2 Compute: works out everyone's pay and lists problems under Needs attention.", dynamic: "Uses the company's pay items and the verified statutory rules." },
        { who: "payroll", text: "3 Mark as reviewed with a comment." },
        { who: "approver", text: "4 A different person approves. The preparer can never approve their own run." },
        { who: "approver", text: "5 Lock run: frozen for ever, nothing in it can change." },
        { who: "payroll", text: "6 Mark as paid, then Post." },
        { who: "system", text: "Creates payslips and the bank and statutory files; employees are notified." },
      ] },
    ],
  },
  {
    id: "admin", label: "Owner / admin", blurb: "Who can sign in and do what, company settings, reports and the audit record.",
    flows: [
      { id: "users", title: "Invite a user and give a role", goal: "People see and do only what their job needs.", chapter: "users", steps: [
        { who: "owner", text: "Users > Invite: name, work email and a role." },
        { who: "system", text: "Emails a link; the person sets their own password.", dynamic: "Roles are made by your company: you choose which actions each role may do." },
        { who: "owner", text: "Change or remove the role when the job changes. Every change is recorded." },
      ] },
      { id: "signin", title: "Choose how people sign in", goal: "Email and password, Microsoft, Google, or a mix.", chapter: "settings.choosing-how-people-sign-in", steps: [
        { who: "owner", text: "Company settings > Sign in > turn Microsoft and Google on or off.", dynamic: "Your choice. Password sign-in cannot be switched off completely." },
        { who: "system", text: "The buttons appear on the sign-in page after the Company ID is typed." },
      ] },
      { id: "audit", title: "Check who did what", goal: "A record nobody can edit.", chapter: "rulesadmin", steps: [
        { who: "system", text: "Every change and every look at a private value is written to the audit record." },
        { who: "owner", text: "Logs: filter by person, date or action; export if an auditor asks." },
      ] },
    ],
  },
  {
    id: "dpo", label: "Data protection officer", blurb: "Privacy requests and the breach register.",
    flows: [
      { id: "privacy", title: "Handle a privacy request", goal: "Answer people about their own data on time.", chapter: "privacy", steps: [
        { who: "you", text: "A person asks to see, correct or erase their data (My data, or by email)." },
        { who: "dpo", text: "Opens the request in Privacy, checks it and decides.", dynamic: "Deadlines and what must be kept by law follow your company's privacy settings." },
        { who: "system", text: "Does the export or the erasure, and writes it to the audit record." },
      ] },
      { id: "breach", title: "Record a data breach", goal: "A register that is ready if the regulator asks.", chapter: "privacy", steps: [
        { who: "dpo", text: "Adds the incident to the breach register with what happened and who is affected." },
        { who: "system", text: "Keeps the entry and its history, and it cannot be quietly changed." },
      ] },
    ],
  },
];
