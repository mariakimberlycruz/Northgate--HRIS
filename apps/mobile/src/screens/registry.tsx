import { approver, anyone, auditRoles, can, platformStaff, resolve, staffCan } from "../lib/access";
import { parseQuery, table, type RouteDef } from "../lib/routeTable";
import { useSession } from "../lib/session";
import { Body, ErrorNote } from "../ui/kit";
import { Page } from "../ui/shell";
import { AccessLogScreen, AnnouncementsScreen, AuditScreen, DashboardScreen, IntegrationsScreen, PlatformPackScreen, ReportsScreen, RulesScreen, RuleSetScreen, SettingsScreen, UsersScreen } from "./admin";
import { ApprovalsScreen, WorkflowScreen, WorkflowsScreen } from "./approvals";
import { CertificatesScreen } from "./certificates";
import { KpiReviewScreen, MyKpiScreen, TeamKpiScreen } from "./kpi";
import { DirectoryScreen, LeaveScreen, NotificationsScreen, PayslipsScreen, TeamScreen, TimeScreen } from "./ess";
import { MoreScreen } from "./more";
import { ImportScreen, OrgScreen } from "./org";
import { OverviewScreen } from "./overview";
import { BreakdownScreen, RunScreen, RunsScreen } from "./payroll";
import { AdjustmentsScreen, ComponentsScreen, GroupsScreen, LoansScreen, OpeningYtdScreen, OutputsHubScreen, ParallelScreen } from "./payroll-setup";
import { EmployeeListScreen, EmployeeNewScreen, EmployeeProfileScreen } from "./people";
import { BreachesScreen, BreachScreen, ConsentScreen, MyDataScreen, PrivacyRequestScreen, PrivacyRequestsScreen, RetentionScreen } from "./privacy";
import { AttendanceScreen, BalancesScreen, CalendarScreen, LeaveSetupScreen, RequestsScreen, ShiftsScreen } from "./time-admin";

// The route table: the same paths, labels, sections and gates as the web app (apps/web/src/App.tsx and staff/routes.tsx), plus the
// phone's own screens (/time, /more). A gate only decides what the menu shows; the API checks every action again.

const ess: RouteDef[] = [
  { pattern: "/", label: "Overview", section: "ess", icon: "grid-outline", gate: anyone, render: ({ me }) => <OverviewScreen me={me} /> },
  { pattern: "/time", label: "Time clock", section: "ess", menu: true, icon: "time-outline", gate: (m) => m.employee !== null && can("attendance.punch", "attendance.request")(m), render: ({ me }) => <TimeScreen me={me} /> },
  { pattern: "/leave", label: "Requests", section: "ess", menu: true, icon: "create-outline", gate: can("leave.request"), render: ({ me, query }) => <LeaveScreen me={me} {...(query["type"] ? { initialType: query["type"] } : {})} {...(query["date"] ? { initialDate: query["date"] } : {})} /> },
  { pattern: "/approvals", label: "Approvals", section: "ess", menu: true, icon: "checkbox-outline", gate: approver, render: ({ query }) => <ApprovalsScreen {...(query["instance"] ? { instance: query["instance"] } : {})} /> },
  { pattern: "/payslips", label: "Payslips", section: "ess", menu: true, icon: "receipt-outline", gate: can("payslip.read"), render: () => <PayslipsScreen /> },
  { pattern: "/certificates", label: "Certificates", section: "ess", menu: true, icon: "ribbon-outline", gate: (m) => m.employee !== null && can("coe.request")(m), render: () => <CertificatesScreen /> },
  { pattern: "/kpi", label: "My KPIs", section: "ess", menu: true, icon: "trophy-outline", gate: (m) => m.employee !== null && can("performance.self")(m), render: () => <MyKpiScreen /> },
  { pattern: "/kpi/team", label: "Team KPIs", section: "ess", menu: true, icon: "podium-outline", gate: (m) => m.isManager && can("performance.review")(m), render: ({ query }) => <TeamKpiScreen {...(query["scorecard"] ? { initial: query["scorecard"] } : {})} /> },
  { pattern: "/kpi/review", label: "KPI scorecard", section: "people", gate: staffCan("performance.manage", "performance.view_all"), render: ({ query }) => <KpiReviewScreen {...(query["scorecard"] ? { scorecard: query["scorecard"] } : {})} /> },
  { pattern: "/team", label: "My team", section: "ess", menu: true, icon: "people-circle-outline", gate: (m) => m.isManager, render: ({ me }) => <TeamScreen me={me} /> },
  { pattern: "/directory", label: "Directory", section: "ess", menu: true, icon: "book-outline", gate: can("directory.read"), render: ({ query }) => <DirectoryScreen {...(query["q"] ? { initial: query["q"] } : {})} /> },
  { pattern: "/notifications", label: "Notifications", section: "ess", menu: true, icon: "notifications-outline", gate: anyone, render: () => <NotificationsScreen /> },
  { pattern: "/my-data", label: "My data", section: "ess", menu: true, icon: "finger-print-outline", gate: (m) => m.employee !== null, render: () => <MyDataScreen /> },
  { pattern: "/more", label: "More", section: "ess", gate: anyone, render: ({ me }) => <MoreScreen me={me} /> },
];

