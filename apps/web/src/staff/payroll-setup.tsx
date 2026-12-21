import { useState } from "react";
import { ApiError, request, qs, type Me } from "../api";
import { Confirm, Dialog, Form, SelectField, TextField, peso, statusLabel, useAction, StatusPill, IconAction, AddButton } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, messageOf, PageHeading, Status, todayIso, useLoad } from "../ui";
import { PayrollFrame } from "./payroll";
import { EMPLOYMENT_TYPE_OPTIONS } from "./hr-policy";
import { EmployeePicker, usePeople } from "./shared";

// 13b-3 set-up: pay groups and members, pay components, loans, adjustments, and the opening year-to-date import.

interface Group {
  id: string;
  code: string;
  name: string;
  frequency: string;
  hoursPerDay: string;
  active: boolean;
  /** D339: the pay calendar. */
  cutoffDays: number[];
  cutoffWeekendRule: string;
  cutoffSkipHolidays: boolean;
  payDayOffset: number;
  deductionTiming: string;
}
const RULE_LABEL: Record<string, string> = { none: "Keep the date", previous_workday: "Move to the working day before", next_workday: "Move to the working day after" };
const cutoffText = (g: Group): string => g.cutoffDays.map((d, i) => (i === g.cutoffDays.length - 1 && d >= 28 ? "month end" : String(d))).join(" and ");
interface Member {
  id: string;
  employeeId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}
interface Component {
  id: string;
  code: string;
  name: string;
  kind: string;
  source: string;
  ruleKey: string | null;
  taxable: boolean;
  preTax: boolean;
  sortOrder: number;
  active: boolean;
  applyWhen: string;
  monthlyBasis: string;
  remitAgency: string | null;
  /** D336: a part of 13th month pay the engine times and splits itself. */
  special?: string | null;
  /** D338: only for these employment types; null = everyone. */
  employmentTypes?: string[] | null;
}
interface Loan {
  id: string;
  employeeId: string;
  description: string;
  principal: string;
  installments: number;
  firstDue: string;
  status: string;
}
interface Adjustment {
  id: string;
  employeeId: string;
  description: string;
  amount: string;
  effectiveDate: string;
  reason: string;
  status: string;
}

// ---------------------------------------------------------------------------------------------------------------------
// Pay groups
// ---------------------------------------------------------------------------------------------------------------------

