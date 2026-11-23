import { useState } from "react";
import { View } from "react-native";
import type { Me } from "../lib/access";
import { ApiError, download, messageOf, request, type PayGroup, type Run } from "../lib/api";
import { fmtDate, peso, statusLabel, todayIso } from "../lib/format";
import { Badge, Button, Card, Check, Confirm, DateField, ErrorNote, Facts, FormSheet, Item, List, LoadState, Note, RowWrap, SelectField, statusTone, T, TextField, useAction, useLoad, IconButton } from "../ui/kit";
import { Intro } from "../ui/intro";
import { EmployeePicker, usePeople, type PersonLite } from "../ui/shared";
import { pickCsv } from "./org";
import { extOf, PayBody } from "./payroll";

// Payroll set-up and outputs: pay groups and members, components, loans, adjustments, opening year-to-date, statutory and bank outputs,
// journal accounts and bank layouts, and the parallel run.

export function GroupsScreen({ me }: { me: Me }) {
  const canManage = me.permissions.includes("payroll.manage");
  const groups = useLoad(() => request<{ items: PayGroup[] }>("GET", "/v1/payroll/groups"), []);
  const people = usePeople();
  const [adding, setAdding] = useState(false);
  const [gid, setGid] = useState("");
  const members = useLoad(() => (gid ? request<{ items: Array<{ id: string; employeeId: string; effectiveFrom: string; effectiveTo: string | null }> }>("GET", `/v1/payroll/groups/${gid}/members`) : Promise.resolve(null)), [gid]);
  const [m, setM] = useState({ emp: "", from: todayIso() });
  const act = useAction();
  return (
    <PayBody>
      <Card title="Pay groups" right={canManage ? <Button small icon="add" label="Add" onPress={() => setAdding(true)} /> : null}>
        <LoadState l={groups} what="pay groups" empty="No pay groups yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {groups.data?.items.map((g) => (
            <Item key={g.id} title={`${g.name} (${g.code})`} sub={`${g.frequency === "monthly" ? "Monthly" : "Twice a month"} · ${g.hoursPerDay ?? ""} hours a day`} onPress={() => setGid(g.id)} />
          ))}
        </List>
      </Card>
      <Card title="Who is in a group">
        <SelectField label="Pay group" value={gid} onChange={setGid} options={(groups.data?.items ?? []).map((g) => ({ value: g.id, label: `${g.name} (${g.code})` }))} empty="Choose a pay group" />
        {gid ? <LoadState l={members} what="members" empty="No members yet." isEmpty={(d) => !d || d.items.length === 0} /> : null}
        <List>
          {members.data?.items.map((x) => (
            <Item key={x.id} title={people.nameOf(x.employeeId) || "Employee"} sub={`${fmtDate(x.effectiveFrom)} to ${x.effectiveTo ? fmtDate(x.effectiveTo) : "now"}`} />
          ))}
        </List>
        {gid && canManage ? (
          <>
            <T v="h3">Add a member</T>
            <EmployeePicker label="Employee to add" value={m.emp} onChange={(v) => setM({ ...m, emp: v })} people={people.list} />
            <DateField label="Member from" value={m.from} onChange={(v) => setM({ ...m, from: v })} />
            <ErrorNote error={act.error} />
            <Note message={act.done} />
            <Button kind="primary" label="Add member" busy={act.busy} disabled={!m.emp} onPress={async () => { if (await act.run(() => request("POST", `/v1/payroll/groups/${gid}/members`, { employeeId: m.emp, effectiveFrom: m.from }), "Member added.")) members.reload(); }} />
          </>
        ) : null}
      </Card>
      {adding ? <GroupSheet onClose={() => setAdding(false)} onSaved={() => { setAdding(false); groups.reload(); }} /> : null}
    </PayBody>
  );
}

function GroupSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", name: "", frequency: "semi_monthly", hours: "8" });
  const act = useAction();
  return (
    <FormSheet title="Add pay group" submit="Add pay group" busy={act.busy} error={act.error} disabled={!f.code.trim() || !f.name.trim()} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", "/v1/payroll/groups", { code: f.code.trim().toUpperCase(), name: f.name.trim(), frequency: f.frequency, hoursPerDay: f.hours.trim() }))) onSaved(); }}>
      <TextField label="Code" hint="Capital letters and digits" value={f.code} onChange={(v) => setF({ ...f, code: v })} autoCapitalize="characters" />
      <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} />
      <SelectField label="Pays" value={f.frequency} onChange={(v) => setF({ ...f, frequency: v })} options={[{ value: "semi_monthly", label: "Twice a month" }, { value: "monthly", label: "Once a month" }]} />
      <TextField label="Working hours in a day" value={f.hours} onChange={(v) => setF({ ...f, hours: v })} keyboard="decimal-pad" />
    </FormSheet>
  );
}

interface Component {
  id: string;
  code: string;
  name: string;
  kind: string;
  ruleKey: string | null;
  taxable: boolean;
  preTax: boolean;
  applyWhen: string;
  remitAgency: string | null;
}
export function ComponentsScreen({ me }: { me: Me }) {
  const canManage = me.permissions.includes("payroll.manage");
  const comps = useLoad(() => request<{ items: Component[] }>("GET", "/v1/payroll/components"), []);
  const [adding, setAdding] = useState(false);
  return (
    <PayBody>
      <Intro v="muted" text={"The parts of pay: allowances, deductions, contributions and tax. A component that gets its figure from a rule names the rule here; rules are published and verified elsewhere, never typed into this screen."} />
      <Card title="Pay components" right={canManage ? <Button small icon="add" label="Add" onPress={() => setAdding(true)} /> : null}>
        <LoadState l={comps} what="components" empty="No components yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {comps.data?.items.map((c) => (
            <Item key={c.id} title={`${c.name} (${c.code})`} sub={`${statusLabel(c.kind)} · ${c.ruleKey ?? "a fixed allowance"}`} lines={[c.applyWhen === "always" ? null : `Applies: ${statusLabel(c.applyWhen).toLowerCase()}`]} extra={<RowWrap gap={4}>{c.taxable ? <Badge text="Taxable" tone="info" /> : null}{c.preTax ? <Badge text="Before tax" /> : null}{c.remitAgency ? <Badge text={`Remitted to ${c.remitAgency.toUpperCase()}`} /> : null}</RowWrap>} />
          ))}
        </List>
      </Card>
      {adding ? <ComponentSheet onClose={() => setAdding(false)} onSaved={() => { setAdding(false); comps.reload(); }} /> : null}
    </PayBody>
  );
}

function ComponentSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const rules = useLoad(() => request<{ sets: Array<{ key: string; name: string }> }>("GET", "/v1/rules/sets"), []);
  const [f, setF] = useState({ code: "", name: "", kind: "earning", source: "allowance", ruleKey: "", taxable: true, preTax: false });
  const act = useAction();
  async function save() {
    const body: Record<string, unknown> = { code: f.code.trim().toUpperCase(), name: f.name.trim(), kind: f.kind, source: f.source, taxable: f.taxable, preTax: f.preTax };
    if (f.source === "rule") body["ruleKey"] = f.ruleKey;
    if (await act.run(() => request("POST", "/v1/payroll/components", body))) onSaved();
  }
  return (
    <FormSheet title="Add component" submit="Add component" busy={act.busy} error={act.error} disabled={!f.code.trim() || !f.name.trim() || (f.source === "rule" && !f.ruleKey)} onClose={onClose} onSubmit={() => void save()}>
      <TextField label="Code" hint="Capital letters and digits, like TRAVEL" value={f.code} onChange={(v) => setF({ ...f, code: v })} autoCapitalize="characters" />
      <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} />
      <SelectField label="Kind" value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: "earning", label: "Earning" }, { value: "deduction", label: "Deduction" }, { value: "employer_contribution", label: "Employer contribution" }, { value: "tax", label: "Tax" }]} />
      <SelectField label="Source" value={f.source} onChange={(v) => setF({ ...f, source: v })} options={[{ value: "allowance", label: "A fixed allowance set on the employee" }, { value: "rule", label: "A published rule" }]} />
      {f.source === "rule" ? <SelectField label="Rule" value={f.ruleKey} onChange={(v) => setF({ ...f, ruleKey: v })} options={(rules.data?.sets ?? []).map((s) => ({ value: s.key, label: s.key }))} empty="Choose a rule" /> : null}
      <Check label="Counts as taxable pay" value={f.taxable} onChange={(v) => setF({ ...f, taxable: v })} />
      <Check label="Taken off before tax" value={f.preTax} onChange={(v) => setF({ ...f, preTax: v })} />
    </FormSheet>
  );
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
export function LoansScreen({ me }: { me: Me }) {
  const canPrepare = me.permissions.includes("payroll.prepare");
  const loans = useLoad(() => request<{ items: Loan[] }>("GET", "/v1/payroll/loans"), []);
  const people = usePeople();
  const [adding, setAdding] = useState(false);
  const [cancel, setCancel] = useState<Loan | null>(null);
  const act = useAction();
  return (
    <PayBody>
      <Card title="Loans taken from pay" right={canPrepare ? <Button small icon="add" label="Add" onPress={() => setAdding(true)} /> : null}>
        <LoadState l={loans} what="loans" empty="No loans." isEmpty={(d) => d.items.length === 0} />
        <List>
          {loans.data?.items.map((l) => (
            <Item key={l.id} title={people.nameOf(l.employeeId) || "Employee"} sub={`${l.description} · ₱${peso(l.principal)}`} lines={[`${l.installments} installments from ${fmtDate(l.firstDue)}`]} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={l.status} tone={statusTone(l.status)} />{canPrepare && l.status === "active" ? <IconButton icon="close-circle-outline" label={`Cancel loan: ${l.description}`} onPress={() => setCancel(l)} /> : null}</View>} />
          ))}
        </List>
      </Card>
      {adding ? <LoanSheet people={people.list} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); loans.reload(); }} /> : null}
      {cancel ? (
        <Confirm danger title="Cancel this loan?" confirmLabel="Cancel the loan" busy={act.busy} error={act.error} onCancel={() => setCancel(null)} onConfirm={async () => { if (await act.run(() => request("POST", `/v1/payroll/loans/${cancel.id}/cancel`, {}))) { setCancel(null); loans.reload(); } }}>
          Installments that have not been taken yet stop being deducted. Installments already taken in a locked run stay as they are.
        </Confirm>
      ) : null}
    </PayBody>
  );
}

function LoanSheet({ people, onClose, onSaved }: { people: PersonLite[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ emp: "", description: "", principal: "", n: "", firstDue: "" });
  const act = useAction();
  return (
    <FormSheet title="Add loan" submit="Add loan" busy={act.busy} error={act.error} disabled={!f.emp || !f.description.trim() || !f.principal.trim() || !f.n || !f.firstDue} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", "/v1/payroll/loans", { employeeId: f.emp, description: f.description.trim(), principal: f.principal.trim(), installments: Number(f.n), firstDue: f.firstDue }))) onSaved(); }}>
      <EmployeePicker value={f.emp} onChange={(v) => setF({ ...f, emp: v })} people={people} />
      <TextField label="Description" value={f.description} onChange={(v) => setF({ ...f, description: v })} />
      <TextField label="Amount borrowed" hint="Pesos, like 3000.00" value={f.principal} onChange={(v) => setF({ ...f, principal: v })} keyboard="decimal-pad" />
      <TextField label="Number of installments" value={f.n} onChange={(v) => setF({ ...f, n: v.replace(/\D/g, "") })} keyboard="number-pad" />
      <DateField label="First due date" value={f.firstDue} onChange={(v) => setF({ ...f, firstDue: v })} />
    </FormSheet>
  );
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
export function AdjustmentsScreen({ me }: { me: Me }) {
  const canPrepare = me.permissions.includes("payroll.prepare");
  const adj = useLoad(() => request<{ items: Adjustment[] }>("GET", "/v1/payroll/adjustments"), []);
  const people = usePeople();
  const [adding, setAdding] = useState(false);
  const [cancel, setCancel] = useState<Adjustment | null>(null);
  const act = useAction();
  return (
    <PayBody>
      <T v="muted">One-off amounts added to or taken from a person's pay in the next run that covers their date. Each one needs a reason.</T>
      <Card title="Adjustments" right={canPrepare ? <Button small icon="add" label="Add" onPress={() => setAdding(true)} /> : null}>
        <LoadState l={adj} what="adjustments" empty="No adjustments." isEmpty={(d) => d.items.length === 0} />
        <List>
          {adj.data?.items.map((a) => (
            <Item key={a.id} title={people.nameOf(a.employeeId) || "Employee"} sub={`${a.description} · ₱${peso(a.amount)} · ${fmtDate(a.effectiveDate)}`} lines={[a.reason]} right={<View style={{ alignItems: "flex-end", gap: 6 }}><Badge text={a.status} tone={statusTone(a.status)} />{canPrepare && a.status === "pending" ? <IconButton icon="close-circle-outline" label={`Cancel adjustment: ${a.description}`} onPress={() => setCancel(a)} /> : null}</View>} />
          ))}
        </List>
      </Card>
      {adding ? <AdjustmentSheet people={people.list} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); adj.reload(); }} /> : null}
      {cancel ? (
        <Confirm danger title="Cancel this adjustment?" confirmLabel="Cancel the adjustment" busy={act.busy} error={act.error} onCancel={() => setCancel(null)} onConfirm={async () => { if (await act.run(() => request("POST", `/v1/payroll/adjustments/${cancel.id}/cancel`, {}))) { setCancel(null); adj.reload(); } }}>
          It will not be included in any run. Keep it if it should still be paid.
        </Confirm>
      ) : null}
    </PayBody>
  );
}

