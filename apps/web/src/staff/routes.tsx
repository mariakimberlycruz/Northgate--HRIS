import { staffCan, type RouteDef } from "../routes";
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

export const STAFF_ROUTES: RouteDef[] = [...people];
