import { useEffect, useMemo, useState, type FormEvent, type ReactNode, type MouseEvent as ReactMouseEvent } from "react";
import { Dialog, StatusPill, statusLabel, IconAction, AddButton } from "./kit";
import { ApiError, changeStartingPassword, completeSso, download, leaveAmount, login, request, signInOptions, startSso, takeSsoReturn, type SignInOptions, type SsoProvider, type Announcement, type BalanceLine, type DirectoryItem, type LeaveFile, type LeaveRequest, type Me, type Notice, type Payslip, type Task } from "./api";
import { demoCode, DevSignIn } from "./devsignin";
import { Enrollment } from "./staff/enroll";
import { AnnouncementDialog, posterText } from "./staff/admin-settings";
import { MyTimeDashboard } from "./mytime";
import { TeamScheduleCard } from "./teamschedule";
import { TeamTimeCard } from "./teamtime";
import { WaitingCard } from "./staff/overview";
import { BirthdayBurst, isBirthday } from "./birthday";
import { Icon } from "./icons";
import { LeaveAttachPicker, LeaveFileChips, leaveFilesBody } from "./leavefiles";
import { hhmm } from "./ops";
import { isOffsetType } from "./mytime-data";
import { CorrectionDialog, OvertimeDialog } from "./time";
import { ScheduleChangeDialog, scheduleWhat, type ScheduleChange, type ShiftLite } from "./schedule";
import { ChartCard } from "./staff/orgchart";
import { noticeLink, noticeLook } from "./noticelook";
import { RequestApprovers } from "./approvers";
import { Card, DataTable, ErrorNote, Field, fmtDate, fmtRange, Loading, messageOf, PageHeading, Status, todayIso, useLoad } from "./ui";

// ---------------------------------------------------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------------------------------------------------

/** The sign-in backdrop: the HRIS logo and a calm background on the left (wide screens), the form card on the right. Drawn in CSS and inline SVG only (the page policy allows no outside images). */
function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <aside className="auth-art" aria-hidden="true">
        <svg className="auth-pattern" viewBox="0 0 800 800" preserveAspectRatio="xMidYMid slice" focusable="false">
          <g fill="none" stroke="#fff" strokeOpacity="0.09" strokeWidth="1.5">
            <circle cx="140" cy="180" r="120" /><circle cx="140" cy="180" r="220" /><circle cx="140" cy="180" r="320" />
            <circle cx="700" cy="680" r="140" /><circle cx="700" cy="680" r="260" /><circle cx="700" cy="680" r="380" />
          </g>
          <g fill="#fff" fillOpacity="0.12"><circle cx="560" cy="150" r="5" /><circle cx="620" cy="230" r="3" /><circle cx="90" cy="560" r="4" /><circle cx="250" cy="680" r="3" /><circle cx="420" cy="420" r="3" /></g>
        </svg>
        <div className="auth-art-inner">
          <img src="/icon.svg" alt="" width="72" height="72" className="auth-logo" />
          <p className="auth-name">Northgate HRIS</p>
          <p className="auth-tag">People, time and pay in one place.</p>
        </div>
      </aside>
      <div className="auth-form">
        <img src="/icon.svg" alt="Northgate HRIS" width="48" height="48" className="auth-logo-sm" />
        {children}
      </div>
    </div>
  );
}

/** After signing in with the company's starting password (D239): the person chooses their own before anything else. */
function ChooseOwnPassword({ onEnroll }: { onEnroll: () => void }) {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mismatch = again !== "" && pw !== again;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pw || pw !== again) return;
    setBusy(true);
    setError(null);
    try {
      const r = await changeStartingPassword(pw);
      if (r.needsEnrollment) onEnroll();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }
  return (
    <AuthShell>
    <main id="main" className="login">
      <PageHeading>Choose your own password</PageHeading>
      <p className="muted">You signed in with your company's starting password. Choose a password only you know; you will use it from now on.</p>
      <form onSubmit={submit} noValidate>
        <Field label="New password" hint="Your company sets the minimum length. A long phrase is best.">
          {(p) => <input {...p} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" required />}
        </Field>
        <Field label="Repeat the new password" error={mismatch ? "The passwords do not match." : null}>
          {(p) => <input {...p} type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />}
        </Field>
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !pw || pw !== again}>
          {busy ? "Saving…" : "Save and continue"}
        </button>
      </form>
    </main>
    </AuthShell>
  );
}

const MicrosoftMark = () => (
  <svg viewBox="0 0 21 21" aria-hidden="true">
    <rect x="1" y="1" width="9" height="9" fill="#f25022" />
    <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
    <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
    <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
  </svg>
);
const GoogleMark = () => (
  <svg viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#ea4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
    <path fill="#4285f4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.4-4.8 7.1l7.6 5.9c4.5-4.1 7-10.2 7-17.5z" />
    <path fill="#fbbc05" d="M10.5 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.9-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.9-6.1z" />
    <path fill="#34a853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.8 2.3-8.3 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
  </svg>
);