function AdjustmentSheet({ people, onClose, onSaved }: { people: PersonLite[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ emp: "", description: "", amount: "", date: todayIso(), reason: "", taxable: true });
  const act = useAction();
  return (
    <FormSheet title="Add adjustment" submit="Add adjustment" busy={act.busy} error={act.error} disabled={!f.emp || !f.description.trim() || !f.amount.trim() || !f.reason.trim()} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", "/v1/payroll/adjustments", { employeeId: f.emp, description: f.description.trim(), amount: f.amount.trim(), effectiveDate: f.date, reason: f.reason.trim(), taxable: f.taxable }))) onSaved(); }}>
      <EmployeePicker value={f.emp} onChange={(v) => setF({ ...f, emp: v })} people={people} />
      <TextField label="Description" value={f.description} onChange={(v) => setF({ ...f, description: v })} />
      <TextField label="Amount (use a minus sign for a deduction)" value={f.amount} onChange={(v) => setF({ ...f, amount: v })} keyboard="numbers-and-punctuation" />
      <DateField label="Effective date" value={f.date} onChange={(v) => setF({ ...f, date: v })} />
      <Check label="Counts as taxable pay" value={f.taxable} onChange={(v) => setF({ ...f, taxable: v })} />
      <TextField label="Reason" hint="Required. Kept with the adjustment." value={f.reason} onChange={(v) => setF({ ...f, reason: v })} multiline />
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Opening year to date
// ---------------------------------------------------------------------------------------------------------------------

function parseRows(text: string): { rows: Array<Record<string, unknown>>; problem: string | null } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const head = lines[0]?.split(",").map((h) => h.trim().toLowerCase());
  const want = ["employee_no", "tax_year", "through_date", "taxable_income", "tax_withheld"];
  if (!head || head.join(",") !== want.join(",")) return { rows: [], problem: `The first line must be: ${want.join(",")}` };
  const rows = lines.slice(1).map((l) => {
    const c = l.split(",").map((x) => x.trim());
    return { employeeNo: c[0] ?? "", taxYear: Number(c[1]), throughDate: c[2] ?? "", taxableIncome: c[3] ?? "", taxWithheld: c[4] ?? "" };
  });
  return { rows, problem: rows.length === 0 ? "There are no rows under the header." : null };
}

export function OpeningYtdScreen({ me }: { me: Me }) {
  const canManage = me.permissions.includes("payroll.manage");
  const list = useLoad(() => request<{ items: Array<{ employeeNo: string; taxYear: number; throughDate: string; taxableIncome: string; taxWithheld: string; source: string }> }>("GET", "/v1/payroll/opening-ytd"), []);
  const [source, setSource] = useState("");
  const [csv, setCsv] = useState("");
  const [checked, setChecked] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [errors, setErrors] = useState<Array<{ row: number; employeeNo: string; message: string }>>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(dryRun: boolean) {
    setResult(null);
    setErrors([]);
    setFailure(null);
    const parsed = parseRows(csv);
    if (parsed.problem) return setResult(parsed.problem);
    setBusy(true);
    try {
      const r = await request<{ rows: number; created: number; replaced: number }>("POST", "/v1/payroll/opening-ytd/import", { source: source.trim(), dryRun, rows: parsed.rows });
      setResult(dryRun ? `The check found no problems: ${r.rows} rows would be loaded (${r.created} new, ${r.replaced} replacing earlier figures).` : `Loaded ${r.rows} rows (${r.created} new, ${r.replaced} replaced).`);
      setChecked(dryRun ? `${csv}|${source}` : null);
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
    <PayBody>
      <Intro v="muted" text={"For a company that starts part-way through a year: the taxable income and tax already withheld by the previous payroll, up to the last day it covers. A person's figures can be replaced until they have a locked run in that year."} />
      <Card title="Loaded figures">
        <LoadState l={list} what="the figures" empty="Nothing has been loaded." isEmpty={(d) => d.items.length === 0} />
        <List>
          {list.data?.items.map((o) => (
            <Item key={`${o.employeeNo}-${o.taxYear}`} title={`${o.employeeNo} · ${o.taxYear}`} sub={`Through ${fmtDate(o.throughDate)} · taxable ₱${peso(o.taxableIncome)} · withheld ₱${peso(o.taxWithheld)}`} lines={[o.source]} />
          ))}
        </List>
      </Card>
      {canManage ? (
        <Card title="Load figures">
          <Intro v="small" text={"Taxable income means taxable earnings less the deductions taken before tax. Ask the payroll specialist what the previous provider's register includes before loading real figures."} />
          <TextField label="Source of the figures" hint="Where they came from, for example the previous provider's register for January to June" value={source} onChange={(v) => { setSource(v); setChecked(null); }} />
          <Button small icon="document-outline" label="Choose a CSV file" onPress={async () => { try { const t = await pickCsv(); if (t !== null) { setCsv(t); setChecked(null); } } catch (e) { setFailure(messageOf(e)); } }} />
          <TextField label="Rows (CSV)" hint="First line: employee_no,tax_year,through_date,taxable_income,tax_withheld" value={csv} onChange={(v) => { setCsv(v); setChecked(null); setResult(null); }} multiline rows={6} autoCapitalize="none" mono />
          <ErrorNote error={failure} />
          <Note message={result} />
          <List>
            {errors.map((x) => (
              <Item key={x.row} title={`Row ${x.row + 1} · ${x.employeeNo}`} sub={x.message} accent="danger" />
            ))}
          </List>
          <RowWrap>
            <Button label="Check (dry run)" busy={busy} disabled={!csv.trim() || !source.trim()} onPress={() => void run(true)} />
            <Button kind="primary" label="Load the figures" busy={busy} disabled={checked !== `${csv}|${source}`} onPress={() => void run(false)} />
          </RowWrap>
        </Card>
      ) : null}
    </PayBody>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Statutory and bank outputs
// ---------------------------------------------------------------------------------------------------------------------

interface OutputRow {
  id: string;
  label: string;
  contentType: string;
}
export function OutputsHubScreen({ me }: { me: Me }) {
  const canMake = me.permissions.includes("payroll.prepare") || me.permissions.includes("payroll.approve");
  const canManage = me.permissions.includes("payroll.manage");
  const maps = useLoad(() => request<{ items: Array<{ code: string; account: string; counterAccount?: string | null }> }>("GET", "/v1/payroll/journal-mappings"), []);
  const banks = useLoad(() => request<{ items: Array<{ code: string; name: string }> }>("GET", "/v1/payroll/bank-templates"), []);
  const [dialog, setDialog] = useState<null | "map" | "bank">(null);
  const [remit, setRemit] = useState({ agency: "sss", month: todayIso().slice(0, 7) });
  const [bir, setBir] = useState({ form: "1601C", period: todayIso().slice(0, 7) });
  const [made, setMade] = useState<OutputRow | null>(null);
  const act = useAction();
  return (
    <PayBody>
      <Card title="Remittance and tax data">
        <T v="small">Files made from the locked runs of a month, for the agencies. They are drafts for a person to check and send: nothing is sent from here.</T>
        {canMake ? (
          <>
            <T v="h3">Contributions for an agency</T>
            <SelectField label="Agency" value={remit.agency} onChange={(v) => setRemit({ ...remit, agency: v })} options={[{ value: "sss", label: "SSS" }, { value: "philhealth", label: "PhilHealth" }, { value: "pagibig", label: "Pag-IBIG" }]} />
            <DateField mode="month" label="Month" value={remit.month} onChange={(v) => setRemit({ ...remit, month: v })} />
            <Button kind="primary" label="Make remittance file" busy={act.busy} onPress={async () => { const r = await act.run(() => request<OutputRow>("POST", "/v1/payroll/remittance", remit)); if (r && typeof r === "object") setMade(r); }} />
            <T v="h3">Withholding tax data</T>
            <SelectField label="Form" value={bir.form} onChange={(v) => setBir({ ...bir, form: v })} options={[{ value: "1601C", label: "1601-C (monthly)" }, { value: "1604C", label: "1604-C (yearly)" }]} />
            <DateField mode="month" label={bir.form === "1601C" ? "Month" : "Year (the month's year is used)"} value={bir.period} onChange={(v) => setBir({ ...bir, period: v })} />
            <Button kind="primary" label="Make tax data file" busy={act.busy} onPress={async () => { const body = bir.form === "1601C" ? { form: "1601C", month: bir.period } : { form: "1604C", year: bir.period.slice(0, 4) }; const r = await act.run(() => request<OutputRow>("POST", "/v1/payroll/bir-data", body)); if (r && typeof r === "object") setMade(r); }} />
          </>
        ) : (
          <T>You can read payroll but not generate these files.</T>
        )}
        <ErrorNote error={act.error} />
        {made ? (
          <>
            <Note message={`Made: ${made.label}.`} />
            <Button icon="download-outline" label="Download" a11y={`Download ${made.label}`} onPress={() => void act.run(() => download(`/v1/payroll/outputs/${made.id}/download`, `${made.label}${extOf(made.contentType)}`))} />
          </>
        ) : null}
      </Card>
      <Card title="Journal accounts" right={canManage ? <Button small icon="add" label="Add" onPress={() => setDialog("map")} /> : null}>
        <T v="small">Which account each pay component posts to in the journal file. NET_PAY is the account that holds net pay owed to employees.</T>
        <LoadState l={maps} what="accounts" empty="No accounts set up yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {maps.data?.items.map((m) => (
            <Item key={m.code} title={m.code} sub={`Account ${m.account}${m.counterAccount ? ` · counter ${m.counterAccount}` : ""}`} />
          ))}
        </List>
      </Card>
      <Card title="Bank file layouts" right={canManage ? <Button small icon="add" label="Add" onPress={() => setDialog("bank")} /> : null}>
        <T v="small">A layout tells the system how a bank wants its file written. Layouts are supplied by the bank; there is no connection to any bank.</T>
        <LoadState l={banks} what="layouts" empty="No layouts yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {banks.data?.items.map((b) => (
            <Item key={b.code} title={b.name} sub={b.code} />
          ))}
        </List>
      </Card>
      {dialog === "map" ? <MappingSheet onClose={() => setDialog(null)} onSaved={() => { setDialog(null); maps.reload(); }} /> : null}
      {dialog === "bank" ? <BankSheet onClose={() => setDialog(null)} onSaved={() => { setDialog(null); banks.reload(); }} /> : null}
    </PayBody>
  );
}

function MappingSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", account: "", counter: "" });
  const act = useAction();
  return (
    <FormSheet title="Add journal account" submit="Save account" busy={act.busy} error={act.error} disabled={!f.code.trim() || !f.account.trim()} onClose={onClose} onSubmit={async () => { if (await act.run(() => request("POST", "/v1/payroll/journal-mappings", { code: f.code.trim().toUpperCase(), account: f.account.trim(), ...(f.counter.trim() ? { counterAccount: f.counter.trim() } : {}) }))) onSaved(); }}>
      <TextField label="Component code" hint="A pay component code, or NET_PAY" value={f.code} onChange={(v) => setF({ ...f, code: v })} autoCapitalize="characters" />
      <TextField label="Account" value={f.account} onChange={(v) => setF({ ...f, account: v })} />
      <TextField label="Counter account (employer contributions)" value={f.counter} onChange={(v) => setF({ ...f, counter: v })} />
    </FormSheet>
  );
}

function BankSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", name: "", layout: "" });
  const act = useAction();
  async function save() {
    let layout: unknown;
    try {
      layout = JSON.parse(f.layout);
    } catch {
      act.setError("The layout is not valid JSON.");
      return;
    }
    if (await act.run(() => request("POST", "/v1/payroll/bank-templates", { code: f.code.trim().toUpperCase(), name: f.name.trim(), layout }))) onSaved();
  }
  return (
    <FormSheet title="Add bank file layout" submit="Save layout" busy={act.busy} error={act.error} disabled={!f.code.trim() || !f.name.trim() || !f.layout.trim()} onClose={onClose} onSubmit={() => void save()}>
      <TextField label="Code" value={f.code} onChange={(v) => setF({ ...f, code: v })} autoCapitalize="characters" />
      <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} />
      <TextField label="Layout (JSON)" hint="As supplied for the bank. A layout with a mistake is refused with the reason." value={f.layout} onChange={(v) => setF({ ...f, layout: v })} multiline rows={8} autoCapitalize="none" mono />
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Parallel run
// ---------------------------------------------------------------------------------------------------------------------