export function GroupsPage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("payroll.manage");
  const groups = useLoad(() => request<{ items: Group[] }>("GET", "/v1/payroll/groups"), []);
  const people = usePeople();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Group | null>(null);
  const [gid, setGid] = useState("");
  const members = useLoad(() => (gid ? request<{ items: Member[] }>("GET", `/v1/payroll/groups/${gid}/members`) : Promise.resolve(null)), [gid]);
  const [m, setM] = useState({ emp: "", from: todayIso() });
  const act = useAction();
  return (
    <PayrollFrame me={me}>
      <PageHeading>Pay groups</PageHeading>
      {/* the groups and who is in the chosen one side by side (D291); a row's people icon opens its members */}
      <div className="pair-row">
      <Card title="Groups" action={canManage ? <AddButton label="Add pay group" onClick={() => setAdding(true)} /> : null}>
        {groups.loading ? <Loading what="pay groups" /> : <ErrorNote error={groups.error} />}
        {groups.data ? (
          <DataTable caption="Pay groups in use">
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Paid</th>
                <th scope="col">Cut-offs</th>
                <th scope="col">Deductions</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {groups.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6}>No pay groups yet.</td>
                </tr>
              ) : (
                groups.data.items.map((g) => (
                  <tr key={g.id}>
                    <td>{g.code}</td>
                    <th scope="row">{g.name}</th>
                    <td>{g.frequency === "monthly" ? "Monthly" : "Twice a month"}</td>
                    <td>
                      {cutoffText(g)}
                      <div className="muted">{RULE_LABEL[g.cutoffWeekendRule] ?? g.cutoffWeekendRule}</div>
                    </td>
                    <td>{g.deductionTiming === "last_period_of_month" ? "Last payroll of the month" : "Every payroll"}</td>
                    <td>
                      {canManage ? <IconAction icon="edit" tip="Edit" label={`Edit pay group ${g.name}`} onClick={() => setEditing(g)} /> : null}
                      <IconAction icon="people" tip="Members" label={`Show the members of ${g.name}`} onClick={() => setGid(g.id)} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      <Card title="Who is in a group">
        <SelectField label="Pay group" value={gid} onChange={setGid} options={(groups.data?.items ?? []).map((g) => ({ value: g.id, label: `${g.name} (${g.code})` }))} empty="Choose a pay group" />
        {gid && members.data ? (
          <DataTable caption="Members of the chosen pay group">
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col">From</th>
                <th scope="col">To</th>
              </tr>
            </thead>
            <tbody>
              {members.data.items.length === 0 ? (
                <tr>
                  <td colSpan={3}>No members yet.</td>
                </tr>
              ) : (
                members.data.items.map((x) => (
                  <tr key={x.id}>
                    <th scope="row">{people.nameOf(x.employeeId) || "Employee"}</th>
                    <td>{fmtDate(x.effectiveFrom)}</td>
                    <td>{x.effectiveTo ? fmtDate(x.effectiveTo) : "Current"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
        {gid && canManage ? (
          <Form
            label="Add a member"
            onSubmit={async () => {
              const ok = await act.run(() => request("POST", `/v1/payroll/groups/${gid}/members`, { employeeId: m.emp, effectiveFrom: m.from }), "Member added.");
              if (ok) members.reload();
            }}
          >
            <h3>Add a member</h3>
            <EmployeePicker label="Employee to add" value={m.emp} onChange={(v) => setM({ ...m, emp: v })} people={people.list} />
            <TextField label="Member from" type="date" value={m.from} onChange={(v) => setM({ ...m, from: v })} required />
            <ErrorNote error={act.error} />
            <Status message={act.done} />
            <button type="submit" className="primary" disabled={act.busy || !m.emp}>
              Add member
            </button>
          </Form>
        ) : null}
      </Card>
      </div>
      {adding ? <GroupDialog onClose={() => setAdding(false)} onSaved={() => { setAdding(false); groups.reload(); }} /> : null}
      {editing ? <GroupDialog group={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); groups.reload(); }} /> : null}
    </PayrollFrame>
  );
}

function GroupDialog({ group, onClose, onSaved }: { group?: Group; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    code: group?.code ?? "", name: group?.name ?? "", frequency: group?.frequency ?? "semi_monthly", hours: group?.hoursPerDay ?? "8",
    first: String(group && group.cutoffDays.length === 2 ? group.cutoffDays[0] : 15), last: String(group ? Math.min(group.cutoffDays[group.cutoffDays.length - 1]!, 30) : 30),
    rule: group?.cutoffWeekendRule ?? "none", holidays: group?.cutoffSkipHolidays ?? false, offset: String(group?.payDayOffset ?? 0), timing: group?.deductionTiming ?? "each_period",
  });
  const act = useAction();
  const semi = f.frequency === "semi_monthly";
  const calendar = () => ({
    cutoffDays: semi ? [Number(f.first), Number(f.last)] : [Number(f.last)], cutoffWeekendRule: f.rule, cutoffSkipHolidays: f.holidays, payDayOffset: Number(f.offset || 0), deductionTiming: f.timing,
  });
  const title = group ? "Edit pay group" : "Add pay group";
  return (
    <Dialog title={title} onClose={onClose}>
      <Form label={title} onSubmit={async () => {
        const r = await act.run(() => group
          ? request("PATCH", `/v1/payroll/groups/${group.id}`, { name: f.name.trim(), hoursPerDay: f.hours.trim(), ...calendar() })
          : request("POST", "/v1/payroll/groups", { code: f.code.trim().toUpperCase(), name: f.name.trim(), frequency: f.frequency, hoursPerDay: f.hours.trim(), ...calendar() }));
        if (r !== undefined) onSaved();
      }}>
        {group ? null : <TextField label="Code" value={f.code} onChange={(v) => setF({ ...f, code: v })} required hint="Capital letters and digits" autoComplete="off" />}
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        {group ? null : <SelectField label="Pays" value={f.frequency} onChange={(v) => setF({ ...f, frequency: v })} options={[{ value: "semi_monthly", label: "Twice a month" }, { value: "monthly", label: "Once a month" }]} />}
        <TextField label="Working hours in a day" value={f.hours} onChange={(v) => setF({ ...f, hours: v })} inputMode="decimal" required />
        <div className="row top">
          {semi ? <TextField label="First cut-off day" value={f.first} onChange={(v) => setF({ ...f, first: v })} inputMode="numeric" required hint="For example 15" /> : null}
          <TextField label={semi ? "Second cut-off day" : "Cut-off day"} value={f.last} onChange={(v) => setF({ ...f, last: v })} inputMode="numeric" required hint="28 or more means the month end, so 30 suits every month" />
          <TextField label="Pay date, days after the cut-off" value={f.offset} onChange={(v) => setF({ ...f, offset: v })} inputMode="numeric" required />
        </div>
        <SelectField label="When a cut-off is not a working day" value={f.rule} onChange={(v) => setF({ ...f, rule: v })} options={Object.entries(RULE_LABEL).map(([value, label]) => ({ value, label }))} />
        {f.rule !== "none" ? (
          <label className="check">
            <input type="checkbox" checked={f.holidays} onChange={(e) => setF({ ...f, holidays: e.target.checked })} /> Company holidays count as non-working days too (rest days always do)
          </label>
        ) : null}
        <SelectField label="Late, undertime and absence are taken" value={f.timing} onChange={(v) => setF({ ...f, timing: v })} options={[{ value: "each_period", label: "In every payroll, for that period" }, { value: "last_period_of_month", label: "In the last payroll of the month, for the whole month" }]} />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.name.trim() || (!group && !f.code.trim())}>
            {group ? "Save" : "Add pay group"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Pay components
// ---------------------------------------------------------------------------------------------------------------------

export function ComponentsPage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("payroll.manage");
  const comps = useLoad(() => request<{ items: Component[] }>("GET", "/v1/payroll/components"), []);
  const [adding, setAdding] = useState(false);
  return (
    <PayrollFrame me={me}>
      <div className="page-head">
        <PageHeading info={<p>The parts of pay: allowances, deductions, contributions and tax. A component that gets its figure from a rule names the rule here; the rules themselves are published and verified elsewhere, never typed into this screen.</p>}>Pay components</PageHeading>
        {canManage ? <AddButton label="Add component" onClick={() => setAdding(true)} /> : null}
      </div>
      {comps.loading ? <Loading what="components" /> : <ErrorNote error={comps.error} />}
      {comps.data ? (
        <DataTable caption="Pay components in use">
          <thead>
            <tr>
              <th scope="col">Code</th>
              <th scope="col">Name</th>
              <th scope="col">Kind</th>
              <th scope="col">Figure from</th>
              <th scope="col">Taxable</th>
              <th scope="col">Before tax</th>
              <th scope="col">Applies</th>
              <th scope="col">Remitted to</th>
            </tr>
          </thead>
          <tbody>
            {comps.data.items.length === 0 ? (
              <tr>
                <td colSpan={8}>No components yet.</td>
              </tr>
            ) : (
              comps.data.items.map((c) => (
                <tr key={c.id}>
                  <td>{c.code}</td>
                  <th scope="row">{c.name}</th>
                  <td>{statusLabel(c.kind)}</td>
                  <td>{c.ruleKey ?? "A fixed allowance"}</td>
                  <td>{c.taxable ? "Yes" : "No"}</td>
                  <td>{c.preTax ? "Yes" : "No"}</td>
                  <td>
                    {c.special ? SPECIAL_LABEL[c.special] ?? c.special : statusLabel(c.applyWhen)}
                    {c.employmentTypes ? <div className="muted">Only {c.employmentTypes.map(statusLabel).join(", ")}</div> : null}
                  </td>
                  <td>{c.remitAgency ? c.remitAgency.toUpperCase() : ""}</td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      {adding ? <ComponentDialog onClose={() => setAdding(false)} onSaved={() => { setAdding(false); comps.reload(); }} /> : null}
    </PayrollFrame>
  );
}

// D336: 13th month pay is timed by the engine (a December pay date on or before the 24th, the run that closes the year, and separation)
const SPECIAL_LABEL: Record<string, string> = { thirteenth_month: "13th month: December, year end, separation", thirteenth_month_taxable: "13th month: part over the tax-free ceiling" };
const SPECIAL_OPTIONS = [
  { value: "thirteenth_month", label: "13th month pay (rule on basic salary earned in the year)" },
  { value: "thirteenth_month_taxable", label: "13th month pay, taxable part over the ceiling (rule on the year's benefits)" },
];

function ComponentDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const rules = useLoad(() => request<{ sets: Array<{ key: string; name: string }> }>("GET", "/v1/rules/sets"), []);
  const [f, setF] = useState({ code: "", name: "", kind: "earning", source: "allowance", ruleKey: "", taxable: true, preTax: false, special: "", types: [] as string[] });
  const canSpecial = f.source === "rule" && f.kind === "earning";
  const act = useAction();
  async function save() {
    const body: Record<string, unknown> = { code: f.code.trim().toUpperCase(), name: f.name.trim(), kind: f.kind, source: f.source, taxable: f.taxable, preTax: f.preTax };
    if (f.source === "rule") body["ruleKey"] = f.ruleKey;
    if (f.types.length > 0) body["employmentTypes"] = f.types;
    if (canSpecial && f.special) {
      body["special"] = f.special;
      delete body["taxable"];
    }
    const r = await act.run(() => request("POST", "/v1/payroll/components", body));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title="Add component" onClose={onClose}>
      <Form label="Add component" onSubmit={save}>
        <TextField label="Code" value={f.code} onChange={(v) => setF({ ...f, code: v })} required hint="Capital letters and digits, like TRAVEL" autoComplete="off" />
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        <SelectField label="Kind" value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: "earning", label: "Earning" }, { value: "deduction", label: "Deduction" }, { value: "employer_contribution", label: "Employer contribution" }, { value: "tax", label: "Tax" }]} />
        <SelectField label="Source" value={f.source} onChange={(v) => setF({ ...f, source: v })} options={[{ value: "allowance", label: "A fixed allowance set on the employee" }, { value: "rule", label: "A published rule" }]} />
        {f.source === "rule" ? <SelectField label="Rule" value={f.ruleKey} onChange={(v) => setF({ ...f, ruleKey: v })} options={(rules.data?.sets ?? []).map((s) => ({ value: s.key, label: s.key }))} empty="Choose a rule" /> : null}
        {canSpecial ? (
          <SelectField
            label="13th month pay"
            value={f.special}
            onChange={(v) => setF({ ...f, special: v })}
            options={SPECIAL_OPTIONS}
            empty="Not 13th month pay"
            hint="Paid in a run with a December pay date on or before the 24th, in the run that closes the year and at separation; each time only what is still due. The taxable part moves the amount over the ceiling to a taxable line."
          />
        ) : null}
        {canSpecial && f.special ? null : (
          <label className="check">
            <input type="checkbox" checked={f.taxable} onChange={(e) => setF({ ...f, taxable: e.target.checked })} />
            Counts as taxable pay
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={f.preTax} onChange={(e) => setF({ ...f, preTax: e.target.checked })} />
          Taken off before tax
        </label>
        <fieldset className="checks">
          <legend>Only for these employment types (none ticked: everyone)</legend>
          {EMPLOYMENT_TYPE_OPTIONS.map((o) => (
            <label key={o.value} className="check">
              <input type="checkbox" checked={f.types.includes(o.value)} onChange={(e) => setF({ ...f, types: e.target.checked ? [...f.types, o.value] : f.types.filter((x) => x !== o.value) })} />
              {o.label}
            </label>
          ))}
        </fieldset>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.code.trim() || !f.name.trim() || (f.source === "rule" && !f.ruleKey)}>
            Add component
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Loans and adjustments
// ---------------------------------------------------------------------------------------------------------------------

export function LoansPage({ me }: { me: Me }) {
  const canPrepare = me.permissions.includes("payroll.prepare");
  const loans = useLoad(() => request<{ items: Loan[] }>("GET", "/v1/payroll/loans"), []);
  const people = usePeople();
  const [adding, setAdding] = useState(false);
  const [cancel, setCancel] = useState<Loan | null>(null);
  const act = useAction();
  return (
    <PayrollFrame me={me}>
      <div className="page-head">
        <PageHeading>Loans</PageHeading>
        {canPrepare ? <AddButton label="Add loan" onClick={() => setAdding(true)} /> : null}
      </div>
      {loans.loading ? <Loading what="loans" /> : <ErrorNote error={loans.error} />}
      {loans.data ? (
        <DataTable caption="Employee loans taken from pay">
          <thead>
            <tr>
              <th scope="col">Employee</th>
              <th scope="col">Description</th>
              <th scope="col">Amount borrowed</th>
              <th scope="col">Installments</th>
              <th scope="col">First due</th>
              <th scope="col">Status</th>
              {canPrepare ? <th scope="col">Actions</th> : null}
            </tr>
          </thead>
          <tbody>
            {loans.data.items.length === 0 ? (
              <tr>
                <td colSpan={canPrepare ? 7 : 6}>No loans.</td>
              </tr>
            ) : (
              loans.data.items.map((l) => (
                <tr key={l.id}>
                  <th scope="row">{people.nameOf(l.employeeId) || "Employee"}</th>
                  <td>{l.description}</td>
                  <td>{peso(l.principal)}</td>
                  <td>{l.installments}</td>
                  <td>{fmtDate(l.firstDue)}</td>
                  <td><StatusPill status={l.status} /></td>
                  {canPrepare ? (
                    <td>
                      {l.status === "active" ? (
                        <IconAction icon="x" tip="Cancel" label={`Cancel loan: ${l.description}`} onClick={() => setCancel(l)} />
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      {adding ? <LoanDialog people={people.list} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); loans.reload(); }} /> : null}
      {cancel ? (
        <Confirm title="Cancel this loan?" confirmLabel="Cancel the loan" busy={act.busy} error={act.error} onCancel={() => setCancel(null)} onConfirm={async () => { const ok = await act.run(async () => { await request("POST", `/v1/payroll/loans/${cancel.id}/cancel`, {}); return true; }); if (ok) { setCancel(null); loans.reload(); } }}>
          <p>Installments that have not been taken yet stop being deducted. Installments already taken in a locked run stay as they are.</p>
        </Confirm>
      ) : null}
    </PayrollFrame>
  );
}

function LoanDialog({ people, onClose, onSaved }: { people: Array<{ id: string; employeeNo: string; firstName: string; lastName: string }>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ emp: "", description: "", principal: "", n: "", firstDue: "" });
  const act = useAction();
  return (
    <Dialog title="Add loan" onClose={onClose}>
      <Form label="Add loan" onSubmit={async () => { const r = await act.run(() => request("POST", "/v1/payroll/loans", { employeeId: f.emp, description: f.description.trim(), principal: f.principal.trim(), installments: Number(f.n), firstDue: f.firstDue })); if (r !== undefined) onSaved(); }}>
        <EmployeePicker value={f.emp} onChange={(v) => setF({ ...f, emp: v })} people={people} />
        <TextField label="Description" value={f.description} onChange={(v) => setF({ ...f, description: v })} required autoComplete="off" />
        <TextField label="Amount borrowed" value={f.principal} onChange={(v) => setF({ ...f, principal: v })} inputMode="decimal" required hint="Pesos, like 3000.00" />
        <TextField label="Number of installments" value={f.n} onChange={(v) => setF({ ...f, n: v })} inputMode="numeric" required />
        <TextField label="First due date" type="date" value={f.firstDue} onChange={(v) => setF({ ...f, firstDue: v })} required />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.emp || !f.description.trim() || !f.principal.trim() || !f.n || !f.firstDue}>
            Add loan
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

export function AdjustmentsPage({ me }: { me: Me }) {
  const canPrepare = me.permissions.includes("payroll.prepare");
  const adj = useLoad(() => request<{ items: Adjustment[] }>("GET", "/v1/payroll/adjustments"), []);
  const people = usePeople();
  const [adding, setAdding] = useState(false);
  const [cancel, setCancel] = useState<Adjustment | null>(null);
  const act = useAction();
  return (
    <PayrollFrame me={me}>
      <div className="page-head">
        <PageHeading info={<p>One-off amounts added to or taken from a person's pay in the next run that covers their date. Each one needs a reason.</p>}>Adjustments</PageHeading>
        {canPrepare ? <AddButton label="Add adjustment" onClick={() => setAdding(true)} /> : null}
      </div>
      {adj.loading ? <Loading what="adjustments" /> : <ErrorNote error={adj.error} />}
      {adj.data ? (
        <DataTable caption="Pay adjustments">
          <thead>
            <tr>
              <th scope="col">Employee</th>
              <th scope="col">Description</th>
              <th scope="col">Amount</th>
              <th scope="col">Date</th>
              <th scope="col">Reason</th>
              <th scope="col">Status</th>
              {canPrepare ? <th scope="col">Actions</th> : null}
            </tr>
          </thead>
          <tbody>
            {adj.data.items.length === 0 ? (
              <tr>
                <td colSpan={canPrepare ? 7 : 6}>No adjustments.</td>
              </tr>
            ) : (
              adj.data.items.map((a) => (
                <tr key={a.id}>
                  <th scope="row">{people.nameOf(a.employeeId) || "Employee"}</th>
                  <td>{a.description}</td>
                  <td>{peso(a.amount)}</td>
                  <td>{fmtDate(a.effectiveDate)}</td>
                  <td>{a.reason}</td>
                  <td><StatusPill status={a.status} /></td>
                  {canPrepare ? (
                    <td>
                      {a.status === "pending" ? (
                        <IconAction icon="x" tip="Cancel" label={`Cancel adjustment: ${a.description}`} onClick={() => setCancel(a)} />
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      {adding ? <AdjustmentDialog people={people.list} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); adj.reload(); }} /> : null}
      {cancel ? (
        <Confirm title="Cancel this adjustment?" confirmLabel="Cancel the adjustment" busy={act.busy} error={act.error} onCancel={() => setCancel(null)} onConfirm={async () => { const ok = await act.run(async () => { await request("POST", `/v1/payroll/adjustments/${cancel.id}/cancel`, {}); return true; }); if (ok) { setCancel(null); adj.reload(); } }}>
          <p>It will not be included in any run. Keep it if it should still be paid.</p>
          <button type="button" onClick={() => setCancel(null)}>
            Keep it
          </button>
        </Confirm>
      ) : null}
    </PayrollFrame>
  );
}

function AdjustmentDialog({ people, onClose, onSaved }: { people: Array<{ id: string; employeeNo: string; firstName: string; lastName: string }>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ emp: "", description: "", amount: "", date: todayIso(), reason: "", taxable: true });
  const act = useAction();
  return (
    <Dialog title="Add adjustment" onClose={onClose}>
      <Form label="Add adjustment" onSubmit={async () => { const r = await act.run(() => request("POST", "/v1/payroll/adjustments", { employeeId: f.emp, description: f.description.trim(), amount: f.amount.trim(), effectiveDate: f.date, reason: f.reason.trim(), taxable: f.taxable })); if (r !== undefined) onSaved(); }}>
        <EmployeePicker value={f.emp} onChange={(v) => setF({ ...f, emp: v })} people={people} />
        <TextField label="Description" value={f.description} onChange={(v) => setF({ ...f, description: v })} required autoComplete="off" />
        <TextField label="Amount (use a minus sign for a deduction)" value={f.amount} onChange={(v) => setF({ ...f, amount: v })} inputMode="decimal" required />
        <TextField label="Effective date" type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} required />
        <label className="check">
          <input type="checkbox" checked={f.taxable} onChange={(e) => setF({ ...f, taxable: e.target.checked })} />
          Counts as taxable pay
        </label>
        <Field label="Reason" hint="Required. Kept with the adjustment.">
          {(p) => <textarea {...p} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} rows={2} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.emp || !f.description.trim() || !f.amount.trim() || !f.reason.trim()}>
            Add adjustment
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Opening year to date
// ---------------------------------------------------------------------------------------------------------------------

interface OpeningRow {
  employeeNo: string;
  taxYear: number;
  throughDate: string;
  taxableIncome: string;
  taxWithheld: string;
  basicEarned?: string | null;
  thirteenthPaid?: string | null;
  source: string;
}

export function OpeningYtdPage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("payroll.manage");
  const list = useLoad(() => request<{ items: OpeningRow[] }>("GET", `/v1/payroll/opening-ytd${qs({})}`), []);
  const [source, setSource] = useState("");
  const [csv, setCsv] = useState("");
  const [checked, setChecked] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [errors, setErrors] = useState<Array<{ row: number; employeeNo: string; message: string }>>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function downloadTemplate() {
    try {
      const t = await request<{ fileName: string; csv: string }>("GET", "/v1/payroll/opening-ytd/template");
      const url = URL.createObjectURL(new Blob([t.csv], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = t.fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setFailure(messageOf(e));
    }
  }

  async function run(dryRun: boolean) {
    setResult(null);
    setErrors([]);
    setFailure(null);
    setBusy(true);
    try {
      // the server reads the file (D336): commas or semicolons, quoted amounts, the optional 13th month columns
      const r = await request<{ rows: number; created: number; replaced: number }>("POST", "/v1/payroll/opening-ytd/import-csv", { source: source.trim(), dryRun, csv });
      setResult(dryRun ? `The check found no problems: ${r.rows} rows would be loaded (${r.created} new, ${r.replaced} replacing earlier figures).` : `Loaded ${r.rows} rows (${r.created} new, ${r.replaced} replaced).`);
      setChecked(dryRun ? csv + "|" + source : null);
      if (!dryRun) list.reload();
    } catch (e) {
      setChecked(null);
      setFailure(messageOf(e));
      if (e instanceof ApiError && e.details && typeof e.details === "object" && "errors" in e.details) setErrors((e.details as { errors: Array<{ row: number; employeeNo: string; message: string }> }).errors);
    } finally {
      setBusy(false);
    }
  }

  return (
    <PayrollFrame me={me}>
      <PageHeading
        info={
          <p>
            For a company that starts part-way through a year: the taxable income and tax already withheld by the previous payroll, up to the last day it covers. Annualised withholding then starts from the right place. A person's figures can be replaced until they have a locked run in that year, and not after.
          </p>
        }
      >
        Opening year to date
      </PageHeading>
      <Card title="Loaded figures">
        {list.loading ? <Loading what="the figures" /> : <ErrorNote error={list.error} />}
        {list.data ? (
          <DataTable caption="Opening year-to-date figures that are loaded">
            <thead>
              <tr>
                <th scope="col">Employee number</th>
                <th scope="col">Tax year</th>
                <th scope="col">Through</th>
                <th scope="col">Taxable income</th>
                <th scope="col">Tax withheld</th>
                <th scope="col">Basic salary earned</th>
                <th scope="col">13th month paid</th>
                <th scope="col">Source</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.length === 0 ? (
                <tr>
                  <td colSpan={8}>Nothing has been loaded.</td>
                </tr>
              ) : (
                list.data.items.map((o) => (
                  <tr key={`${o.employeeNo}-${o.taxYear}`}>
                    <th scope="row">{o.employeeNo}</th>
                    <td>{o.taxYear}</td>
                    <td>{fmtDate(o.throughDate)}</td>
                    <td>{peso(o.taxableIncome)}</td>
                    <td>{peso(o.taxWithheld)}</td>
                    <td>{o.basicEarned ? peso(o.basicEarned) : "Not given"}</td>
                    <td>{o.thirteenthPaid ? peso(o.thirteenthPaid) : "Not given"}</td>
                    <td>{o.source}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      {canManage ? (
        <Card title="Load figures" info={<p>Taxable income means taxable earnings less the deductions taken before tax (such as employee contributions). Ask the payroll specialist what the previous provider's register includes before loading real figures.</p>}>
          <Form label="Load opening figures" onSubmit={() => run(false)}>
            <TextField label="Source of the figures" value={source} onChange={(v) => { setSource(v); setChecked(null); }} required hint="Where they came from, for example the previous provider's register for January to December 2024" />
            <Field label="CSV file" hint="A file saved from a spreadsheet, in the template's columns. Or paste the rows below.">
              {(p) => (
                <input
                  {...p}
                  type="file"
                  accept=".csv,text/csv,text/plain"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    void file.text().then((t) => { setCsv(t); setChecked(null); setResult(null); });
                  }}
                />
              )}
            </Field>
            <Field label="Rows (CSV)" hint="First line: employee_no,tax_year,through_date,taxable_income,tax_withheld, then optionally basic_earned,thirteenth_paid (for 13th month pay when the company starts mid-year)">
              {(p) => <textarea {...p} rows={6} value={csv} onChange={(e) => { setCsv(e.target.value); setChecked(null); setResult(null); }} />}
            </Field>
            <p>
              <button type="button" className="link" onClick={() => void downloadTemplate()}>
                Download the template
              </button>
            </p>
            <ErrorNote error={failure} />
            {result ? <p role="status">{result}</p> : null}
            {errors.length > 0 ? (
              <DataTable caption="Rows that cannot be loaded">
                <thead>
                  <tr>
                    <th scope="col">Row</th>
                    <th scope="col">Employee number</th>
                    <th scope="col">Problem</th>
                  </tr>
                </thead>
                <tbody>
                  {errors.map((x) => (
                    <tr key={x.row}>
                      <td>Row {x.row + 1}</td>
                      <td>{x.employeeNo}</td>
                      <td>{x.message}</td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            ) : null}
            <div className="row">
              <button type="button" onClick={() => void run(true)} disabled={busy || !csv.trim() || !source.trim()}>
                Check the figures (dry run)
              </button>
              <button type="submit" className="primary" disabled={busy || checked !== csv + "|" + source}>
                Load the figures
              </button>
            </div>
          </Form>
        </Card>
      ) : null}
    </PayrollFrame>
  );
}
