import { useState } from "react";
import { request, qs } from "../api";
import { Form, Pager, TextField, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Loading, PageHeading, useLoad } from "../ui";

// 13b-4: the audit log (what was done, by whom, when), the chain check that shows the log has not been altered, and the access log (who
// looked at hidden details, which fields, and why). Reading only: nothing here can change a log. The values of hidden fields are never in
// either log, only their names.

interface AuditEntry {
  id: string;
  seq: number;
  occurredAt: string;
  action: string;
  entity: string;
  entityId: string | null;
  actorUserId: string | null;
  actorRole: string | null;
  reason: string | null;
  after: unknown;
}
interface AccessEntry {
  id: string;
  occurredAt: string;
  actorUserId: string;
  actorRole: string | null;
  entity: string;
  entityId: string;
  fields: string[];
  reason: string;
}
interface ChainResult {
  ok: boolean;
  months: Array<{ month: string; entries: number; ok: boolean; firstBadSeq: number | null; problem: string | null; lastScheduledCheck: { at: string; status: string } | null }>;
}

const when = (iso: string) => new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Manila" }).format(new Date(iso));
const short = (id: string | null) => (id ? id.slice(0, 8) : "");
const brief = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  const s = JSON.stringify(v);
  return s.length > 140 ? `${s.slice(0, 140)}…` : s;
};

export function AuditPage() {
  const [f, setF] = useState({ action: "", entity: "", from: "", to: "" });
  const [applied, setApplied] = useState(f);
  const [offset, setOffset] = useState(0);
  const limit = 25;
  const list = useLoad(() => request<{ items: AuditEntry[]; total: number }>("GET", `/v1/audit-log${qs({ ...applied, limit, offset })}`), [applied, offset]);
  const chain = useAction();
  const [result, setResult] = useState<ChainResult | null>(null);

  return (
    <>
      <PageHeading>Audit log</PageHeading>
      <p className="muted">Every change and sign-in event in the company, newest first. The log is append-only and each entry is chained to the one before it. It holds who, what and when, never the value of a hidden detail.</p>
      <Card title="Is the log intact?">
        <button
          type="button"
          onClick={async () => {
            const r = await chain.run(() => request<ChainResult>("GET", "/v1/audit-log/verification"));
            if (r) setResult(r);
          }}
          disabled={chain.busy}
        >
          Check the chain
        </button>
        <ErrorNote error={chain.error} />
        {result ? (
          <div role="status">
            <p>
              <strong>{result.ok ? "Every month is intact." : "A problem was found."}</strong> {result.months.reduce((n, m) => n + m.entries, 0)} entries checked across {result.months.length} {result.months.length === 1 ? "month" : "months"}, now.
            </p>
            <DataTable caption="Result of the chain check by month">
              <thead>
                <tr>
                  <th scope="col">Month</th>
                  <th scope="col">Entries</th>
                  <th scope="col">Result</th>
                  <th scope="col">Last scheduled check</th>
                </tr>
              </thead>
              <tbody>
                {result.months.map((m) => (
                  <tr key={m.month}>
                    <th scope="row">{m.month}</th>
                    <td>{m.entries}</td>
                    <td>{m.ok ? "Intact" : `Problem at entry ${m.firstBadSeq}: ${m.problem ?? ""}`}</td>
                    <td>{m.lastScheduledCheck ? `${m.lastScheduledCheck.status === "ok" ? "Intact" : "Broken"}, ${when(m.lastScheduledCheck.at)}` : "Not yet checked"}</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          </div>
        ) : null}
      </Card>
      <Card title="Find entries">
        <Form label="Find audit entries" onSubmit={() => { setOffset(0); setApplied(f); }}>
          <div className="row top">
            <TextField label="Action starts with" value={f.action} onChange={(v) => setF({ ...f, action: v })} hint="For example user. or payroll_run." />
            <TextField label="Kind of record" value={f.entity} onChange={(v) => setF({ ...f, entity: v })} hint="For example employee" />
            <TextField label="From" type="date" value={f.from} onChange={(v) => setF({ ...f, from: v })} />
            <TextField label="To" type="date" value={f.to} onChange={(v) => setF({ ...f, to: v })} />
          </div>
          <button type="submit" className="primary">
            Search
          </button>
        </Form>
      </Card>
      {list.loading ? <Loading what="the log" /> : <ErrorNote error={list.error} />}
      {list.data ? (
        <>
          <DataTable caption="Audit entries, newest first">
            <thead>
              <tr>
                <th scope="col">Action</th>
                <th scope="col">When</th>
                <th scope="col">Record</th>
                <th scope="col">By</th>
                <th scope="col">Reason</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6}>No entries match.</td>
                </tr>
              ) : (
                list.data.items.map((e) => (
                  <tr key={e.id}>
                    <th scope="row">{e.action}</th>
                    <td>{when(e.occurredAt)}</td>
                    <td>
                      {e.entity} {short(e.entityId)}
                    </td>
                    <td>
                      {e.actorRole ?? ""} {short(e.actorUserId)}
                    </td>
                    <td>{e.reason ?? ""}</td>
                    <td className="wrap">{brief(e.after)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
          <Pager total={list.data.total} limit={limit} offset={offset} onOffset={setOffset} />
        </>
      ) : null}
    </>
  );
}

export function AccessLogPage() {
  const [f, setF] = useState({ entity: "", from: "", to: "" });
  const [applied, setApplied] = useState(f);
  const [offset, setOffset] = useState(0);
  const limit = 25;
  const list = useLoad(() => request<{ items: AccessEntry[]; total: number }>("GET", `/v1/access-log${qs({ ...applied, limit, offset })}`), [applied, offset]);
  return (
    <>
      <PageHeading>Access log</PageHeading>
      <p className="muted">Each time someone showed hidden details (government numbers, bank accounts, salary) or opened a document: who, which fields, and the reason they gave. The values themselves are never recorded.</p>
      <Card title="Find entries">
        <Form label="Find access entries" onSubmit={() => { setOffset(0); setApplied(f); }}>
          <div className="row top">
            <TextField label="Kind of record" value={f.entity} onChange={(v) => setF({ ...f, entity: v })} hint="For example employee" />
            <TextField label="From" type="date" value={f.from} onChange={(v) => setF({ ...f, from: v })} />
            <TextField label="To" type="date" value={f.to} onChange={(v) => setF({ ...f, to: v })} />
          </div>
          <button type="submit" className="primary">
            Search
          </button>
        </Form>
      </Card>
      {list.loading ? <Loading what="the log" /> : <ErrorNote error={list.error} />}
      {list.data ? (
        <>
          <DataTable caption="Times hidden details were shown, newest first">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">By</th>
                <th scope="col">Record</th>
                <th scope="col">Details shown</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.length === 0 ? (
                <tr>
                  <td colSpan={5}>No entries match.</td>
                </tr>
              ) : (
                list.data.items.map((e) => (
                  <tr key={e.id}>
                    <th scope="row">{when(e.occurredAt)}</th>
                    <td>
                      {e.actorRole ?? ""} {short(e.actorUserId)}
                    </td>
                    <td>
                      {e.entity} {short(e.entityId)}
                    </td>
                    <td>{e.fields.join(", ")}</td>
                    <td>{e.reason}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
          <Pager total={list.data.total} limit={limit} offset={offset} onOffset={setOffset} />
        </>
      ) : null}
    </>
  );
}