interface ImportRow {
  id: string;
  label: string;
  periodStart: string;
  periodEnd: string;
  payGroupId: string;
}
const cell = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const keyLabel = (k: string) => statusLabel(k.replace(/([A-Z])/g, "_$1").toLowerCase());

/** Any list of flat objects as a list of fact cards. */
export function GenericRows({ rows }: { rows: Array<Record<string, unknown>> }) {
  if (rows.length === 0) return <T v="muted">Nothing to show.</T>;
  return (
    <List>
      {rows.map((r, i) => {
        const keys = Object.keys(r).filter((k) => k !== "id");
        return (
          <View key={String(r["id"] ?? i)} style={{ paddingVertical: 8 }}>
            <Facts rows={keys.map((k) => [keyLabel(k), cell(r[k])])} />
          </View>
        );
      })}
    </List>
  );
}

export function ParallelScreen({ me }: { me: Me }) {
  const canMake = me.permissions.includes("payroll.prepare") || me.permissions.includes("payroll.approve");
  const groups = useLoad(() => request<{ items: PayGroup[] }>("GET", "/v1/payroll/groups"), []);
  const imports = useLoad(() => request<{ items: ImportRow[] }>("GET", "/v1/payroll/parallel-imports"), []);
  const runs = useLoad(() => request<{ items: Run[] }>("GET", "/v1/payroll/runs"), []);
  const [f, setF] = useState({ group: "", start: "", end: "", label: "", csv: "" });
  const [cmp, setCmp] = useState<ImportRow | null>(null);
  const [runId, setRunId] = useState("");
  const [tol, setTol] = useState("");
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [conv, setConv] = useState("");
  const convergence = useLoad(() => (conv ? request<{ cycles: Array<Record<string, unknown>> }>("GET", `/v1/payroll/groups/${conv}/convergence`) : Promise.resolve(null)), [conv]);
  const add = useAction();
  const compare = useAction();
  const groupOpts = (groups.data?.items ?? []).map((g) => ({ value: g.id, label: `${g.name} (${g.code})` }));
  const matching = (runs.data?.items ?? []).filter((r) => cmp && r.payGroupId === cmp.payGroupId && r.periodStart === cmp.periodStart && r.periodEnd === cmp.periodEnd && !["draft", "voided"].includes(r.status));
  const arrays = result ? Object.entries(result).filter(([, v]) => Array.isArray(v) && (v as unknown[]).length > 0 && typeof (v as unknown[])[0] === "object") : [];
  const scalars = result ? Object.entries(result).filter(([, v]) => !Array.isArray(v) && typeof v !== "object") : [];
  return (
    <PayBody>
      <Intro v="muted" text={"While the old payroll is still the real one, the same people are worked out here and the two results compared. Go-live waits until the differences are explained and within tolerance for consecutive cycles."} />
      {canMake ? (
        <Card title="Import the old provider's results">
          <SelectField label="Pay group" value={f.group} onChange={(v) => setF({ ...f, group: v })} options={groupOpts} empty="Choose a pay group" />
          <DateField label="Period starts" value={f.start} onChange={(v) => setF({ ...f, start: v })} />
          <DateField label="Period ends" value={f.end} onChange={(v) => setF({ ...f, end: v })} />
          <TextField label="Label" hint="For example: Old provider, March first half" value={f.label} onChange={(v) => setF({ ...f, label: v })} />
          <Button small icon="document-outline" label="Choose a CSV file" onPress={() => void add.run(async () => { const t = await pickCsv(); if (t !== null) setF((s) => ({ ...s, csv: t })); })} />
          <TextField label="Their results (CSV)" hint="First line: employee_no,component_code,amount (use the code NET for net pay)" value={f.csv} onChange={(v) => setF({ ...f, csv: v })} multiline rows={5} autoCapitalize="none" mono />
          <ErrorNote error={add.error} />
          <Note message={add.done} />
          <Button kind="primary" label="Import their results" busy={add.busy} disabled={!f.group || !f.start || !f.end || !f.label.trim() || !f.csv.trim()} onPress={async () => { if (await add.run(() => request("POST", "/v1/payroll/parallel-imports", { payGroupId: f.group, periodStart: f.start, periodEnd: f.end, label: f.label.trim(), csv: f.csv }), "Imported.")) { setF({ ...f, csv: "", label: "" }); imports.reload(); } }} />
        </Card>
      ) : null}
      <Card title="Imports">
        <LoadState l={imports} what="imports" empty="Nothing imported yet." isEmpty={(d) => d.items.length === 0} />
        <List>
          {imports.data?.items.map((i) => (
            <Item key={i.id} title={i.label} sub={`${fmtDate(i.periodStart)} to ${fmtDate(i.periodEnd)} · ${groups.data?.items.find((g) => g.id === i.payGroupId)?.code ?? ""}`} right={canMake ? <Button small label="Compare…" a11y={`Compare ${i.label} with a run`} onPress={() => { setCmp(i); setRunId(""); setTol(""); compare.clear(); }} /> : null} />
          ))}
        </List>
      </Card>
      {result ? (
        <Card title="Comparison">
          <Facts rows={scalars.map(([k, v]) => [keyLabel(k), cell(v)])} />
          {arrays.map(([k, v]) => (
            <View key={k} style={{ gap: 6 }}>
              <T v="label">{statusLabel(k)}</T>
              <GenericRows rows={v as Array<Record<string, unknown>>} />
            </View>
          ))}
        </Card>
      ) : null}
      <Card title="Cycles and convergence">
        <SelectField label="Pay group to look at" value={conv} onChange={setConv} options={groupOpts} empty="Choose a pay group" />
        {conv && convergence.data ? <GenericRows rows={convergence.data.cycles} /> : null}
      </Card>
      {cmp ? (
        <FormSheet title={`Compare: ${cmp.label}`} submit="Compare" busy={compare.busy} error={compare.error} disabled={!runId} onClose={() => setCmp(null)} onSubmit={async () => { const r = await compare.run(() => request<Record<string, unknown>>("POST", `/v1/payroll/parallel-imports/${cmp.id}/compare`, { runId, ...(tol.trim() ? { tolerance: tol.trim() } : {}) })); if (r && typeof r === "object") { setResult(r); setCmp(null); convergence.reload(); } }}>
          <SelectField label="Run to compare with" hint="Only runs for the same pay group and period that have been worked out are offered." value={runId} onChange={setRunId} options={matching.map((r) => ({ value: r.id, label: `${fmtDate(r.periodStart)} to ${fmtDate(r.periodEnd)} (${statusLabel(r.status)})` }))} empty="Choose a run" />
          <TextField label="Tolerance in pesos (optional)" hint="Differences up to this are accepted. Default 1.00." value={tol} onChange={setTol} keyboard="decimal-pad" />
        </FormSheet>
      ) : null}
    </PayBody>
  );
}
