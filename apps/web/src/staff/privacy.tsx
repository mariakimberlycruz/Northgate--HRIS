import { useState, type ReactNode } from "react";
import { request, saveText, qs, type Me } from "../api";
import {
  Banner,
  Confirm,
  Dialog,
  Form,
  Pager,
  SelectField,
  SubNav,
  TextField,
  statusLabel,
  useAction,
  StatusPill,
  IconAction,
} from "../kit";
import {
  Card,
  DataTable,
  ErrorNote,
  Field,
  fmtDate,
  Loading,
  PageHeading,
  Status,
  useLoad,
} from "../ui";
import { MyDetailsCard } from "../mydetails";

// Privacy tooling for the company's data protection officer, HR and the owner (BRS 7.5): data subject requests, retention and purge,
// consent and legal basis, and the personal data breach register. Screens hide what a role cannot do; every action is refused again by
// the API. No screen shows a government number, bank account or salary: they are only ever "on file", and the person sees their own
// values in their own export (My data).

const fmtInstant = (iso: string | null): string =>
  iso
    ? new Intl.DateTimeFormat("en-PH", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Manila",
      }).format(new Date(iso))
    : "";
const toIso = (local: string): string | undefined =>
  local ? new Date(local).toISOString() : undefined;
const short = (id: string | null) => (id ? id.slice(0, 8) : "");
const hours = (h: number) => `${Math.abs(Math.round(h * 10) / 10)} hours`;

const SECTIONS = [
  { key: "requests", label: "Requests", href: "#/privacy" },
  {
    key: "retention",
    label: "Retention and purge",
    href: "#/privacy/retention",
  },
  {
    key: "consent",
    label: "Consent and legal basis",
    href: "#/privacy/consent",
  },
  { key: "breaches", label: "Breach register", href: "#/privacy/breaches" },
];
function Frame({
  current,
  title,
  info,
  children,
}: {
  current: string;
  title: string;
  info?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <PageHeading info={info}>{title}</PageHeading>
      <SubNav label="Privacy sections" items={SECTIONS} current={current} />
      {children}
    </>
  );
}

interface Overview {
  requests: { open: number; overdue: number };
  breaches: { open: number; overdue: number };
  consentActions: { open: number };
  fileRemovals: { pending: number; failed: number };
  ledger: { pending: number; failed: number };
  lastScheduledCheck: null | {
    at: string;
    classes: Array<{
      id: string;
      dataClass: string;
      label: string;
      eligibleCount: number;
      protected: boolean;
      reviewed: boolean;
      used: boolean;
    }>;
    totalPurgeable: number;
    totalReportOnly: number;
    reviewed: boolean;
  };
}

/** One look for the officer: what is open, what is overdue, what is waiting to be removed from storage, and what the weekly retention check found. */
function OverviewStrip() {
  const o = useLoad(() => request<Overview>("GET", "/v1/privacy/overview"), []);
  if (!o.data) return o.error ? <ErrorNote error={o.error} /> : null;
  const d = o.data;
  const check = d.lastScheduledCheck;
  // counts that link to their section instead of six sentences (D291); the long explanations sit behind the card's "i"
  const tiles: Array<{ label: string; value: number | string; warn?: string | null; sub?: string; href?: string }> = [
    { label: "Requests open", value: d.requests.open, warn: d.requests.overdue ? `${d.requests.overdue} overdue` : null, href: "#/privacy" },
    { label: "Breaches open", value: d.breaches.open, warn: d.breaches.overdue ? `${d.breaches.overdue} past the 72 hours` : null, href: "#/privacy/breaches" },
    { label: "Consent withdrawals waiting", value: d.consentActions.open, href: "#/privacy/consent" },
    { label: "Stored files to remove", value: d.fileRemovals.pending, warn: d.fileRemovals.failed ? `${d.fileRemovals.failed} failed, will retry` : null },
    { label: "Erasure ledger entries to write", value: d.ledger.pending, warn: d.ledger.failed ? `${d.ledger.failed} failed, will retry` : null },
    {
      label: "Past retention, could be purged",
      value: check ? check.totalPurgeable : "—",
      sub: check ? `Checked ${fmtInstant(check.at)} · ${check.reviewed ? "reviewed" : "not reviewed yet"}` : "The weekly check has not run yet",
      href: "#/privacy/retention",
    },
  ];
  return (
    <Card
      title="Needs attention"
      info={
        <>
          <p>Erasure ledger entries are the record that lets a restore be repaired; they are written to storage by a job, and a failed one is retried.</p>
          <p>
            {check
              ? `Weekly retention check, ${fmtInstant(check.at)}: ${check.totalPurgeable} records are past their period and could be purged; ${check.totalReportOnly} more are past theirs but are never purged by the job. Nothing was purged.`
              : "The weekly retention check has not run yet."}
          </p>
        </>
      }
    >
      <ul className="plain pv-tiles">
        {tiles.map((t) => {
          const body = (
            <>
              <span className="pv-l">{t.label}</span>
              <strong className="pv-n">{t.value}</strong>
              {t.warn ? <span className="pill pill-err">{t.warn}</span> : null}
              {t.sub ? <span className="pv-s">{t.sub}</span> : null}
            </>
          );
          return <li key={t.label}>{t.href ? <a href={t.href} className="pv-tile">{body}</a> : <div className="pv-tile">{body}</div>}</li>;
        })}
      </ul>
    </Card>
  );
}

interface Person {
  id: string;
  employeeNo: string;
  name: string;
  status: string;
}

/** Search by employee number or name (people who have left are included), then pick one. */
function PersonPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string, label: string) => void;
}) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Person[] | null>(null);
  const search = useAction();
  return (
    <div className="picker">
      <div className="row top">
        <TextField
          label="Find a person"
          value={q}
          onChange={setQ}
          hint="Employee number or name, at least two letters. People who have left are included."
          autoComplete="off"
        />
        <button
          type="button"
          disabled={search.busy || q.trim().length < 2}
          onClick={() =>
            void search.run(async () => {
              const r = await request<{ items: Person[] }>(
                "GET",
                `/v1/privacy/people${qs({ q: q.trim() })}`,
              );
              setFound(r.items);
              if (r.items.length === 1)
                onChange(
                  r.items[0]!.id,
                  `${r.items[0]!.name} (${r.items[0]!.employeeNo})`,
                );
            })
          }
        >
          Search
        </button>
      </div>
      <ErrorNote error={search.error} />
      {found ? (
        found.length === 0 ? (
          <p role="status">Nobody matches.</p>
        ) : (
          <SelectField
            label="Person"
            value={value}
            onChange={(id) =>
              onChange(
                id,
                found.find((p) => p.id === id)
                  ? `${found.find((p) => p.id === id)!.name} (${found.find((p) => p.id === id)!.employeeNo})`
                  : "",
              )
            }
            options={found.map((p) => ({
              value: p.id,
              label: `${p.name}, ${p.employeeNo} (${statusLabel(p.status)})`,
            }))}
            empty="Choose a person"
          />
        )
      ) : null}
    </div>
  );
}

const TextArea = ({
  label,
  value,
  onChange,
  hint,
  rows = 3,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  rows?: number;
}) => (
  <Field label={label} {...(hint ? { hint } : {})}>
    {(p) => (
      <textarea
        {...p}
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    )}
  </Field>
);

// ---------------------------------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------------------------------

interface RequestRow {
  id: string;
  employeeId: string;
  employeeNo: string;
  employeeName: string;
  requestType: "access" | "correction" | "erasure";
  status: string;
  channel: string;
  receivedOn: string;
  dueOn: string;
  overdue: boolean;
  details: string;
  handlerUserId: string | null;
  identityVerifiedAt: string | null;
  holds: {
    holds: Array<{
      kind: string;
      blocking: boolean;
      reason: string;
      until: string | null;
    }>;
    blocking: boolean;
    checkedAt: string | null;
  } | null;
  decision: string | null;
  decisionReason: string | null;
  decidedAt: string | null;
}
const TYPE_LABEL = {
  access: "Access (a copy of my data)",
  correction: "Correction",
  erasure: "Erasure",
} as const;
const CHANNELS = [
  { value: "email", label: "E-mail" },
  { value: "in_person", label: "In person" },
  { value: "self_service", label: "Self-service" },
  { value: "other", label: "Other" },
];