const people: RouteDef[] = [
  { pattern: "/people", label: "Employees", section: "people", menu: true, icon: "people-outline", gate: staffCan("employee.read"), render: ({ me }) => <EmployeeListScreen me={me} /> },
  { pattern: "/people/new", label: "New employee", section: "people", gate: staffCan("employee.manage"), render: ({ me }) => <EmployeeNewScreen me={me} /> },
  { pattern: "/people/import", label: "Import", section: "people", menu: true, icon: "cloud-upload-outline", gate: staffCan("employee.manage"), render: () => <ImportScreen /> },
  { pattern: "/people/:id", label: "Employee", section: "people", gate: staffCan("employee.read"), render: ({ me, params }) => <EmployeeProfileScreen me={me} id={params["id"]!} tab="personal" /> },
  { pattern: "/people/:id/employment", label: "Employment history", section: "people", gate: staffCan("employee.read"), render: ({ me, params }) => <EmployeeProfileScreen me={me} id={params["id"]!} tab="employment" /> },
  { pattern: "/people/:id/compensation", label: "Compensation", section: "people", gate: staffCan("compensation.manage"), render: ({ me, params }) => <EmployeeProfileScreen me={me} id={params["id"]!} tab="compensation" /> },
  { pattern: "/people/:id/documents", label: "Documents", section: "people", gate: staffCan("employee.read"), render: ({ me, params }) => <EmployeeProfileScreen me={me} id={params["id"]!} tab="documents" /> },
  { pattern: "/org", label: "Organization", section: "people", menu: true, icon: "git-merge-outline", gate: staffCan("org.read"), render: ({ me }) => <OrgScreen me={me} /> },
];

const time: RouteDef[] = [
  { pattern: "/leave-admin", label: "Leave setup", section: "time", menu: true, icon: "options-outline", gate: staffCan("leave.read"), render: ({ me }) => <LeaveSetupScreen me={me} /> },
  { pattern: "/leave-admin/balances", label: "Balances and ledger", section: "time", menu: true, icon: "wallet-outline", gate: staffCan("leave.read"), render: ({ me }) => <BalancesScreen me={me} /> },
  { pattern: "/calendar", label: "Leave calendar", section: "time", menu: true, icon: "calendar-outline", gate: staffCan("leave.read"), render: () => <CalendarScreen /> },
  { pattern: "/shifts", label: "Shifts and schedules", section: "time", menu: true, icon: "swap-horizontal-outline", gate: staffCan("attendance.read"), render: ({ me }) => <ShiftsScreen me={me} /> },
  { pattern: "/attendance", label: "Attendance", section: "time", menu: true, icon: "pulse-outline", gate: staffCan("attendance.read"), render: ({ me }) => <AttendanceScreen me={me} /> },
  { pattern: "/attendance/requests", label: "Overtime and corrections", section: "time", menu: true, icon: "hourglass-outline", gate: staffCan("attendance.read"), render: () => <RequestsScreen /> },
  { pattern: "/workflows", label: "Approval workflows", section: "time", menu: true, icon: "git-branch-outline", gate: staffCan("workflow.manage"), render: () => <WorkflowsScreen /> },
  { pattern: "/workflows/:id", label: "Approval workflow", section: "time", gate: staffCan("workflow.manage"), render: ({ params }) => <WorkflowScreen id={params["id"]!} /> },
];

