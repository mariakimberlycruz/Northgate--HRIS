import { useState } from "react";
import { Icon } from "../icons";
import { downloadPosted, qs, request, type Me } from "../api";
import { Banner, Confirm, Dialog, Form, SelectField, SubNav, TextField, statusLabel, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, Status, useLoad } from "../ui";
import { DownloadDialog, UploadDialog, type Employee } from "./people";
import { nameIn, orgLabel, readBase64, useOrg } from "./shared";

// The 201 file (D269/D272): each employee's personnel-file checklist, HR's verification and requests, the printable 201 file, the HR list
// of files with their completion and the reports, the settings (document types, requirement rules, reminders, category access), and the
// employee's own "My 201 file". The API decides who may see and do what; these screens only leave out what the person cannot use.
// A document counts toward completion only once HR has verified it. Every type is marked "Unconfirmed by counsel" until counsel says so.

export type ItemStatus = "missing" | "uploaded" | "verified" | "expiring" | "expired";
export interface ChecklistItem {
  documentTypeId: string;
  code: string;
  name: string;
  category: string;
  required: boolean;
  sensitive: boolean;
  hasExpiry: boolean;
  status: ItemStatus;
  documentId: string | null;
  title: string | null;
  currentVersion: number | null;
  expiresOn: string | null;
  verifiedAt: string | null;
  verifiedByName: string | null;
  requestId: string | null;
}
export interface Checklist {
  employeeId: string;
  required: number;
  complete: number;
  percent: number;
  items: ChecklistItem[];
}
interface DocRequest {
  id: string;
  documentTypeId: string;
  documentTypeCode: string;
  documentTypeName: string;
  note: string | null;
  dueOn: string | null;
  status: string;
  documentId: string | null;
  createdAt: string;
}
interface DocType {
  id: string;
  code: string;
  name: string;
  category: string;
  requiredLevel: string;
  hasExpiry: boolean;
  sensitive: boolean;
  suppliedBy: string | null;
  retentionMonths: number | null;
  counselConfirmed: boolean;
  inChecklist: boolean;
  sortOrder: number;
  active: boolean;
}
interface Rule {
  id: string;
  documentTypeId: string;
  documentTypeCode: string;
  companyId: string | null;
  employmentType: string | null;
  positionId: string | null;
  requirement: "required" | "not_required";
}
interface FileRow {
  employeeId: string;
  employeeNo: string;
  firstName: string;
  lastName: string;
  companyId: string | null;
  dateHired: string;
  required: number;
  complete: number;
  percent: number;
}
interface Settings201 {
  reminderDays: number[];
  remindEmployee: boolean;
  warnOnRegularization: boolean;
}

/** Part A's categories, in the order the 201 file is kept (and printed). */
const CATEGORIES: Array<{ key: string; label: string }> = [
  { key: "hiring", label: "Hiring" },
  { key: "identity", label: "Identity" },
  { key: "government_tax", label: "Government and tax" },
  { key: "education", label: "Education" },
  { key: "medical", label: "Medical" },
  { key: "family", label: "Family" },
  { key: "employment", label: "Employment" },
  { key: "discipline", label: "Discipline" },
  { key: "separation", label: "Separation" },
  { key: "other", label: "Other" },
];
const categoryLabel = (c: string) => CATEGORIES.find((x) => x.key === c)?.label ?? statusLabel(c);
const LEVELS = [
  { value: "required", label: "Required" },
  { value: "if_applicable", label: "If applicable" },
  { value: "optional", label: "Optional" },
];
const levelLabel = (v: string) => LEVELS.find((l) => l.value === v)?.label ?? statusLabel(v);
const EMPLOYMENT_TYPES = ["regular", "probationary", "project", "casual", "contractual"];

const STATUS_PILL: Record<ItemStatus, { label: string; tone: string }> = {
  missing: { label: "Missing", tone: "err" },
  uploaded: { label: "Uploaded, not verified", tone: "warn" },
  verified: { label: "Verified", tone: "ok" },
  expiring: { label: "Expiring", tone: "warn" },
  expired: { label: "Expired", tone: "err" },
};
/** The item's status as a pill. A missing document that is not required is not a gap, so it is grey. */
function ItemPill({ item }: { item: Pick<ChecklistItem, "status" | "required"> }) {
  const p = STATUS_PILL[item.status] ?? { label: statusLabel(item.status), tone: "muted" };
  const tone = item.status === "missing" && !item.required ? "muted" : p.tone;
  return <span className={`pill pill-${tone}`}>{p.label}</span>;
}

/** A thin bar for a percentage; the figure itself is always in the text beside it. */
function Meter({ percent }: { percent: number }) {
  return (
    <svg className="meter" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <rect className="meter-track" x="0" y="0" width="100" height="8" />
      <rect className="fill-brand" x="0" y="0" width={Math.max(0, Math.min(100, percent))} height="8" />
    </svg>
  );
}

const completion = (c: Pick<Checklist, "percent" | "complete" | "required">) => `${c.percent}% complete · ${c.complete} of ${c.required} verified`;

/** The checklist's items, by category in the file's order. */
function byCategory<T extends { category: string }>(items: T[]): Array<{ key: string; label: string; items: T[] }> {
  const known = CATEGORIES.map((c) => ({ ...c, items: items.filter((i) => i.category === c.key) }));
  const rest = items.filter((i) => !CATEGORIES.some((c) => c.key === i.category));
  return [...known, ...(rest.length ? [{ key: "_", label: "Other", items: rest }] : [])].filter((g) => g.items.length > 0);
}

