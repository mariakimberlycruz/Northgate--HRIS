import { auditRoles, staffCan, type RouteDef } from "../routes";
import { AccessLogPage, AuditPage } from "./admin-logs";
import { DashboardPage, ReportsPage } from "./admin-reports";
import { SupportAccessPage, SupportDeskPage, SupportEngineersPage } from "./support-access";
import { PlatformPackPage, RulesPage, RuleSetPage } from "./admin-rules";
import { AnnouncementsPage, SettingsPage } from "./admin-settings";
import { ApiKeysPage, WebhooksPage } from "./integration";
import { UsersPage } from "./admin-users";
import { AttendancePage, RequestsPage, ShiftsPage } from "./attendance";
import { DevicesPage } from "./devices";
import { ApprovalTreePage, ApproversPage, WorkflowEditPage, WorkflowsHomePage } from "./workflow-editor";
import { BalancesPage, CalendarPage, LeaveSetupPage } from "./leave";
import { ImportPage, OrgPage } from "./org";
import { BreakdownPage, OutputsPage, RunPage, RunsPage, VariancePage } from "./payroll";
import { OutputsHubPage, ParallelPage } from "./payroll-outputs";
import { AdjustmentsPage, ComponentsPage, GroupsPage, LoansPage, OpeningYtdPage } from "./payroll-setup";
import { PayItemsPage } from "./pay-items";
import { RuleSignoffPage } from "./rule-signoff";
import { OjtPage, ProbationPage } from "./hr-policy";
import { OjtTimeCardPage } from "./ojt-timecard";
import { SalariesPage } from "./salaries";
import { CoeQueuePage, DocumentSettingsPage } from "./documents";
import { KpiReviewPage, KpiSetupPage } from "./kpi-admin";
import { MailSettingsPage } from "./mail-settings";
import { EmployeeListPage, EmployeeNewPage, EmployeeProfilePage } from "./people";
import { BreachesPage, BreachPage, ConsentPage, PrivacyRequestPage, PrivacyRequestsPage, RetentionPage } from "./privacy";

// The staff routes, by section. Each sub-block adds its own.

const people: RouteDef[] = [
  { pattern: "/people", label: "Employees", section: "people", menu: true, gate: staffCan("employee.read"), render: ({ me }) => <EmployeeListPage me={me} /> },
  { pattern: "/people/new", label: "New employee", section: "people", gate: staffCan("employee.manage"), render: ({ me }) => <EmployeeNewPage me={me} /> },
  { pattern: "/people/import", label: "Import", section: "people", menu: true, gate: staffCan("employee.manage"), render: () => <ImportPage /> },
  // D338: probation list and OJT trainees
  { pattern: "/people/probation", label: "Probation", section: "people", menu: true, gate: staffCan("employee.read"), render: () => <ProbationPage /> },
  { pattern: "/people/ojt", label: "OJT trainees", section: "people", menu: true, gate: staffCan("employee.read"), render: ({ me }) => <OjtPage me={me} /> },
  { pattern: "/people/ojt/timecard", label: "OJT time card", section: "people", gate: staffCan("employee.read"), render: ({ query }) => <OjtTimeCardPage employeeId={query.get("employeeId")} all={query.get("all") === "1"} from={query.get("from")} to={query.get("to")} /> },
  { pattern: "/people/:id", label: "Employee", section: "people", gate: staffCan("employee.read"), render: ({ me, params }) => <EmployeeProfilePage me={me} id={params["id"]!} tab="personal" /> },
  { pattern: "/people/:id/employment", label: "Employment history", section: "people", gate: staffCan("employee.read"), render: ({ me, params }) => <EmployeeProfilePage me={me} id={params["id"]!} tab="employment" /> },
  { pattern: "/people/:id/compensation", label: "Compensation", section: "people", gate: staffCan("compensation.manage"), render: ({ me, params }) => <EmployeeProfilePage me={me} id={params["id"]!} tab="compensation" /> },
  { pattern: "/people/:id/documents", label: "Documents", section: "people", gate: staffCan("employee.read"), render: ({ me, params }) => <EmployeeProfilePage me={me} id={params["id"]!} tab="documents" /> },
  { pattern: "/org", label: "Organization", section: "people", menu: true, gate: staffCan("org.read"), render: ({ me }) => <OrgPage me={me} /> },
  { pattern: "/kpi/review", label: "KPI scorecards", section: "people", menu: true, gate: staffCan("performance.manage", "performance.view_all"), render: ({ query }) => <KpiReviewPage initial={query.get("scorecard")} /> },
  { pattern: "/kpi/setup", label: "KPI setup", section: "people", menu: true, gate: staffCan("performance.manage"), render: ({ me, query }) => <KpiSetupPage me={me} tab={query.get("tab") ?? "cycles"} /> },
];

