import { useState } from "react";
import { request, qs, type Me } from "../api";
import { Confirm, Dialog, Form, SelectField, TextField, peso, statusLabel, useAction } from "../kit";
import { DataTable, ErrorNote, fmtDate, Loading, PageHeading, Status, todayIso, useLoad } from "../ui";
import { PayrollFrame } from "./payroll";
import { EmployeePicker, usePeople } from "./shared";

// Pay items the company defines itself (D181): earnings and deductions with their own name and tax treatment, given to a person as a
// recurring amount every pay or once in a run. They appear on the payslip as their own lines. The tax treatment is the company's
// choice, made with its payroll specialist: this screen says so and never fills it in from the law.

interface Item {
  id: string;
  code: string;
  name: string;
  kind: "earning" | "deduction";
  source: string;
  taxable: boolean;
  preTax: boolean;
  active: boolean;
}
interface PayItem {
  id: string;
  employeeId: string;
  componentId: string;
  componentCode: string;
  componentName: string;
  kind: "earning" | "deduction";
  amount: string;
  startDate: string;
  endDate: string | null;
  note: string | null;
  stoppedFrom: string | null;
}

export function PayItemsPage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("payroll.manage");
  const canPrepare = me.permissions.includes("payroll.prepare");
  const comps = useLoad(() => request<{ items: Item[] }>("GET", "/v1/payroll/components"), []);
  const items = (comps.data?.items ?? []).filter((c) => c.source === "item");
  const [showStopped, setShowStopped] = useState(false);
  const given = useLoad(() => request<{ items: PayItem[] }>("GET", `/v1/payroll/pay-items${qs({ includeStopped: showStopped ? "true" : undefined })}`), [showStopped]);
  const people = usePeople();
  const [dialog, setDialog] = useState<null | "type" | "recurring" | "oneoff">(null);
  const [stop, setStop] = useState<PayItem | null>(null);
  const [stopFrom, setStopFrom] = useState(todayIso());
  const [done, setDone] = useState<string | null>(null);
  const act = useAction();

  return (
    <PayrollFrame me={me}>
      <PageHeading
        info={
          <p>
            Earnings and deductions your company defines: allowances, bonuses, commissions, HMO shares, canteen, cash advances, and so on. Give one to a person as a recurring amount every pay, or once in a pay run. Each shows on the payslip as its own line.
          </p>
        }
      >
        Pay items
      </PageHeading>
      <Status message={done} />

      <section className="card" aria-labelledby="pi-types">
        <div className="card-head">
          <h2 id="pi-types">Item types</h2>
          {canManage ? (
            <button type="button" onClick={() => setDialog("type")}>
              New item type…
            </button>
          ) : null}
        </div>
        {comps.loading ? <Loading what="pay items" /> : <ErrorNote error={comps.error} />}
        {comps.data ? (
          <DataTable caption="Pay item types">
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Kind</th>
                <th scope="col">Tax treatment</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={5}>No item types yet. {canManage ? "Add one, for example a transportation allowance or a canteen deduction." : ""}</td>
                </tr>
              ) : (
                items.map((c) => (
                  <tr key={c.id}>
                    <td>{c.code}</td>
                    <th scope="row">{c.name}</th>
                    <td>{statusLabel(c.kind)}</td>
                    <td>{c.kind === "earning" ? (c.taxable ? "Taxable" : "Not taxable") : c.preTax ? "Deducted before tax" : "Deducted after tax"}</td>
                    <td>{c.active ? "In use" : "Switched off"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </section>

      <section className="card" aria-labelledby="pi-given">
        <div className="card-head">
          <h2 id="pi-given">Given to people</h2>
          {canPrepare && items.length > 0 ? (
            <div className="file-actions">
              <button type="button" className="primary" onClick={() => setDialog("recurring")}>
                Give a recurring item…
              </button>
              <button type="button" onClick={() => setDialog("oneoff")}>
                One-off payment or deduction…
              </button>
            </div>
          ) : null}
        </div>
        <label className="check">
          <input type="checkbox" checked={showStopped} onChange={(e) => setShowStopped(e.target.checked)} /> Show stopped items too
        </label>
        {given.loading ? <Loading what="recurring items" /> : <ErrorNote error={given.error} />}
        {given.data ? (
          <DataTable caption="Recurring pay items given to people">
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col">Item</th>
                <th scope="col">Every pay</th>
                <th scope="col">From</th>
                <th scope="col">Until</th>
                <th scope="col">Note</th>
                {canPrepare ? <th scope="col">Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {given.data.items.length === 0 ? (
                <tr>
                  <td colSpan={canPrepare ? 7 : 6}>No recurring items.</td>
                </tr>
              ) : (
                given.data.items.map((g) => (
                  <tr key={g.id}>
                    <th scope="row">{people.nameOf(g.employeeId) || "Employee"}</th>
                    <td>
                      {g.componentName} <span className="muted">({g.kind === "earning" ? "paid" : "deducted"})</span>
                    </td>
                    <td>{peso(g.amount)}</td>
                    <td>{fmtDate(g.startDate)}</td>
                    <td>{g.stoppedFrom ? `Stopped from ${fmtDate(g.stoppedFrom)}` : g.endDate ? fmtDate(g.endDate) : "No end date"}</td>
                    <td>{g.note ?? ""}</td>
                    {canPrepare ? (
                      <td>
                        {!g.stoppedFrom ? (
                          <button type="button" onClick={() => setStop(g)} aria-label={`Stop ${g.componentName} for ${people.nameOf(g.employeeId)}`}>
                            Stop
                          </button>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
        <p className="hint">To change an amount, stop the item and give a new one: pays already worked out keep what they used.</p>
      </section>

      {dialog === "type" ? <TypeDialog onClose={() => setDialog(null)} onSaved={(m) => { setDialog(null); setDone(m); comps.reload(); }} /> : null}
      {dialog === "recurring" ? <RecurringDialog items={items} people={people.list} onClose={() => setDialog(null)} onSaved={(m) => { setDialog(null); setDone(m); given.reload(); }} /> : null}
      {dialog === "oneoff" ? <OneOffDialog items={items} people={people.list} onClose={() => setDialog(null)} onSaved={(m) => { setDialog(null); setDone(m); }} /> : null}
      {stop ? (
        <Confirm
          title={`Stop ${stop.componentName}?`}
          confirmLabel="Stop item"
          busy={act.busy}
          error={act.error}
          onCancel={() => setStop(null)}
          onConfirm={async () => {
            const r = await act.run(() => request("POST", `/v1/payroll/pay-items/${stop.id}/stop`, { stopFrom }));
            if (r !== undefined) {
              setStop(null);
              setDone("Item stopped.");
              given.reload();
            }
          }}
        >
          <p>Pay periods starting on or after this date no longer get it. Pays already worked out are not changed.</p>
          <TextField label="Stop from" type="date" value={stopFrom} onChange={setStopFrom} required />
        </Confirm>
      ) : null}
    </PayrollFrame>
  );
}

function TypeDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (msg: string) => void }) {
  const [f, setF] = useState({ code: "", name: "", kind: "earning", taxable: "yes", preTax: "no" });
  const act = useAction();
  async function save() {
    const body = { code: f.code.trim().toUpperCase(), name: f.name.trim(), kind: f.kind, source: "item", taxable: f.kind === "earning" && f.taxable === "yes", preTax: f.kind === "deduction" && f.preTax === "yes" };
    const r = await act.run(() => request("POST", "/v1/payroll/components", body));
    if (r !== undefined) onSaved(`${body.name} added.`);
  }
  return (
    <Dialog title="New pay item type" onClose={onClose}>
      <Form label="New pay item type" onSubmit={save}>
        <TextField label="Code" value={f.code} onChange={(v) => setF({ ...f, code: v })} required hint="Capital letters and digits, like TRANSPO or HMO" autoComplete="off" maxLength={16} />
        <TextField label="Name on the payslip" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" maxLength={100} />
        <SelectField label="Kind" value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: "earning", label: "Earning (paid to the person)" }, { value: "deduction", label: "Deduction (taken from pay)" }]} />
        {f.kind === "earning" ? (
          <SelectField label="Counts toward taxable income?" value={f.taxable} onChange={(v) => setF({ ...f, taxable: v })} options={[{ value: "yes", label: "Yes, taxable" }, { value: "no", label: "No, not taxable" }]} hint="Your company's decision with its payroll specialist. Northgate does not decide what the law treats as taxable." />
        ) : (
          <SelectField label="When is it deducted?" value={f.preTax} onChange={(v) => setF({ ...f, preTax: v })} options={[{ value: "no", label: "After tax (most deductions)" }, { value: "yes", label: "Before tax (reduces taxable income)" }]} hint="Before tax only if your payroll specialist confirms it may reduce taxable income." />
        )}
        <ErrorNote error={act.error} />
        <button type="submit" className="primary" disabled={act.busy}>
          Add item type
        </button>
      </Form>
    </Dialog>
  );
}

function RecurringDialog({ items, people, onClose, onSaved }: { items: Item[]; people: ReturnType<typeof usePeople>["list"]; onClose: () => void; onSaved: (msg: string) => void }) {
  const [f, setF] = useState({ employeeId: "", componentId: items[0]?.id ?? "", amount: "", startDate: todayIso(), endDate: "", note: "" });
  const act = useAction();
  async function save() {
    const body: Record<string, unknown> = { employeeId: f.employeeId, componentId: f.componentId, amount: f.amount.replace(/,/g, "").trim(), startDate: f.startDate };
    if (f.endDate) body["endDate"] = f.endDate;
    if (f.note.trim()) body["note"] = f.note.trim();
    const r = await act.run(() => request("POST", "/v1/payroll/pay-items", body));
    if (r !== undefined) onSaved("Recurring item given.");
  }
  return (
    <Dialog title="Give a recurring item" onClose={onClose}>
      <Form label="Give a recurring item" onSubmit={save}>
        <EmployeePicker value={f.employeeId} onChange={(v) => setF({ ...f, employeeId: v })} people={people} />
        <SelectField label="Item" value={f.componentId} onChange={(v) => setF({ ...f, componentId: v })} options={items.filter((i) => i.active).map((i) => ({ value: i.id, label: `${i.name} (${i.kind === "earning" ? "paid" : "deducted"})` }))} />
        <TextField label="Amount every pay (PHP)" value={f.amount} onChange={(v) => setF({ ...f, amount: v })} required inputMode="decimal" hint="The amount for each pay period, not per month" />
        <TextField label="Starts" type="date" value={f.startDate} onChange={(v) => setF({ ...f, startDate: v })} required />
        <TextField label="Ends (optional)" type="date" value={f.endDate} onChange={(v) => setF({ ...f, endDate: v })} />
        <TextField label="Note on the payslip (optional)" value={f.note} onChange={(v) => setF({ ...f, note: v })} maxLength={200} />
        <ErrorNote error={act.error} />
        <button type="submit" className="primary" disabled={act.busy || !f.employeeId}>
          Give item
        </button>
      </Form>
    </Dialog>
  );
}

function OneOffDialog({ items, people, onClose, onSaved }: { items: Item[]; people: ReturnType<typeof usePeople>["list"]; onClose: () => void; onSaved: (msg: string) => void }) {
  const [f, setF] = useState({ employeeId: "", componentId: items[0]?.id ?? "", amount: "", effectiveDate: todayIso(), reason: "" });
  const act = useAction();
  async function save() {
    const r = await act.run(() => request("POST", "/v1/payroll/adjustments", { employeeId: f.employeeId, componentId: f.componentId, amount: f.amount.replace(/,/g, "").trim(), effectiveDate: f.effectiveDate, reason: f.reason.trim() }));
    if (r !== undefined) onSaved("Added. It goes into the next pay run that covers its date (see Adjustments).");
  }
  return (
    <Dialog title="One-off payment or deduction" onClose={onClose}>
      <Form label="One-off payment or deduction" onSubmit={save}>
        <EmployeePicker value={f.employeeId} onChange={(v) => setF({ ...f, employeeId: v })} people={people} />
        <SelectField label="Item" value={f.componentId} onChange={(v) => setF({ ...f, componentId: v })} options={items.filter((i) => i.active).map((i) => ({ value: i.id, label: `${i.name} (${i.kind === "earning" ? "paid" : "deducted"})` }))} />
        <TextField label="Amount (PHP)" value={f.amount} onChange={(v) => setF({ ...f, amount: v })} required inputMode="decimal" hint="Always positive: the item decides whether it is paid or deducted" />
        <TextField label="Date" type="date" value={f.effectiveDate} onChange={(v) => setF({ ...f, effectiveDate: v })} required hint="The next run whose period reaches this date picks it up" />
        <TextField label="Reason" value={f.reason} onChange={(v) => setF({ ...f, reason: v })} required maxLength={500} />
        <ErrorNote error={act.error} />
        <button type="submit" className="primary" disabled={act.busy || !f.employeeId}>
          Add
        </button>
      </Form>
    </Dialog>
  );
}
