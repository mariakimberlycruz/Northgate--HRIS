import { useState } from "react";
import { ApiError, request } from "../api";
import { Banner, Confirm, Dialog, Form, SelectField, StatusPill, TextField, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Field, Loading, PageHeading, useLoad } from "../ui";

// D345: break-glass support access. Nobody from the vendor reads a company's data unless the company's Owner has said yes, for a stated
// ticket and a limited time. Three screens: the Owner's (approve, decline, end), the support engineer's desk (ask, then look, read-only), and
// the vendor administrator's list of engineers.

type Level = "config" | "records";
interface Grant {
  id: string;
  requestedBy: string;
  requesterName: string;
  ticketRef: string;
  reason: string;
  level: Level;
  durationMinutes: number;
  status: string;
  grantedLevel: Level | null;
  grantedMinutes: number | null;
  decidedByName: string | null;
  decisionNote: string | null;
  startsAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  live: boolean;
}
const LEVEL_TEXT: Record<Level, string> = {
  config: "Settings: company settings, user accounts and roles, the organization, and the statutory rules in force",
  records: "Settings, and also employee records, leave and attendance",
};
const NEVER = "Never: pay runs, payslips, salary, bank or government ID numbers, documents, files, exports, the audit log, privacy cases or integration keys. Nothing can be changed.";
const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" }) : "");
const mins = (m: number): string => (m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : `${m} minutes`);
const MINUTE_CHOICES = [15, 30, 60, 120, 240, 480];

