import { useState } from "react";
import { download, request, type Me } from "../api";
import { Dialog, Form, SelectField, TextField, statusLabel, useAction, AddButton } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, Status, todayIso, useLoad } from "../ui";
import { PayrollFrame, type Run } from "./payroll";

// 13b-3: statutory data files (remittance and BIR), bank file layouts, journal accounts, and the parallel run (import the old provider's
// results, compare them with a run, and watch the cycles converge).

interface OutputRow {
  id: string;
  label: string;
  contentType: string;
  kind: string;
}
const ext = (t: string) => (t === "application/pdf" ? ".pdf" : t === "text/csv" ? ".csv" : ".txt");

/** A flat object's values for a table cell. Amounts stay the exact text the API gave. */
const cell = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Any list of flat objects as a table, headed by the keys of the first row. */
export function GenericTable({ caption, rows }: { caption: string; rows: Array<Record<string, unknown>> }) {
  const keys = rows[0] ? Object.keys(rows[0]).filter((k) => k !== "id") : [];
  return (
    <DataTable caption={caption}>
      <thead>
        <tr>
          {keys.map((k) => (
            <th key={k} scope="col">
              {statusLabel(k.replace(/([A-Z])/g, " $1").toLowerCase().replace(/ /g, "_"))}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={Math.max(1, keys.length)}>Nothing to show.</td>
          </tr>
        ) : (
          rows.map((r, i) => (
            <tr key={String(r["id"] ?? i)}>
              {keys.map((k, j) => (j === 0 ? <th key={k} scope="row">{cell(r[k])}</th> : <td key={k}>{cell(r[k])}</td>))}
            </tr>
          ))
        )}
      </tbody>
    </DataTable>
  );
}

export function OutputsHubPage({ me }: { me: Me }) {
  const canMake = me.permissions.includes("payroll.prepare") || me.permissions.includes("payroll.approve");
  const canManage = me.permissions.includes("payroll.manage");
  const maps = useLoad(() => request<{ items: Array<{ code: string; account: string; counterAccount?: string | null }> }>("GET", "/v1/payroll/journal-mappings"), []);
  const banks = useLoad(() => request<{ items: Array<{ code: string; name: string }> }>("GET", "/v1/payroll/bank-templates"), []);
  const [dialog, setDialog] = useState<null | "map" | "bank">(null);
  const [remit, setRemit] = useState({ agency: "sss", month: todayIso().slice(0, 7), layoutCode: "" });
  const layouts = useLoad(() => request<{ items: RemitLayoutRow[] }>("GET", "/v1/payroll/remittance-layouts"), []);
  const [layoutDialog, setLayoutDialog] = useState(false);
  const [bir, setBir] = useState({ form: "1601C", period: todayIso().slice(0, 7) });
  const [made, setMade] = useState<OutputRow | null>(null);
  const act = useAction();

  return (
    <PayrollFrame me={me}>
      <PageHeading>Statutory and bank outputs</PageHeading>
      <Card title="Remittance and tax data">
        <p className="muted">Files made from the locked runs of a month, for the agencies. They are drafts for a person to check and send: nothing is sent from here.</p>
        {canMake ? (
          <div className="grid">
            <Form
              label="Remittance data"
              onSubmit={async () => {
                const r = await act.run(() => request<OutputRow>("POST", "/v1/payroll/remittance", { agency: remit.agency, month: remit.month, ...(remit.layoutCode ? { layoutCode: remit.layoutCode } : {}) }));
                if (r) setMade(r);
              }}
            >
              <h3>Contributions for an agency</h3>
              <SelectField label="Agency" value={remit.agency} onChange={(v) => setRemit({ ...remit, agency: v, layoutCode: "" })} options={AGENCIES} />
              <SelectField label="Layout" value={remit.layoutCode} onChange={(v) => setRemit({ ...remit, layoutCode: v })} options={(layouts.data?.items ?? []).filter((l) => l.agency === remit.agency && l.active).map((l) => ({ value: l.code, label: `${l.name} (${l.code})` }))} empty="Plain data file (all columns)" />
              <TextField label="Month" type="month" value={remit.month} onChange={(v) => setRemit({ ...remit, month: v })} required />
              <button type="submit" className="primary" disabled={act.busy}>
                Make remittance file
              </button>
            </Form>
            <Form
              label="Tax return data"
              onSubmit={async () => {
                const body = bir.form === "1601C" ? { form: "1601C", month: bir.period } : { form: "1604C", year: bir.period.slice(0, 4) };
                const r = await act.run(() => request<OutputRow>("POST", "/v1/payroll/bir-data", body));
                if (r) setMade(r);
              }}
            >
              <h3>Withholding tax data</h3>
              <SelectField label="Form" value={bir.form} onChange={(v) => setBir({ ...bir, form: v })} options={[{ value: "1601C", label: "1601-C (monthly)" }, { value: "1604C", label: "1604-C (yearly)" }]} />
              <TextField label={bir.form === "1601C" ? "Month" : "Year (the month's year is used)"} type="month" value={bir.period} onChange={(v) => setBir({ ...bir, period: v })} required />
              <button type="submit" className="primary" disabled={act.busy}>
                Make tax data file
              </button>
            </Form>
          </div>
        ) : (
          <p>You can read payroll but not generate these files.</p>
        )}
        <ErrorNote error={act.error} />
        {made ? (
          <p role="status">
            Made: {made.label}.{" "}
            <button type="button" aria-label={`Download ${made.label}`} onClick={() => void act.run(() => download(`/v1/payroll/outputs/${made.id}/download`, `${made.label.replace(/[^A-Za-z0-9._-]+/g, "_")}${ext(made.contentType)}`))}>
              Download
            </button>
          </p>
        ) : null}
      </Card>

      <Card
        title="Remittance layouts"
        info={<p>Describe an agency's file the way the agency asks for it today: the columns in order, the separator, header and total rows, and how dates are written. The remittance file is then made in that layout. Change it whenever the agency changes its format.</p>}
        action={canManage ? <AddButton label="Add remittance layout" onClick={() => setLayoutDialog(true)} /> : null}
      >
        {layouts.loading ? <Loading what="layouts" /> : <ErrorNote error={layouts.error} />}
        {layouts.data ? (
          <DataTable caption="Saved remittance layouts">
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Agency</th>
                <th scope="col">Columns</th>
              </tr>
            </thead>
            <tbody>
              {layouts.data.items.length === 0 ? (
                <tr>
                  <td colSpan={4}>No layouts yet: remittance files are plain data files.</td>
                </tr>
              ) : (
                layouts.data.items.map((l) => (
                  <tr key={l.id}>
                    <th scope="row">{l.code}</th>
                    <td>{l.name}</td>
                    <td>{AGENCIES.find((a) => a.value === l.agency)?.label ?? l.agency}</td>
                    <td>{l.layout.columns.map((c) => c.header || ("field" in c ? c.field : "text")).join(" | ")}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      {layoutDialog ? <RemitLayoutDialog onClose={() => setLayoutDialog(false)} onSaved={() => { setLayoutDialog(false); layouts.reload(); }} /> : null}

      <Card title="Journal accounts" info={<p>Which account each pay component posts to in the journal file. The code NET_PAY is the account that holds net pay owed to employees.</p>} action={canManage ? <AddButton label="Add journal account" onClick={() => setDialog("map")} /> : null}>
        {maps.loading ? <Loading what="accounts" /> : <ErrorNote error={maps.error} />}
        {maps.data ? (
          <DataTable caption="Journal account mapping">
            <thead>
              <tr>
                <th scope="col">Component code</th>
                <th scope="col">Account</th>
                <th scope="col">Counter account</th>
              </tr>
            </thead>
            <tbody>
              {maps.data.items.length === 0 ? (
                <tr>
                  <td colSpan={3}>No accounts set up yet.</td>
                </tr>
              ) : (
                maps.data.items.map((m) => (
                  <tr key={m.code}>
                    <th scope="row">{m.code}</th>
                    <td>{m.account}</td>
                    <td>{m.counterAccount ?? ""}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      <Card title="Bank file layouts" info={<p>A layout tells the system how a bank wants its file written. Layouts are supplied by the bank; there is no connection to any bank.</p>} action={canManage ? <AddButton label="Add bank file layout" onClick={() => setDialog("bank")} /> : null}>
        {banks.loading ? <Loading what="layouts" /> : <ErrorNote error={banks.error} />}
        {banks.data ? (
          <DataTable caption="Bank file layouts on file">
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
              </tr>
            </thead>
            <tbody>
              {banks.data.items.length === 0 ? (
                <tr>
                  <td colSpan={2}>No layouts yet.</td>
                </tr>
              ) : (
                banks.data.items.map((b) => (
                  <tr key={b.code}>
                    <td>{b.code}</td>
                    <th scope="row">{b.name}</th>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      {dialog === "map" ? <MappingDialog onClose={() => setDialog(null)} onSaved={() => { setDialog(null); maps.reload(); }} /> : null}
      {dialog === "bank" ? <BankDialog onClose={() => setDialog(null)} onSaved={() => { setDialog(null); banks.reload(); }} /> : null}
    </PayrollFrame>
  );
}

function MappingDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", account: "", counter: "" });
  const act = useAction();
  return (
    <Dialog title="Add journal account" onClose={onClose}>
      <Form label="Add journal account" onSubmit={async () => { const r = await act.run(() => request("POST", "/v1/payroll/journal-mappings", { code: f.code.trim().toUpperCase(), account: f.account.trim(), ...(f.counter.trim() ? { counterAccount: f.counter.trim() } : {}) })); if (r !== undefined) onSaved(); }}>
        <TextField label="Component code" value={f.code} onChange={(v) => setF({ ...f, code: v })} required hint="A pay component code, or NET_PAY" autoComplete="off" />
        <TextField label="Account" value={f.account} onChange={(v) => setF({ ...f, account: v })} required autoComplete="off" />
        <TextField label="Counter account (employer contributions)" value={f.counter} onChange={(v) => setF({ ...f, counter: v })} autoComplete="off" />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.code.trim() || !f.account.trim()}>
            Save account
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function BankDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", name: "", layout: "" });
  const act = useAction();
  async function save() {
    let layout: unknown;
    try {
      layout = JSON.parse(f.layout);
    } catch {
      await act.run(async () => { throw new Error("The layout is not valid JSON."); });
      return;
    }
    const r = await act.run(() => request("POST", "/v1/payroll/bank-templates", { code: f.code.trim().toUpperCase(), name: f.name.trim(), layout }));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title="Add bank file layout" onClose={onClose}>
      <Form label="Add bank file layout" onSubmit={save}>
        <TextField label="Code" value={f.code} onChange={(v) => setF({ ...f, code: v })} required autoComplete="off" />
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        <Field label="Layout (JSON)" hint="As supplied for the bank. It is checked when you save; a layout with a mistake is refused with the reason.">
          {(p) => <textarea {...p} rows={8} value={f.layout} onChange={(e) => setF({ ...f, layout: e.target.value })} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.code.trim() || !f.name.trim() || !f.layout.trim()}>
            Save layout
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
// Parallel run
// ---------------------------------------------------------------------------------------------------------------------

interface ImportRow {
  id: string;
  label: string;
  periodStart: string;
  periodEnd: string;
  payGroupId: string;
  [k: string]: unknown;
}

export function ParallelPage({ me }: { me: Me }) {
  const canMake = me.permissions.includes("payroll.prepare") || me.permissions.includes("payroll.approve");
  const groups = useLoad(() => request<{ items: Array<{ id: string; code: string; name: string }> }>("GET", "/v1/payroll/groups"), []);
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

  async function importIt() {
    const r = await add.run(() => request("POST", "/v1/payroll/parallel-imports", { payGroupId: f.group, periodStart: f.start, periodEnd: f.end, label: f.label.trim(), csv: f.csv }), "Imported.");
    if (r !== undefined) {
      setF({ ...f, csv: "", label: "" });
      imports.reload();
    }
  }
  async function doCompare() {
    if (!cmp) return;
    const r = await compare.run(() => request<Record<string, unknown>>("POST", `/v1/payroll/parallel-imports/${cmp.id}/compare`, { runId, ...(tol.trim() ? { tolerance: tol.trim() } : {}) }));
    if (r) {
      setResult(r);
      setCmp(null);
      convergence.reload();
    }
  }
  const matching = (runs.data?.items ?? []).filter((r) => cmp && r.payGroupId === cmp.payGroupId && r.periodStart === cmp.periodStart && r.periodEnd === cmp.periodEnd && !["draft", "voided"].includes(r.status));
  const arrays = result ? Object.entries(result).filter(([, v]) => Array.isArray(v) && (v as unknown[]).length > 0 && typeof (v as unknown[])[0] === "object") : [];
  const scalars = result ? Object.entries(result).filter(([, v]) => !Array.isArray(v) && typeof v !== "object") : [];

  return (
    <PayrollFrame me={me}>
      <PageHeading
        info={
          <p>
            While the old payroll is still the real one, the same people are worked out here and the two results are compared. Go-live waits until the differences are explained and within tolerance for consecutive cycles.
          </p>
        }
      >
        Parallel run
      </PageHeading>
      {canMake ? (
        <Card title="Import the old provider's results">
          <Form label="Import the old provider's results" onSubmit={importIt}>
            <SelectField label="Pay group" value={f.group} onChange={(v) => setF({ ...f, group: v })} options={(groups.data?.items ?? []).map((g) => ({ value: g.id, label: `${g.name} (${g.code})` }))} empty="Choose a pay group" />
            <div className="row top">
              <TextField label="Period starts" type="date" value={f.start} onChange={(v) => setF({ ...f, start: v })} required />
              <TextField label="Period ends" type="date" value={f.end} onChange={(v) => setF({ ...f, end: v })} required />
            </div>
            <TextField label="Label" value={f.label} onChange={(v) => setF({ ...f, label: v })} required hint="For example: Old provider, March first half" />
            <Field label="Their results (CSV)" hint="First line: employee_no,component_code,amount (use the code NET for net pay)">
              {(p) => <textarea {...p} rows={5} value={f.csv} onChange={(e) => setF({ ...f, csv: e.target.value })} />}
            </Field>
            <ErrorNote error={add.error} />
            <Status message={add.done} />
            <button type="submit" className="primary" disabled={add.busy || !f.group || !f.start || !f.end || !f.label.trim() || !f.csv.trim()}>
              Import their results
            </button>
          </Form>
        </Card>
      ) : null}
      {/* the imports and the cycles compared so far side by side (D291) */}
      <div className="pair-row">
      <Card title="Imports">
        {imports.loading ? <Loading what="imports" /> : <ErrorNote error={imports.error} />}
        {imports.data ? (
          <DataTable caption="Imported results of the old payroll">
            <thead>
              <tr>
                <th scope="col">Label</th>
                <th scope="col">Period</th>
                <th scope="col">Pay group</th>
                {canMake ? <th scope="col">Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {imports.data.items.length === 0 ? (
                <tr>
                  <td colSpan={canMake ? 4 : 3}>Nothing imported yet.</td>
                </tr>
              ) : (
                imports.data.items.map((i) => (
                  <tr key={i.id}>
                    <th scope="row">{i.label}</th>
                    <td>
                      {fmtDate(i.periodStart)} to {fmtDate(i.periodEnd)}
                    </td>
                    <td>{groups.data?.items.find((g) => g.id === i.payGroupId)?.code ?? ""}</td>
                    {canMake ? (
                      <td>
                        <button type="button" onClick={() => { setCmp(i); setRunId(""); setTol(""); compare.clear(); }} aria-label={`Compare ${i.label} with a run`}>
                          Compare…
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      <Card title="Cycles and convergence">
        <SelectField label="Pay group to look at" value={conv} onChange={setConv} options={(groups.data?.items ?? []).map((g) => ({ value: g.id, label: `${g.name} (${g.code})` }))} empty="Choose a pay group" />
        {conv && convergence.data ? <GenericTable caption="Compared cycles for this pay group" rows={convergence.data.cycles} /> : null}
        {conv && convergence.data && convergence.data.cycles.length === 0 ? <p className="muted">No cycle has been compared yet.</p> : null}
      </Card>
      </div>
      {result ? (
        <Card title="Comparison">
          <dl className="facts">
            {scalars.map(([k, v]) => (
              <div key={k}>
                <dt>{statusLabel(k.replace(/([A-Z])/g, "_$1").toLowerCase())}</dt>
                <dd>{cell(v)}</dd>
              </div>
            ))}
          </dl>
          {arrays.map(([k, v]) => (
            <GenericTable key={k} caption={`Comparison: ${statusLabel(k)}`} rows={v as Array<Record<string, unknown>>} />
          ))}
        </Card>
      ) : null}
      {cmp ? (
        <Dialog title={`Compare: ${cmp.label}`} onClose={() => setCmp(null)}>
          <Form label="Compare with a run" onSubmit={doCompare}>
            <SelectField label="Run to compare with" value={runId} onChange={setRunId} options={matching.map((r) => ({ value: r.id, label: `${fmtDate(r.periodStart)} to ${fmtDate(r.periodEnd)} (${statusLabel(r.status)})` }))} empty="Choose a run" hint="Only runs for the same pay group and period that have been worked out are offered." />
            <TextField label="Tolerance in pesos (optional)" value={tol} onChange={setTol} inputMode="decimal" hint="Differences up to this are accepted. Default 1.00." />
            <ErrorNote error={compare.error} />
            <div className="row">
              <button type="submit" className="primary" disabled={!runId || compare.busy}>
                Compare
              </button>
              <button type="button" onClick={() => setCmp(null)}>
                Cancel
              </button>
            </div>
          </Form>
        </Dialog>
      ) : null}
    </PayrollFrame>
  );
}

// D338: an agency's remittance file described by the company
const AGENCIES = [{ value: "sss", label: "SSS" }, { value: "philhealth", label: "PhilHealth" }, { value: "pagibig", label: "Pag-IBIG" }];
type LayoutColumn = { header: string; field: string } | { header: string; text: string };
interface RemitLayoutRow {
  id: string;
  code: string;
  name: string;
  agency: string;
  active: boolean;
  layout: { columns: LayoutColumn[] };
}
const REMIT_FIELD_OPTIONS = [
  ["employee_no", "Employee number"], ["agency_no", "Agency number (SSS, PhilHealth or Pag-IBIG)"], ["last_name", "Last name"], ["first_name", "First name"], ["middle_name", "Middle name"],
  ["middle_initial", "Middle initial"], ["full_name", "Full name (Last, First Middle)"], ["birth_date", "Birth date"], ["employee_share", "Employee share"], ["employer_share", "Employer share"],
  ["ec", "EC (SSS)"], ["total", "Total"], ["month", "Month"], ["__text", "Fixed text"],
].map(([value, label]) => ({ value: value!, label: label! }));

function RemitLayoutDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: "", name: "", agency: "sss", delimiter: ",", header: true, totalRow: false, upperCase: false, digitsOnlyNumbers: false, monthFormat: "YYYY-MM", dateFormat: "YYYY-MM-DD" });
  const [cols, setCols] = useState<Array<{ header: string; field: string; text: string }>>([
    { header: "Agency number", field: "agency_no", text: "" }, { header: "Name", field: "full_name", text: "" }, { header: "Employee share", field: "employee_share", text: "" }, { header: "Employer share", field: "employer_share", text: "" },
  ]);
  const act = useAction();
  const set = (i: number, patch: Partial<{ header: string; field: string; text: string }>) => setCols(cols.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  async function save() {
    const columns = cols.map((c) => (c.field === "__text" ? { header: c.header, text: c.text } : { header: c.header, field: c.field }));
    const r = await act.run(() => request("POST", "/v1/payroll/remittance-layouts", { code: f.code.trim().toUpperCase(), name: f.name.trim(), agency: f.agency, layout: { delimiter: f.delimiter, header: f.header, totalRow: f.totalRow, upperCase: f.upperCase, digitsOnlyNumbers: f.digitsOnlyNumbers, monthFormat: f.monthFormat, dateFormat: f.dateFormat, columns } }));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title="Add remittance layout" onClose={onClose}>
      <Form label="Add remittance layout" onSubmit={save}>
        <TextField label="Code" value={f.code} onChange={(v) => setF({ ...f, code: v })} required hint="Capital letters and digits, like SSSR3. Saving the same code again replaces the layout." autoComplete="off" />
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        <SelectField label="Agency" value={f.agency} onChange={(v) => setF({ ...f, agency: v })} options={AGENCIES} />
        <SelectField label="Separator" value={f.delimiter} onChange={(v) => setF({ ...f, delimiter: v })} options={[{ value: ",", label: "Comma" }, { value: ";", label: "Semicolon" }, { value: "\t", label: "Tab" }, { value: "|", label: "Pipe (|)" }]} />
        <SelectField label="Month written as" value={f.monthFormat} onChange={(v) => setF({ ...f, monthFormat: v })} options={["YYYY-MM", "YYYYMM", "MMYYYY", "MM/YYYY"].map((v) => ({ value: v, label: v }))} />
        <SelectField label="Dates written as" value={f.dateFormat} onChange={(v) => setF({ ...f, dateFormat: v })} options={["YYYY-MM-DD", "MM/DD/YYYY", "MMDDYYYY", "YYYYMMDD"].map((v) => ({ value: v, label: v }))} />
        {([["header", "First row has the column names"], ["totalRow", "Last row has the totals"], ["upperCase", "Names in capital letters"], ["digitsOnlyNumbers", "Agency numbers as digits only (no dashes)"]] as const).map(([k, label]) => (
          <label key={k} className="check">
            <input type="checkbox" checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} />
            {label}
          </label>
        ))}
        <fieldset className="checks">
          <legend>Columns, in order</legend>
          {cols.map((c, i) => (
            <div className="row" key={i}>
              <TextField label={`Column ${i + 1} heading`} value={c.header} onChange={(v) => set(i, { header: v })} autoComplete="off" />
              <SelectField label={`Column ${i + 1} holds`} value={c.field} onChange={(v) => set(i, { field: v })} options={REMIT_FIELD_OPTIONS} />
              {c.field === "__text" ? <TextField label={`Column ${i + 1} text`} value={c.text} onChange={(v) => set(i, { text: v })} autoComplete="off" /> : null}
              <button type="button" aria-label={`Remove column ${i + 1}`} onClick={() => setCols(cols.filter((_, k) => k !== i))} disabled={cols.length === 1}>
                Remove
              </button>
            </div>
          ))}
          <button type="button" onClick={() => setCols([...cols, { header: "", field: "employee_no", text: "" }])} disabled={cols.length >= 40}>
            Add column
          </button>
        </fieldset>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.code.trim() || !f.name.trim() || cols.length === 0}>
            Save layout
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}