const pay = staffCan("payroll.read");
const payroll: RouteDef[] = [
  { pattern: "/payroll", label: "Pay runs", section: "payroll", menu: true, icon: "cash-outline", gate: pay, render: ({ me }) => <RunsScreen me={me} /> },
  { pattern: "/payroll/runs/:id", label: "Pay run", section: "payroll", gate: pay, render: ({ me, params, query }) => <RunScreen me={me} id={params["id"]!} {...(query["do"] ? { action: query["do"] } : {})} /> },
  { pattern: "/payroll/runs/:id/outputs", label: "Run outputs", section: "payroll", gate: pay, render: ({ me, params }) => <RunScreen me={me} id={params["id"]!} view="outputs" /> },
  { pattern: "/payroll/runs/:id/variance", label: "Variance", section: "payroll", gate: pay, render: ({ me, params }) => <RunScreen me={me} id={params["id"]!} view="variance" /> },
  { pattern: "/payroll/runs/:id/people/:eid", label: "Pay breakdown", section: "payroll", gate: pay, render: ({ params }) => <BreakdownScreen id={params["id"]!} employeeId={params["eid"]!} /> },
  { pattern: "/payroll/groups", label: "Pay groups", section: "payroll", menu: true, icon: "layers-outline", gate: pay, render: ({ me }) => <GroupsScreen me={me} /> },
  { pattern: "/payroll/components", label: "Components", section: "payroll", menu: true, icon: "construct-outline", gate: pay, render: ({ me }) => <ComponentsScreen me={me} /> },
  { pattern: "/payroll/loans", label: "Loans", section: "payroll", menu: true, icon: "card-outline", gate: pay, render: ({ me }) => <LoansScreen me={me} /> },
  { pattern: "/payroll/adjustments", label: "Adjustments", section: "payroll", menu: true, icon: "create-outline", gate: pay, render: ({ me }) => <AdjustmentsScreen me={me} /> },
  { pattern: "/payroll/opening-ytd", label: "Opening year to date", section: "payroll", menu: true, icon: "flag-outline", gate: pay, render: ({ me }) => <OpeningYtdScreen me={me} /> },
  { pattern: "/payroll/outputs", label: "Statutory and bank outputs", section: "payroll", menu: true, icon: "document-text-outline", gate: pay, render: ({ me }) => <OutputsHubScreen me={me} /> },
  { pattern: "/payroll/parallel", label: "Parallel run", section: "payroll", menu: true, icon: "git-compare-outline", gate: pay, render: ({ me }) => <ParallelScreen me={me} /> },
];

