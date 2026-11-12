import { staffCan, type RouteDef } from "../routes";
import { AttendancePage, RequestsPage, ShiftsPage } from "./attendance";
import { WorkflowsPage, WorkflowViewPage } from "./approvals";
import { BalancesPage, CalendarPage, LeaveSetupPage } from "./leave";
import { ImportPage, OrgPage } from "./org";
import { EmployeeListPage, EmployeeNewPage, EmployeeProfilePage } from "./people";

// The staff routes, by section. Each sub-block adds its own.

const people: RouteDef[] = [
  { pattern: "/people", label: "Employees", section: "people", menu: true, gate: staffCan("employee.read"), render: ({ me }) => <EmployeeListPage me={me} /> },
  { pattern: "/people/new", label: "New employee", section: "people", gate: staffCan("employee.manage"), render: ({ me }) => <EmployeeNewPage me={me} /> },
  { pattern: "/people/import", label: "Import", section: "people", menu: true, gate: staffCan("employee.manage"), render: () => <ImportPage /> },
  { pattern: "/people/:id", label: "Employee", section: "people", gate: staffCan("employee.read"), render: ({ me, params }) => <EmployeeProfilePage me={me} id={params["id"]!} tab="personal" /> },
  { pattern: "/people/:id/employment", label: "Employment history", section: "people", gate: staffCan("employee.read"), render: ({ me, params }) => <EmployeeProfilePage me={me} id={params["id"]!} tab="employment" /> },
  { pattern: "/people/:id/compensation", label: "Compensation", section: "people", gate: staffCan("compensation.manage"), render: ({ me, params }) => <EmployeeProfilePage me={me} id={params["id"]!} tab="compensation" /> },
  { pattern: "/people/:id/documents", label: "Documents", section: "people", gate: staffCan("employee.read"), render: ({ me, params }) => <EmployeeProfilePage me={me} id={params["id"]!} tab="documents" /> },
  { pattern: "/org", label: "Organization", section: "people", menu: true, gate: staffCan("org.read"), render: ({ me }) => <OrgPage me={me} /> },
];

const time: RouteDef[] = [
  { pattern: "/leave-admin", label: "Leave setup", section: "time", menu: true, gate: staffCan("leave.read"), render: ({ me }) => <LeaveSetupPage me={me} /> },
  { pattern: "/leave-admin/balances", label: "Balances and ledger", section: "time", menu: true, gate: staffCan("leave.read"), render: ({ me }) => <BalancesPage me={me} /> },
  { pattern: "/calendar", label: "Leave calendar", section: "time", menu: true, gate: staffCan("leave.read"), render: () => <CalendarPage /> },
  { pattern: "/shifts", label: "Shifts and schedules", section: "time", menu: true, gate: staffCan("attendance.read"), render: ({ me }) => <ShiftsPage me={me} /> },
  { pattern: "/attendance", label: "Attendance", section: "time", menu: true, gate: staffCan("attendance.read"), render: ({ me }) => <AttendancePage me={me} /> },
  { pattern: "/attendance/requests", label: "Overtime and corrections", section: "time", menu: true, gate: staffCan("attendance.read"), render: ({ me }) => <RequestsPage me={me} /> },
  { pattern: "/workflows", label: "Approval workflows", section: "time", menu: true, gate: staffCan("workflow.manage"), render: () => <WorkflowsPage /> },
  { pattern: "/workflows/:id", label: "Approval workflow", section: "time", gate: staffCan("workflow.manage"), render: ({ params }) => <WorkflowViewPage id={params["id"]!} /> },
];


export const STAFF_ROUTES: RouteDef[] = [...people, ...time];