/** The Owner's page: who has asked, what they asked for, and what is open right now. */
export function SupportAccessPage() {
  const data = useLoad(() => request<{ requests: Grant[] }>("GET", "/v1/support/requests"), []);
  const [deciding, setDeciding] = useState<{ g: Grant; how: "approve" | "deny" | "revoke" } | null>(null);
  const rows = data.data?.requests ?? [];
  const waiting = rows.filter((g) => g.status === "requested");
  const open = rows.filter((g) => g.live);
  const past = rows.filter((g) => !["requested"].includes(g.status) && !g.live);
  return (
    <>
      <PageHeading info={<p>Support engineers have no access to your company. If one needs to look at a problem, they ask here, quoting their ticket. Nothing opens until you approve it, and you choose how long and how much. It is read-only, it ends by itself, you can end it at any moment, and everything they open is written to your audit log.</p>}>Support access</PageHeading>
      {data.loading ? <Loading what="support requests" /> : <ErrorNote error={data.error} />}
      <Card title="Waiting for your decision">
        <DataTable caption="Support access waiting for a decision" filter={false}>
          <thead>
            <tr>
              <th scope="col">Who and why</th>
              <th scope="col">Asked for</th>
              <th scope="col">Asked on</th>
              <th scope="col">Decide</th>
            </tr>
          </thead>
          <tbody>
            {waiting.length === 0 ? (
              <tr>
                <td colSpan={4}>Nobody is asking for access.</td>
              </tr>
            ) : (
              waiting.map((g) => (
                <tr key={g.id}>
                  <th scope="row">
                    {g.requesterName} <span className="muted">ticket {g.ticketRef}</span>
                    <br />
                    <span className="muted">{g.reason}</span>
                  </th>
                  <td>
                    {LEVEL_TEXT[g.level]}, for up to {mins(g.durationMinutes)}
                  </td>
                  <td>{when(g.createdAt)}</td>
                  <td>
                    <button type="button" className="primary" onClick={() => setDeciding({ g, how: "approve" })}>
                      Review…
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      </Card>
      <Card title="Open now">
        <DataTable caption="Support access that is open now" filter={false}>
          <thead>
            <tr>
              <th scope="col">Who</th>
              <th scope="col">What is open</th>
              <th scope="col">Ends</th>
              <th scope="col">End it</th>
            </tr>
          </thead>
          <tbody>
            {open.length === 0 ? (
              <tr>
                <td colSpan={4}>No support engineer has access right now.</td>
              </tr>
            ) : (
              open.map((g) => (
                <tr key={g.id}>
                  <th scope="row">
                    {g.requesterName} <span className="muted">ticket {g.ticketRef}</span>
                  </th>
                  <td>{LEVEL_TEXT[g.grantedLevel ?? g.level]}</td>
                  <td>{when(g.expiresAt)}</td>
                  <td>
                    <button type="button" onClick={() => setDeciding({ g, how: "revoke" })}>
                      End access now…
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      </Card>
      <Card title="History">
        <DataTable caption="Past support access requests">
          <thead>
            <tr>
              <th scope="col">Who</th>
              <th scope="col">Ticket</th>
              <th scope="col">Result</th>
              <th scope="col">Given</th>
              <th scope="col">Asked on</th>
            </tr>
          </thead>
          <tbody>
            {past.length === 0 ? (
              <tr>
                <td colSpan={5}>Nothing yet.</td>
              </tr>
            ) : (
              past.map((g) => (
                <tr key={g.id}>
                  <th scope="row">{g.requesterName}</th>
                  <td>{g.ticketRef}</td>
                  <td>
                    <StatusPill status={g.status} />
                    {g.decisionNote ? <span className="muted"> {g.decisionNote}</span> : null}
                  </td>
                  <td>{g.grantedLevel ? `${g.grantedLevel === "records" ? "Records" : "Settings"}, ${mins(g.grantedMinutes ?? 0)}` : ""}</td>
                  <td>{when(g.createdAt)}</td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      </Card>
      {deciding?.how === "approve" ? <ReviewDialog g={deciding.g} onClose={() => setDeciding(null)} onDone={() => { setDeciding(null); data.reload(); }} /> : null}
      {deciding?.how === "revoke" ? <EndDialog g={deciding.g} onClose={() => setDeciding(null)} onDone={() => { setDeciding(null); data.reload(); }} /> : null}
    </>
  );
}

function ReviewDialog({ g, onClose, onDone }: { g: Grant; onClose: () => void; onDone: () => void }) {
  const [level, setLevel] = useState<Level>(g.level);
  const [minutes, setMinutes] = useState(String(g.durationMinutes));
  const [note, setNote] = useState("");
  const act = useAction();
  const choices = [...new Set([...MINUTE_CHOICES.filter((m) => m <= g.durationMinutes), g.durationMinutes])].sort((a, b) => a - b);
  async function decide(how: "approve" | "deny") {
    const r = await act.run(() => request("POST", `/v1/support/requests/${g.id}/${how}`, how === "approve" ? { level, minutes: Number(minutes), ...(note.trim() ? { note: note.trim() } : {}) } : { ...(note.trim() ? { note: note.trim() } : {}) }));
    if (r !== undefined) onDone();
  }
  return (
    <Dialog title={`Support access: ticket ${g.ticketRef}`} onClose={onClose}>
      <p>
        <strong>{g.requesterName}</strong> from platform support asks to look at your company.
      </p>
      <p className="muted">Reason given: {g.reason}</p>
      <Banner tone="info">{NEVER}</Banner>
      <Form label="Decide on support access" onSubmit={() => decide("approve")}>
        <SelectField label="What may they open" value={level} onChange={(v) => setLevel(v as Level)} options={g.level === "records" ? [{ value: "records", label: LEVEL_TEXT.records }, { value: "config", label: LEVEL_TEXT.config }] : [{ value: "config", label: LEVEL_TEXT.config }]} hint="You can give less than was asked, not more." />
        <SelectField label="For how long (starts now)" value={minutes} onChange={setMinutes} options={choices.map((m) => ({ value: String(m), label: mins(m) }))} />
        <TextField label="Note (optional)" value={note} onChange={setNote} maxLength={500} hint="The engineer and your audit log see this." />
        <ErrorNote error={act.error} />
        <div className="actions">
          <button type="submit" className="primary" disabled={act.busy}>
            Approve
          </button>
          <button type="button" disabled={act.busy} onClick={() => decide("deny")}>
            Decline
          </button>
          <button type="button" onClick={onClose}>
            Not yet
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function EndDialog({ g, onClose, onDone }: { g: Grant; onClose: () => void; onDone: () => void }) {
  const act = useAction();
  return (
    <Confirm title="End support access now?" confirmLabel="End access" busy={act.busy} error={act.error} onCancel={onClose} onConfirm={async () => { const r = await act.run(() => request("POST", `/v1/support/requests/${g.id}/revoke`, {})); if (r !== undefined) onDone(); }}>
      <p>
        {g.requesterName} loses access at once, even in a page they have open. They would have to ask again.
      </p>
    </Confirm>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// The support engineer's desk
// ---------------------------------------------------------------------------------------------------------------

interface SessionInfo {
  accessToken: string;
  expiresAt: string;
  level: Level;
  tenantId: string;
}

/** A read with the support session's own token, which is kept here and nowhere else: it never replaces the engineer's own sign-in. */
async function readAs(token: string, path: string): Promise<unknown> {
  const res = await fetch(path, { headers: { authorization: `Bearer ${token}` } });
  const body = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
  if (!res.ok) throw new ApiError(res.status, body.code ?? "error", body.code === "invalid_session" ? "The access has ended. Open it again if it is still approved." : (body.message ?? "Something went wrong."));
  return body;
}

const VIEWS: Array<{ key: string; label: string; path: string; level: Level }> = [
  { key: "users", label: "Users", path: "/v1/users", level: "config" },
  { key: "roles", label: "Roles", path: "/v1/roles", level: "config" },
  { key: "tenant", label: "Company", path: "/v1/tenant", level: "config" },
  { key: "departments", label: "Departments", path: "/v1/org/departments", level: "config" },
  { key: "positions", label: "Positions", path: "/v1/org/positions", level: "config" },
  { key: "employees", label: "Employees", path: "/v1/employees?limit=50", level: "records" },
  { key: "leave", label: "Leave requests", path: "/v1/leave/requests", level: "records" },
  { key: "shifts", label: "Shifts", path: "/v1/attendance/shifts", level: "records" },
];

/** The first list in an answer, or the answer itself as one row; plain values only, so nothing nested is dumped on screen. */
function rowsOf(body: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(body)) return body.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  if (body && typeof body === "object") {
    for (const v of Object.values(body as Record<string, unknown>)) if (Array.isArray(v)) return rowsOf(v);
    return [body as Record<string, unknown>];
  }
  return [];
}
const plain = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "object" ? (Array.isArray(v) ? v.map(String).join(", ") : "") : String(v));

function Inspector({ session, onClose }: { session: SessionInfo; onClose: () => void }) {
  const views = VIEWS.filter((v) => v.level === "config" || session.level === "records");
  const [key, setKey] = useState(views[0]!.key);
  const view = views.find((v) => v.key === key) ?? views[0]!;
  const data = useLoad(() => readAs(session.accessToken, view.path), [view.path]);
  const rows = data.data === undefined ? [] : rowsOf(data.data);
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r).filter((k) => typeof r[k] !== "object" || r[k] === null || Array.isArray(r[k]))))].filter((k) => !/(^id$|Id$|hash|token)/i.test(k)).slice(0, 8);
  return (
    <Card title="Read-only view of the company" action={<button type="button" onClick={onClose}>Close</button>}>
      <Banner tone="warn">You are looking at the company's data under its Owner's approval, until {when(session.expiresAt)}. Everything you open is in the company's audit log. You cannot change anything here.</Banner>
      <SelectField label="Show" value={view.key} onChange={setKey} options={views.map((v) => ({ value: v.key, label: v.label }))} />
      {data.loading ? <Loading what={view.label.toLowerCase()} /> : <ErrorNote error={data.error} />}
      {data.data !== undefined ? (
        <DataTable caption={view.label}>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c} scope="col">{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={Math.max(cols.length, 1)}>Nothing to show.</td>
              </tr>
            ) : (
              rows.slice(0, 200).map((r, i) => (
                <tr key={i}>
                  {cols.map((c) => (
                    <td key={c}>{plain(r[c])}</td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
    </Card>
  );
}

/** The support engineer's desk: ask a company's Owner for access, then look, read-only, for as long as it is open. */
export function SupportDeskPage() {
  const companies = useLoad(() => request<{ companies: Array<{ id: string; name: string }> }>("GET", "/v1/platform/companies"), []);
  const [company, setCompany] = useState("");
  const mine = useLoad(() => (company ? request<{ requests: Grant[] }>("GET", `/v1/platform/support/companies/${company}/requests`) : Promise.resolve({ requests: [] as Grant[] })), [company]);
  const [f, setF] = useState({ ticketRef: "", reason: "", level: "config", minutes: "60" });
  const act = useAction();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const sessionAct = useAction();

  async function ask() {
    const r = await act.run(() => request("POST", `/v1/platform/support/companies/${company}/requests`, { ticketRef: f.ticketRef.trim(), reason: f.reason.trim(), level: f.level, minutes: Number(f.minutes) }), "Asked. The company's Owner has been told; nothing opens until they approve.");
    if (r !== undefined) {
      setF({ ...f, ticketRef: "", reason: "" });
      mine.reload();
    }
  }
  async function open(g: Grant) {
    const r = await sessionAct.run(() => request<SessionInfo>("POST", `/v1/platform/support/requests/${g.id}/session`, { companyId: company }));
    if (r) setSession(r);
  }
  async function end(g: Grant) {
    const r = await sessionAct.run(() => request("POST", `/v1/platform/support/requests/${g.id}/end`, { companyId: company }));
    if (r !== undefined) {
      setSession(null);
      mine.reload();
    }
  }
  const rows = mine.data?.requests ?? [];
  return (
    <>
      <PageHeading info={<p>You have no access to any company on your own. Choose a company, ask its Owner for access with your ticket number and the reason, and wait for them to approve. When they do, open a read-only view. The Owner can end it at any time, and it ends by itself when the time is up.</p>}>Support desk</PageHeading>
      <ErrorNote error={companies.error} />
      <Card title="Ask for access">
        <SelectField label="Company" value={company} onChange={setCompany} empty="Choose a company" options={(companies.data?.companies ?? []).map((c) => ({ value: c.id, label: c.name }))} />
        {company ? (
          <Form label="Ask for support access" onSubmit={ask}>
            <TextField label="Ticket number" value={f.ticketRef} onChange={(v) => setF({ ...f, ticketRef: v })} required maxLength={60} hint="The support ticket this is for, for example SUP-1042." />
            <Field label="Why you need to look" hint="The Owner reads this before deciding, and it is kept in their audit log. 10 to 500 characters.">
              {(p) => <textarea {...p} rows={3} maxLength={500} required value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />}
            </Field>
            <SelectField label="What you need" value={f.level} onChange={(v) => setF({ ...f, level: v })} options={[{ value: "config", label: LEVEL_TEXT.config }, { value: "records", label: LEVEL_TEXT.records }]} hint={NEVER} />
            <SelectField label="For how long" value={f.minutes} onChange={(v) => setF({ ...f, minutes: v })} options={MINUTE_CHOICES.map((m) => ({ value: String(m), label: mins(m) }))} hint="Counted from when the Owner approves. They may give less." />
            <ErrorNote error={act.error} />
            {act.done ? <p role="status">{act.done}</p> : null}
            <button type="submit" className="primary" disabled={act.busy}>
              Ask the Owner
            </button>
          </Form>
        ) : null}
      </Card>
      {company ? (
        <Card title="Your requests for this company">
          {mine.loading ? <Loading what="your requests" /> : <ErrorNote error={mine.error} />}
          <ErrorNote error={sessionAct.error} />
          <DataTable caption="Your support access requests" filter={false}>
            <thead>
              <tr>
                <th scope="col">Ticket</th>
                <th scope="col">Status</th>
                <th scope="col">Given</th>
                <th scope="col">Ends</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5}>You have not asked this company for access.</td>
                </tr>
              ) : (
                rows.map((g) => (
                  <tr key={g.id}>
                    <th scope="row">{g.ticketRef}</th>
                    <td>
                      <StatusPill status={g.status} />
                      {g.decisionNote ? <span className="muted"> {g.decisionNote}</span> : null}
                    </td>
                    <td>{g.grantedLevel ? `${g.grantedLevel === "records" ? "Records" : "Settings"}, ${mins(g.grantedMinutes ?? 0)}` : `Asked: ${g.level === "records" ? "records" : "settings"}, ${mins(g.durationMinutes)}`}</td>
                    <td>{g.live ? when(g.expiresAt) : ""}</td>
                    <td>
                      {g.live ? (
                        <>
                          <button type="button" className="primary" disabled={sessionAct.busy} onClick={() => open(g)}>
                            Open read-only view
                          </button>{" "}
                          <button type="button" disabled={sessionAct.busy} onClick={() => end(g)}>
                            End access
                          </button>
                        </>
                      ) : g.status === "requested" ? (
                        <button type="button" disabled={sessionAct.busy} onClick={() => end(g)}>
                          Withdraw
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        </Card>
      ) : null}
      {session ? <Inspector session={session} onClose={() => setSession(null)} /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// The vendor administrator names the engineers
// ---------------------------------------------------------------------------------------------------------------

export function SupportEngineersPage() {
  const data = useLoad(() => request<{ engineers: Array<{ id: string; email: string; displayName: string; status: string }> }>("GET", "/v1/platform/support-engineers"), []);
  const [f, setF] = useState({ email: "", displayName: "" });
  const act = useAction();
  async function invite() {
    const r = await act.run(() => request("POST", "/v1/platform/support-engineers", { email: f.email.trim(), displayName: f.displayName.trim() }), "Invited. They get an e-mail with a link to set their password and two-step sign-in.");
    if (r !== undefined) {
      setF({ email: "", displayName: "" });
      data.reload();
    }
  }
  return (
    <>
      <PageHeading info={<p>Support engineers can sign in and ask a company for access. They can see nothing of any company until that company's Owner approves a request, and they must use two-step sign-in.</p>}>Support engineers</PageHeading>
      {data.loading ? <Loading what="support engineers" /> : <ErrorNote error={data.error} />}
      <Card title="Invite a support engineer">
        <Form label="Invite a support engineer" onSubmit={invite}>
          <TextField label="Name" value={f.displayName} onChange={(v) => setF({ ...f, displayName: v })} required maxLength={120} />
          <TextField label="E-mail" value={f.email} onChange={(v) => setF({ ...f, email: v })} type="email" required autoComplete="off" />
          <ErrorNote error={act.error} />
          {act.done ? <p role="status">{act.done}</p> : null}
          <button type="submit" className="primary" disabled={act.busy}>
            Send invitation
          </button>
        </Form>
      </Card>
      <Card title="Support engineers">
        <DataTable caption="Support engineers" filter={false}>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">E-mail</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {(data.data?.engineers ?? []).length === 0 ? (
              <tr>
                <td colSpan={3}>No support engineers yet.</td>
              </tr>
            ) : (
              data.data!.engineers.map((e) => (
                <tr key={e.id}>
                  <th scope="row">{e.displayName}</th>
                  <td>{e.email}</td>
                  <td>
                    <StatusPill status={e.status} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      </Card>
    </>
  );
}