// the answer from Microsoft / Google arrives as ?code=…&state=… on the page address; read once (React may run an effect twice in development)
let ssoReturn: ReturnType<typeof takeSsoReturn> | undefined;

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
  const [choosingPassword, setChoosingPassword] = useState(false);
  const [ways, setWays] = useState<SignInOptions>({ password: true, microsoft: false, google: false });

  // which ways this company allows (Microsoft, Google, password): asked a moment after the company ID stops changing
  useEffect(() => {
    const slug = tenantSlug.trim();
    if (slug.length < 2) {
      setWays({ password: true, microsoft: false, google: false });
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      signInOptions(slug).then((o) => live && setWays(o)).catch(() => live && setWays({ password: true, microsoft: false, google: false }));
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [tenantSlug]);

  // coming back from Microsoft / Google: finish the sign-in
  useEffect(() => {
    if (ssoReturn === undefined) ssoReturn = takeSsoReturn();
    const back = ssoReturn;
    if (!back) return;
    ssoReturn = null;
    setBusy(true);
    void (async () => {
      try {
        if (!back.ok) throw new Error("The sign-in was not started in this browser tab. Please start again.");
        const r = await completeSso(back.code, back.state);
        if (r.needsPasswordChange) setChoosingPassword(true);
        else if (r.needsEnrollment) setEnrolling(true);
      } catch (err) {
        setError(err instanceof ApiError && err.status === 401 ? "We could not sign you in with that account. It may not be set up for this company. Ask your HR administrator." : messageOf(err));
      } finally {
        setBusy(false);
      }
    })();
  }, []);

  async function withProvider(p: SsoProvider) {
    setBusy(true);
    setError(null);
    try {
      try {
        localStorage.setItem("ng.company", tenantSlug.trim());
      } catch {
        /* optional */
      }
      await startSso(p, tenantSlug);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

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
      if (r.needsPasswordChange) setChoosingPassword(true);
      else if (r.needsEnrollment) setEnrolling(true);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === "starting_password_expired") {
        setError("Your starting password has expired. Ask HR to give you a new one.");
      } else if (err instanceof ApiError && err.code === "mfa_required") {
        setNeedCode(true);
        setError("Enter the 6-digit code from your authenticator app.");
      } else setError(err instanceof ApiError && err.status === 401 ? "The company, email or password is not right. Please check and try again." : messageOf(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (enrolling) return <Enrollment />;
  if (choosingPassword) return <ChooseOwnPassword onEnroll={() => { setChoosingPassword(false); setEnrolling(true); }} />;
  return (
    <AuthShell>
    <main id="main" className="login">
      <PageHeading>Sign in to Northgate HRIS</PageHeading>
      <form onSubmit={submit} noValidate>
        <Field label="Company ID" hint="The short name your company uses, for example acme">
          {(p) => <input {...p} value={tenantSlug} onChange={(e) => setTenant(e.target.value)} autoComplete="organization" autoCapitalize="none" required />}
        </Field>
        {ways.microsoft || ways.google ? (
          <div className="sso-buttons">
            {ways.microsoft ? (
              <button type="button" className="sso-btn" disabled={busy || !tenantSlug.trim()} onClick={() => void withProvider("microsoft")}>
                <MicrosoftMark /> Continue with Microsoft
              </button>
            ) : null}
            {ways.google ? (
              <button type="button" className="sso-btn" disabled={busy || !tenantSlug.trim()} onClick={() => void withProvider("google")}>
                <GoogleMark /> Continue with Google
              </button>
            ) : null}
          </div>
        ) : null}
        {ways.password && (ways.microsoft || ways.google) ? <div className="sso-or" role="separator">or sign in with your password</div> : null}
        {ways.password ? <>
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
        </> : null}
        <ErrorNote error={error} />
        {ways.password ? (
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        ) : null}
      </form>
      <p className="muted"><a href="/download.html">Get the app for your phone or computer</a></p>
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
    </AuthShell>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Home: the personal dashboard
// ---------------------------------------------------------------------------------------------------------------------

export function HomePage({ me }: { me: Me }) {
  const balances = useLoad(() => (me.employee ? request<{ balances: BalanceLine[] }>("GET", `/v1/leave/employees/${me.employee.id}/balance`) : Promise.resolve({ balances: [] })), [me.employee?.id]);
  const tasks = useLoad(() => (me.isManager || me.permissions.includes("leave.manage") ? request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks") : Promise.resolve({ tasks: [] })), []);
  const notices = useLoad(() => request<{ unread: number }>("GET", "/v1/notifications?unread=true&limit=1"), []);
  // only people who may read their own payslips ask for them (and see the card); others would get a refusal (D194)
  const canSlips = me.permissions.includes("payslip.read");
  const slips = useLoad(() => (canSlips ? request<{ items: Payslip[] }>("GET", "/v1/me/payslips") : Promise.resolve({ items: [] as Payslip[] })), [canSlips]);
  const news = useLoad(() => request<{ items: Announcement[] }>("GET", "/v1/announcements"), []);
  const canAnnounce = me.permissions.includes("announcement.manage");
  const [announcing, setAnnouncing] = useState(false);
  const pending = tasks.data?.tasks.length ?? 0;
  const latest = slips.data?.items[0];
  // a manager approves from Home too, as on the staff Overview: names come from the directory, as in the inbox
  const seeQueue = me.isManager || pending > 0;
  const directory = useLoad(() => (me.isManager || me.permissions.includes("leave.manage") ? request<{ items: DirectoryItem[] }>("GET", "/v1/directory?limit=200").catch(() => ({ items: [] as DirectoryItem[] })) : Promise.resolve({ items: [] as DirectoryItem[] })), []);
  const nameOf = (id: string) => directory.data?.items.find((d) => d.id === id)?.name ?? "Employee";
  const [approvedNote, setApprovedNote] = useState<string | null>(null);

  const hourNow = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Manila" }).format(new Date()));
  const greeting = hourNow < 12 ? "Good morning" : hourNow < 18 ? "Good afternoon" : "Good evening";
  const longDate = new Intl.DateTimeFormat("en-PH", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Manila" }).format(new Date());
  const unread = notices.data?.unread ?? 0;

  const queue = seeQueue ? <WaitingCard tasks={tasks.data?.tasks ?? null} loading={tasks.loading} error={tasks.error} nameOf={nameOf} today={todayIso()} limit={3} onDone={(m) => { setApprovedNote(m); tasks.reload(); }} /> : null;

  return (
    <div className="home-page">
      {/* the greeting and the announcements share one row (D213); with nothing posted the greeting takes the whole row */}
      <div className="home-head">
      <section className="home-hero" aria-label="Welcome">
        <div className="home-hero-text">
          <p className="home-eyebrow">
            {greeting} · {longDate}
          </p>
          <PageHeading>Hello, {me.displayName ?? me.employee?.name ?? "there"}</PageHeading>
          {me.employee ? (
            <p className="home-sub">
              {me.employee.position ? `${me.employee.position} · ` : ""}
              {me.employee.department ?? "no department yet"}
            </p>
          ) : (
            <p className="home-sub">Your account has no employee record, so leave and payslips are not available.</p>
          )}
        </div>
        <ul className="home-chips" aria-label="At a glance">
          <li>
            <a href="#/notifications">
              <Icon name="bell" />
              <span>
                <b>{notices.data ? unread : "…"}</b> unread
              </span>
            </a>
          </li>
          {latest ? (
            <li>
              <a href="#/payslips">
                <Icon name="payslips" />
                <span>
                  Last pay <b>{fmtDate(latest.payDate)}</b>
                </span>
              </a>
            </li>
          ) : null}
          {me.isManager || pending > 0 ? (
            <li>
              <a href="#/approvals">
                <Icon name="inbox" />
                <span>
                  <b>{tasks.data ? pending : "…"}</b> to approve
                </span>
              </a>
            </li>
          ) : null}
        </ul>
      </section>
      {/* announcements beside the greeting, only when something is posted (D213); HR posts from Admin > Announcements when there is none */}
      {news.data && news.data.items.length > 0 ? (
        <section className="card home-news-top" id="announcements" aria-labelledby="home-news-h">
          <div className="card-head">
            <h2 id="home-news-h">
              <Icon name="bell" /> Announcements
              {news.data && news.data.items.length > 0 ? <span className="pill pill-accent">{news.data.items.length} new</span> : null}
            </h2>
            {canAnnounce ? (
              <div className="row">
                {/* icon only, "New announcement" as its tooltip (D295) */}
                <AddButton label="New announcement" onClick={() => setAnnouncing(true)} />
                <a href="#/admin/announcements" className="button small">
                  Manage
                </a>
              </div>
            ) : null}
          </div>
          <ErrorNote error={news.error} />
          {/* focusable so the list can be scrolled by keyboard when it is longer than the card */}
          <div className="home-news-list" role="region" aria-label="Announcement messages" tabIndex={0}>
            {news.data?.items.map((a) => (
              <article key={a.id} className={`announcement${isBirthday(a) ? " announcement-bday" : ""}`}>
                {isBirthday(a) ? <BirthdayBurst /> : null}
                <h3>{a.title}</h3>
                <p className="muted">
                  {isBirthday(a) ? "Birthday greeting · " : posterText(a.postedBy) ? `Posted by ${posterText(a.postedBy)} · ` : ""}
                  {fmtDate(a.publishAt)}
                </p>
                <p>{a.body}</p>
              </article>
            ))}
          </div>
        </section>
      ) : null}
      </div>
      <Status message={approvedNote} />
      {/* then my time: the clock, File a request and the tiles (D205); a manager's "Waiting for you" sits on top of its right column,
          above the payslips (D214); without an employee record there is no my time, so it gets its own row */}
      {me.employee ? <MyTimeDashboard me={me} side={queue} /> : <div className="home-top">{queue}</div>}
      {announcing ? (
        <AnnouncementDialog
          onClose={() => setAnnouncing(false)}
          onDone={() => {
            setAnnouncing(false);
            news.reload();
          }}
        />
      ) : null}
      {/* late arrivals and the team's time in / out live on the Time clock page (D205); the Notifications card is gone, the unread
          count is in the chips under the greeting (D206) */}
      {/* the "Latest payslip" card is gone (D212): the "Last pay" chip under the greeting and Payslips in My time cover it; what is
          left here is only for an account without an employee record */}
      {me.employee ? null : (
      <div className="grid home-grid">
        <Card title="Leave balances">
          {balances.loading ? <Loading what="balances" /> : <ErrorNote error={balances.error} />}
          {balances.data && balances.data.balances.length === 0 ? <p className="muted">No leave balances yet.</p> : null}
          <ul className="plain">
            {balances.data?.balances.map((b) => (
              <li key={b.leaveTypeId}>
                <strong>{b.name}</strong>: {leaveAmount(b.available, b.unit)} available
                {b.pending !== "0.00" && b.pending !== "0" ? <span className="muted"> ({leaveAmount(b.pending, b.unit)} waiting for approval)</span> : null}
              </li>
            ))}
          </ul>
          <a href="#/leave" className="button">
            Request leave
          </a>
        </Card>
      </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Leave: request center
// ---------------------------------------------------------------------------------------------------------------------

// "Requests" in the side menu (D226; it was "Leave"): one place to file every kind of request and follow them: leave (with its balances),
// overtime, a punch fix, a schedule change and offset; below, all of the person's requests in one list, by kind and status. #/requests
// and #/leave both open it, so older links (Home's offset button, the leave e-mails) keep working.
type ReqKind = "leave" | "overtime" | "correction" | "schedule";
interface MyRequestRow {
  key: string;
  kind: ReqKind;
  /** the day the request is about, for the order (newest first) */
  sortDate: string;
  when: string;
  what: string;
  reason: string | null;
  /** files attached to a leave request (D322) */
  files?: LeaveFile[];
  status: string;
  cancel: { path: string; label: string } | null;
  /** the approval behind it, for who approves (D264) */
  instanceId: string | null;
}
const KIND_NAME: Record<ReqKind, string> = { leave: "Leave", overtime: "Overtime", correction: "Punch fix", schedule: "Schedule change" };
interface MyOvertime {
  id: string;
  workflowInstanceId?: string | null;
  workDate: string;
  minutes: number;
  /** Paid, or added to offset hours (D270). */
  creditAs?: "pay" | "offset";
  reason: string | null;
  status: string;
}
interface MyCorrection {
  id: string;
  workflowInstanceId?: string | null;
  workDate: string;
  direction: string;
  correctedAt: string;
  reason: string;
  status: string;
}

export function LeavePage({ me, initialType }: { me: Me; initialType?: string }) {
  const emp = me.employee;
  const canLeave = me.permissions.includes("leave.request");
  const canTime = me.permissions.includes("attendance.request");
  const balances = useLoad(() => (emp && canLeave ? request<{ balances: BalanceLine[] }>("GET", `/v1/leave/employees/${emp.id}/balance`) : Promise.resolve({ balances: [] as BalanceLine[] })), [emp?.id, canLeave]);
  const mine = useLoad(() => (emp && canLeave ? request<{ items: LeaveRequest[] }>("GET", `/v1/leave/requests?employeeId=${emp.id}`) : Promise.resolve({ items: [] as LeaveRequest[] })), [emp?.id, canLeave]);
  // the time requests: each list on its own, so one that fails never hides the others
  const time = useLoad(async () => {
    if (!emp || !canTime) return { ot: [] as MyOvertime[], corr: [] as MyCorrection[], sched: [] as ScheduleChange[], shifts: new Map<string, ShiftLite>() };
    const q = `?employeeId=${emp.id}`;
    const [ot, corr, sched, shifts] = await Promise.all([
      request<{ items: MyOvertime[] }>("GET", `/v1/attendance/overtime${q}`).catch(() => ({ items: [] as MyOvertime[] })),
      request<{ items: MyCorrection[] }>("GET", `/v1/attendance/corrections${q}`).catch(() => ({ items: [] as MyCorrection[] })),
      request<{ items: ScheduleChange[] }>("GET", `/v1/attendance/schedule-changes${q}`).catch(() => ({ items: [] as ScheduleChange[] })),
      request<{ items: ShiftLite[] }>("GET", "/v1/attendance/shifts").catch(() => ({ items: [] as ShiftLite[] })),
    ]);
    return { ot: ot.items, corr: corr.items, sched: sched.items, shifts: new Map(shifts.items.map((x) => [x.id, x])) };
  }, [emp?.id, canTime]);
  // the leave form is a modal: opened by a button, by a balance tile (that type picked), or on arrival with ?type= (File offset on Home)
  const [asking, setAsking] = useState<string | null>(initialType ?? null);
  const [dialog, setDialog] = useState<null | "ot" | "corr" | "sched">(null);
  const [show, setShow] = useState("all");
  const [kind, setKind] = useState<"all" | ReqKind>("all");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (!emp)
    return (
      <>
        <PageHeading>Requests</PageHeading>
        <p>Your account has no employee record, so you cannot file requests.</p>
      </>
    );

  async function cancel(path: string) {
    setError(null);
    setDone(null);
    try {
      await request("POST", path, {});
      setDone("The request was cancelled.");
      mine.reload();
      balances.reload();
      time.reload();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  const lines = balances.data?.balances ?? [];
  const offset = lines.find((b) => isOffsetType(b));
  const firstLeave = lines.find((b) => !isOffsetType(b))?.leaveTypeId ?? lines[0]?.leaveTypeId ?? "";
  const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ""));
  const PART: Record<string, string> = { full: "whole day", am: "morning", pm: "afternoon" };
  const mins = (n: number) => `${Math.floor(n / 60)}h ${String(n % 60).padStart(2, "0")}m`;

  const rows: MyRequestRow[] = [
    ...(mine.data?.items ?? []).map((r): MyRequestRow => ({
      key: `l${r.id}`,
      kind: "leave",
      sortDate: r.startDate,
      when: fmtRange(r.startDate, r.endDate),
      what: `${r.leaveType} · ${r.startTime && r.endTime ? `${r.startTime} to ${r.endTime}` : (PART[r.dayPart] ?? "whole day")} · ${leaveAmount(r.days, r.unit)}${r.filedLate ? " · filed late" : ""}`,
      reason: r.reason,
      ...(r.attachments?.length ? { files: r.attachments } : {}),
      status: r.status,
      cancel: r.status === "pending" || r.status === "approved" ? { path: `/v1/leave/requests/${r.id}/cancel`, label: `Cancel the request for ${fmtRange(r.startDate, r.endDate)}` } : null,
      instanceId: r.workflowInstanceId ?? null,
    })),
    ...(time.data?.ot ?? []).map((o): MyRequestRow => ({
      key: `o${o.id}`,
      kind: "overtime",
      sortDate: o.workDate,
      when: fmtDate(o.workDate),
      what: `Overtime of ${mins(o.minutes)}${o.creditAs === "offset" ? " · as offset" : ""}`,
      reason: o.reason,
      status: o.status,
      cancel: o.status === "pending" ? { path: `/v1/attendance/overtime/${o.id}/cancel`, label: `Cancel the overtime request for ${fmtDate(o.workDate)}` } : null,
      instanceId: o.workflowInstanceId ?? null,
    })),
    ...(time.data?.corr ?? []).map((c): MyRequestRow => ({
      key: `c${c.id}`,
      kind: "correction",
      sortDate: c.workDate,
      when: fmtDate(c.workDate),
      what: `Time ${c.direction === "in" ? "in" : "out"} set to ${hhmm(c.correctedAt)}`,
      reason: c.reason,
      status: c.status,
      cancel: c.status === "pending" ? { path: `/v1/attendance/corrections/${c.id}/cancel`, label: `Cancel the punch fix for ${fmtDate(c.workDate)}` } : null,
      instanceId: c.workflowInstanceId ?? null,
    })),
    ...(time.data?.sched ?? []).map((x): MyRequestRow => ({
      key: `s${x.id}`,
      kind: "schedule",
      sortDate: x.effectiveFrom,
      when: x.kind === "regular" ? `From ${fmtDate(x.effectiveFrom)}` : fmtRange(x.effectiveFrom, x.effectiveTo ?? x.effectiveFrom),
      what: scheduleWhat(x, time.data?.shifts ?? new Map()),
      reason: x.reason,
      status: x.status,
      cancel: x.status === "pending" ? { path: `/v1/attendance/schedule-changes/${x.id}/cancel`, label: `Cancel the schedule change from ${fmtDate(x.effectiveFrom)}` } : null,
      instanceId: x.workflowInstanceId ?? null,
    })),
  ].sort((a, b) => b.sortDate.localeCompare(a.sortDate));
  const kinds = (Object.keys(KIND_NAME) as ReqKind[]).filter((k) => rows.some((r) => r.kind === k));
  const ofKind = rows.filter((r) => kind === "all" || r.kind === kind);
  const statuses = ["pending", "approved", "rejected", "cancelled", "expired"].filter((s) => ofKind.some((r) => r.status === s));
  const shown = ofKind.filter((r) => show === "all" || r.status === show);
  const waiting = rows.filter((r) => r.status === "pending").length;
  const loaded = mine.data !== null && time.data !== null;
  const askLeave = (typeId: string) => {
    setDone(null);
    setAsking(typeId);
  };
  const open = (d: "ot" | "corr" | "sched") => {
    setDone(null);
    setDialog(d);
  };

  return (
    <>
      <div className="ph">
        <div>
          <PageHeading>Requests</PageHeading>
          <p className="muted">{loaded ? `${waiting} waiting approval · ${rows.length} requests in all` : "File a request and follow it here"}</p>
        </div>
        {canLeave ? (
          <div className="ph-a">
            <button type="button" className="primary" onClick={() => askLeave(firstLeave)} disabled={!balances.data || lines.length === 0}>
              <Icon name="plus" /> Request leave
            </button>
          </div>
        ) : null}
      </div>
      <Status message={done} />
      <ErrorNote error={error} />

      <section className="card" aria-labelledby="req-file-h">
        <div className="card-head">
          <h2 id="req-file-h">File a request</h2>
          <span className="card-sub">Goes to your approvers: your manager, and HR where needed</span>
        </div>
        <div className="file-actions">
          {canLeave ? (
            <button type="button" className="action" onClick={() => askLeave(firstLeave)} disabled={!balances.data || lines.length === 0}>
              <span className="action-ic ic-info">
                <Icon name="leave" />
              </span>
              <span>
                <b>Leave</b>
                <span>Vacation, sick and others</span>
              </span>
            </button>
          ) : null}
          {canTime ? (
            <button type="button" className="action" onClick={() => open("ot")}>
              <span className="action-ic ic-ot">
                <Icon name="clock" />
              </span>
              <span>
                <b>Overtime</b>
                <span>Hours past your shift</span>
              </span>
            </button>
          ) : null}
          {canTime ? (
            <button type="button" className="action" onClick={() => open("corr")}>
              <span className="action-ic ic-err">
                <Icon name="edit" />
              </span>
              <span>
                <b>Fix a punch</b>
                <span>Missed or wrong time in or out</span>
              </span>
            </button>
          ) : null}
          {canTime ? (
            <button type="button" className="action" onClick={() => open("sched")}>
              <span className="action-ic ic-ok">
                <Icon name="time" />
              </span>
              <span>
                <b>Change schedule</b>
                <span>Another shift or a day off</span>
              </span>
            </button>
          ) : null}
          {canLeave && offset ? (
            <button type="button" className="action" onClick={() => askLeave(offset.leaveTypeId)}>
              <span className="action-ic ic-ok">
                <Icon name="swap" />
              </span>
              <span>
                <b>Offset</b>
                <span>{leaveAmount(offset.available || 0, offset.unit)} to use</span>
              </span>
            </button>
          ) : null}
        </div>
      </section>

      {canLeave ? balances.loading ? <Loading what="your leave balances" /> : <ErrorNote error={balances.error} /> : null}
      {canLeave && balances.data && lines.length === 0 ? <p className="muted">No leave credits yet. HR sets up the kinds of leave and how many days you earn.</p> : null}
      {lines.length > 0 ? (
        <ul className="kpis leave-left" aria-label="Leave remaining">
          {lines.map((b, i) => {
            const left = Number(b.available || 0);
            const total = Number(b.balance || 0);
            const waitingDays = Number(b.pending || 0);
            const usedShare = total > 0 ? Math.max(0, Math.min(1, (total - left) / total)) : 1;
            return (
              <li key={b.leaveTypeId}>
                <button type="button" className={`kpi leave-tile leave-c${i % 4}${left <= 0 ? " empty" : ""}`} onClick={() => askLeave(b.leaveTypeId)} aria-label={`Request ${b.name}: ${num(left)}${b.unit === "hours" ? (left === 1 ? " hour" : " hours") : ""} left of ${leaveAmount(total, b.unit)}`}>
                  <span className="kpi-l">{b.name}</span>
                  <span className="kpi-v">
                    {num(left)}
                    <span className="of"> {b.unit === "hours" ? (left === 1 ? "hour" : "hours") : ""} left</span>
                  </span>
                  <svg className="leave-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                    <rect className="leave-bar-track" x="0" y="0" width="100" height="6" rx="3" />
                    {waitingDays > 0 && total > 0 ? <rect className="leave-bar-wait" x="0" y="0" width={Math.min(100, (100 * (left + waitingDays)) / total)} height="6" rx="3" /> : null}
                    <rect className="leave-bar-fill" x="0" y="0" width={100 * (1 - usedShare)} height="6" rx="3" />
                  </svg>
                  <span className="kpi-s">of {leaveAmount(total, b.unit)}</span>
                  {waitingDays > 0 ? <span className="pill pill-warn leave-wait">{leaveAmount(waitingDays, b.unit)} waiting approval</span> : null}
                  <span className="leave-tile-go" aria-hidden="true">
                    Request <Icon name="chev" />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      <section className="card flush leave-mine" aria-labelledby="leave-mine-h">
        <div className="card-head leave-mine-h">
          <h2 id="leave-mine-h">My requests</h2>
          {kinds.length > 1 ? (
            <div className="chips" role="group" aria-label="Kind of request">
              {(["all", ...kinds] as Array<"all" | ReqKind>).map((k) => (
                <button
                  key={k}
                  type="button"
                  className="chip"
                  aria-pressed={kind === k}
                  onClick={() => {
                    setKind(k);
                    setShow("all");
                  }}
                >
                  {k === "all" ? "All kinds" : KIND_NAME[k]} <span className="chip-n">{k === "all" ? rows.length : rows.filter((r) => r.kind === k).length}</span>
                </button>
              ))}
            </div>
          ) : null}
          {statuses.length > 0 ? (
            <div className="chips" role="group" aria-label="Show requests">
              {["all", ...statuses].map((s) => (
                <button key={s} type="button" className="chip" aria-pressed={show === s} onClick={() => setShow(s)}>
                  {s === "all" ? "All" : statusLabel(s)} <span className="chip-n">{s === "all" ? ofKind.length : ofKind.filter((r) => r.status === s).length}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        {mine.loading || time.loading ? <Loading what="requests" /> : <ErrorNote error={mine.error ?? time.error} />}
        {loaded && rows.length === 0 ? <p className="muted leave-none">You have not filed any requests yet. Use “File a request” above{canLeave ? " or press one of the balances" : ""}.</p> : null}
        {rows.length > 0 ? (
          <DataTable caption="All my requests, newest first">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Request</th>
                <th scope="col">Details</th>
                <th scope="col">Reason</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 ? (
                <tr>
                  <td colSpan={6}>No requests match.</td>
                </tr>
              ) : (
                shown.map((r) => (
                  <tr key={r.key}>
                    <td>{r.when}</td>
                    <td>{KIND_NAME[r.kind]}</td>
                    <td>{r.what}</td>
                    <td className="leave-reason">
                      {r.reason ?? <span className="muted">None given</span>}
                      <LeaveFileChips files={r.files} />
                    </td>
                    <td>
                      <StatusPill status={r.status} />
                      <RequestApprovers instanceId={r.instanceId} status={r.status} label={`${KIND_NAME[r.kind]}, ${r.when}`} />
                    </td>
                    <td className="leave-act">
                      {r.cancel ? (
                        <IconAction icon="x" tip="Cancel" label={r.cancel.label} onClick={() => void cancel(r.cancel!.path)} />
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </section>
      {asking !== null && lines.length > 0 ? (
        <LeaveRequestDialog
          balances={lines}
          initialType={lines.some((b) => b.leaveTypeId === asking) ? asking : lines[0]!.leaveTypeId}
          onClose={() => setAsking(null)}
          onDone={(message) => {
            setAsking(null);
            setDone(message);
            mine.reload();
            balances.reload();
          }}
        />
      ) : null}
      {dialog === "ot" ? (
        <OvertimeDialog
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            setDone("Overtime request sent.");
            time.reload();
          }}
        />
      ) : null}
      {dialog === "corr" ? (
        <CorrectionDialog
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            setDone("Punch fix sent.");
            time.reload();
          }}
        />
      ) : null}
      {dialog === "sched" ? (
        <ScheduleChangeDialog
          employeeId={emp.id}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            setDone("Schedule change sent for approval.");
            time.reload();
          }}
        />
      ) : null}
    </>
  );
}

/** The leave request form, in a modal. The balance of the chosen type is shown beside the dates. */
function LeaveRequestDialog({ balances, initialType, onClose, onDone }: { balances: BalanceLine[]; initialType: string; onClose: () => void; onDone: (message: string) => void }) {
  const [typeId, setType] = useState(initialType);
  const [start, setStart] = useState(todayIso());
  const [end, setEnd] = useState(todayIso());
  const [part, setPart] = useState("full");
  const [from, setFrom] = useState("08:00");
  const [to, setTo] = useState("12:00");
  const [reason, setReason] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = balances.find((b) => b.leaveTypeId === typeId);
  const inHours = chosen?.unit === "hours";
  // the company decides per type whether a file is asked for, welcome or not taken at all (D322)
  const attach = chosen?.attachment ?? "off";
  // a type counted in hours can be filed from a time to a time on one day (D270); its balance shows in hours
  const byTime = inHours && part === "hours";
  useEffect(() => {
    if (!inHours && part === "hours") setPart("full");
  }, [inHours, part]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    // with a limit ("only over 2 days") the server judges the length; without one the form can tell at once
    if (attach === "required" && !chosen?.attachmentAfter && files.length === 0) {
      setError(`${chosen?.name ?? "This leave"} needs a supporting file. Choose one under "Supporting file".`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = byTime
        ? { leaveTypeId: typeId, startDate: start, endDate: start, startTime: from, endTime: to }
        : { leaveTypeId: typeId, startDate: start, endDate: end, ...(part !== "full" ? { dayPart: part } : {}) };
      const r = await request<LeaveRequest>("POST", "/v1/leave/requests", {
        ...body, ...(reason.trim() ? { reason: reason.trim() } : {}), ...(attach !== "off" && files.length > 0 ? { attachments: await leaveFilesBody(files) } : {}),
      });
      const when = r.startTime && r.endTime ? `${fmtRange(r.startDate, r.endDate)}, ${r.startTime} to ${r.endTime}` : fmtRange(r.startDate, r.endDate);
      onDone(`Your request for ${leaveAmount(r.days, r.unit)} (${when}) was sent to your manager.`);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }
  return (
    <Dialog title="Request leave" onClose={onClose}>
      <form onSubmit={submit} noValidate className="leave-form">
        <Field label="Type of leave" {...(chosen && Number(chosen.pending || 0) > 0 ? { hint: `${leaveAmount(chosen.pending, chosen.unit)} of this type already waiting approval` } : {})}>
          {(p) => (
            <select {...p} value={typeId} onChange={(e) => setType(e.target.value)} required>
              {balances.map((b) => (
                <option key={b.leaveTypeId} value={b.leaveTypeId}>
                  {b.name} ({leaveAmount(b.available, b.unit)} available)
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="How much" hint={inHours ? "This leave is counted in hours. Whole days count each day's shift hours." : "Half days only apply to a single day, where the leave type allows them"}>
          {(p) => (
            <select {...p} value={part} onChange={(e) => setPart(e.target.value)}>
              {inHours ? <option value="hours">Some hours (from a time to a time)</option> : null}
              <option value="full">Whole day{byTime ? "" : "s"}</option>
              <option value="am">Morning only</option>
              <option value="pm">Afternoon only</option>
            </select>
          )}
        </Field>
        {byTime ? (
          <div className="leave-form-row">
            <Field label="Date">{(p) => <input {...p} type="date" value={start} onChange={(e) => { setStart(e.target.value); setEnd(e.target.value); }} required />}</Field>
            <Field label="From">{(p) => <input {...p} type="time" value={from} onChange={(e) => setFrom(e.target.value)} required />}</Field>
            <Field label="To">{(p) => <input {...p} type="time" value={to} onChange={(e) => setTo(e.target.value)} required />}</Field>
          </div>
        ) : (
          <div className="leave-form-row">
            <Field label="From">{(p) => <input {...p} type="date" value={start} onChange={(e) => { setStart(e.target.value); if (e.target.value > end) setEnd(e.target.value); }} required />}</Field>
            <Field label="To">{(p) => <input {...p} type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} required />}</Field>
          </div>
        )}
        <Field label="Reason (optional)">{(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />}</Field>
        {attach !== "off" ? <LeaveAttachPicker mode={attach} after={chosen?.attachmentAfter} unit={chosen?.unit} files={files} onChange={setFiles} /> : null}
        <ErrorNote error={error} />
        <div className="row">
          <button type="submit" className="primary" disabled={busy || !typeId}>
            {busy ? "Sending…" : "Send request"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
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
                  {fmtRange(d.startDate, d.endDate)}, {leaveAmount(d.days, d.unit)}
                  {d.reason ? <><br /><span className="muted">Reason: {d.reason}</span></> : null}
                  {d.attachments?.length ? <><br /><LeaveFileChips files={d.attachments} /></> : null}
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
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const all = useMemo(() => slips.data?.items ?? [], [slips.data]);
  const years = useMemo(() => [...new Set(all.map((p) => p.payDate.slice(0, 4)))].sort().reverse(), [all]);
  const rows = all.filter((p) => (!year || p.payDate.startsWith(year)) && (!month || p.payDate.slice(5, 7) === month));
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
      <PageHeading info={<p>A payslip is released on the pay date.</p>}>Payslips</PageHeading>
      <p role="note" className="note-lock">
        <b>The PDF has a password:</b> your employee number, a dash, and your birth month and day as four digits. For example, employee number EMP-000123 born on 14 July opens with <b>EMP-000123-0714</b>.
      </p>
      {slips.loading ? <Loading what="payslips" /> : <ErrorNote error={error ?? slips.error} />}
      <Status message={done} />
      {slips.data && slips.data.items.length === 0 ? <p>You have no payslips yet.</p> : null}
      {all.length > 0 ? (
        <section className="card flush" aria-label="Payslip list">
          <form role="search" aria-label="Filter payslips" className="tb" onSubmit={(e) => e.preventDefault()}>
            <div className="chips" role="group" aria-label="Year">
              {["", ...years].map((y) => (
                <button key={y || "all"} type="button" className="chip" aria-pressed={year === y} onClick={() => setYear(y)}>
                  {y || "All years"}
                </button>
              ))}
            </div>
            <div className="tb-f">
              <Field label="Pay month">
                {(p) => (
                  <select {...p} value={month} onChange={(e) => setMonth(e.target.value)}>
                    <option value="">All months</option>
                    {MONTHS.map((m, i) => (
                      <option key={m} value={String(i + 1).padStart(2, "0")}>
                        {m}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
          </form>
          <p className="sr-only" role="status">
            {rows.length} of {all.length} payslips shown
          </p>
          <DataTable caption="My payslips" filter={false}>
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
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={3} className="muted">
                    No payslips match this filter.
                  </td>
                </tr>
              ) : null}
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>{fmtDate(p.payDate)}</td>
                  <td>{fmtRange(p.periodStart, p.periodEnd)}</td>
                  <td>
                    <IconAction icon="download" tip="Download" label={`Download the payslip for ${fmtDate(p.payDate)}`} onClick={() => get(p)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </section>
      ) : null}
    </>
  );
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// ---------------------------------------------------------------------------------------------------------------------
// Team (managers)
// ---------------------------------------------------------------------------------------------------------------------

export function TeamPage({ me }: { me: Me }) {
  // who is away is shown in the Team schedule calendar, on the days themselves (D238)
  return (
    <>
      <PageHeading>My team</PageHeading>
      <TeamTimeCard me={me} />
      <TeamScheduleCard me={me} />
      {/* D210: the reporting lines of the manager's own team (GET /v1/org/chart is limited to who they may see); view only here,
          moves stay on Organization. */}
      <ChartCard org={null} canMove={false} title="My team's org chart" rootLabel="My team" teamOnly />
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
      <ErrorNote error={r.error} />
      <section className="card flush" aria-label="People list">
      <form role="search" aria-label="Search the directory" className="tb dir-tb" onSubmit={(e) => e.preventDefault()}>
        <Field label="Search by name, position, department or email">{(p) => <input {...p} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />}</Field>
        <div role="status" aria-live="polite" className="muted dir-count">
          {r.loading ? "Searching…" : `${r.data?.total ?? 0} ${r.data?.total === 1 ? "person" : "people"} found`}
        </div>
      </form>
      {r.data && r.data.items.length > 0 ? (
        <DataTable caption="Company directory" filter={false}>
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
      </section>
      <nav aria-label="Directory pages" className="row dir-pages">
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
  /** D301: clicking a notice marks it read and opens what it is about (a Ctrl/Cmd/middle click opens a new tab as usual). */
  async function openNotice(e: ReactMouseEvent<HTMLAnchorElement>, x: Notice, link: string) {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
      if (!x.readAt) void request("POST", `/v1/notifications/${x.id}/read`, {}).catch(() => undefined);
      return;
    }
    e.preventDefault();
    if (!x.readAt) {
      try {
        await request("POST", `/v1/notifications/${x.id}/read`, {});
      } catch {
        /* still open it */
      }
    }
    window.location.hash = link;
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
        <div className="row ntf-head">
          <p role="status" aria-live="polite">
            {n.data.unread} unread
          </p>
          <button type="button" className="small" onClick={markAll} disabled={n.data.unread === 0}>
            Mark all as read
          </button>
        </div>
      ) : null}
      {n.data && n.data.notifications.length === 0 ? <p className="muted">You have no notifications.</p> : null}
      <ul className="plain ntf-list">
        {n.data?.notifications.map((x) => {
          const look = noticeLook(x.title, x.body);
          const link = noticeLink(x);
          return (
            <li key={x.id} className={`ntf ntf-${look.tone} ${x.readAt ? "" : "unread"}`}>
              <span className={`ntf-ic ntf-ic-${look.tone}`} aria-hidden="true">
                <Icon name={look.icon} />
              </span>
              <div className="ntf-main">
                <h2 className="ntf-title">
                  {link ? (
                    <a className="ntf-open" href={`#${link}`} onClick={(e) => void openNotice(e, x, link)}>
                      {x.title}
                    </a>
                  ) : (
                    x.title
                  )}
                  {x.readAt ? null : <span className="badge badge-info">new</span>}
                </h2>
                <p className="ntf-body">{x.body}</p>
                <p className="ntf-meta">
                  <span className="ntf-kind">{look.kind}</span>
                  {look.outcome ? <span className={`badge ntf-badge-${look.tone}`}>{look.outcome}</span> : null}
                  <span>{fmtDate(x.createdAt)}</span>
                  {link ? (
                    <a className="ntf-open ntf-go" href={`#${link}`} onClick={(e) => void openNotice(e, x, link)} tabIndex={-1} aria-hidden="true">
                      {String((x.data as { details?: { action?: { label?: string } } } | undefined)?.details?.action?.label ?? "Open")} →
                    </a>
                  ) : null}
                </p>
              </div>
              {x.readAt ? null : (
                <button type="button" className="small" onClick={() => mark(x.id)} aria-label={`Mark "${x.title}" as read`}>
                  Mark as read
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