const time: RouteDef[] = [
  { pattern: "/leave-admin", label: "Leave setup", section: "time", menu: true, gate: staffCan("leave.read"), render: ({ me }) => <LeaveSetupPage me={me} /> },
  { pattern: "/leave-admin/balances", label: "Balances and ledger", section: "time", menu: true, gate: staffCan("leave.read"), render: ({ me }) => <BalancesPage me={me} /> },
  { pattern: "/calendar", label: "Leave calendar", section: "time", menu: true, gate: staffCan("leave.read"), render: () => <CalendarPage /> },
  { pattern: "/shifts", label: "Shifts and schedules", section: "time", menu: true, gate: staffCan("attendance.read"), render: ({ me }) => <ShiftsPage me={me} /> },
  { pattern: "/attendance", label: "Attendance", section: "time", menu: true, gate: staffCan("attendance.read"), render: ({ me }) => <AttendancePage me={me} /> },
  { pattern: "/attendance/devices", label: "Biometric devices", section: "time", menu: true, gate: staffCan("device.manage"), render: () => <DevicesPage /> },
  { pattern: "/attendance/requests", label: "Time requests", section: "time", menu: true, gate: staffCan("attendance.read"), render: ({ me }) => <RequestsPage me={me} /> },
  { pattern: "/workflows", label: "Approval workflows", section: "time", menu: true, gate: staffCan("workflow.manage"), render: ({ me }) => <WorkflowsHomePage me={me} /> },
  { pattern: "/workflows/tree", label: "Approval tree", section: "time", gate: staffCan("workflow.manage"), render: ({ query }) => <ApprovalTreePage initialKey={query.get("key") ?? undefined} /> },
  { pattern: "/workflows/approvers", label: "Approver per employee", section: "time", gate: staffCan("workflow.manage"), render: () => <ApproversPage /> },
  { pattern: "/workflows/:id", label: "Approval workflow", section: "time", gate: staffCan("workflow.manage"), render: ({ params }) => <WorkflowEditPage id={params["id"]!} /> },
];


const pay = staffCan("payroll.read");
const payroll: RouteDef[] = [
  { pattern: "/payroll", label: "Pay runs", section: "payroll", menu: true, gate: pay, render: ({ me }) => <RunsPage me={me} /> },
  { pattern: "/payroll/runs/:id", label: "Pay run", section: "payroll", gate: pay, render: ({ me, params }) => <RunPage me={me} id={params["id"]!} /> },
  { pattern: "/payroll/runs/:id/outputs", label: "Run outputs", section: "payroll", gate: pay, render: ({ me, params }) => <OutputsPage me={me} id={params["id"]!} /> },
  { pattern: "/payroll/runs/:id/variance", label: "Variance", section: "payroll", gate: pay, render: ({ me, params }) => <VariancePage me={me} id={params["id"]!} /> },
  { pattern: "/payroll/runs/:id/people/:eid", label: "Pay breakdown", section: "payroll", gate: pay, render: ({ me, params }) => <BreakdownPage me={me} id={params["id"]!} employeeId={params["eid"]!} /> },
  { pattern: "/payroll/groups", label: "Pay groups", section: "payroll", menu: true, gate: pay, render: ({ me }) => <GroupsPage me={me} /> },
  { pattern: "/payroll/salaries", label: "Salaries in bulk", section: "payroll", menu: true, gate: staffCan("compensation.manage"), render: ({ me }) => <SalariesPage me={me} /> },
  { pattern: "/payroll/components", label: "Components", section: "payroll", menu: true, gate: pay, render: ({ me }) => <ComponentsPage me={me} /> },
  { pattern: "/payroll/pay-items", label: "Pay items", section: "payroll", menu: true, gate: pay, render: ({ me }) => <PayItemsPage me={me} /> },
  { pattern: "/payroll/loans", label: "Loans", section: "payroll", menu: true, gate: pay, render: ({ me }) => <LoansPage me={me} /> },
  { pattern: "/payroll/adjustments", label: "Adjustments", section: "payroll", menu: true, gate: pay, render: ({ me }) => <AdjustmentsPage me={me} /> },
  { pattern: "/payroll/opening-ytd", label: "Opening year to date", section: "payroll", menu: true, gate: pay, render: ({ me }) => <OpeningYtdPage me={me} /> },
  // D336: the company's payroll head signs off statutory rules (deployments in the client's own cloud)
  { pattern: "/payroll/rule-signoff", label: "Statutory rules sign-off", section: "payroll", menu: true, gate: staffCan("rules.signoff"), render: () => <RuleSignoffPage /> },
  { pattern: "/payroll/outputs", label: "Statutory and bank outputs", section: "payroll", menu: true, gate: pay, render: ({ me }) => <OutputsHubPage me={me} /> },
  { pattern: "/payroll/parallel", label: "Parallel run", section: "payroll", menu: true, gate: pay, render: ({ me }) => <ParallelPage me={me} /> },
];