const admin: RouteDef[] = [
  { pattern: "/reports", label: "Reports", section: "admin", menu: true, icon: "bar-chart-outline", gate: staffCan("report.read"), render: ({ me }) => <ReportsScreen me={me} /> },
  { pattern: "/reports/dashboard", label: "Dashboard", section: "admin", menu: true, icon: "speedometer-outline", gate: staffCan("report.read"), render: () => <DashboardScreen /> },
  { pattern: "/admin/announcements", label: "Announcements", section: "admin", menu: true, icon: "megaphone-outline", gate: staffCan("announcement.manage"), render: () => <AnnouncementsScreen /> },
  { pattern: "/admin/settings", label: "Company settings", section: "admin", menu: true, icon: "settings-outline", gate: staffCan("tenant.read"), render: ({ me }) => <SettingsScreen me={me} /> },
  { pattern: "/admin/users", label: "Users and roles", section: "admin", menu: true, icon: "key-outline", gate: staffCan("user.read"), render: ({ me }) => <UsersScreen me={me} /> },
  { pattern: "/admin/rules", label: "Rules and Country Pack", section: "admin", menu: true, icon: "library-outline", gate: staffCan("rules.read"), render: () => <RulesScreen /> },
  { pattern: "/admin/rules/:id", label: "Rule", section: "admin", gate: staffCan("rules.read"), render: ({ me, params }) => <RuleSetScreen me={me} id={params["id"]!} /> },
  { pattern: "/admin/country-pack", label: "Country Pack (platform)", section: "admin", menu: true, icon: "globe-outline", gate: platformStaff, render: () => <PlatformPackScreen /> },
  { pattern: "/admin/integrations", label: "Integrations", section: "admin", menu: true, icon: "link-outline", gate: staffCan("integration.manage"), render: () => <IntegrationsScreen /> },
  { pattern: "/admin/integrations/webhooks", label: "Webhooks", section: "admin", gate: staffCan("integration.manage"), render: () => <IntegrationsScreen initial="webhooks" /> },
  { pattern: "/admin/audit", label: "Audit log", section: "admin", menu: true, icon: "shield-checkmark-outline", gate: auditRoles, render: () => <AuditScreen /> },
  { pattern: "/admin/access", label: "Access log", section: "admin", menu: true, icon: "eye-outline", gate: auditRoles, render: () => <AccessLogScreen /> },
];

const privacyRead = staffCan("privacy.read");
const privacy: RouteDef[] = [
  { pattern: "/privacy", label: "Privacy", section: "admin", menu: true, icon: "lock-closed-outline", gate: privacyRead, render: ({ me }) => <PrivacyRequestsScreen me={me} /> },
  { pattern: "/privacy/requests/:id", label: "Privacy request", section: "admin", gate: privacyRead, render: ({ me, params }) => <PrivacyRequestScreen me={me} id={params["id"]!} /> },
  { pattern: "/privacy/retention", label: "Retention and purge", section: "admin", gate: privacyRead, render: ({ me }) => <RetentionScreen me={me} /> },
  { pattern: "/privacy/consent", label: "Consent and legal basis", section: "admin", gate: privacyRead, render: ({ me }) => <ConsentScreen me={me} /> },
  { pattern: "/privacy/breaches", label: "Breach register", section: "admin", gate: privacyRead, render: ({ me }) => <BreachesScreen me={me} /> },
  { pattern: "/privacy/breaches/:id", label: "Breach", section: "admin", gate: privacyRead, render: ({ me, params }) => <BreachScreen me={me} id={params["id"]!} /> },
];

export const ROUTES: RouteDef[] = [...ess, ...people, ...time, ...payroll, ...admin, ...privacy];
table.routes = ROUTES;

/** Looks the path up, checks the gate, and renders the screen inside the frame. */
export function RouteScreen({ path }: { path: string }) {
  const { me } = useSession();
  const clean = path.split("?")[0] || "/";
  const hit = resolve(ROUTES, clean) ?? { def: ROUTES[0]!, params: {} };
  const allowed = hit.def.gate(me);
  return (
    <Page title={hit.def.label} path={hit.def.pattern}>
      {allowed ? (
        hit.def.render({ me, params: hit.params, query: parseQuery(path) })
      ) : (
        <Body>
          <ErrorNote error="You do not have access to this screen." />
        </Body>
      )}
    </Page>
  );
}