export function PrivacyRequestsPage({ me }: { me: Me }) {
  const [f, setF] = useState({ status: "", type: "", overdue: false });
  const [offset, setOffset] = useState(0);
  const limit = 25;
  const list = useLoad(
    () =>
      request<{ items: RequestRow[]; total: number }>(
        "GET",
        `/v1/privacy/requests${qs({ status: f.status, type: f.type, overdue: f.overdue ? "true" : "", limit, offset })}`,
      ),
    [f, offset],
  );
  const [creating, setCreating] = useState(false);
  const canManage = me.permissions.includes("privacy.manage");
  return (
    <Frame
      current="requests"
      title="Privacy requests"
      info={
        <p>
          Requests from people to see, correct or erase their data. Each has a
          due date, a handler and a timeline. Erasure is refused while a legal
          retention hold applies.
        </p>
      }
    >
      <OverviewStrip />
      <div className="row top">
        <SelectField
          label="Status"
          value={f.status}
          onChange={(v) => {
            setOffset(0);
            setF({ ...f, status: v });
          }}
          options={[
            "received",
            "in_progress",
            "completed",
            "refused",
            "withdrawn",
          ].map((s) => ({ value: s, label: statusLabel(s) }))}
          empty="Any status"
        />
        <SelectField
          label="Type"
          value={f.type}
          onChange={(v) => {
            setOffset(0);
            setF({ ...f, type: v });
          }}
          options={Object.entries(TYPE_LABEL).map(([value, label]) => ({
            value,
            label,
          }))}
          empty="Any type"
        />
        <label className="check">
          <input
            type="checkbox"
            checked={f.overdue}
            onChange={(e) => {
              setOffset(0);
              setF({ ...f, overdue: e.target.checked });
            }}
          />{" "}
          Only overdue
        </label>
        {canManage ? (
          <button
            type="button"
            className="primary"
            onClick={() => setCreating(true)}
          >
            New request…
          </button>
        ) : null}
      </div>
      {list.loading ? (
        <Loading what="requests" />
      ) : (
        <ErrorNote error={list.error} />
      )}
      {list.data ? (
        <>
          <DataTable caption="Requests, by due date">
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Type</th>
                <th scope="col">Status</th>
                <th scope="col">Received</th>
                <th scope="col">Due</th>
                <th scope="col">Handler</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6}>No requests match.</td>
                </tr>
              ) : (
                list.data.items.map((r) => (
                  <tr key={r.id}>
                    <th scope="row">
                      <a href={`#/privacy/requests/${r.id}`}>
                        {r.employeeName}
                      </a>{" "}
                      <span className="muted">{r.employeeNo}</span>
                    </th>
                    <td>{statusLabel(r.requestType)}</td>
                    <td>
                      <StatusPill status={r.status} />
                    </td>
                    <td>{fmtDate(r.receivedOn)}</td>
                    <td>
                      {fmtDate(r.dueOn)}
                      {r.overdue ? <strong> Overdue</strong> : null}
                    </td>
                    <td>
                      {r.handlerUserId
                        ? short(r.handlerUserId)
                        : "Not assigned"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
          <Pager
            total={list.data.total}
            limit={limit}
            offset={offset}
            onOffset={setOffset}
          />
        </>
      ) : null}
      {creating ? (
        <NewRequest
          onClose={() => setCreating(false)}
          onDone={(id) => {
            window.location.hash = `#/privacy/requests/${id}`;
          }}
        />
      ) : null}
    </Frame>
  );
}

function NewRequest({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  const [v, setV] = useState({
    employeeId: "",
    requestType: "access",
    channel: "email",
    details: "",
    receivedOn: "",
    dueOn: "",
  });
  const act = useAction();
  return (
    <Dialog title="New privacy request" onClose={onClose}>
      <Form
        label="New privacy request"
        onSubmit={async () => {
          const r = await act.run(() =>
            request<{ id: string }>("POST", "/v1/privacy/requests", {
              employeeId: v.employeeId,
              requestType: v.requestType,
              channel: v.channel,
              details: v.details,
              ...(v.receivedOn ? { receivedOn: v.receivedOn } : {}),
              ...(v.dueOn ? { dueOn: v.dueOn } : {}),
            }),
          );
          if (r) onDone(r.id);
        }}
      >
        <PersonPicker
          value={v.employeeId}
          onChange={(id) => setV({ ...v, employeeId: id })}
        />
        <SelectField
          label="What is asked"
          value={v.requestType}
          onChange={(x) => setV({ ...v, requestType: x })}
          options={Object.entries(TYPE_LABEL).map(([value, label]) => ({
            value,
            label,
          }))}
        />
        <SelectField
          label="How it arrived"
          value={v.channel}
          onChange={(x) => setV({ ...v, channel: x })}
          options={CHANNELS}
        />
        <TextArea
          label="What the person asked"
          value={v.details}
          onChange={(x) => setV({ ...v, details: x })}
          hint="In words. Do not type a government number, bank account or salary."
        />
        <div className="row top">
          <TextField
            label="Received on"
            type="date"
            value={v.receivedOn}
            onChange={(x) => setV({ ...v, receivedOn: x })}
            hint="Today if left empty"
          />
          <TextField
            label="Due on"
            type="date"
            value={v.dueOn}
            onChange={(x) => setV({ ...v, dueOn: x })}
            hint="30 days after it was received if left empty; the DPO confirms the right period"
          />
        </div>
        <ErrorNote error={act.error} />
        <div className="row">
          <button
            type="submit"
            className="primary"
            disabled={act.busy || !v.employeeId || v.details.trim().length < 3}
          >
            Open request
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

interface RequestDetail extends RequestRow {
  events: Array<{
    id: string;
    eventType: string;
    note: string | null;
    actorUserId: string | null;
    occurredAt: string;
  }>;
}

export function PrivacyRequestPage({ me, id }: { me: Me; id: string }) {
  const r = useLoad(
    () => request<RequestDetail>("GET", `/v1/privacy/requests/${id}`),
    [id],
  );
  const [dialog, setDialog] = useState<
    | null
    | "verify"
    | "note"
    | "correction"
    | "decision"
    | "withdraw"
    | "erase"
    | "export"
  >(null);
  const act = useAction();
  const manage = me.permissions.includes("privacy.manage");
  const purge = me.permissions.includes("privacy.purge");
  const d = r.data;
  const open = d ? ["received", "in_progress"].includes(d.status) : false;
  const done = () => {
    setDialog(null);
    r.reload();
  };
  return (
    <Frame
      current="requests"
      title={
        d
          ? `${TYPE_LABEL[d.requestType]}: ${d.employeeName}`
          : "Privacy request"
      }
    >
      <p>
        <a href="#/privacy">All requests</a>
      </p>
      {r.loading ? (
        <Loading what="the request" />
      ) : (
        <ErrorNote error={r.error} />
      )}
      <ErrorNote error={act.error} />
      <Status message={act.done} />
      {d ? (
        <>
          <Card title="The request">
            <dl className="facts">
              <dt>Status</dt>
              <dd>Status: {statusLabel(d.status)}</dd>
              <dt>Person</dt>
              <dd>
                {d.employeeName} ({d.employeeNo})
              </dd>
              <dt>Received</dt>
              <dd>
                {fmtDate(d.receivedOn)} by{" "}
                {statusLabel(d.channel).toLowerCase()}
              </dd>
              <dt>Due</dt>
              <dd>
                {fmtDate(d.dueOn)}
                {d.overdue ? <strong> Overdue</strong> : null}
              </dd>
              <dt>Handler</dt>
              <dd>
                {d.handlerUserId ? short(d.handlerUserId) : "Not assigned"}
              </dd>
              <dt>Identity</dt>
              <dd>
                {d.identityVerifiedAt
                  ? `Verified ${fmtInstant(d.identityVerifiedAt)}`
                  : "Not yet verified"}
              </dd>
              {d.decision ? (
                <>
                  <dt>Decision</dt>
                  <dd>
                    {statusLabel(d.decision)}: {d.decisionReason}
                  </dd>
                </>
              ) : null}
            </dl>
            <p>{d.details}</p>
          </Card>

          {manage && open ? (
            <Card title="What can be done">
              <div className="row">
                <button
                  type="button"
                  disabled={act.busy}
                  onClick={() =>
                    void act.run(async () => {
                      await request(
                        "POST",
                        `/v1/privacy/requests/${id}/assign`,
                        {},
                      );
                      r.reload();
                    }, "Assigned to you.")
                  }
                >
                  Assign to me
                </button>
                <button type="button" onClick={() => setDialog("verify")}>
                  Verify identity…
                </button>
                <button type="button" onClick={() => setDialog("note")}>
                  Add a note…
                </button>
                {d.requestType === "access" ? (
                  <button type="button" onClick={() => setDialog("export")}>
                    Produce the data export…
                  </button>
                ) : null}
                {d.requestType === "correction" ? (
                  <button type="button" onClick={() => setDialog("correction")}>
                    Record the correction…
                  </button>
                ) : null}
                {d.requestType === "erasure" ? (
                  <button
                    type="button"
                    disabled={act.busy}
                    onClick={() =>
                      void act.run(async () => {
                        await request(
                          "POST",
                          `/v1/privacy/requests/${id}/holds`,
                          {},
                        );
                        r.reload();
                      }, "Retention holds checked.")
                    }
                  >
                    Check retention holds
                  </button>
                ) : null}
                {d.requestType === "erasure" && purge ? (
                  <button type="button" onClick={() => setDialog("erase")}>
                    Erase…
                  </button>
                ) : null}
                <button type="button" onClick={() => setDialog("decision")}>
                  Record the decision…
                </button>
                <button type="button" onClick={() => setDialog("withdraw")}>
                  Withdraw…
                </button>
              </div>
            </Card>
          ) : null}

          {d.holds ? (
            <DataTable caption="What legal retention requires to be kept">
              <thead>
                <tr>
                  <th scope="col">Kept</th>
                  <th scope="col">Stops erasure</th>
                  <th scope="col">Until</th>
                  <th scope="col">Why</th>
                </tr>
              </thead>
              <tbody>
                {d.holds.holds.length === 0 ? (
                  <tr>
                    <td colSpan={4}>Nothing is kept by law.</td>
                  </tr>
                ) : (
                  d.holds.holds.map((h) => (
                    <tr key={h.kind}>
                      <th scope="row">{statusLabel(h.kind)}</th>
                      <td>{h.blocking ? "Yes" : "No"}</td>
                      <td>
                        {h.until
                          ? fmtDate(h.until)
                          : h.kind === "employee_record"
                            ? "While employed"
                            : "Kept for its own period"}
                      </td>
                      <td className="wrap">{h.reason}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </DataTable>
          ) : null}

          <DataTable caption="Timeline of this request">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">What happened</th>
                <th scope="col">By</th>
                <th scope="col">Note</th>
              </tr>
            </thead>
            <tbody>
              {d.events.map((e) => (
                <tr key={e.id}>
                  <td>{fmtInstant(e.occurredAt)}</td>
                  <th scope="row">{statusLabel(e.eventType)}</th>
                  <td>{short(e.actorUserId)}</td>
                  <td className="wrap">{e.note ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </>
      ) : null}

      {dialog === "verify" ? (
        <NoteDialog
          title="Verify identity"
          label="How was identity checked?"
          hint="For example: through their own signed-in session and HR's file. Do not type an ID number."
          button="Record verification"
          path={`/v1/privacy/requests/${id}/verify-identity`}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog === "note" ? (
        <NoteDialog
          title="Add a note"
          label="Note"
          button="Add note"
          path={`/v1/privacy/requests/${id}/notes`}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog === "correction" ? (
        <NoteDialog
          title="Record the correction"
          label="What was corrected"
          hint="Name the fields, not the values. The change itself is made on the employee's profile and is in the audit log."
          button="Record correction"
          path={`/v1/privacy/requests/${id}/corrections`}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog === "export" && d ? (
        <ExportDialog id={id} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog === "decision" ? (
        <DecisionDialog
          id={id}
          type={d?.requestType ?? "access"}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog === "withdraw" ? (
        <NoteDialog
          title="Withdraw the request"
          label="Reason"
          field="reason"
          button="Withdraw request"
          path={`/v1/privacy/requests/${id}/withdraw`}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog === "erase" && d ? (
        <EraseDialog
          id={id}
          employeeNo={d.employeeNo}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
    </Frame>
  );
}

function NoteDialog({
  title,
  label,
  hint,
  button,
  path,
  field = "note",
  onClose,
  onDone,
}: {
  title: string;
  label: string;
  hint?: string;
  button: string;
  path: string;
  field?: "note" | "reason";
  onClose: () => void;
  onDone: () => void;
}) {
  const [text, setText] = useState("");
  const act = useAction();
  return (
    <Dialog title={title} onClose={onClose}>
      <Form
        label={title}
        onSubmit={async () => {
          if (await act.run(() => request("POST", path, { [field]: text })))
            onDone();
        }}
      >
        <TextArea
          label={label}
          value={text}
          onChange={setText}
          {...(hint ? { hint } : {})}
        />
        <ErrorNote error={act.error} />
        <div className="row">
          <button
            type="submit"
            className="primary"
            disabled={act.busy || text.trim().length < 3}
          >
            {button}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function ExportDialog({
  id,
  onClose,
  onDone,
}: {
  id: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [format, setFormat] = useState("text");
  const act = useAction();
  return (
    <Dialog title="Produce the data export" onClose={onClose}>
      <p>
        The file lists everything the product holds about the person. Government
        numbers, bank account and salary are shown only as "on file". The person
        gets those values in their own export (My data) when they sign in, which
        is logged as read by them.
      </p>
      <Form
        label="Produce the data export"
        onSubmit={async () => {
          const r = await act.run(() =>
            request<{ filename: string; content: string; format: string }>(
              "POST",
              `/v1/privacy/requests/${id}/export`,
              { format },
            ),
          );
          if (r) {
            saveText(
              r.filename,
              r.content,
              r.format === "json" ? "application/json" : "text/plain",
            );
            onDone();
          }
        }}
      >
        <SelectField
          label="Format"
          value={format}
          onChange={setFormat}
          options={[
            { value: "text", label: "Readable text" },
            { value: "json", label: "JSON" },
          ]}
        />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy}>
            Produce and download
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function DecisionDialog({
  id,
  type,
  onClose,
  onDone,
}: {
  id: string;
  type: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [decision, setDecision] = useState(
    type === "erasure" ? "refused" : "fulfilled",
  );
  const [reason, setReason] = useState("");
  const act = useAction();
  const options = [
    ...(type === "erasure" ? [] : [{ value: "fulfilled", label: "Fulfilled" }]),
    { value: "fulfilled_in_part", label: "Fulfilled in part" },
    { value: "refused", label: "Refused" },
  ];
  return (
    <Dialog title="Record the decision" onClose={onClose}>
      {type === "erasure" ? (
        <p>
          An erasure is carried out with Erase, after the retention check. Here,
          record what is kept because the law requires it.
        </p>
      ) : null}
      <Form
        label="Record the decision"
        onSubmit={async () => {
          if (
            await act.run(() =>
              request("POST", `/v1/privacy/requests/${id}/decision`, {
                decision,
                reason,
              }),
            )
          )
            onDone();
        }}
      >
        <SelectField
          label="Decision"
          value={decision}
          onChange={setDecision}
          options={options}
        />
        <TextArea
          label="Reason"
          value={reason}
          onChange={setReason}
          hint="Said so the person can be told. Name the law or the policy; no values."
        />
        <ErrorNote error={act.error} />
        <div className="row">
          <button
            type="submit"
            className="primary"
            disabled={act.busy || reason.trim().length < 3}
          >
            Record decision
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function EraseDialog({
  id,
  employeeNo,
  onClose,
  onDone,
}: {
  id: string;
  employeeNo: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [no, setNo] = useState("");
  const act = useAction();
  return (
    <Confirm
      title="Erase this person's data?"
      confirmLabel="Erase permanently"
      busy={act.busy}
      error={act.error}
      onCancel={onClose}
      onConfirm={async () => {
        if (
          await act.run(() =>
            request("POST", `/v1/privacy/requests/${id}/erase`, {
              confirmEmployeeNo: no,
            }),
          )
        )
          onDone();
      }}
    >
      <p>
        This replaces the person's name, contact details, birth date, government
        numbers, pay and bank values with placeholders, signs them out and
        archives their documents. It cannot be undone. The system checks legal
        retention first and refuses if anything must be kept. Identity must have
        been verified on this request.
      </p>
      <TextField
        label={`Type the employee number (${employeeNo}) to confirm`}
        value={no}
        onChange={setNo}
        autoComplete="off"
      />
    </Confirm>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Retention and purge
// ---------------------------------------------------------------------------------------------------------------------

interface Policy {
  dataClass: string;
  label: string;
  describes: string;
  periodValue: number | null;
  periodUnit: string | null;
  isDefault: boolean;
  protected: boolean;
  protectedWhy: string | null;
  note: string | null;
  counselConfirmed: { by: string; at: string; ref: string } | null;
}
interface PurgeRun {
  id: string;
  dataClass: string;
  label: string;
  mode: "dry_run" | "execute";
  cutoff: string | null;
  periodText: string;
  protected: boolean;
  protectedWhy: string | null;
  eligibleCount: number;
  purgedCount: number;
  sampleIds: string[];
  reason: string;
  requestedBy: string | null;
  approvedBy: string | null;
  scheduled: boolean;
  reviewedBy: string | null;
  used: boolean;
  runAt: string;
}
const periodLabel = (p: Policy) =>
  p.periodValue && p.periodUnit
    ? `${p.periodValue} ${p.periodUnit}`
    : "Not set";

export function RetentionPage({ me }: { me: Me }) {
  const pol = useLoad(
    () =>
      request<{ classes: Policy[]; productionMode: boolean }>(
        "GET",
        "/v1/privacy/retention",
      ),
    [],
  );
  const [offset, setOffset] = useState(0);
  const runs = useLoad(
    () =>
      request<{ items: PurgeRun[]; total: number }>(
        "GET",
        `/v1/privacy/purge-runs${qs({ limit: 15, offset })}`,
      ),
    [offset],
  );
  const [dry, setDry] = useState<PurgeRun[] | null>(null);
  const [edit, setEdit] = useState<null | {
    kind: "set" | "confirm";
    p: Policy;
  }>(null);
  const [approve, setApprove] = useState<PurgeRun | null>(null);
  const [review, setReview] = useState<PurgeRun | null>(null);
  const act = useAction();
  const manage = me.permissions.includes("privacy.manage");
  const purge = me.permissions.includes("privacy.purge");
  const ov = useLoad(
    () => request<Overview>("GET", "/v1/privacy/overview"),
    [],
  );
  return (
    <Frame current="retention" title="Retention and purge">
      <Banner tone="warn">
        These periods are the defaults from the BRS (section 8.5). They are not
        a legal finding: counsel confirms them.{" "}
        {pol.data?.productionMode
          ? "This company is in production mode, so a purge is refused until counsel's confirmation is recorded for its class."
          : "In production mode a purge is refused until counsel's confirmation is recorded."}{" "}
        Payroll, time records and the audit log are never purged by this job.
      </Banner>
      {ov.data ? (
        <Card
          title="Weekly check"
          info={
            <p>
              To purge from a weekly check, one person reviews it (below, in the
              log) and a different person approves the purge.
            </p>
          }
        >
          <p>
            {ov.data.lastScheduledCheck
              ? `The last weekly check ran ${fmtInstant(ov.data.lastScheduledCheck.at)}. ${ov.data.lastScheduledCheck.totalPurgeable} records are past their period and could be purged; ${ov.data.lastScheduledCheck.totalReportOnly} more are past theirs but are never purged by the job. It is a dry run: nothing was purged. ${ov.data.lastScheduledCheck.reviewed ? "It has been reviewed." : "Nobody has reviewed it yet."}`
              : "The weekly check has not run yet. It runs by itself every Monday as a dry run; it never purges anything."}
          </p>
          <p className="muted">
            Stored files waiting to be removed: {ov.data.fileRemovals.pending}
            {ov.data.fileRemovals.failed
              ? `, of which ${ov.data.fileRemovals.failed} failed and will be retried`
              : ""}
            .
          </p>
        </Card>
      ) : null}
      {pol.loading ? (
        <Loading what="the schedule" />
      ) : (
        <ErrorNote error={pol.error} />
      )}
      <ErrorNote error={act.error} />
      {pol.data ? (
        <DataTable caption="Retention schedule">
          <thead>
            <tr>
              <th scope="col">Data</th>
              <th scope="col">Period</th>
              <th scope="col">Source</th>
              <th scope="col">Counsel</th>
              <th scope="col">This job</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {pol.data.classes.map((p) => (
              <tr key={p.dataClass}>
                <th scope="row">
                  {p.label}
                  <br />
                  <span className="muted">{p.describes}</span>
                </th>
                <td>{periodLabel(p)}</td>
                <td>{p.isDefault ? "BRS default" : "Set by the company"}</td>
                {/* status words as pills and the two actions as icons (D291); the reason a class is never purged stays readable */}
                <td>
                  {p.counselConfirmed ? (
                    <span className="pill pill-ok">Confirmed: {p.counselConfirmed.ref}</span>
                  ) : (
                    <span className="pill pill-warn">Not confirmed</span>
                  )}
                </td>
                <td className="wrap">
                  {p.protected ? (
                    <>
                      <span className="pill pill-muted">Never purges</span>
                      <span className="muted sm ret-why">{p.protectedWhy}</span>
                    </>
                  ) : (
                    <span className="pill pill-info">Purge with approval</span>
                  )}
                </td>
                <td>
                  {manage ? (
                    <span className="ia-group">
                      <IconAction icon="edit" tip="Set period" label={`Set period… for ${p.label}`} onClick={() => setEdit({ kind: "set", p })} />
                      {p.periodValue ? (
                        <IconAction icon="check" tip="Record counsel's confirmation" label={`Record counsel's confirmation… for ${p.label}`} onClick={() => setEdit({ kind: "confirm", p })} />
                      ) : null}
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}

      <Card
        title="Dry run"
        info={
          <p>
            Shows what would be purged, by class, without deleting anything. A
            purge is approved from a dry run, by someone other than the person
            who ran it, within 7 days.
          </p>
        }
      >
        {manage ? (
          <button
            type="button"
            className="primary"
            disabled={act.busy}
            onClick={() =>
              void act.run(async () => {
                setDry(
                  (
                    await request<{ runs: PurgeRun[] }>(
                      "POST",
                      "/v1/privacy/purge/dry-run",
                      {},
                    )
                  ).runs,
                );
                runs.reload();
              }, "Dry run finished. Nothing was deleted.")
            }
          >
            Run a dry run
          </button>
        ) : null}
        <Status message={act.done} />
        {dry ? (
          <DataTable caption="What a purge would remove">
            <thead>
              <tr>
                <th scope="col">Data</th>
                <th scope="col">Period</th>
                <th scope="col">Records past it</th>
                <th scope="col">First few (ids)</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {dry.map((x) => (
                <tr key={x.id}>
                  <th scope="row">{x.label}</th>
                  <td>{x.periodText}</td>
                  <td>
                    {x.eligibleCount}
                    {x.protected ? " (never purged)" : ""}
                  </td>
                  <td className="wrap">{x.sampleIds.map(short).join(", ")}</td>
                  <td>
                    {purge && !x.protected && x.eligibleCount > 0 ? (
                      <button type="button" onClick={() => setApprove(x)}>
                        Approve and purge…{" "}
                        <span className="sr-only">{x.label}</span>
                      </button>
                    ) : x.protected ? (
                      "Not purged by this job"
                    ) : (
                      "Nothing to purge"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      {runs.loading ? (
        <Loading what="the purge log" />
      ) : (
        <ErrorNote error={runs.error} />
      )}
      {runs.data ? (
        <>
          <DataTable caption="Purge log (every dry run and every purge)">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Data</th>
                <th scope="col">Kind</th>
                <th scope="col">Past period</th>
                <th scope="col">Purged</th>
                <th scope="col">Why</th>
                <th scope="col">Run by</th>
                <th scope="col">Approved by</th>
              </tr>
            </thead>
            <tbody>
              {runs.data.items.length === 0 ? (
                <tr>
                  <td colSpan={8}>Nothing has been run.</td>
                </tr>
              ) : (
                runs.data.items.map((x) => (
                  <tr key={x.id}>
                    <td>{fmtInstant(x.runAt)}</td>
                    <th scope="row">{x.label}</th>
                    <td>
                      {x.mode === "execute"
                        ? "Purge"
                        : x.scheduled
                          ? "Dry run (weekly check)"
                          : "Dry run"}
                    </td>
                    <td>{x.eligibleCount}</td>
                    <td>{x.purgedCount}</td>
                    <td className="wrap">{x.reason}</td>
                    <td>
                      {x.scheduled && x.mode === "dry_run"
                        ? x.reviewedBy
                          ? `Reviewed by ${short(x.reviewedBy)}`
                          : "Scheduled"
                        : short(x.requestedBy)}
                    </td>
                    <td>
                      {x.approvedBy ? (
                        short(x.approvedBy)
                      ) : x.mode === "dry_run" &&
                        !x.used &&
                        !x.protected &&
                        x.eligibleCount > 0 &&
                        x.scheduled &&
                        !x.reviewedBy &&
                        manage ? (
                        <button type="button" onClick={() => setReview(x)}>
                          Review…{" "}
                          <span className="sr-only">
                            {x.label}, weekly check of {fmtInstant(x.runAt)}
                          </span>
                        </button>
                      ) : purge &&
                        x.mode === "dry_run" &&
                        !x.used &&
                        !x.protected &&
                        x.eligibleCount > 0 &&
                        (x.scheduled
                          ? x.reviewedBy !== null && x.reviewedBy !== me.userId
                          : x.requestedBy !== me.userId) ? (
                        <button type="button" onClick={() => setApprove(x)}>
                          Approve and purge…{" "}
                          <span className="sr-only">
                            {x.label}, dry run of {fmtInstant(x.runAt)}
                          </span>
                        </button>
                      ) : (
                        ""
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
          <Pager
            total={runs.data.total}
            limit={15}
            offset={offset}
            onOffset={setOffset}
          />
        </>
      ) : null}

      {edit?.kind === "set" ? (
        <SetPeriodDialog
          p={edit.p}
          onClose={() => setEdit(null)}
          onDone={() => {
            setEdit(null);
            pol.reload();
          }}
        />
      ) : null}
      {edit?.kind === "confirm" ? (
        <ConfirmPeriodDialog
          p={edit.p}
          onClose={() => setEdit(null)}
          onDone={() => {
            setEdit(null);
            pol.reload();
          }}
        />
      ) : null}
      {review ? (
        <ReviewDialog
          run={review}
          onClose={() => setReview(null)}
          onDone={() => {
            setReview(null);
            runs.reload();
            ov.reload();
          }}
        />
      ) : null}
      {approve ? (
        <PurgeDialog
          run={approve}
          onClose={() => setApprove(null)}
          onDone={() => {
            setApprove(null);
            setDry(null);
            runs.reload();
            pol.reload();
          }}
        />
      ) : null}
    </Frame>
  );
}

function SetPeriodDialog({
  p,
  onClose,
  onDone,
}: {
  p: Policy;
  onClose: () => void;
  onDone: () => void;
}) {
  const [value, setValue] = useState(
    p.periodValue ? String(p.periodValue) : "",
  );
  const [unit, setUnit] = useState(p.periodUnit ?? "years");
  const [note, setNote] = useState(p.note ?? "");
  const act = useAction();
  return (
    <Dialog title={`Set the period: ${p.label}`} onClose={onClose}>
      <p>
        Changing the period clears counsel's confirmation. Leave the number
        empty to say "not set" (nothing of this class is purged).
      </p>
      <Form
        label="Set the retention period"
        onSubmit={async () => {
          const n = value.trim() === "" ? null : Number(value);
          if (
            await act.run(() =>
              request("PUT", `/v1/privacy/retention/${p.dataClass}`, {
                periodValue: n,
                periodUnit: n === null ? null : unit,
                ...(note.trim() ? { note: note.trim() } : {}),
              }),
            )
          )
            onDone();
        }}
      >
        <div className="row top">
          <TextField
            label="Length"
            value={value}
            onChange={setValue}
            inputMode="numeric"
          />
          <SelectField
            label="Unit"
            value={unit}
            onChange={setUnit}
            options={[
              { value: "days", label: "Days" },
              { value: "months", label: "Months" },
              { value: "years", label: "Years" },
            ]}
          />
        </div>
        <TextField label="Note" value={note} onChange={setNote} />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy}>
            Save period
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function ConfirmPeriodDialog({
  p,
  onClose,
  onDone,
}: {
  p: Policy;
  onClose: () => void;
  onDone: () => void;
}) {
  const [ref, setRef] = useState("");
  const act = useAction();
  return (
    <Dialog title={`Counsel's confirmation: ${p.label}`} onClose={onClose}>
      <p>
        Record that counsel has confirmed the {periodLabel(p)} period, and where
        the advice is kept. The system does not judge it.
      </p>
      <Form
        label="Record counsel's confirmation"
        onSubmit={async () => {
          if (
            await act.run(() =>
              request("POST", `/v1/privacy/retention/${p.dataClass}/confirm`, {
                ref,
              }),
            )
          )
            onDone();
        }}
      >
        <TextField
          label="Reference to the advice"
          value={ref}
          onChange={setRef}
          hint="A memo, a date, a name. Not the advice itself."
        />
        <ErrorNote error={act.error} />
        <div className="row">
          <button
            type="submit"
            className="primary"
            disabled={act.busy || ref.trim().length < 3}
          >
            Record confirmation
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function ReviewDialog({
  run,
  onClose,
  onDone,
}: {
  run: PurgeRun;
  onClose: () => void;
  onDone: () => void;
}) {
  const [note, setNote] = useState("");
  const act = useAction();
  return (
    <Dialog title={`Review the weekly check: ${run.label}`} onClose={onClose}>
      <p>
        The weekly check found {run.eligibleCount} records past {run.periodText}
        . Nothing has been deleted. Reviewing says you have looked at it. A
        purge from it then needs a different person to approve, and you cannot
        approve it yourself.
      </p>
      <Form
        label="Review the weekly check"
        onSubmit={async () => {
          if (
            await act.run(() =>
              request(
                "POST",
                `/v1/privacy/purge-runs/${run.id}/review`,
                note.trim() ? { note: note.trim() } : {},
              ),
            )
          )
            onDone();
        }}
      >
        <TextField
          label="Note"
          value={note}
          onChange={setNote}
          hint="Optional"
        />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy}>
            Record my review
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function PurgeDialog({
  run,
  onClose,
  onDone,
}: {
  run: PurgeRun;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const act = useAction();
  return (
    <Confirm
      title={`Purge ${run.label}?`}
      confirmLabel="Purge permanently"
      busy={act.busy}
      error={act.error}
      onCancel={onClose}
      onConfirm={async () => {
        if (
          await act.run(() =>
            request("POST", "/v1/privacy/purge/execute", {
              dryRunId: run.id,
              reason,
            }),
          )
        )
          onDone();
      }}
    >
      <p>
        {run.eligibleCount} records past {run.periodText} will be removed for
        good. The purge is refused if what is eligible changed since the dry
        run, if you ran the dry run yourself, or if it is more than 7 days old.
      </p>
      <TextField
        label="Reason"
        value={reason}
        onChange={setReason}
        hint="Recorded in the purge log"
      />
    </Confirm>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Consent and legal basis
// ---------------------------------------------------------------------------------------------------------------------

interface Statement {
  id: string;
  purpose: string;
  purposeLabel: string;
  legalBasis: string;
  status: string;
  source: string;
  evidenceRef: string | null;
  note: string | null;
  effectiveOn: string;
  recordedAt: string;
  recordedBy: string;
}
const BASES = [
  "consent",
  "contract",
  "legal_obligation",
  "vital_interest",
  "public_function",
  "legitimate_interest",
];
const SOURCES = [
  { value: "signed_form", label: "Signed form" },
  { value: "in_product", label: "In the product" },
  { value: "verbal_noted", label: "Verbal, noted by staff" },
  { value: "contract", label: "The employment contract" },
  { value: "other", label: "Other" },
];

export function ConsentPage({ me }: { me: Me }) {
  const [emp, setEmp] = useState({ id: "", label: "" });
  const state = useLoad(
    () =>
      emp.id
        ? Promise.all([
            request<{ current: Statement[]; missing: string[] }>(
              "GET",
              `/v1/privacy/consent${qs({ employeeId: emp.id })}`,
            ),
            request<{ items: Statement[] }>(
              "GET",
              `/v1/privacy/consent/history${qs({ employeeId: emp.id })}`,
            ),
          ])
        : Promise.resolve(null),
    [emp.id],
  );
  const purposes = useLoad(
    () =>
      request<{
        purposes: Array<{ key: string; label: string; suggestedBasis: string }>;
      }>("GET", "/v1/privacy/consent/purposes"),
    [],
  );
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [closing, setClosing] = useState<ConsentAction | null>(null);
  const actions = useLoad(
    () =>
      request<{ items: ConsentAction[] }>(
        "GET",
        "/v1/privacy/consent-actions?status=open",
      ),
    [],
  );
  const manage = me.permissions.includes("privacy.manage");
  const label = (k: string) =>
    purposes.data?.purposes.find((p) => p.key === k)?.label ?? k;
  return (
    <Frame
      current="consent"
      title="Consent and legal basis"
      info={
        <>
          <p>
            For each person and purpose, the legal basis the company relies on
            and, where it is consent, whether it was given or withdrawn.
            Statements are never edited: a change is a new statement, and the
            history is kept.
          </p>
          <p>
            When consent is withdrawn it is recorded, and then either the
            product applies it (a person who withdraws consent for the staff
            directory is hidden from it at once) or a follow-up is raised below
            for staff to stop the processing. A withdrawal never deletes
            anything.
          </p>
        </>
      }
    >
      <p className="muted">
        The suggested bases are starting points for the DPO, not legal advice.
      </p>
      <Status message={notice} />
      {actions.data && actions.data.items.length > 0 ? (
        <DataTable caption="Withdrawals waiting for a person">
          <thead>
            <tr>
              <th scope="col">Person</th>
              <th scope="col">Purpose</th>
              <th scope="col">What to do</th>
              <th scope="col">Since</th>
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            {actions.data.items.map((a) => (
              <tr key={a.id}>
                <th scope="row">
                  {a.employeeName} <span className="muted">{a.employeeNo}</span>
                </th>
                <td>{a.purposeLabel}</td>
                <td className="wrap">{a.instruction}</td>
                <td>{fmtInstant(a.createdAt)}</td>
                <td>
                  {manage ? (
                    <button type="button" onClick={() => setClosing(a)}>
                      Record that it was done…{" "}
                      <span className="sr-only">
                        {a.purposeLabel} for {a.employeeName}
                      </span>
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
      <PersonPicker
        value={emp.id}
        onChange={(id, l) => setEmp({ id, label: l })}
      />
      <ErrorNote error={state.error} />
      {emp.id && state.loading ? <Loading what="the statements" /> : null}
      {state.data ? (
        <>
          <h2>{emp.label || "This person"}</h2>
          {manage ? (
            <p>
              <button
                type="button"
                className="primary"
                onClick={() => setRecording(true)}
              >
                Record a statement…
              </button>
            </p>
          ) : null}
          <DataTable caption="Current basis, by purpose">
            <thead>
              <tr>
                <th scope="col">Purpose</th>
                <th scope="col">Basis</th>
                <th scope="col">Status</th>
                <th scope="col">Since</th>
                <th scope="col">How</th>
                <th scope="col">Evidence</th>
              </tr>
            </thead>
            <tbody>
              {state.data[0].current.length === 0 ? (
                <tr>
                  <td colSpan={6}>Nothing is recorded yet.</td>
                </tr>
              ) : (
                state.data[0].current.map((c) => (
                  <tr key={c.id}>
                    <th scope="row">{c.purposeLabel}</th>
                    <td>{statusLabel(c.legalBasis)}</td>
                    <td>
                      {c.status === "not_required"
                        ? "No consent needed"
                        : statusLabel(c.status)}
                    </td>
                    <td>{fmtDate(c.effectiveOn)}</td>
                    <td>{statusLabel(c.source)}</td>
                    <td className="wrap">{c.evidenceRef ?? ""}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
          {state.data[0].missing.length > 0 ? (
            <p>
              Nothing recorded for:{" "}
              {state.data[0].missing.map(label).join(", ")}.
            </p>
          ) : null}
          <DataTable caption="History of statements, newest first">
            <thead>
              <tr>
                <th scope="col">Recorded</th>
                <th scope="col">Purpose</th>
                <th scope="col">Basis</th>
                <th scope="col">Status</th>
                <th scope="col">By</th>
                <th scope="col">Note</th>
              </tr>
            </thead>
            <tbody>
              {state.data[1].items.map((h) => (
                <tr key={h.id}>
                  <td>{fmtInstant(h.recordedAt)}</td>
                  <th scope="row">{h.purposeLabel}</th>
                  <td>{statusLabel(h.legalBasis)}</td>
                  <td>
                    <StatusPill status={h.status} />
                  </td>
                  <td>{short(h.recordedBy)}</td>
                  <td className="wrap">{h.note ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </>
      ) : null}
      {recording && purposes.data ? (
        <RecordConsentDialog
          employeeId={emp.id}
          purposes={purposes.data.purposes}
          onClose={() => setRecording(false)}
          onDone={(r) => {
            setRecording(false);
            state.reload();
            actions.reload();
            setNotice(
              r.action
                ? `Withdrawal recorded. ${r.action.handling === "enforced" ? r.action.instruction : `A follow-up was raised for staff: ${r.action.instruction}`}`
                : "Statement recorded.",
            );
          }}
        />
      ) : null}
      {closing ? (
        <NoteDialog
          title="Record that it was done"
          label="What was done"
          hint="Say what was stopped. No personal data values."
          button="Record"
          path={`/v1/privacy/consent-actions/${closing.id}/resolve`}
          onClose={() => setClosing(null)}
          onDone={() => {
            setClosing(null);
            actions.reload();
          }}
        />
      ) : null}
    </Frame>
  );
}

interface ConsentAction {
  id: string;
  employeeNo: string;
  employeeName: string;
  purposeLabel: string;
  handling: "enforced" | "staff";
  instruction: string;
  createdAt: string;
}

function RecordConsentDialog({
  employeeId,
  purposes,
  onClose,
  onDone,
}: {
  employeeId: string;
  purposes: Array<{ key: string; label: string; suggestedBasis: string }>;
  onClose: () => void;
  onDone: (r: { action: ConsentAction | null }) => void;
}) {
  const [v, setV] = useState({
    purpose: purposes[0]!.key,
    legalBasis: purposes[0]!.suggestedBasis,
    status:
      purposes[0]!.suggestedBasis === "consent" ? "given" : "not_required",
    source: "signed_form",
    evidenceRef: "",
    note: "",
  });
  const act = useAction();
  const isConsent = v.legalBasis === "consent";
  return (
    <Dialog title="Record a statement" onClose={onClose}>
      <Form
        label="Record a consent or legal-basis statement"
        onSubmit={async () => {
          const r = await act.run(() =>
            request<{ action: ConsentAction | null }>(
              "POST",
              "/v1/privacy/consent",
              {
                employeeId,
                purpose: v.purpose,
                legalBasis: v.legalBasis,
                status: isConsent ? v.status : "not_required",
                source: v.source,
                ...(v.evidenceRef.trim()
                  ? { evidenceRef: v.evidenceRef.trim() }
                  : {}),
                ...(v.note.trim() ? { note: v.note.trim() } : {}),
              },
            ),
          );
          if (r) onDone(r);
        }}
      >
        <SelectField
          label="Purpose"
          value={v.purpose}
          onChange={(x) => {
            const p = purposes.find((q) => q.key === x)!;
            setV({
              ...v,
              purpose: x,
              legalBasis: p.suggestedBasis,
              status: p.suggestedBasis === "consent" ? "given" : "not_required",
            });
          }}
          options={purposes.map((p) => ({ value: p.key, label: p.label }))}
        />
        <SelectField
          label="Legal basis"
          value={v.legalBasis}
          onChange={(x) =>
            setV({
              ...v,
              legalBasis: x,
              status: x === "consent" ? "given" : "not_required",
            })
          }
          options={BASES.map((b) => ({ value: b, label: statusLabel(b) }))}
        />
        {isConsent ? (
          <SelectField
            label="Consent"
            value={v.status}
            onChange={(x) => setV({ ...v, status: x })}
            options={[
              { value: "given", label: "Given" },
              { value: "withdrawn", label: "Withdrawn" },
            ]}
          />
        ) : (
          <p>
            No consent is needed for this basis; the statement records that the
            company relies on it.
          </p>
        )}
        <SelectField
          label="How it was obtained"
          value={v.source}
          onChange={(x) => setV({ ...v, source: x })}
          options={SOURCES}
        />
        <TextField
          label="Where the evidence is kept"
          value={v.evidenceRef}
          onChange={(x) => setV({ ...v, evidenceRef: x })}
          hint="A reference, such as a form number or file. Not the document."
        />
        <TextField
          label="Note"
          value={v.note}
          onChange={(x) => setV({ ...v, note: x })}
        />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy}>
            Record statement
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
// Breach register
// ---------------------------------------------------------------------------------------------------------------------

interface Breach {
  id: string;
  title: string;
  description: string;
  breachKind: string;
  status: string;
  occurredAt: string | null;
  discoveredAt: string;
  npcDueAt: string;
  fullReportDueAt: string;
  hoursRemaining: number | null;
  overdue: boolean;
  affectedCount: number | null;
  hundredOrMore: boolean;
  dataCategories: string[];
  sensitiveInvolved: boolean | null;
  acquiredByUnauthorised: boolean | null;
  realRiskSeriousHarm: boolean | null;
  likelyNotifiable: boolean | null;
  notifiableNote: string | null;
  npcNotifiedAt: string | null;
  npcLate: boolean;
  npcLateReason: string | null;
  subjectsNotifiedAt: string | null;
  fullReportFiledAt: string | null;
  closedAt: string | null;
  closedReason: string | null;
}
const clockText = (b: Breach): string =>
  b.npcNotifiedAt
    ? `Commission notified ${fmtInstant(b.npcNotifiedAt)}${b.npcLate ? " (late)" : ""}`
    : b.status === "closed"
      ? "Closed"
      : b.overdue
        ? `Overdue by ${hours(b.hoursRemaining ?? 0)}`
        : b.hoursRemaining !== null
          ? `${hours(b.hoursRemaining)} left`
          : "";
const NPC_NOTE =
  "The Commission is to be notified within 72 hours of knowledge, or reasonable belief, that a personal data breach has occurred, and the full report within 5 days (NPC Circular 16-03; the Commission's own pages and Advisory 2026-02, checked 2026-11-13). Not every breach is notifiable: the three conditions below decide, and the DPO or counsel confirms.";

export function BreachesPage({ me }: { me: Me }) {
  const [f, setF] = useState({ status: "", overdue: false });
  const list = useLoad(
    () =>
      request<{ items: Breach[]; total: number }>(
        "GET",
        `/v1/privacy/breaches${qs({ status: f.status, overdue: f.overdue ? "true" : "" })}`,
      ),
    [f],
  );
  const [creating, setCreating] = useState(false);
  const manage = me.permissions.includes("privacy.manage");
  return (
    <Frame current="breaches" title="Personal data breach register">
      <Banner tone="info">{NPC_NOTE}</Banner>
      <div className="row top">
        <SelectField
          label="Status"
          value={f.status}
          onChange={(v) => setF({ ...f, status: v })}
          options={["open", "assessing", "contained", "closed"].map((s) => ({
            value: s,
            label: statusLabel(s),
          }))}
          empty="Any status"
        />
        <label className="check">
          <input
            type="checkbox"
            checked={f.overdue}
            onChange={(e) => setF({ ...f, overdue: e.target.checked })}
          />{" "}
          Only overdue
        </label>
        {manage ? (
          <button
            type="button"
            className="primary"
            onClick={() => setCreating(true)}
          >
            Report a breach…
          </button>
        ) : null}
      </div>
      {list.loading ? (
        <Loading what="breaches" />
      ) : (
        <ErrorNote error={list.error} />
      )}
      {list.data ? (
        <DataTable caption="Breaches, newest first">
          <thead>
            <tr>
              <th scope="col">Breach</th>
              <th scope="col">Discovered</th>
              <th scope="col">72-hour clock</th>
              <th scope="col">Status</th>
              <th scope="col">Likely notifiable</th>
            </tr>
          </thead>
          <tbody>
            {list.data.items.length === 0 ? (
              <tr>
                <td colSpan={5}>No breaches are recorded.</td>
              </tr>
            ) : (
              list.data.items.map((b) => (
                <tr key={b.id}>
                  <th scope="row">
                    <a href={`#/privacy/breaches/${b.id}`}>{b.title}</a>
                  </th>
                  <td>{fmtInstant(b.discoveredAt)}</td>
                  <td>
                    {b.overdue ? <strong>{clockText(b)}</strong> : clockText(b)}
                  </td>
                  <td>
                    <StatusPill status={b.status} />
                  </td>
                  <td>
                    {b.likelyNotifiable === null
                      ? "Not assessed"
                      : b.likelyNotifiable
                        ? "Yes"
                        : "No"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      {creating ? (
        <NewBreach
          onClose={() => setCreating(false)}
          onDone={(id) => {
            window.location.hash = `#/privacy/breaches/${id}`;
          }}
        />
      ) : null}
    </Frame>
  );
}

function NewBreach({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  const [v, setV] = useState({
    title: "",
    description: "",
    breachKind: "confidentiality",
    discoveredAt: "",
    occurredAt: "",
    affectedCount: "",
    categories: "",
  });
  const act = useAction();
  return (
    <Dialog title="Report a breach" onClose={onClose}>
      <p>
        The 72-hour clock starts at the moment the company knew, or reasonably
        believed, that the breach occurred. Leave it empty for now.
      </p>
      <Form
        label="Report a breach"
        onSubmit={async () => {
          const body = {
            title: v.title,
            description: v.description,
            breachKind: v.breachKind,
            ...(v.discoveredAt ? { discoveredAt: toIso(v.discoveredAt) } : {}),
            ...(v.occurredAt ? { occurredAt: toIso(v.occurredAt) } : {}),
            ...(v.affectedCount.trim()
              ? { affectedCount: Number(v.affectedCount) }
              : {}),
            ...(v.categories.trim()
              ? {
                  dataCategories: v.categories
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                }
              : {}),
          };
          const r = await act.run(() =>
            request<{ id: string }>("POST", "/v1/privacy/breaches", body),
          );
          if (r) onDone(r.id);
        }}
      >
        <TextField
          label="Title"
          value={v.title}
          onChange={(x) => setV({ ...v, title: x })}
        />
        <TextArea
          label="What happened"
          value={v.description}
          onChange={(x) => setV({ ...v, description: x })}
          hint="In words. Never paste the personal data involved."
        />
        <SelectField
          label="Kind"
          value={v.breachKind}
          onChange={(x) => setV({ ...v, breachKind: x })}
          options={[
            {
              value: "confidentiality",
              label: "Confidentiality (disclosed or accessed)",
            },
            { value: "integrity", label: "Integrity (altered)" },
            {
              value: "availability",
              label: "Availability (lost or destroyed)",
            },
          ]}
        />
        <div className="row top">
          <TextField
            label="Discovered at"
            type="datetime-local"
            value={v.discoveredAt}
            onChange={(x) => setV({ ...v, discoveredAt: x })}
            hint="Now if left empty"
          />
          <TextField
            label="Happened at"
            type="datetime-local"
            value={v.occurredAt}
            onChange={(x) => setV({ ...v, occurredAt: x })}
            hint="If known"
          />
        </div>
        <div className="row top">
          <TextField
            label="People affected (estimate)"
            value={v.affectedCount}
            onChange={(x) => setV({ ...v, affectedCount: x })}
            inputMode="numeric"
          />
          <TextField
            label="Kinds of data involved"
            value={v.categories}
            onChange={(x) => setV({ ...v, categories: x })}
            hint="Comma separated: names, government identifiers…"
          />
        </div>
        <ErrorNote error={act.error} />
        <div className="row">
          <button
            type="submit"
            className="primary"
            disabled={
              act.busy ||
              v.title.trim().length < 3 ||
              v.description.trim().length < 3
            }
          >
            Report breach
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

const TRI = [
  { value: "", label: "Not answered" },
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];
const triOf = (v: boolean | null) => (v === null ? "" : v ? "yes" : "no");
const triTo = (s: string): boolean | null => (s === "" ? null : s === "yes");

export function BreachPage({ me, id }: { me: Me; id: string }) {
  const b = useLoad(
    () =>
      request<
        Breach & {
          events: Array<{
            id: string;
            eventType: string;
            note: string | null;
            happenedAt: string;
            actorUserId: string | null;
          }>;
        }
      >("GET", `/v1/privacy/breaches/${id}`),
    [id],
  );
  const [dialog, setDialog] = useState<
    null | "event" | "npc" | "subjects" | "report" | "close"
  >(null);
  const manage = me.permissions.includes("privacy.manage");
  const d = b.data;
  const open = d ? d.status !== "closed" : false;
  const done = () => {
    setDialog(null);
    b.reload();
  };
  return (
    <Frame current="breaches" title={d ? d.title : "Breach"}>
      <p>
        <a href="#/privacy/breaches">All breaches</a>
      </p>
      {b.loading ? (
        <Loading what="the breach" />
      ) : (
        <ErrorNote error={b.error} />
      )}
      {d ? (
        <>
          <Banner tone={d.overdue ? "warn" : "info"}>
            <strong>72-hour clock:</strong> {clockText(d)}. Due{" "}
            {fmtInstant(d.npcDueAt)}. Full report due{" "}
            {fmtInstant(d.fullReportDueAt)}. {NPC_NOTE}
          </Banner>
          <Card title="The breach">
            <dl className="facts">
              <dt>Status</dt>
              <dd>Status: {statusLabel(d.status)}</dd>
              <dt>Kind</dt>
              <dd>{statusLabel(d.breachKind)}</dd>
              <dt>Discovered</dt>
              <dd>{fmtInstant(d.discoveredAt)}</dd>
              <dt>People affected</dt>
              <dd>
                {d.affectedCount ?? "Not estimated"}
                {d.hundredOrMore
                  ? " (100 or more: the Commission must be told within the 72 hours on what is known)"
                  : ""}
              </dd>
              <dt>Kinds of data</dt>
              <dd>
                {d.dataCategories.length
                  ? d.dataCategories.join(", ")
                  : "Not recorded"}
              </dd>
              <dt>Likely notifiable</dt>
              <dd>
                {d.likelyNotifiable === null
                  ? "Not assessed"
                  : d.likelyNotifiable
                    ? "Yes"
                    : "No"}
              </dd>
              <dt>People told</dt>
              <dd>
                {d.subjectsNotifiedAt
                  ? fmtInstant(d.subjectsNotifiedAt)
                  : "Not yet"}
              </dd>
              <dt>Full report</dt>
              <dd>
                {d.fullReportFiledAt
                  ? `Filed ${fmtInstant(d.fullReportFiledAt)}`
                  : "Not yet filed"}
              </dd>
              {d.closedAt ? (
                <>
                  <dt>Closed</dt>
                  <dd>
                    {fmtInstant(d.closedAt)}: {d.closedReason}
                  </dd>
                </>
              ) : null}
            </dl>
            <p>{d.description}</p>
          </Card>
          {manage && open ? (
            <>
              <AssessForm b={d} onSaved={() => b.reload()} />
              <Card title="What can be done">
                <div className="row">
                  <button type="button" onClick={() => setDialog("event")}>
                    Add to the timeline…
                  </button>
                  {!d.npcNotifiedAt ? (
                    <button type="button" onClick={() => setDialog("npc")}>
                      Record that the Commission was notified…
                    </button>
                  ) : null}
                  {!d.subjectsNotifiedAt ? (
                    <button type="button" onClick={() => setDialog("subjects")}>
                      Record that the people were told…
                    </button>
                  ) : null}
                  {!d.fullReportFiledAt ? (
                    <button type="button" onClick={() => setDialog("report")}>
                      Record the full report filed…
                    </button>
                  ) : null}
                  <button type="button" onClick={() => setDialog("close")}>
                    Close the breach…
                  </button>
                </div>
              </Card>
            </>
          ) : null}
          <DataTable caption="Timeline of this breach">
            <thead>
              <tr>
                <th scope="col">When it happened</th>
                <th scope="col">What</th>
                <th scope="col">By</th>
                <th scope="col">Note</th>
              </tr>
            </thead>
            <tbody>
              {d.events.map((e) => (
                <tr key={e.id}>
                  <td>{fmtInstant(e.happenedAt)}</td>
                  <th scope="row">{statusLabel(e.eventType)}</th>
                  <td>{short(e.actorUserId)}</td>
                  <td className="wrap">{e.note ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </>
      ) : null}
      {dialog === "event" ? (
        <BreachEventDialog
          id={id}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog === "npc" && d ? (
        <WhenDialog
          id={id}
          kind="npc"
          late={new Date() > new Date(d.npcDueAt)}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog === "subjects" ? (
        <WhenDialog
          id={id}
          kind="subjects"
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog === "report" ? (
        <WhenDialog
          id={id}
          kind="report"
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog === "close" ? (
        <NoteDialog
          title="Close the breach"
          label="Reason"
          field="reason"
          button="Close breach"
          path={`/v1/privacy/breaches/${id}/close`}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
    </Frame>
  );
}

function AssessForm({ b, onSaved }: { b: Breach; onSaved: () => void }) {
  const [v, setV] = useState({
    sensitive: triOf(b.sensitiveInvolved),
    acquired: triOf(b.acquiredByUnauthorised),
    harm: triOf(b.realRiskSeriousHarm),
    count: b.affectedCount === null ? "" : String(b.affectedCount),
    cats: b.dataCategories.join(", "),
    status: b.status,
    note: b.notifiableNote ?? "",
  });
  const act = useAction();
  return (
    <Card title="Assessment">
      <p className="muted">
        The Commission needs to be told when all three are so: sensitive
        personal information (or data that could enable identity fraud) is
        involved, it is reasonably believed to have been acquired by an
        unauthorised person, and the breach is likely to give rise to a real
        risk of serious harm.
      </p>
      <Form
        label="Assess the breach"
        onSubmit={async () => {
          await act.run(async () => {
            await request("PATCH", `/v1/privacy/breaches/${b.id}`, {
              sensitiveInvolved: triTo(v.sensitive),
              acquiredByUnauthorised: triTo(v.acquired),
              realRiskSeriousHarm: triTo(v.harm),
              affectedCount: v.count.trim() ? Number(v.count) : null,
              dataCategories: v.cats
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
              status: v.status,
              notifiableNote: v.note.trim() || null,
            });
            onSaved();
          }, "Assessment saved.");
        }}
      >
        <SelectField
          label="Sensitive personal information, or data that could enable identity fraud, involved"
          value={v.sensitive}
          onChange={(x) => setV({ ...v, sensitive: x })}
          options={TRI.slice(1)}
          empty="Not answered"
        />
        <SelectField
          label="Reasonably believed acquired by an unauthorised person"
          value={v.acquired}
          onChange={(x) => setV({ ...v, acquired: x })}
          options={TRI.slice(1)}
          empty="Not answered"
        />
        <SelectField
          label="Likely to give rise to a real risk of serious harm"
          value={v.harm}
          onChange={(x) => setV({ ...v, harm: x })}
          options={TRI.slice(1)}
          empty="Not answered"
        />
        <div className="row top">
          <TextField
            label="People affected (estimate)"
            value={v.count}
            onChange={(x) => setV({ ...v, count: x })}
            inputMode="numeric"
          />
          <TextField
            label="Kinds of data involved"
            value={v.cats}
            onChange={(x) => setV({ ...v, cats: x })}
            hint="Comma separated"
          />
        </div>
        <SelectField
          label="Where the breach stands"
          value={v.status}
          onChange={(x) => setV({ ...v, status: x })}
          options={["open", "assessing", "contained"].map((s) => ({
            value: s,
            label: statusLabel(s),
          }))}
        />
        <TextField
          label="Note on the notification decision"
          value={v.note}
          onChange={(x) => setV({ ...v, note: x })}
        />
        <ErrorNote error={act.error} />
        <Status message={act.done} />
        <button type="submit" className="primary" disabled={act.busy}>
          Save assessment
        </button>
      </Form>
    </Card>
  );
}

function BreachEventDialog({
  id,
  onClose,
  onDone,
}: {
  id: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [v, setV] = useState({ eventType: "note", note: "", at: "" });
  const act = useAction();
  return (
    <Dialog title="Add to the timeline" onClose={onClose}>
      <Form
        label="Add to the timeline"
        onSubmit={async () => {
          if (
            await act.run(() =>
              request("POST", `/v1/privacy/breaches/${id}/events`, {
                eventType: v.eventType,
                note: v.note,
                ...(v.at ? { happenedAt: toIso(v.at) } : {}),
              }),
            )
          )
            onDone();
        }}
      >
        <SelectField
          label="Kind of entry"
          value={v.eventType}
          onChange={(x) => setV({ ...v, eventType: x })}
          options={[
            { value: "note", label: "Note" },
            { value: "assessed", label: "Assessed" },
            { value: "contained", label: "Contained" },
            { value: "remediated", label: "Remediated" },
            {
              value: "extension_requested",
              label: "Extension requested from the Commission",
            },
          ]}
        />
        <TextArea
          label="What happened"
          value={v.note}
          onChange={(x) => setV({ ...v, note: x })}
          hint="No personal data values."
        />
        <TextField
          label="When it happened"
          type="datetime-local"
          value={v.at}
          onChange={(x) => setV({ ...v, at: x })}
          hint="Now if left empty"
        />
        <ErrorNote error={act.error} />
        <div className="row">
          <button
            type="submit"
            className="primary"
            disabled={act.busy || v.note.trim().length < 1}
          >
            Add entry
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function WhenDialog({
  id,
  kind,
  late,
  onClose,
  onDone,
}: {
  id: string;
  kind: "npc" | "subjects" | "report";
  late?: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [at, setAt] = useState("");
  const [lateReason, setLateReason] = useState("");
  const act = useAction();
  const titles = {
    npc: "The Commission was notified",
    subjects: "The people affected were told",
    report: "The full report was filed",
  } as const;
  const paths = {
    npc: "notify-npc",
    subjects: "notify-subjects",
    report: "file-report",
  } as const;
  return (
    <Dialog title={titles[kind]} onClose={onClose}>
      {kind === "npc" && late ? (
        <p role="note">
          The 72 hours have passed. Say why notification was late.
        </p>
      ) : null}
      <Form
        label={titles[kind]}
        onSubmit={async () => {
          const body = {
            ...(at
              ? { [kind === "report" ? "filedAt" : "notifiedAt"]: toIso(at) }
              : {}),
            ...(kind === "npc" && lateReason.trim()
              ? { lateReason: lateReason.trim() }
              : {}),
          };
          if (
            await act.run(() =>
              request(
                "POST",
                `/v1/privacy/breaches/${id}/${paths[kind]}`,
                body,
              ),
            )
          )
            onDone();
        }}
      >
        <TextField
          label="When"
          type="datetime-local"
          value={at}
          onChange={setAt}
          hint="Now if left empty"
        />
        {kind === "npc" ? (
          <TextArea
            label="Why it was late (only if it was)"
            value={lateReason}
            onChange={setLateReason}
          />
        ) : null}
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy}>
            Record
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
// My data (any signed-in person with an employee record)
// ---------------------------------------------------------------------------------------------------------------------

export function MyDataPage() {
  const mine = useLoad(
    () =>
      request<{
        items: Array<{
          id: string;
          requestType: string;
          status: string;
          receivedOn: string;
          dueOn: string;
          decision: string | null;
          decisionReason: string | null;
        }>;
      }>("GET", "/v1/me/privacy-requests"),
    [],
  );
  const consent = useLoad(
    () =>
      request<{
        current: Statement[];
        missing: string[];
        history: Statement[];
      }>("GET", "/v1/me/consent"),
    [],
  );
  const [format, setFormat] = useState("text");
  const [ask, setAsk] = useState({ requestType: "access", details: "" });
  const dl = useAction();
  const send = useAction();
  return (
    <>
      <PageHeading
        info={
          <>
            <p>
              What the company holds about you, and how to ask for a copy, a
              correction or an erasure.
            </p>
            <p>
              Erasure is not possible where the law requires the company to keep
              a record, and you will be told which.
            </p>
          </>
        }
      >
        My data
      </PageHeading>
      <MyDetailsCard />
      {/* the two short forms side by side on a wide screen; the long explanations behind each card's "i" (D291) */}
      <div className="pair-row">
        <Card
          title="Download my data"
          info={
            <p>
              The file holds your profile, employment history, pay details,
              government numbers, documents list, leave, attendance, payslips,
              notices, consent statements and requests. Your government numbers,
              bank account and salary are in it, and reading them is logged as
              read by you. Keep the file somewhere safe.
            </p>
          }
        >
          <p className="muted">
            A copy of everything the company holds about you.
          </p>
          <Form
            label="Download my data"
            onSubmit={async () => {
              const r = await dl.run(() =>
                request<{ filename: string; content: string; format: string }>(
                  "GET",
                  `/v1/me/data-export${qs({ format })}`,
                ),
              );
              if (r)
                saveText(
                  r.filename,
                  r.content,
                  r.format === "json" ? "application/json" : "text/plain",
                );
            }}
          >
            <SelectField
              label="Format"
              value={format}
              onChange={setFormat}
              options={[
                { value: "text", label: "Readable text" },
                { value: "json", label: "JSON" },
              ]}
            />
            <ErrorNote error={dl.error} />
            <button type="submit" className="primary" disabled={dl.busy}>
              Download my data
            </button>
          </Form>
        </Card>
        <Card title="Ask about my data">
          <Form
            label="Ask about my data"
            onSubmit={async () => {
              if (
                await send.run(
                  () => request("POST", "/v1/me/privacy-requests", ask),
                  "Your request was sent. You will see its status below.",
                )
              ) {
                setAsk({ ...ask, details: "" });
                mine.reload();
              }
            }}
          >
            <SelectField
              label="What do you want"
              value={ask.requestType}
              onChange={(x) => setAsk({ ...ask, requestType: x })}
              options={Object.entries(TYPE_LABEL).map(([value, label]) => ({
                value,
                label,
              }))}
            />
            <TextArea
              label="Tell us what you need"
              value={ask.details}
              onChange={(x) => setAsk({ ...ask, details: x })}
              hint="Do not type a government number, bank account or salary."
            />
            <ErrorNote error={send.error} />
            <Status message={send.done} />
            <button
              type="submit"
              className="primary"
              disabled={send.busy || ask.details.trim().length < 3}
            >
              Send request
            </button>
          </Form>
        </Card>
      </div>
      {mine.loading ? (
        <Loading what="your requests" />
      ) : (
        <ErrorNote error={mine.error} />
      )}
      {/* my requests and my consents side by side on a wide screen, one under the other on a narrow one */}
      <div className="pair-row">
        {mine.data ? (
          <Card title="My requests">
            <DataTable caption="My requests about my data">
              <thead>
                <tr>
                  <th scope="col">Asked</th>
                  <th scope="col">What</th>
                  <th scope="col">Status</th>
                  <th scope="col">Due</th>
                  <th scope="col">Answer</th>
                </tr>
              </thead>
              <tbody>
                {mine.data.items.length === 0 ? (
                  <tr>
                    <td colSpan={5}>You have not asked anything yet.</td>
                  </tr>
                ) : (
                  mine.data.items.map((r) => (
                    <tr key={r.id}>
                      <td>{fmtDate(r.receivedOn)}</td>
                      <th scope="row">{statusLabel(r.requestType)}</th>
                      <td>
                        <StatusPill status={r.status} />
                      </td>
                      <td>{fmtDate(r.dueOn)}</td>
                      <td className="wrap">
                        {r.decision
                          ? `${statusLabel(r.decision)}: ${r.decisionReason ?? ""}`
                          : ""}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </DataTable>
          </Card>
        ) : null}
        {consent.data ? (
          <Card title="Why the company holds my data">
            <DataTable caption="Why the company holds my data, and my consent">
              <thead>
                <tr>
                  <th scope="col">Purpose</th>
                  <th scope="col">Basis</th>
                  <th scope="col">Status</th>
                  <th scope="col">Since</th>
                </tr>
              </thead>
              <tbody>
                {consent.data.current.length === 0 ? (
                  <tr>
                    <td colSpan={4}>
                      Nothing is recorded yet. Ask HR or the data protection
                      officer.
                    </td>
                  </tr>
                ) : (
                  consent.data.current.map((c) => (
                    <tr key={c.id}>
                      <th scope="row">{c.purposeLabel}</th>
                      <td>{statusLabel(c.legalBasis)}</td>
                      <td>
                        {c.status === "not_required"
                          ? "No consent needed"
                          : statusLabel(c.status)}
                      </td>
                      <td>{fmtDate(c.effectiveOn)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </DataTable>
          </Card>
        ) : null}
      </div>
    </>
  );
}
