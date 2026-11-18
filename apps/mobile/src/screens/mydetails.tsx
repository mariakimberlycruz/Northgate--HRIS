import { useEffect, useRef, useState } from "react";
import type { Me } from "../lib/access";
import { request, type DirectoryItem } from "../lib/api";
import { fmtDate } from "../lib/format";
import { Button, Card, ErrorNote, Facts, LoadState, T, useAction, useLoad } from "../ui/kit";

// "My details" on the phone's My data screen (D184), same as the web app: the person's own record straight away; government numbers,
// bank account and salary on one press, read through the logged reveal, shown for one minute, never stored on the phone.

interface Employee {
  id: string;
  employeeNo: string;
  firstName: string;
  middleName: string | null;
  lastName: string;
  emailWork: string | null;
  mobile: string | null;
  status: string;
  dateHired: string;
  birthDate: string | null;
  sex: string | null;
  civilStatus: string | null;
  separatedOn: string | null;
  employment: { employmentType: string; managerEmployeeId: string | null } | null;
}

const HIDDEN: Array<[string, string]> = [["sss_no", "SSS number"], ["philhealth_no", "PhilHealth number"], ["pagibig_no", "Pag-IBIG number"], ["tin", "TIN"], ["bank_account", "Bank account"], ["salary", "Basic salary"]];
const cap = (s: string | null | undefined) => (s ? s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "");

export function MyDetailsCard() {
  const data = useLoad(async () => {
    const me = await request<Me>("GET", "/v1/me");
    if (!me.employee) return { me, employee: null as Employee | null, manager: "" };
    const employee = await request<Employee>("GET", `/v1/employees/${me.employee.id}`);
    const mid = employee.employment?.managerEmployeeId;
    const manager = mid ? ((await request<{ items: DirectoryItem[] }>("GET", "/v1/directory?limit=200").catch(() => ({ items: [] as DirectoryItem[] }))).items.find((p) => p.id === mid)?.name ?? "") : "";
    return { me, employee, manager };
  }, []);
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const act = useAction();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  if (!data.data) return <LoadState l={data} what="your details" />;
  const { me, employee, manager } = data.data;
  if (!employee) return null;
  const employeeId = employee.id;

  async function show() {
    const r = await act.run(() => request<{ values: Record<string, string> }>("POST", `/v1/employees/${employeeId}/reveal`, { fields: HIDDEN.map(([k]) => k), reason: "Viewing my own record (My data)" }));
    if (r) {
      setValues(r.values);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setValues(null), 60_000);
    }
  }
  const shown = (key: string) => {
    if (!values) return "••••••";
    const v = values[key];
    if (!v) return "Not on file";
    return key === "salary" ? `PHP ${Number(v).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : v;
  };

  return (
    <Card title="My details">
      <Facts
        rows={[
          ["Name", [employee.firstName, employee.middleName, employee.lastName].filter(Boolean).join(" ")],
          ["Employee number", employee.employeeNo],
          ["Position", me.employee?.position],
          ["Department", me.employee?.department],
          ["Manager", manager],
          ["Employment type", cap(employee.employment?.employmentType)],
          ["Status", cap(employee.status)],
          ["Date hired", employee.dateHired ? fmtDate(employee.dateHired) : null],
          ["Birth date", employee.birthDate ? fmtDate(employee.birthDate) : null],
          ["Civil status", cap(employee.civilStatus)],
          ["Work email", employee.emailWork],
          ["Mobile", employee.mobile],
          ...(employee.separatedOn ? ([["Separated on", fmtDate(employee.separatedOn)]] as Array<[string, string]>) : []),
        ]}
      />
      <T v="h3">Government numbers and pay</T>
      <Facts rows={HIDDEN.map(([k, label]) => [label, shown(k)])} />
      <ErrorNote error={act.error} />
      {values ? (
        <Button label="Hide now" onPress={() => setValues(null)} />
      ) : (
        <Button kind="primary" icon="eye-outline" label="Show my numbers and pay" busy={act.busy} onPress={() => void show()} />
      )}
      <T v="small">Shown for one minute, then hidden again. Each time you open them it is recorded that you viewed your own record.</T>
    </Card>
  );
}