const platformStaff = (m: { roles: string[] }) => m.roles.some((r) => ["platform_super_admin", "payroll_specialist"].includes(r));
const admin: RouteDef[] = [
  { pattern: "/reports", label: "Reports", section: "admin", menu: true, gate: staffCan("report.read"), render: ({ me }) => <ReportsPage me={me} /> },
  { pattern: "/reports/dashboard", label: "Dashboard", section: "admin", menu: true, gate: staffCan("report.read"), render: () => <DashboardPage /> },
  { pattern: "/admin/announcements", label: "Announcements", section: "admin", menu: true, gate: staffCan("announcement.manage"), render: () => <AnnouncementsPage /> },
  { pattern: "/admin/documents", label: "Documents and branding", section: "admin", menu: true, gate: staffCan("document.manage"), render: ({ me }) => <DocumentSettingsPage me={me} /> },
  { pattern: "/admin/email", label: "Email settings", section: "admin", menu: true, gate: staffCan("tenant.manage", "tenant.read"), render: ({ me }) => <MailSettingsPage me={me} /> },
  { pattern: "/admin/certificates", label: "Certificate requests", section: "admin", menu: true, gate: staffCan("coe.manage"), render: () => <CoeQueuePage /> },
  { pattern: "/admin/settings", label: "Company settings", section: "admin", menu: true, gate: staffCan("tenant.read"), render: ({ me }) => <SettingsPage me={me} /> },
  { pattern: "/admin/users", label: "Users and roles", section: "admin", menu: true, gate: staffCan("user.read"), render: ({ me }) => <UsersPage me={me} /> },
  { pattern: "/admin/rules", label: "Rules and Country Pack", section: "admin", menu: true, gate: staffCan("rules.read"), render: () => <RulesPage /> },
  { pattern: "/admin/rules/:id", label: "Rule", section: "admin", gate: staffCan("rules.read"), render: ({ me, params }) => <RuleSetPage me={me} id={params["id"]!} /> },
  { pattern: "/admin/country-pack", label: "Country Pack (platform)", section: "admin", menu: true, gate: platformStaff, render: () => <PlatformPackPage /> },
  // D345: break-glass support access: the Owner decides, the engineer asks and looks (read-only), the vendor's admin names the engineers
  { pattern: "/admin/support-access", label: "Support access", section: "admin", menu: true, gate: staffCan("support.grant"), render: () => <SupportAccessPage /> },
  { pattern: "/support", label: "Support desk", section: "admin", menu: true, gate: staffCan("support.request"), render: () => <SupportDeskPage /> },
  { pattern: "/admin/support-engineers", label: "Support engineers", section: "admin", menu: true, gate: (m) => m.roles.includes("platform_super_admin"), render: () => <SupportEngineersPage /> },
  { pattern: "/admin/integrations", label: "Integrations", section: "admin", menu: true, gate: staffCan("integration.manage"), render: () => <ApiKeysPage /> },
  { pattern: "/admin/integrations/webhooks", label: "Webhooks", section: "admin", gate: staffCan("integration.manage"), render: () => <WebhooksPage /> },
  { pattern: "/admin/audit", label: "Audit log", section: "admin", menu: true, gate: auditRoles, render: () => <AuditPage /> },
  { pattern: "/admin/access", label: "Access log", section: "admin", menu: true, gate: auditRoles, render: () => <AccessLogPage /> },
];

// Privacy tooling (BRS 7.5). One menu entry; the four parts have their own links inside the screens.
const privacyRead = staffCan("privacy.read");
const privacy: RouteDef[] = [
  { pattern: "/privacy", label: "Privacy", section: "admin", menu: true, gate: privacyRead, render: ({ me }) => <PrivacyRequestsPage me={me} /> },
  { pattern: "/privacy/requests/:id", label: "Privacy request", section: "admin", gate: privacyRead, render: ({ me, params }) => <PrivacyRequestPage me={me} id={params["id"]!} /> },
  { pattern: "/privacy/retention", label: "Retention and purge", section: "admin", gate: privacyRead, render: ({ me }) => <RetentionPage me={me} /> },
  { pattern: "/privacy/consent", label: "Consent and legal basis", section: "admin", gate: privacyRead, render: ({ me }) => <ConsentPage me={me} /> },
  { pattern: "/privacy/breaches", label: "Breach register", section: "admin", gate: privacyRead, render: ({ me }) => <BreachesPage me={me} /> },
  { pattern: "/privacy/breaches/:id", label: "Breach", section: "admin", gate: privacyRead, render: ({ me, params }) => <BreachPage me={me} id={params["id"]!} /> },
];

export const STAFF_ROUTES: RouteDef[] = [...people, ...time, ...payroll, ...admin, ...privacy];