/** The dates under an item: expiry, who verified it and when, and what HR asked for. */
function ItemDates({ item, req }: { item: ChecklistItem; req: DocRequest | undefined }) {
  return (
    <>
      {item.expiresOn ? <span className="muted sm">{item.status === "expired" ? `Expired ${fmtDate(item.expiresOn)}` : `Expires ${fmtDate(item.expiresOn)}`}</span> : null}
      {item.verifiedAt ? <span className="muted sm">Verified {fmtDate(item.verifiedAt.slice(0, 10))}{item.verifiedByName ? ` by ${item.verifiedByName}` : ""}</span> : null}
      {item.requestId ? <span className="badge badge-info">Requested{req?.dueOn ? `, due ${fmtDate(req.dueOn)}` : ""}</span> : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The employee profile's "201 file" tab (HR)
// ---------------------------------------------------------------------------------------------------------------------

export function File201Tab({ me, emp }: { me: Me; emp: Employee }) {
  const list = useLoad(() => request<Checklist>("GET", `/v1/employees/${emp.id}/file201`), [emp.id]);
  const reqs = useLoad(() => request<{ requests: DocRequest[] }>("GET", `/v1/employees/${emp.id}/document-requests`), [emp.id]);
  const canManage = me.permissions.includes("file201.manage");
  const own = me.employee?.id === emp.id;
  const [upload, setUpload] = useState<ChecklistItem | null>(null);
  const [download, setDownload] = useState<ChecklistItem | null>(null);
  const [ask, setAsk] = useState<ChecklistItem | null>(null);
  const [cancel, setCancel] = useState<ChecklistItem | null>(null);
  const [remove, setRemove] = useState<ChecklistItem | null>(null);
  const [deleted, setDeleted] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const act = useAction();
  const reload = () => {
    list.reload();
    reqs.reload();
  };
  const openReq = (id: string | null) => (id ? reqs.data?.requests.find((r) => r.id === id) : undefined);
  async function verify(i: ChecklistItem) {
    const r = await act.run(() => request("POST", `/v1/documents/${i.documentId}/verify`, {}), `${i.name} verified.`);
    if (r !== undefined) list.reload();
  }
  const c = list.data;
  return (
    <>
      <section className="card eh" aria-labelledby="f201-title">
        <div className="eh-head">
          <div>
            <h2 id="f201-title">201 file</h2>
            {c ? (
              <>
                <p className="muted sm">{completion(c)}</p>
                <Meter percent={c.percent} />
              </>
            ) : (
              <p className="muted sm">The personnel file: what is required, what is on file, and what HR has verified.</p>
            )}
          </div>
          {canManage ? (
            <div className="eh-tools">
              <button type="button" onClick={() => setExporting(true)}>
                <Icon name="download" /> Export 201 file…
              </button>
            </div>
          ) : null}
        </div>
        {own ? <Banner tone="info">This is your own 201 file. Someone else in HR verifies your documents.</Banner> : null}
        <Status message={act.done ?? deleted} />
        <ErrorNote error={act.error} />
        {list.loading ? <Loading what="the 201 file" /> : <ErrorNote error={list.error} />}
        {c
          ? byCategory(c.items).map((g) => (
              <section key={g.key} className="tw:mt-4" aria-labelledby={`f201-${g.key}`}>
                <h3 id={`f201-${g.key}`}>{g.label}</h3>
                <ul className="doc-list" aria-label={`${g.label} documents`}>
                  {g.items.map((i) => (
                    <li key={i.documentTypeId} className="doc-item">
                      <span className="doc-ic" aria-hidden="true">
                        <Icon name={i.status === "verified" ? "check" : "directory"} />
                      </span>
                      <div className="doc-main">
                        <strong>{i.name}</strong>
                        <span className="doc-sub">
                          <ItemPill item={i} />
                          <span className="muted sm">{i.required ? "Required" : "Not required"}</span>
                          {i.sensitive ? <span className="badge badge-warn">Sensitive</span> : null}
                          <ItemDates item={i} req={openReq(i.requestId)} />
                        </span>
                      </div>
                      {canManage ? (
                        <div className="doc-acts">
                          <button type="button" className="small" onClick={() => setUpload(i)} aria-label={`${i.documentId ? "Upload a new version of" : "Upload"} ${i.name}`}>
                            {i.documentId ? "New version" : "Upload"}
                          </button>
                          {i.documentId && !i.verifiedAt && !own ? (
                            <button type="button" className="small primary" onClick={() => void verify(i)} disabled={act.busy} aria-label={`Verify ${i.name}`}>
                              Verify
                            </button>
                          ) : null}
                          {i.requestId ? (
                            <button type="button" className="small" onClick={() => setCancel(i)} aria-label={`Cancel the request for ${i.name}`}>
                              Cancel request
                            </button>
                          ) : i.status === "missing" || i.status === "expired" || i.status === "expiring" ? (
                            <button type="button" className="small" onClick={() => setAsk(i)} aria-label={`Request ${i.name} from the employee`}>
                              Request
                            </button>
                          ) : null}
                          {i.documentId ? (
                            <button type="button" className="small" onClick={() => setDownload(i)} aria-label={`Download ${i.name}`}>
                              Download
                            </button>
                          ) : null}
                          {i.documentId && !own ? (
                            <button type="button" className="small danger-text" onClick={() => setRemove(i)} aria-label={`Delete ${i.name}`}>
                              Delete…
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ))
          : null}
      </section>
      {upload ? (
        <UploadDialog
          emp={emp}
          presetType={upload.code}
          versionOf={upload.documentId ? { id: upload.documentId, title: upload.title ?? upload.name, currentVersion: upload.currentVersion ?? 1 } : undefined}
          onClose={() => setUpload(null)}
          onSaved={() => {
            setUpload(null);
            reload();
          }}
        />
      ) : null}
      {download?.documentId ? <DownloadDialog doc={{ id: download.documentId, title: download.title ?? download.name }} onClose={() => setDownload(null)} /> : null}
      {ask ? (
        <RequestDialog
          emp={emp}
          item={ask}
          onClose={() => setAsk(null)}
          onSaved={() => {
            setAsk(null);
            reload();
          }}
        />
      ) : null}
      {cancel ? <CancelRequest item={cancel} onClose={() => setCancel(null)} onDone={() => { setCancel(null); reload(); }} /> : null}
      {exporting ? <ExportDialog emp={emp} onClose={() => setExporting(false)} /> : null}
      {remove ? (
        <DeleteDocument
          item={remove}
          onClose={() => setRemove(null)}
          onDone={(msg) => {
            setRemove(null);
            setDeleted(msg);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

/** Deletes the document on a checklist line, with a reason. The document is hidden, not erased, and the delete is recorded. */
function DeleteDocument({ item, onClose, onDone }: { item: ChecklistItem; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState("");
  const act = useAction();
  async function go() {
    // the delete answers with no body, so success is told by the action finishing, not by what it returned
    const ok = await act.run(async () => {
      await request("DELETE", `/v1/documents/${item.documentId}`, { reason: reason.trim() });
      return true;
    });
    if (ok) onDone(`${item.name} was deleted.`);
  }
  return (
    <Dialog title={`Delete ${item.name}?`} onClose={onClose}>
      <Form label="Reason for deleting the document" onSubmit={go}>
        <p className="chg-lead">
          {item.title ? `"${item.title}" ` : "The document "}and all its versions leave the 201 file, and the line goes back to missing. The delete is recorded with who, when and why.
        </p>
        <Field label="Reason" hint="Required, up to 500 characters. For example: uploaded to the wrong employee.">
          {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!reason.trim() || act.busy}>
            {act.busy ? "Deleting…" : "Delete document"}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

const nameOf = (e: Pick<Employee, "firstName" | "lastName">) => `${e.firstName} ${e.lastName}`;

function RequestDialog({ emp, item, onClose, onSaved }: { emp: Employee; item: ChecklistItem; onClose: () => void; onSaved: () => void }) {
  const [note, setNote] = useState("");
  const [due, setDue] = useState("");
  const act = useAction();
  async function save() {
    const r = await act.run(() => request<{ id: string }>("POST", `/v1/employees/${emp.id}/document-requests`, { documentTypeId: item.documentTypeId, ...(note.trim() ? { note: note.trim() } : {}), ...(due ? { dueOn: due } : {}) }));
    if (r) onSaved();
  }
  return (
    <Dialog title={`Request ${item.name}`} onClose={onClose}>
      <Form label="Request a document from the employee" onSubmit={save}>
        <p className="muted">
          {nameOf(emp)} ({emp.employeeNo}) sees the request in My 201 file and uploads the document there. It counts toward the file once you verify it.
        </p>
        <Field label="Note to the employee (optional)" hint="For example: a clear scan of both sides.">
          {(p) => <textarea {...p} value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} />}
        </Field>
        <TextField label="Due date (optional)" type="date" value={due} onChange={setDue} />
        <ErrorNote error={act.error} />
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={act.busy}>
            {act.busy ? "Sending…" : "Send request"}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function CancelRequest({ item, onClose, onDone }: { item: ChecklistItem; onClose: () => void; onDone: () => void }) {
  const act = useAction();
  return (
    <Confirm
      title={`Cancel the request for ${item.name}?`}
      confirmLabel="Cancel the request"
      busy={act.busy}
      error={act.error}
      onCancel={onClose}
      onConfirm={async () => {
        const r = await act.run(() => request("POST", `/v1/document-requests/${item.requestId}/cancel`, {}));
        if (r !== undefined) onDone();
      }}
    >
      <p>The employee will no longer be asked to upload it.</p>
    </Confirm>
  );
}

function ExportDialog({ emp, onClose }: { emp: Employee; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [noSensitive, setNoSensitive] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const act = useAction();
  async function go() {
    const name = await act.run(() => downloadPosted(`/v1/employees/${emp.id}/file201/export`, { reason: reason.trim(), excludeSensitive: noSensitive }, `201-file-${emp.employeeNo}.pdf`));
    if (name) setSaved(name);
  }
  return (
    <Dialog title="Export 201 file" onClose={onClose}>
      {saved ? (
        <>
          <p role="status">Saved {saved}. The export was recorded with your reason.</p>
          <button type="button" className="primary" onClick={onClose}>
            Close
          </button>
        </>
      ) : (
        <Form label="Export the 201 file" onSubmit={go}>
          <p className="chg-lead">
            <Icon name="lock" /> One watermarked PDF for {nameOf(emp)} ({emp.employeeNo}): an index page, then the documents in category order. Every export is recorded with who, when and why.
          </p>
          <Field label="Reason" hint="Required. Kept with the record of the export.">
            {(p) => <textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} />}
          </Field>
          <label className="check">
            <input type="checkbox" checked={noSensitive} onChange={(e) => setNoSensitive(e.target.checked)} /> Leave out sensitive documents
          </label>
          <ErrorNote error={act.error} />
          <div className="row chg-foot">
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!reason.trim() || act.busy}>
              {act.busy ? "Preparing…" : "Download PDF"}
            </button>
          </div>
        </Form>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// HR: "201 files" (the list, the reports, the settings)
// ---------------------------------------------------------------------------------------------------------------------

function File201Nav({ current }: { current: "list" | "reports" | "settings" }) {
  return (
    <SubNav
      label="201 file sections"
      current={current}
      items={[
        { key: "list", label: "Employees", href: "#/file201" },
        { key: "reports", label: "Reports", href: "#/file201/reports" },
        { key: "settings", label: "Settings", href: "#/file201/settings" },
      ]}
    />
  );
}

export function File201ListPage() {
  const [incomplete, setIncomplete] = useState(false);
  const list = useLoad(() => request<{ items: FileRow[] }>("GET", `/v1/file201/employees${qs({ incomplete: incomplete ? "true" : "" })}`), [incomplete]);
  const rows = list.data?.items ?? [];
  return (
    <>
      <PageHeading info={<p>Each employee's personnel (201) file: how many of their required documents HR has verified. A document counts only once verified.</p>}>201 files</PageHeading>
      <File201Nav current="list" />
      <Card title="Employees">
        <label className="check">
          <input type="checkbox" checked={incomplete} onChange={(e) => setIncomplete(e.target.checked)} /> Incomplete only
        </label>
        {list.loading ? <Loading what="201 files" /> : <ErrorNote error={list.error} />}
        {list.data ? (
          <DataTable caption="201 files by employee">
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col">Employee no.</th>
                <th scope="col">Hired</th>
                <th scope="col">Verified</th>
                <th scope="col">Complete</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5}>{incomplete ? "Every 201 file is complete." : "No employees yet."}</td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.employeeId}>
                    <th scope="row">
                      <a href={`#/people/${r.employeeId}/file201`}>{nameOf(r)}</a>
                    </th>
                    <td className="num">{r.employeeNo}</td>
                    <td className="num">{fmtDate(r.dateHired)}</td>
                    <td className="num">
                      {r.complete} of {r.required}
                    </td>
                    <td>
                      <span className="num">{r.percent}%</span>
                      <Meter percent={r.percent} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
    </>
  );
}

interface CompletenessRow {
  groupId: string | null;
  groupName: string;
  employees: number;
  completeFiles: number;
  averagePercent: number;
}
interface GapRow {
  employeeId: string;
  employeeNo: string;
  firstName: string;
  lastName: string;
  departmentName: string | null;
  code: string;
  documentTypeName: string;
  category: string;
  required: boolean;
  status: ItemStatus;
  expiresOn: string | null;
  requested: boolean;
}

export function File201ReportsPage() {
  const [groupBy, setGroupBy] = useState("department");
  const [gapStatus, setGapStatus] = useState("");
  const comp = useLoad(() => request<{ rows: CompletenessRow[] }>("GET", `/v1/file201/reports/completeness${qs({ groupBy })}`), [groupBy]);
  const gaps = useLoad(() => request<{ rows: GapRow[] }>("GET", `/v1/file201/reports/gaps${qs({ status: gapStatus })}`), [gapStatus]);
  return (
    <>
      <PageHeading>201 file reports</PageHeading>
      <File201Nav current="reports" />
      <Card title="Completeness">
        <div className="tw:max-w-xs">
          <SelectField label="Group by" value={groupBy} onChange={setGroupBy} options={[{ value: "company", label: "Company" }, { value: "branch", label: "Branch" }, { value: "department", label: "Department" }]} />
        </div>
        {comp.loading ? <Loading what="the report" /> : <ErrorNote error={comp.error} />}
        {comp.data ? (
          <DataTable caption={`201 file completeness by ${groupBy}`}>
            <thead>
              <tr>
                <th scope="col">{statusLabel(groupBy)}</th>
                <th scope="col">Employees</th>
                <th scope="col">Complete files</th>
                <th scope="col">Average completion</th>
              </tr>
            </thead>
            <tbody>
              {comp.data.rows.length === 0 ? (
                <tr>
                  <td colSpan={4}>No employees yet.</td>
                </tr>
              ) : (
                comp.data.rows.map((r) => (
                  <tr key={r.groupId ?? "none"}>
                    <th scope="row">{r.groupName}</th>
                    <td className="num">{r.employees}</td>
                    <td className="num">{r.completeFiles}</td>
                    <td className="num">{r.averagePercent}%</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
      <Card title="Gaps" info={<p>Required documents that are missing, and any document that has expired or expires within 30 days.</p>}>
        <div className="tw:max-w-xs">
          <SelectField label="Status" value={gapStatus} onChange={setGapStatus} empty="Missing, expired or expiring" options={[{ value: "missing", label: "Missing" }, { value: "expired", label: "Expired" }, { value: "expiring", label: "Expiring" }]} />
        </div>
        {gaps.loading ? <Loading what="the gaps" /> : <ErrorNote error={gaps.error} />}
        {gaps.data ? (
          <DataTable caption="201 file gaps" limit={50}>
            <thead>
              <tr>
                <th scope="col">Employee</th>
                <th scope="col">Department</th>
                <th scope="col">Document</th>
                <th scope="col">Category</th>
                <th scope="col">Status</th>
                <th scope="col">Expires</th>
                <th scope="col">Requested</th>
              </tr>
            </thead>
            <tbody>
              {gaps.data.rows.length === 0 ? (
                <tr>
                  <td colSpan={7}>No gaps.</td>
                </tr>
              ) : (
                gaps.data.rows.map((g) => (
                  <tr key={`${g.employeeId}-${g.code}`}>
                    <th scope="row">
                      <a href={`#/people/${g.employeeId}/file201`}>{nameOf(g)}</a> <span className="muted sm num">{g.employeeNo}</span>
                    </th>
                    <td>{g.departmentName ?? ""}</td>
                    <td>{g.documentTypeName}</td>
                    <td>{categoryLabel(g.category)}</td>
                    <td>
                      <ItemPill item={g} />
                    </td>
                    <td className="num">{g.expiresOn ? fmtDate(g.expiresOn) : ""}</td>
                    <td>{g.requested ? "Yes" : "No"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// HR: settings
// ---------------------------------------------------------------------------------------------------------------------

export function File201SettingsPage({ me }: { me: Me }) {
  const types = useLoad(() => request<{ documentTypes: DocType[] }>("GET", "/v1/document-types?includeInactive=true").then((r) => r.documentTypes), []);
  return (
    <>
      <PageHeading info={<p>The company's own document types, when each is required, the reminders, and who may open restricted categories. Every type is unconfirmed by counsel until counsel reviews it.</p>}>
        201 file settings
      </PageHeading>
      <File201Nav current="settings" />
      <TypesCard types={types.data} loading={types.loading} error={types.error} reload={types.reload} />
      <RulesCard me={me} types={types.data ?? []} />
      <RemindersCard />
      <CategoryAccessCard me={me} />
    </>
  );
}

function TypesCard({ types, loading, error, reload }: { types: DocType[] | null; loading: boolean; error: string | null; reload: () => void }) {
  const [edit, setEdit] = useState<DocType | "new" | null>(null);
  return (
    <Card title="Document types" info={<p>A type's code never changes, and a type is switched off rather than deleted, so documents already filed keep their type.</p>}>
      {loading ? <Loading what="document types" /> : <ErrorNote error={error} />}
      {types ? (
        <DataTable caption="Document types in the catalogue">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Category</th>
              <th scope="col">Level</th>
              <th scope="col">Expiry</th>
              <th scope="col">Sensitive</th>
              <th scope="col">Retention</th>
              <th scope="col">In use</th>
              <th scope="col">Counsel</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {types.length === 0 ? (
              <tr>
                <td colSpan={9}>No document types yet.</td>
              </tr>
            ) : (
              types.map((t) => (
                <tr key={t.id}>
                  <th scope="row">
                    {t.name} <span className="muted sm mono">{t.code}</span>
                  </th>
                  <td>{categoryLabel(t.category)}</td>
                  <td>{levelLabel(t.requiredLevel)}</td>
                  <td>{t.hasExpiry ? "Yes" : "No"}</td>
                  <td>{t.sensitive ? "Yes" : "No"}</td>
                  <td className="num">{t.retentionMonths === null ? "Not set" : `${t.retentionMonths} months`}</td>
                  <td>{t.active ? "Active" : "Off"}</td>
                  <td>{t.counselConfirmed ? <span className="badge badge-ok">Confirmed by counsel</span> : <span className="badge badge-warn">Unconfirmed by counsel</span>}</td>
                  <td>
                    <button type="button" className="small" onClick={() => setEdit(t)} aria-label={`Edit ${t.name}`}>
                      Edit
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      <button type="button" onClick={() => setEdit("new")}>
        <Icon name="plus" /> Add a document type…
      </button>
      {edit ? <TypeDialog type={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} /> : null}
    </Card>
  );
}

function TypeDialog({ type, onClose, onSaved }: { type: DocType | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    code: type?.code ?? "",
    name: type?.name ?? "",
    category: type?.category ?? "other",
    requiredLevel: type?.requiredLevel ?? "optional",
    hasExpiry: type?.hasExpiry ?? false,
    sensitive: type?.sensitive ?? false,
    retention: type?.retentionMonths === null || type?.retentionMonths === undefined ? "" : String(type.retentionMonths),
    active: type?.active ?? true,
  });
  const act = useAction();
  const set = <K extends keyof typeof f>(k: K) => (v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));
  const retentionBad = f.retention.trim() !== "" && !/^\d{1,4}$/.test(f.retention.trim());
  async function save() {
    const common = { name: f.name.trim(), category: f.category, requiredLevel: f.requiredLevel, hasExpiry: f.hasExpiry, sensitive: f.sensitive, retentionMonths: f.retention.trim() === "" ? null : Number(f.retention.trim()) };
    const r = await act.run(() => (type ? request("PATCH", `/v1/document-types/${type.id}`, { ...common, active: f.active }) : request("POST", "/v1/document-types", { ...common, code: f.code.trim() })));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title={type ? `Edit ${type.name}` : "Add a document type"} onClose={onClose}>
      <Form label={type ? "Edit document type" : "New document type"} onSubmit={save}>
        <div className="chg-grid">
          {type ? (
            <p className="muted">
              Code <span className="mono">{type.code}</span> (cannot be changed)
            </p>
          ) : (
            <TextField label="Code" value={f.code} onChange={(v) => set("code")(v.toLowerCase())} required maxLength={40} hint="Lower-case letters, digits and underscore. It cannot be changed later." />
          )}
          <TextField label="Name" value={f.name} onChange={set("name")} required maxLength={120} />
          <SelectField label="Category" value={f.category} onChange={set("category")} options={CATEGORIES.map((c) => ({ value: c.key, label: c.label }))} />
          <SelectField label="Level" value={f.requiredLevel} onChange={set("requiredLevel")} options={LEVELS} hint="Required for everyone, if applicable (a rule makes it required), or optional." />
          <TextField label="Retention (months)" value={f.retention} onChange={set("retention")} inputMode="numeric" hint="Leave blank until counsel sets it." error={retentionBad ? "A whole number of months." : null} />
        </div>
        <label className="check">
          <input type="checkbox" checked={f.hasExpiry} onChange={(e) => set("hasExpiry")(e.target.checked)} /> Has an expiry date
        </label>
        <label className="check">
          <input type="checkbox" checked={f.sensitive} onChange={(e) => set("sensitive")(e.target.checked)} /> Sensitive (can be left out of exports)
        </label>
        {type ? (
          <label className="check">
            <input type="checkbox" checked={f.active} onChange={(e) => set("active")(e.target.checked)} /> In use
          </label>
        ) : null}
        <p className="muted sm">{type?.counselConfirmed ? "Confirmed by counsel." : "Unconfirmed by counsel. Only counsel's review can confirm a type."}</p>
        <ErrorNote error={act.error} />
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={act.busy || !f.name.trim() || (!type && !f.code.trim()) || retentionBad}>
            {act.busy ? "Saving…" : "Save"}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function RulesCard({ me, types }: { me: Me; types: DocType[] }) {
  const rules = useLoad(() => request<{ rules: Rule[] }>("GET", "/v1/document-requirement-rules").then((r) => r.rules), []);
  const org = useOrg(me.permissions.includes("org.read"));
  const [adding, setAdding] = useState(false);
  const [del, setDel] = useState<Rule | null>(null);
  const act = useAction();
  const typeName = (id: string, code: string) => types.find((t) => t.id === id)?.name ?? code;
  return (
    <Card title="Requirement rules" info={<p>A rule makes a type required, or not required, for a company, an employment type, a position, or a combination. The most specific rule wins; between equally specific rules, "required" wins.</p>}>
      {rules.loading ? <Loading what="rules" /> : <ErrorNote error={rules.error} />}
      {rules.data ? (
        <DataTable caption="Requirement rules in use">
          <thead>
            <tr>
              <th scope="col">Document type</th>
              <th scope="col">Company</th>
              <th scope="col">Employment type</th>
              <th scope="col">Position</th>
              <th scope="col">Requirement</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rules.data.length === 0 ? (
              <tr>
                <td colSpan={6}>No rules: each type follows its level.</td>
              </tr>
            ) : (
              rules.data.map((r) => (
                <tr key={r.id}>
                  <th scope="row">{typeName(r.documentTypeId, r.documentTypeCode)}</th>
                  <td>{r.companyId ? nameIn(org.data?.companies, r.companyId) || "A company" : "Any"}</td>
                  <td>{r.employmentType ? statusLabel(r.employmentType) : "Any"}</td>
                  <td>{r.positionId ? nameIn(org.data?.positions, r.positionId) || "A position" : "Any"}</td>
                  <td>{r.requirement === "required" ? "Required" : "Not required"}</td>
                  <td>
                    <button type="button" className="small" onClick={() => setDel(r)} aria-label={`Delete the rule for ${typeName(r.documentTypeId, r.documentTypeCode)}`}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      <button type="button" onClick={() => setAdding(true)}>
        <Icon name="plus" /> Add a rule…
      </button>
      {adding ? <RuleDialog types={types} org={org.data} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); rules.reload(); }} /> : null}
      {del ? (
        <Confirm
          title="Delete this rule?"
          confirmLabel="Delete rule"
          busy={act.busy}
          error={act.error}
          onCancel={() => { act.clear(); setDel(null); }}
          onConfirm={async () => {
            // the delete answers with no body, so success is told by the action finishing, not by what it returned
            const ok = await act.run(async () => {
              await request("DELETE", `/v1/document-requirement-rules/${del.id}`);
              return true;
            });
            if (ok) {
              setDel(null);
              rules.reload();
            }
          }}
        >
          <p>{typeName(del.documentTypeId, del.documentTypeCode)} will follow its level again for the people this rule covered.</p>
        </Confirm>
      ) : null}
    </Card>
  );
}

function RuleDialog({ types, org, onClose, onSaved }: { types: DocType[]; org: ReturnType<typeof useOrg>["data"]; onClose: () => void; onSaved: () => void }) {
  const active = types.filter((t) => t.active && t.code !== "other");
  const [f, setF] = useState({ documentTypeId: active[0]?.id ?? "", companyId: "", employmentType: "", positionId: "", requirement: "required" });
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const act = useAction();
  const scoped = Boolean(f.companyId || f.employmentType || f.positionId);
  async function save() {
    const r = await act.run(() =>
      request<{ id: string }>("POST", "/v1/document-requirement-rules", {
        documentTypeId: f.documentTypeId,
        requirement: f.requirement,
        ...(f.companyId ? { companyId: f.companyId } : {}),
        ...(f.employmentType ? { employmentType: f.employmentType } : {}),
        ...(f.positionId ? { positionId: f.positionId } : {}),
      }),
    );
    if (r) onSaved();
  }
  return (
    <Dialog title="Add a requirement rule" onClose={onClose}>
      <Form label="New requirement rule" onSubmit={save}>
        <div className="chg-grid">
          <SelectField label="Document type" value={f.documentTypeId} onChange={set("documentTypeId")} options={active.map((t) => ({ value: t.id, label: t.name }))} />
          <SelectField label="Requirement" value={f.requirement} onChange={set("requirement")} options={[{ value: "required", label: "Required" }, { value: "not_required", label: "Not required" }]} />
          <SelectField label="Company" value={f.companyId} onChange={set("companyId")} options={(org?.companies ?? []).map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="Any company" />
          <SelectField label="Employment type" value={f.employmentType} onChange={set("employmentType")} options={EMPLOYMENT_TYPES.map((v) => ({ value: v, label: statusLabel(v) }))} empty="Any employment type" />
          <SelectField label="Position" value={f.positionId} onChange={set("positionId")} options={(org?.positions ?? []).map((i) => ({ value: i.id, label: orgLabel(i) }))} empty="Any position" />
        </div>
        {!scoped ? <p className="muted sm">Choose at least a company, an employment type or a position.</p> : null}
        <ErrorNote error={act.error} />
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={act.busy || !scoped || !f.documentTypeId}>
            {act.busy ? "Saving…" : "Add rule"}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function RemindersCard() {
  const loaded = useLoad(() => request<Settings201>("GET", "/v1/file201/settings"), []);
  const [draft, setDraft] = useState<{ days: string; remindEmployee: boolean; warnOnRegularization: boolean } | null>(null);
  const act = useAction();
  const s = draft ?? (loaded.data ? { days: loaded.data.reminderDays.join(", "), remindEmployee: loaded.data.remindEmployee, warnOnRegularization: loaded.data.warnOnRegularization } : null);
  const parts = (s?.days ?? "").split(/[\s,]+/).filter(Boolean);
  const daysBad = parts.some((d) => !/^\d{1,3}$/.test(d) || Number(d) < 1 || Number(d) > 365) || parts.length > 10;
  async function save() {
    if (!s) return;
    const r = await act.run(() => request<Settings201>("PUT", "/v1/file201/settings", { reminderDays: parts.map(Number), remindEmployee: s.remindEmployee, warnOnRegularization: s.warnOnRegularization }), "Reminder settings saved.");
    if (r) {
      setDraft(null);
      loaded.reload();
    }
  }
  return (
    <Card title="Reminders and warnings">
      {loaded.loading ? <Loading what="the settings" /> : <ErrorNote error={loaded.error} />}
      {s ? (
        <Form label="Reminder settings" onSubmit={save}>
          <TextField
            label="Remind on these days after hire"
            value={s.days}
            onChange={(v) => setDraft({ ...s, days: v })}
            hint="Days, separated by commas (for example 30, 60, 90). On each, HR is told about every file still incomplete."
            error={daysBad ? "Up to 10 whole numbers from 1 to 365." : null}
          />
          <label className="check">
            <input type="checkbox" checked={s.remindEmployee} onChange={(e) => setDraft({ ...s, remindEmployee: e.target.checked })} /> Remind the employee too
          </label>
          <label className="check">
            <input type="checkbox" checked={s.warnOnRegularization} onChange={(e) => setDraft({ ...s, warnOnRegularization: e.target.checked })} /> Warn when someone with an incomplete file is regularized
          </label>
          <Status message={act.done} />
          <ErrorNote error={act.error} />
          <button type="submit" className="primary" disabled={act.busy || daysBad}>
            {act.busy ? "Saving…" : "Save reminders"}
          </button>
        </Form>
      ) : null}
    </Card>
  );
}

const ROLE_FALLBACK = ["owner", "hr_admin", "payroll_officer", "payroll_approver", "auditor", "data_protection_officer", "manager", "employee"];

function CategoryAccessCard({ me }: { me: Me }) {
  const access = useLoad(() => request<{ categories: Array<{ category: string; roles: string[] }> }>("GET", "/v1/file201/category-access"), []);
  // role names for the labels; someone who may not list roles sees the keys as words
  const roles = useLoad(() => request<{ roles: Array<{ key: string; name: string }> }>("GET", "/v1/roles").then((r) => r.roles).catch(() => ROLE_FALLBACK.map((k) => ({ key: k, name: statusLabel(k) }))), []);
  const isOwner = me.roles.includes("owner");
  const [edit, setEdit] = useState<{ category: string; roles: string[] } | null>(null);
  const roleName = (k: string) => roles.data?.find((r) => r.key === k)?.name ?? statusLabel(k);
  return (
    <Card title="Who may open each category" info={<p>Restricted categories (for example Medical and Discipline) open only for the roles listed here, besides HR. Only the owner can change this.</p>}>
      {!isOwner ? <p className="muted">Only the owner can change who may open each category.</p> : null}
      {access.loading ? <Loading what="category access" /> : <ErrorNote error={access.error} />}
      {access.data ? (
        <DataTable caption="Roles per category" filter={false}>
          <thead>
            <tr>
              <th scope="col">Category</th>
              <th scope="col">Roles</th>
              {isOwner ? (
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {access.data.categories.map((c) => (
              <tr key={c.category}>
                <th scope="row">{categoryLabel(c.category)}</th>
                <td>{c.roles.length ? c.roles.map(roleName).join(", ") : <span className="muted">No extra roles</span>}</td>
                {isOwner ? (
                  <td>
                    <button type="button" className="small" onClick={() => setEdit(c)} aria-label={`Change who may open ${categoryLabel(c.category)}`}>
                      Change
                    </button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
      {edit ? <AccessDialog category={edit.category} current={edit.roles} roles={roles.data ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); access.reload(); }} /> : null}
    </Card>
  );
}

function AccessDialog({ category, current, roles, onClose, onSaved }: { category: string; current: string[]; roles: Array<{ key: string; name: string }>; onClose: () => void; onSaved: () => void }) {
  const [keys, setKeys] = useState<string[]>(current);
  const act = useAction();
  async function save() {
    const r = await act.run(() => request("PUT", "/v1/file201/category-access", { category, roles: keys }));
    if (r !== undefined) onSaved();
  }
  return (
    <Dialog title={`Who may open ${categoryLabel(category)}`} onClose={onClose}>
      <Form label="Category access" onSubmit={save}>
        <fieldset className="plain-fieldset">
          <legend className="sr-only">Roles</legend>
          {roles.map((r) => (
            <label key={r.key} className="check">
              <input type="checkbox" checked={keys.includes(r.key)} onChange={(e) => setKeys((s) => (e.target.checked ? [...s, r.key] : s.filter((x) => x !== r.key)))} />
              {r.name}
            </label>
          ))}
        </fieldset>
        <ErrorNote error={act.error} />
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={act.busy}>
            {act.busy ? "Saving…" : "Save"}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The employee: "My 201 file"
// ---------------------------------------------------------------------------------------------------------------------

export function My201Page({ me }: { me: Me }) {
  const empId = me.employee?.id ?? "";
  const list = useLoad(() => request<Checklist>("GET", `/v1/employees/${empId}/file201`), [empId]);
  const reqs = useLoad(() => request<{ requests: DocRequest[] }>("GET", `/v1/employees/${empId}/document-requests`), [empId]);
  const [upload, setUpload] = useState<DocRequest | null>(null);
  const [download, setDownload] = useState<ChecklistItem | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const open = (reqs.data?.requests ?? []).filter((r) => r.status === "open");
  const c = list.data;
  const hasExpiry = (typeId: string) => c?.items.find((i) => i.documentTypeId === typeId)?.hasExpiry ?? false;
  return (
    <>
      <PageHeading info={<p>Your personnel (201) file: the documents the company keeps for you. Upload what HR asks for here; it counts once HR has checked it.</p>}>My 201 file</PageHeading>
      <Status message={done} />
      <section className="card" aria-labelledby="my201-req">
        <h2 id="my201-req">Requested by HR</h2>
        {reqs.loading ? <Loading what="requests" /> : <ErrorNote error={reqs.error} />}
        {reqs.data && open.length === 0 ? <p className="muted">Nothing to upload right now.</p> : null}
        {open.length ? (
          <ul className="doc-list" aria-label="Open requests">
            {open.map((r) => (
              <li key={r.id} className="doc-item">
                <span className="doc-ic" aria-hidden="true">
                  <Icon name="upload" />
                </span>
                <div className="doc-main">
                  <strong>{r.documentTypeName}</strong>
                  <span className="doc-sub">
                    <span className="muted sm">Asked {fmtDate(r.createdAt.slice(0, 10))}</span>
                    {r.dueOn ? <span className="badge badge-warn">Due {fmtDate(r.dueOn)}</span> : null}
                    {r.note ? <span className="sm">{r.note}</span> : null}
                  </span>
                </div>
                <div className="doc-acts">
                  <button type="button" className="primary" onClick={() => setUpload(r)} aria-label={`Upload ${r.documentTypeName}`}>
                    <Icon name="upload" /> Upload
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      <section className="card" aria-labelledby="my201-list">
        <h2 id="my201-list">Checklist</h2>
        {list.loading ? <Loading what="your 201 file" /> : <ErrorNote error={list.error} />}
        {c ? (
          <>
            <p className="muted sm">{completion(c)}</p>
            <Meter percent={c.percent} />
            {byCategory(c.items).map((g) => (
              <section key={g.key} className="tw:mt-4" aria-labelledby={`my201-${g.key}`}>
                <h3 id={`my201-${g.key}`}>{g.label}</h3>
                <ul className="doc-list" aria-label={`${g.label} documents`}>
                  {g.items.map((i) => (
                    <li key={i.documentTypeId} className="doc-item">
                      <div className="doc-main">
                        <strong>{i.name}</strong>
                        <span className="doc-sub">
                          <ItemPill item={i} />
                          <span className="muted sm">{i.required ? "Required" : "Not required"}</span>
                          <ItemDates item={i} req={undefined} />
                        </span>
                      </div>
                      {i.documentId ? (
                        <div className="doc-acts">
                          <button type="button" className="small" onClick={() => setDownload(i)} aria-label={`Download ${i.name}`}>
                            Download
                          </button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </>
        ) : null}
      </section>
      {upload ? (
        <RequestUploadDialog
          req={upload}
          hasExpiry={hasExpiry(upload.documentTypeId)}
          onClose={() => setUpload(null)}
          onSaved={(msg) => {
            setUpload(null);
            setDone(msg);
            list.reload();
            reqs.reload();
          }}
        />
      ) : null}
      {download?.documentId ? <DownloadDialog doc={{ id: download.documentId, title: download.title ?? download.name }} onClose={() => setDownload(null)} /> : null}
    </>
  );
}

function RequestUploadDialog({ req, hasExpiry, onClose, onSaved }: { req: DocRequest; hasExpiry: boolean; onClose: () => void; onSaved: (message: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [expires, setExpires] = useState("");
  const act = useAction();
  async function save() {
    if (!file) return;
    const contentBase64 = await readBase64(file);
    const r = await act.run(() =>
      request<{ id: string }>("POST", `/v1/document-requests/${req.id}/upload`, {
        contentType: file.type || "application/octet-stream",
        filename: file.name,
        contentBase64,
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(expires ? { expiresOn: expires } : {}),
      }),
    );
    if (r) onSaved(`${req.documentTypeName} uploaded. HR will check it.`);
  }
  return (
    <Dialog title={`Upload ${req.documentTypeName}`} onClose={onClose}>
      <Form label="Upload the requested document" onSubmit={save}>
        {req.note ? <p className="chg-lead">HR's note: {req.note}</p> : null}
        <Field label="File" hint="PDF, PNG, JPEG or Word (.docx), up to 10 MB. It is checked for viruses and stored encrypted.">
          {(p) => <input {...p} className="up-file" type="file" accept=".pdf,.png,.jpg,.jpeg,.docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
        </Field>
        <TextField label="Title (optional)" value={title} onChange={setTitle} hint="Defaults to the file name" maxLength={200} />
        {hasExpiry ? <TextField label="Expires on" type="date" value={expires} onChange={setExpires} hint="The date printed on the document." /> : null}
        <ErrorNote error={act.error} />
        <div className="row chg-foot">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!file || act.busy}>
            {act.busy ? "Uploading…" : "Upload"}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}
