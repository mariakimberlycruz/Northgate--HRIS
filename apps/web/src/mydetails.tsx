import { useState } from "react";
import { request, type DirectoryItem, type Me } from "./api";
import { useAction } from "./kit";
import { Card, ErrorNote, fmtDate, Loading, Status, useLoad } from "./ui";
import { useTimeout } from "./staff/shared";

// "My details" on the My data page (D184): the person's own record, shown straight away, with no privacy request. The ordinary
// details come from the employee record the person may already read (employee.read, own scope). Government numbers, bank account and
// salary stay hidden until the person presses Show: they are then read through the same logged reader HR uses (the access log names
// the fields, never the values), shown for one minute, and never stored in the browser.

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
  employment: { employmentType: string; managerEmployeeId: string | null; effectiveFrom: string } | null;
  govIds: { sssNo: string | null; philhealthNo: string | null; pagibigNo: string | null; tin: string | null };
}

const HIDDEN: Array<{ key: string; label: string }> = [
  { key: "sss_no", label: "SSS number" },
  { key: "philhealth_no", label: "PhilHealth number" },
  { key: "pagibig_no", label: "Pag-IBIG number" },
  { key: "tin", label: "TIN" },
  { key: "bank_account", label: "Bank account" },
  { key: "salary", label: "Basic salary" },
];
const SHOW_FOR_MS = 60_000;
const cap = (s: string | null | undefined) => (s ? s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "");

export function MyDetailsCard() {
  // who I am and my employee record, then (only if I have a manager) the directory for my manager's name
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
  const timer = useTimeout();
  // birthday greetings (D209): the person's own choice, off until they switch it on
  const [celebrate, setCelebrate] = useState<boolean | null>(null);
  const bday = useAction();

  if (!data.data) return data.loading ? <Loading what="your details" /> : <ErrorNote error={data.error} />;
  const { me, employee, manager } = data.data;
  if (!employee) return null;
  const employeeId = employee.id;

  async function show() {
    const r = await act.run(() => request<{ values: Record<string, string> }>("POST", `/v1/employees/${employeeId}/reveal`, { fields: HIDDEN.map((h) => h.key), reason: "Viewing my own record (My data)" }));
    if (r) {
      setValues(r.values);
      timer.set(() => setValues(null), SHOW_FOR_MS);
    }
  }
  const on = celebrate ?? me.employee?.celebrateBirthday === true;
  async function toggleBirthday(next: boolean) {
    const r = await bday.run(() => request<{ celebrateBirthday: boolean }>("PUT", "/v1/me/birthday-celebration", { on: next }), next ? "Your birthday will be celebrated." : "Your birthday will not be announced.");
    if (r) setCelebrate(r.celebrateBirthday);
  }
  const hide = () => {
    timer.clear();
    setValues(null);
  };
  const shown = (key: string) => {
    const v = values?.[key];
    if (!values) return "••••••";
    if (v === undefined || v === null || v === "") return "Not on file";
    return key === "salary" ? `PHP ${Number(v).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : v;
  };

  const rows: Array<[string, string]> = [
    ["Name", [employee.firstName, employee.middleName, employee.lastName].filter(Boolean).join(" ")],
    ["Employee number", employee.employeeNo],
    ["Position", me.employee?.position ?? ""],
    ["Department", me.employee?.department ?? ""],
    ["Manager", manager],
    ["Employment type", cap(employee.employment?.employmentType)],
    ["Status", cap(employee.status)],
    ["Date hired", employee.dateHired ? fmtDate(employee.dateHired) : ""],
    ["Birth date", employee.birthDate ? fmtDate(employee.birthDate) : ""],
    ["Sex", employee.sex === "F" ? "Female" : employee.sex === "M" ? "Male" : (employee.sex ?? "")],
    ["Civil status", cap(employee.civilStatus)],
    ["Work email", employee.emailWork ?? ""],
    ["Mobile", employee.mobile ?? ""],
  ];
  if (employee.separatedOn) rows.push(["Separated on", fmtDate(employee.separatedOn)]);

  return (
    <Card title="My details">
      <dl className="details">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v || <span className="muted">Not on file</span>}</dd>
          </div>
        ))}
      </dl>
      <h3>My birthday</h3>
      <label className="check bday-opt">
        <input type="checkbox" checked={on} disabled={bday.busy || !employee.birthDate} onChange={(e) => void toggleBirthday(e.target.checked)} />
        <span>Celebrate my birthday with the company</span>
      </label>
      <p className="hint">
        {employee.birthDate
          ? "Off unless you switch it on. On your birthday everyone sees a greeting with your name on Home, and it is e-mailed to everyone, and your birthday shows ahead in everyone's calendar. Only the day is shown, never the year or your age. Switch it off at any time; a greeting already up comes down at once."
          : "Your birth date is not on file, so there is nothing to celebrate yet. Ask HR to add it."}
      </p>
      <ErrorNote error={bday.error} />
      <Status message={bday.done} />
      <h3>Government numbers and pay</h3>
      <dl className="details" aria-live="polite">
        {HIDDEN.map((h) => (
          <div key={h.key}>
            <dt>{h.label}</dt>
            <dd className={values ? "mono" : "muted"}>{shown(h.key)}</dd>
          </div>
        ))}
      </dl>
      <ErrorNote error={act.error} />
      {values ? (
        <button type="button" onClick={hide}>
          Hide now
        </button>
      ) : (
        <button type="button" className="primary" onClick={() => void show()} disabled={act.busy}>
          {act.busy ? "Opening…" : "Show my numbers and pay"}
        </button>
      )}
      <p className="hint">
        Shown for one minute, then hidden again. Each time you open them it is recorded that you viewed your own record. Something wrong? Use “Ask about my data” below to ask for a correction.
      </p>
    </Card>
  );
}
