import { useState } from "react";
import { download, request, type Me } from "../api";
import { Dialog, Form, SelectField, TextField, statusLabel, useAction } from "../kit";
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
  const [remit, setRemit] = useState({ agency: "sss", month: todayIso().slice(0, 7) });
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
                const r = await act.run(() => request<OutputRow>("POST", "/v1/payroll/remittance", remit));
                if (r) setMade(r);
              }}
            >
              <h3>Contributions for an agency</h3>
              <SelectField label="Agency" value={remit.agency} onChange={(v) => setRemit({ ...remit, agency: v })} options={[{ value: "sss", label: "SSS" }, { value: "philhealth", label: "PhilHealth" }, { value: "pagibig", label: "Pag-IBIG" }]} />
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

      <Card title="Journal accounts" info={<p>Which account each pay component posts to in the journal file. The code NET_PAY is the account that holds net pay owed to employees.</p>}>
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
        {canManage ? (
          <button type="button" onClick={() => setDialog("map")}>
            Add journal account…
          </button>
        ) : null}
      </Card>

      <Card title="Bank file layouts" info={<p>A layout tells the system how a bank wants its file written. Layouts are supplied by the bank; there is no connection to any bank.</p>}>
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
        {canManage ? (
          <button type="button" onClick={() => setDialog("bank")}>
            Add bank file layout…
          </button>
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
