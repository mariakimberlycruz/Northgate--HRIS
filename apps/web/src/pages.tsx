import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ApiError, download, login, request, type Announcement, type BalanceLine, type DirectoryItem, type LeaveRequest, type Me, type Notice, type Payslip, type Task } from "./api";
import { demoCode, DevSignIn } from "./devsignin";
import { Enrollment } from "./staff/enroll";
import { MyTimeDashboard } from "./mytime";
import { TeamTimeCard } from "./teamtime";
import { LateCard } from "./lates";
import { can } from "./routes";
import { Card, DataTable, ErrorNote, Field, fmtDate, fmtRange, Loading, messageOf, PageHeading, Status, todayIso, useLoad } from "./ui";

// ---------------------------------------------------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------------------------------------------------

export function LoginPage() {
  const [tenantSlug, setTenant] = useState(() => {
    try {
      return localStorage.getItem("ng.company") ?? "";
    } catch {
      return "";
    }
  });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [enrolling, setEnrolling] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    await signIn(tenantSlug, email, password);
  }

  async function signIn(tenant: string, mail: string, pw: string, code?: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const c = code ?? (needCode ? totpCode.trim() : "");
      const r = await login({ tenantSlug: tenant.trim(), email: mail.trim(), password: pw, ...(c ? { totpCode: c } : {}) });
      try {
        localStorage.setItem("ng.company", tenant.trim());
      } catch {
        /* optional */
      }
      if (r.needsEnrollment) setEnrolling(true);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_required") {
        setNeedCode(true);
        setError("Enter the 6-digit code from your authenticator app.");
      } else setError(err instanceof ApiError && err.status === 401 ? "The company, email or password is not right. Please check and try again." : messageOf(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (enrolling) return <Enrollment />;
  return (
    <main id="main" className="login">
      <PageHeading>Sign in to Northgate HRIS</PageHeading>
      <form onSubmit={submit} noValidate>
        <Field label="Company ID" hint="The short name your company uses, for example acme">
          {(p) => <input {...p} value={tenantSlug} onChange={(e) => setTenant(e.target.value)} autoComplete="organization" autoCapitalize="none" required />}
        </Field>
        <Field label="Work email">
          {(p) => <input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />}
        </Field>
        <Field label="Password">
          {(p) => <input {...p} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />}
        </Field>
        {needCode ? (
          <Field label="Verification code" hint="Six digits from your authenticator app">
            {(p) => <input {...p} value={totpCode} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={8} required />}
          </Field>
        ) : null}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      {import.meta.env.DEV && import.meta.env["VITE_DEMO_PASSWORD"] ? (
        <DevSignIn
          busy={busy}
          onPick={(mail) => {
            const company = String(import.meta.env["VITE_DEMO_COMPANY"] || "acme-demo");
            const pw = String(import.meta.env["VITE_DEMO_PASSWORD"]);
            setTenant(company);
            setEmail(mail);
            setPassword(pw);
            void (async () => {
              // a demo staff account with its two-step key in .env.local signs in with the current code; a code is accepted once, so if
              // this 30-second code was just used, wait for the next one and try again
              const first = await demoCode(mail);
              if (first && !(await signIn(company, mail, pw, first.code))) {
                setError("Waiting for the next two-step code (a few seconds)…");
                await new Promise((r) => setTimeout(r, first.msLeft + 500));
                const next = await demoCode(mail);
                if (next) await signIn(company, mail, pw, next.code);
              } else if (!first) await signIn(company, mail, pw);
            })();
          }}
        />
      ) : null}
    </main>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Home: the personal dashboard
// ---------------------------------------------------------------------------------------------------------------------

export function HomePage({ me }: { me: Me }) {
  const balances = useLoad(() => (me.employee ? request<{ balances: BalanceLine[] }>("GET", `/v1/leave/employees/${me.employee.id}/balance`) : Promise.resolve({ balances: [] })), [me.employee?.id]);
  const tasks = useLoad(() => (me.isManager || me.permissions.includes("leave.manage") ? request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks") : Promise.resolve({ tasks: [] })), []);
  const notices = useLoad(() => request<{ unread: number }>("GET", "/v1/notifications?unread=true&limit=1"), []);
  const slips = useLoad(() => request<{ items: Payslip[] }>("GET", "/v1/me/payslips"), []);
  const news = useLoad(() => request<{ items: Announcement[] }>("GET", "/v1/announcements"), []);
  const pending = tasks.data?.tasks.length ?? 0;
  const latest = slips.data?.items[0];

  return (
    <>
      <PageHeading>Hello, {me.displayName ?? me.employee?.name ?? "there"}</PageHeading>
      {me.employee ? (
        <p className="muted">
          {me.employee.position ? `${me.employee.position}, ` : ""}
          {me.employee.department ?? "no department yet"}
        </p>
      ) : (
        <p className="muted">Your account has no employee record, so leave and payslips are not available.</p>
      )}
      {me.employee ? <MyTimeDashboard me={me} /> : null}
      {me.employee && can("attendance.read")(me) ? <LateCard employeeId={me.employee.id} /> : null}
      {me.isManager ? <TeamTimeCard me={me} /> : null}
      <div className="grid">
        {me.employee ? null : (
        <Card title="Leave balances">
          {balances.loading ? <Loading what="balances" /> : <ErrorNote error={balances.error} />}
          {balances.data && balances.data.balances.length === 0 ? <p className="muted">No leave balances yet.</p> : null}
          <ul className="plain">
            {balances.data?.balances.map((b) => (
              <li key={b.leaveTypeId}>
                <strong>{b.name}</strong>: {b.available} days available
                {b.pending !== "0.00" && b.pending !== "0" ? <span className="muted"> ({b.pending} waiting for approval)</span> : null}
              </li>
            ))}
          </ul>
          <a href="#/leave" className="button">
            Request leave
          </a>
        </Card>
        )}
        {!me.employee && (me.isManager || pending > 0) ? (
          <Card title="Waiting for your decision">
            {tasks.loading ? <Loading what="approvals" /> : <ErrorNote error={tasks.error} />}
            <p className="big" aria-live="polite">
              {pending} {pending === 1 ? "request" : "requests"}
            </p>
            <a href="#/approvals" className="button">
              Open approvals
            </a>
          </Card>
        ) : null}
        <Card title="Latest payslip">
          {slips.loading ? <Loading what="payslips" /> : <ErrorNote error={slips.error} />}
          {latest ? (
            <p>
              Pay date {fmtDate(latest.payDate)}, for {fmtRange(latest.periodStart, latest.periodEnd)}.
            </p>
          ) : slips.data ? (
            <p className="muted">Payslips appear here on the pay date.</p>
          ) : null}
          <a href="#/payslips" className="button">
            All payslips
          </a>
        </Card>
        <Card title="Notifications">
          {notices.loading ? <Loading what="notifications" /> : <ErrorNote error={notices.error} />}
          <p className="big">{notices.data?.unread ?? 0} unread</p>
          <a href="#/notifications" className="button">
            Open notifications
          </a>
        </Card>
      </div>
      <Card title="Announcements">
        {news.loading ? <Loading what="announcements" /> : <ErrorNote error={news.error} />}
        {news.data && news.data.items.length === 0 ? <p className="muted">Nothing new.</p> : null}
        {news.data?.items.map((a) => (
          <article key={a.id} className="announcement">
            <h3>{a.title}</h3>
            <p className="muted">{fmtDate(a.publishAt)}</p>
            <p>{a.body}</p>
          </article>
        ))}
      </Card>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Leave: request center
// ---------------------------------------------------------------------------------------------------------------------

export function LeavePage({ me, initialType }: { me: Me; initialType?: string }) {
  const balances = useLoad(() => (me.employee ? request<{ balances: BalanceLine[] }>("GET", `/v1/leave/employees/${me.employee.id}/balance`) : Promise.resolve({ balances: [] })), [me.employee?.id]);
  const mine = useLoad(() => request<{ items: LeaveRequest[] }>("GET", `/v1/leave/requests?employeeId=${me.employee?.id ?? ""}`), [me.employee?.id]);
  const [typeId, setType] = useState(initialType ?? "");
  const [start, setStart] = useState(todayIso());
  const [end, setEnd] = useState(todayIso());
  const [part, setPart] = useState("full");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (!typeId && balances.data?.balances[0]) setType(balances.data.balances[0].leaveTypeId);
  }, [balances.data, typeId]);

  if (!me.employee) return (<><PageHeading>Leave</PageHeading><p>Your account has no employee record, so you cannot request leave.</p></>);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await request<LeaveRequest>("POST", "/v1/leave/requests", { leaveTypeId: typeId, startDate: start, endDate: end, ...(part !== "full" ? { dayPart: part } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) });
      setDone(`Your request for ${r.days} ${Number(r.days) === 1 ? "day" : "days"} (${fmtRange(r.startDate, r.endDate)}) was sent to your manager.`);
      setReason("");
      mine.reload();
      balances.reload();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  async function cancel(id: string) {
    setError(null);
    setDone(null);
    try {
      await request("POST", `/v1/leave/requests/${id}/cancel`, {});
      setDone("The request was cancelled.");
      mine.reload();
      balances.reload();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  return (
    <>
      <PageHeading>Leave</PageHeading>
      <Card title="Request leave">
        <form onSubmit={submit} noValidate>
          <Field label="Type of leave">
            {(p) => (
              <select {...p} value={typeId} onChange={(e) => setType(e.target.value)} required>
                {balances.data?.balances.map((b) => (
                  <option key={b.leaveTypeId} value={b.leaveTypeId}>
                    {b.name} ({b.available} days available)
                  </option>
                ))}
              </select>
            )}
          </Field>
          <div className="row">
            <Field label="From">{(p) => <input {...p} type="date" value={start} onChange={(e) => { setStart(e.target.value); if (e.target.value > end) setEnd(e.target.value); }} required />}</Field>
            <Field label="To">{(p) => <input {...p} type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} required />}</Field>
          </div>
          <Field label="Which part of the day" hint="Half days only apply to a single day, where the leave type allows them">
            {(p) => (
              <select {...p} value={part} onChange={(e) => setPart(e.target.value)}>
                <option value="full">Whole day</option>
                <option value="am">Morning only</option>
                <option value="pm">Afternoon only</option>
              </select>
            )}
          </Field>
          <Field label="Reason (optional)">{(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />}</Field>
          <ErrorNote error={error} />
          <Status message={done} />
          <button type="submit" className="primary" disabled={busy || !typeId}>
            {busy ? "Sending…" : "Send request"}
          </button>
        </form>
      </Card>
      <Card title="My requests">
        {mine.loading ? <Loading what="requests" /> : <ErrorNote error={mine.error} />}
        {mine.data && mine.data.items.length === 0 ? <p className="muted">You have not requested leave yet.</p> : null}
        {mine.data && mine.data.items.length > 0 ? (
          <DataTable caption="My leave requests">
            <thead>
              <tr>
                <th scope="col">Dates</th>
                <th scope="col">Type</th>
                <th scope="col">Days</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {mine.data.items.map((r) => (
                <tr key={r.id}>
                  <td>{fmtRange(r.startDate, r.endDate)}</td>
                  <td>{r.leaveType}</td>
                  <td>{r.days}</td>
                  <td>
                    <span className={`badge badge-${r.status}`}>{r.status}</span>
                  </td>
                  <td>
                    {r.status === "pending" || r.status === "approved" ? (
                      <button type="button" onClick={() => cancel(r.id)} aria-label={`Cancel the request for ${fmtRange(r.startDate, r.endDate)}`}>
                        Cancel
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Approvals inbox
// ---------------------------------------------------------------------------------------------------------------------

export function ApprovalsPage() {
  const tasks = useLoad(() => request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks"), []);
  const people = useLoad(() => request<{ items: DirectoryItem[] }>("GET", "/v1/directory?limit=200"), []);
  const details = useLoad(async () => {
    const out: Record<string, LeaveRequest> = {};
    for (const t of tasks.data?.tasks ?? []) {
      if (t.entityType === "leave_request") {
        try {
          out[t.entityId] = await request<LeaveRequest>("GET", `/v1/leave/requests/${t.entityId}`);
        } catch {
          /* shown without detail */
        }
      }
    }
    return out;
  }, [tasks.data]);
  const [comment, setComment] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const name = useMemo(() => new Map((people.data?.items ?? []).map((p) => [p.id, p.name])), [people.data]);

  async function decide(t: Task, verb: "approve" | "reject") {
    setError(null);
    setDone(null);
    const text = comment[t.taskId]?.trim();
    try {
      await request("POST", `/v1/workflows/instances/${t.instanceId}/${verb}`, verb === "approve" ? { ...(text ? { comment: text } : {}) } : { reason: text ?? "" });
      setDone(verb === "approve" ? "Approved." : "Declined.");
      tasks.reload();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  return (
    <>
      <PageHeading>Approvals</PageHeading>
      <ErrorNote error={error ?? tasks.error} />
      <Status message={done} />
      {tasks.loading ? <Loading what="requests" /> : null}
      {tasks.data && tasks.data.tasks.length === 0 ? <p className="muted">Nothing is waiting for you.</p> : null}
      <ul className="plain cards">
        {tasks.data?.tasks.map((t) => {
          const d = details.data?.[t.entityId];
          const who = d ? (name.get(d.employeeId) ?? "A team member") : "A team member";
          return (
            <li key={t.taskId} className="card">
              <h2 className="h3">{d ? `${who}: ${d.leaveType} leave` : t.entityType.replace(/_/g, " ")}</h2>
              {d ? (
                <p>
                  {fmtRange(d.startDate, d.endDate)}, {d.days} {Number(d.days) === 1 ? "day" : "days"}
                  {d.reason ? <><br /><span className="muted">Reason: {d.reason}</span></> : null}
                </p>
              ) : (
                <p className="muted">Open this request in the full system to see its details.</p>
              )}
              {t.dueAt ? <p className="muted">Please decide by {fmtDate(t.dueAt)}.</p> : null}
              <Field label="Comment (optional for approval, needed to decline)">
                {(p) => <input {...p} value={comment[t.taskId] ?? ""} onChange={(e) => setComment({ ...comment, [t.taskId]: e.target.value })} maxLength={300} />}
              </Field>
              <div className="row">
                <button type="button" className="primary" onClick={() => decide(t, "approve")}>
                  Approve
                </button>
                <button type="button" onClick={() => decide(t, "reject")}>
                  Decline
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Payslips
// ---------------------------------------------------------------------------------------------------------------------

export function PayslipsPage() {
  const slips = useLoad(() => request<{ items: Payslip[] }>("GET", "/v1/me/payslips"), []);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  async function get(p: Payslip) {
    setError(null);
    setDone(null);
    try {
      await download(`/v1/me/payslips/${p.id}/download`, `payslip-${p.payDate}.pdf`);
      setDone(`Your payslip for ${fmtDate(p.payDate)} was downloaded.`);
    } catch (err) {
      setError(messageOf(err));
    }
  }
  return (
    <>
      <PageHeading>Payslips</PageHeading>
      <p className="muted">A payslip is released on the pay date.</p>
      {slips.loading ? <Loading what="payslips" /> : <ErrorNote error={error ?? slips.error} />}
      <Status message={done} />
      {slips.data && slips.data.items.length === 0 ? <p>You have no payslips yet.</p> : null}
      {slips.data && slips.data.items.length > 0 ? (
        <DataTable caption="My payslips">
          <thead>
            <tr>
              <th scope="col">Pay date</th>
              <th scope="col">Period</th>
              <th scope="col">
                <span className="sr-only">Download</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {slips.data.items.map((p) => (
              <tr key={p.id}>
                <td>{fmtDate(p.payDate)}</td>
                <td>{fmtRange(p.periodStart, p.periodEnd)}</td>
                <td>
                  <button type="button" onClick={() => get(p)} aria-label={`Download the payslip for ${fmtDate(p.payDate)}`}>
                    Download
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Team (managers)
// ---------------------------------------------------------------------------------------------------------------------

export function TeamPage({ me }: { me: Me }) {
  const from = todayIso();
  const to = new Date(Date.parse(`${from}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
  const people = useLoad(() => request<{ items: DirectoryItem[] }>("GET", "/v1/directory?limit=200"), []);
  const cal = useLoad(() => request<{ entries: Array<{ requestId: string; employeeId: string; leaveType: string; startDate: string; endDate: string; days: string; status: string }> }>("GET", `/v1/leave/calendar?from=${from}&to=${to}`), [from, to]);
  const team = useLoad(() => request<{ items: Array<{ id: string; firstName?: string; lastName?: string; employeeNo?: string; position?: string | null; department?: string | null }> }>("GET", "/v1/employees?limit=200"), []);
  const name = useMemo(() => new Map((people.data?.items ?? []).map((p) => [p.id, p.name])), [people.data]);
  return (
    <>
      <PageHeading>My team</PageHeading>
      <TeamTimeCard me={me} />
      <Card title="Who is away in the next 30 days">
        {cal.loading ? <Loading what="the calendar" /> : <ErrorNote error={cal.error} />}
        {cal.data && cal.data.entries.length === 0 ? <p className="muted">No one on your team has leave planned.</p> : null}
        {cal.data && cal.data.entries.length > 0 ? (
          <DataTable caption="Team leave in the next 30 days">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Dates</th>
                <th scope="col">Type</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {cal.data.entries.map((e) => (
                <tr key={e.requestId}>
                  <td>{name.get(e.employeeId) ?? "Team member"}</td>
                  <td>{fmtRange(e.startDate, e.endDate)}</td>
                  <td>{e.leaveType}</td>
                  <td>
                    <span className={`badge badge-${e.status}`}>{e.status}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      <Card title="People on my team">
        {team.loading ? <Loading what="your team" /> : <ErrorNote error={team.error} />}
        <ul className="plain">
          {team.data?.items.map((m) => (
            <li key={m.id}>{name.get(m.id) ?? [m.firstName, m.lastName].filter(Boolean).join(" ") ?? m.employeeNo}</li>
          ))}
        </ul>
      </Card>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Directory
// ---------------------------------------------------------------------------------------------------------------------

export function DirectoryPage({ initial = "" }: { initial?: string }) {
  const [q, setQ] = useState(initial);
  const [term, setTerm] = useState(initial);
  const [page, setPage] = useState(0);
  const size = 20;
  useEffect(() => {
    const t = setTimeout(() => {
      setTerm(q.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const r = useLoad(() => request<{ items: DirectoryItem[]; total: number }>("GET", `/v1/directory?limit=${size}&offset=${page * size}${term ? `&q=${encodeURIComponent(term)}` : ""}`), [term, page]);
  const last = Math.max(0, Math.ceil((r.data?.total ?? 0) / size) - 1);
  return (
    <>
      <PageHeading>Directory</PageHeading>
      <Field label="Search by name, position, department or email">{(p) => <input {...p} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />}</Field>
      <ErrorNote error={r.error} />
      <div role="status" aria-live="polite" className="muted">
        {r.loading ? "Searching…" : `${r.data?.total ?? 0} ${r.data?.total === 1 ? "person" : "people"} found`}
      </div>
      {r.data && r.data.items.length > 0 ? (
        <DataTable caption="Company directory">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Position</th>
              <th scope="col">Department</th>
              <th scope="col">Email</th>
              <th scope="col">Manager</th>
            </tr>
          </thead>
          <tbody>
            {r.data.items.map((p) => (
              <tr key={p.id}>
                <th scope="row">{p.name}</th>
                <td>{p.position ?? ""}</td>
                <td>{p.department ?? ""}</td>
                <td>
                  <a href={`mailto:${p.email}`}>{p.email}</a>
                </td>
                <td>{p.manager ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
      <nav aria-label="Directory pages" className="row">
        <button type="button" onClick={() => setPage(page - 1)} disabled={page === 0}>
          Previous
        </button>
        <span className="muted">
          Page {page + 1} of {last + 1}
        </span>
        <button type="button" onClick={() => setPage(page + 1)} disabled={page >= last}>
          Next
        </button>
      </nav>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------------------------------------------------

export function NotificationsPage() {
  const n = useLoad(() => request<{ notifications: Notice[]; unread: number }>("GET", "/v1/notifications?limit=50"), []);
  const [error, setError] = useState<string | null>(null);
  async function mark(id: string) {
    try {
      await request("POST", `/v1/notifications/${id}/read`, {});
      n.reload();
    } catch (err) {
      setError(messageOf(err));
    }
  }
  async function markAll() {
    try {
      await request("POST", "/v1/notifications/read-all", {});
      n.reload();
    } catch (err) {
      setError(messageOf(err));
    }
  }
  return (
    <>
      <PageHeading>Notifications</PageHeading>
      <ErrorNote error={error ?? n.error} />
      {n.loading ? <Loading what="notifications" /> : null}
      {n.data ? (
        <div className="row">
          <p role="status" aria-live="polite">
            {n.data.unread} unread
          </p>
          <button type="button" onClick={markAll} disabled={n.data.unread === 0}>
            Mark all as read
          </button>
        </div>
      ) : null}
      {n.data && n.data.notifications.length === 0 ? <p className="muted">You have no notifications.</p> : null}
      <ul className="plain cards">
        {n.data?.notifications.map((x) => (
          <li key={x.id} className={`card ${x.readAt ? "" : "unread"}`}>
            <h2 className="h3">
              {x.title}
              {x.readAt ? null : <span className="badge badge-pending">new</span>}
            </h2>
            <p>{x.body}</p>
            <p className="muted">{fmtDate(x.createdAt)}</p>
            {x.readAt ? null : (
              <button type="button" onClick={() => mark(x.id)} aria-label={`Mark "${x.title}" as read`}>
                Mark as read
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
