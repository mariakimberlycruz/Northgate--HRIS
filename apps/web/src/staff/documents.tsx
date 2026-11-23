import { useEffect, useState } from "react";
import { download, openPosted, request, qs, type Me } from "../api";
import { Confirm, Form, SelectField, SubNav, TextField, useAction, StatusPill, IconAction } from "../kit";
import { DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, Status, useLoad } from "../ui";
import { ACCEPT, AttachmentLinks, type CoeAttachment } from "../certificates";
import { CertificateTypesPanel, RequirementsEditor } from "./certificate-types";
import { readBase64 } from "./shared";

// Documents and branding (D180): the letterhead on every payslip, certificate and report PDF, and the layout of each. Saved as data per
// company; "Preview" draws a sample with made-up people from what is on the screen, saved or not. Certificates of employment (D182): the
// queue HR works through.

interface PayslipLayout {
  title: string;
  layout: "detailed" | "compact";
  showLogo: boolean;
  showRateDetails: boolean;
  showAttendance: boolean;
  showYearToDate: boolean;
  showEmployerContributions: boolean;
  showPayGroup: boolean;
  note: string;
  confidentialLine: string;
  paper: "A4" | "Letter";
}
interface CoeLayout {
  title: string;
  body: string;
  salarySentence: string;
  closing: string;
  showLogo: boolean;
  allowSalary: boolean;
  showDetails: boolean;
  referencePrefix: string;
  paper: "A4" | "Letter";
  requirements: Array<{ key?: string; label: string; hint: string; required: boolean }>;
}
interface ReportLayout {
  orientation: "landscape" | "portrait";
  showLogo: boolean;
  showPreparedBy: boolean;
  showGeneratedOn: boolean;
  showCover: boolean;
  showSummary: boolean;
  paper: "A4" | "Letter";
}
interface Settings {
  legalName: string;
  address: string | null;
  registrationLine: string | null;
  primaryColor: string;
  footerText: string | null;
  signatoryName: string | null;
  signatoryTitle: string | null;
  logo: { type: string; dataUrl: string } | null;
  payslip: PayslipLayout;
  coe: CoeLayout;
  report: ReportLayout;
  updatedAt: string | null;
}

const FIELDS = ["employee_name", "employee_no", "position", "department", "employment_type", "date_hired", "date_separated", "employment_period", "company_name", "company_address", "purpose", "issue_date", "reference_no", "salary_monthly"];
const paperOptions = [{ value: "A4", label: "A4" }, { value: "Letter", label: "Letter (8.5 x 11 in)" }];

function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}
      {hint ? <span className="hint"> {hint}</span> : null}
    </label>
  );
}

export function DocumentSettingsPage({ me }: { me: Me }) {
  const canManage = me.permissions.includes("document.manage");
  const loaded = useLoad(() => request<Settings>("GET", "/v1/document-settings"), []);
  const [s, setS] = useState<Settings | null>(null);
  const [tab, setTab] = useState<"brand" | "payslip" | "coe" | "types" | "report">("brand");
  const [done, setDone] = useState<string | null>(null);
  const save = useAction();
  const logo = useAction();
  const preview = useAction();
  useEffect(() => {
    if (loaded.data) setS(loaded.data);
  }, [loaded.data]);

  if (!s) return <>{loaded.loading ? <Loading what="document settings" /> : <ErrorNote error={loaded.error} />}</>;
  const draft = () => ({
    legalName: s.legalName, address: s.address ?? "", registrationLine: s.registrationLine ?? "", primaryColor: s.primaryColor, footerText: s.footerText ?? "",
    signatoryName: s.signatoryName ?? "", signatoryTitle: s.signatoryTitle ?? "", payslip: s.payslip, coe: s.coe, report: s.report,
  });
  const P = (patch: Partial<PayslipLayout>) => setS({ ...s, payslip: { ...s.payslip, ...patch } });
  const C = (patch: Partial<CoeLayout>) => setS({ ...s, coe: { ...s.coe, ...patch } });
  const R = (patch: Partial<ReportLayout>) => setS({ ...s, report: { ...s.report, ...patch } });

  async function onSave() {
    const r = await save.run(() => request<Settings>("PUT", "/v1/document-settings", draft()));
    if (r) {
      setS(r);
      setDone("Saved. New payslips, certificates and report PDFs use these settings.");
    }
  }
  async function onLogo(file: File | undefined) {
    if (!file) return;
    const r = await logo.run(async () => request<Settings>("PUT", "/v1/document-settings/logo", { contentBase64: await readBase64(file) }));
    if (r) {
      setS((prev) => (prev ? { ...prev, logo: r.logo } : prev));
      setDone("Logo saved.");
    }
  }
  async function onRemoveLogo() {
    const r = await logo.run(() => request<Settings>("DELETE", "/v1/document-settings/logo"));
    if (r) setS((prev) => (prev ? { ...prev, logo: null } : prev));
  }
  const doPreview = (kind: "payslip" | "coe" | "report") => preview.run(() => openPosted("/v1/document-settings/preview", { kind, draft: draft() }, `${kind}-preview.pdf`));

  return (
    <>
      <PageHeading info={<p>Your letterhead on every payslip, certificate of employment and report PDF, and how each one is laid out. Preview uses made-up sample people and amounts.</p>}>Documents and branding</PageHeading>
      <SubNav
        label="Document settings"
        current={tab}
        items={[
          { key: "brand", href: "#/admin/documents", label: "Letterhead and logo" },
          { key: "payslip", href: "#/admin/documents", label: "Payslip" },
          { key: "coe", href: "#/admin/documents", label: "Certificate of employment" },
          { key: "types", href: "#/admin/documents", label: "Other certificates" },
          { key: "report", href: "#/admin/documents", label: "Reports" },
        ].map((i) => ({ ...i, href: `#/admin/documents?tab=${i.key}` }))}
      />
      <TabFromHash onTab={setTab} />
      <Status message={done} />
      <fieldset disabled={!canManage} className="plain-fieldset">
        {tab === "brand" ? (
          <section className="card" aria-labelledby="doc-brand">
            <h2 id="doc-brand">Letterhead and logo</h2>
            <div className="logo-row">
              <div className="logo-box" aria-label={s.logo ? "Current logo" : "No logo yet"}>
                {s.logo ? <img src={s.logo.dataUrl} alt="Company logo" /> : <span className="muted">No logo</span>}
              </div>
              <div>
                <Field label="Upload logo" hint="PNG or JPEG, up to 512 KB. A wide logo on a transparent background prints best.">
                  {(p) => <input {...p} type="file" accept="image/png,image/jpeg" onChange={(e) => void onLogo(e.target.files?.[0])} />}
                </Field>
                {s.logo ? (
                  <button type="button" className="small" onClick={() => void onRemoveLogo()}>
                    Remove logo
                  </button>
                ) : null}
                <ErrorNote error={logo.error} />
              </div>
            </div>
            <Form label="Letterhead" onSubmit={onSave}>
              <TextField label="Company legal name" value={s.legalName} onChange={(v) => setS({ ...s, legalName: v })} required maxLength={150} />
              <TextField label="Address" value={s.address ?? ""} onChange={(v) => setS({ ...s, address: v })} maxLength={300} />
              <TextField label="Registration line" value={s.registrationLine ?? ""} onChange={(v) => setS({ ...s, registrationLine: v })} maxLength={200} hint="For example your TIN and SEC or DTI number, as you want it printed" />
              <Field label="Brand colour" hint="Used for headings, table headers and the net pay bar">
                {(p) => <input {...p} type="color" value={s.primaryColor} onChange={(e) => setS({ ...s, primaryColor: e.target.value.toUpperCase() })} />}
              </Field>
              <TextField label="Footer text" value={s.footerText ?? ""} onChange={(v) => setS({ ...s, footerText: v })} maxLength={300} hint="Printed at the bottom of every page" />
              <TextField label="Signatory name (certificates)" value={s.signatoryName ?? ""} onChange={(v) => setS({ ...s, signatoryName: v })} maxLength={120} />
              <TextField label="Signatory title (certificates)" value={s.signatoryTitle ?? ""} onChange={(v) => setS({ ...s, signatoryTitle: v })} maxLength={120} />
              <SaveRow busy={save.busy} error={save.error} />
            </Form>
          </section>
        ) : null}

        {tab === "payslip" ? (
          <section className="card" aria-labelledby="doc-payslip">
            <h2 id="doc-payslip">Payslip</h2>
            <Form label="Payslip layout" onSubmit={onSave}>
              <TextField label="Title" value={s.payslip.title} onChange={(v) => P({ title: v })} required maxLength={60} hint='For example "Payslip" or "Pay advice"' />
              <SelectField label="Layout" value={s.payslip.layout} onChange={(v) => P({ layout: v as PayslipLayout["layout"] })} options={[{ value: "detailed", label: "Detailed: earnings, then deductions" }, { value: "compact", label: "Compact: earnings and deductions side by side" }]} />
              <SelectField label="Paper" value={s.payslip.paper} onChange={(v) => P({ paper: v as PayslipLayout["paper"] })} options={paperOptions} />
              <div className="toggles">
                <Toggle label="Show the logo" checked={s.payslip.showLogo} onChange={(v) => P({ showLogo: v })} />
                <Toggle label="Show days, minutes and rates beside each line" checked={s.payslip.showRateDetails} onChange={(v) => P({ showRateDetails: v })} />
                <Toggle label="Show the attendance summary" checked={s.payslip.showAttendance} onChange={(v) => P({ showAttendance: v })} />
                <Toggle label="Show year-to-date totals" checked={s.payslip.showYearToDate} onChange={(v) => P({ showYearToDate: v })} />
                <Toggle label="Show what the employer pays (contributions)" checked={s.payslip.showEmployerContributions} onChange={(v) => P({ showEmployerContributions: v })} />
                <Toggle label="Show the pay group" checked={s.payslip.showPayGroup} onChange={(v) => P({ showPayGroup: v })} />
              </div>
              <Field label="Note to employees (optional)" hint="Printed on every payslip, for example who to ask about pay">
                {(p) => <textarea {...p} rows={3} maxLength={500} value={s.payslip.note} onChange={(e) => P({ note: e.target.value })} />}
              </Field>
              <TextField label="Confidentiality line" value={s.payslip.confidentialLine} onChange={(v) => P({ confidentialLine: v })} maxLength={200} />
              <p className="hint">Every pay item your company defines (Payroll &gt; Pay items) appears on its own line automatically.</p>
              <SaveRow busy={save.busy} error={save.error} />
            </Form>
          </section>
        ) : null}

        {tab === "coe" ? (
          <section className="card" aria-labelledby="doc-coe">
            <h2 id="doc-coe">Certificate of employment</h2>
            <Form label="Certificate wording" onSubmit={onSave}>
              <TextField label="Title" value={s.coe.title} onChange={(v) => C({ title: v })} required maxLength={80} />
              <Field label="Wording" hint="Use the fill-in fields below in double braces. A blank line starts a new paragraph.">
                {(p) => <textarea {...p} rows={7} maxLength={4000} value={s.coe.body} onChange={(e) => C({ body: e.target.value })} />}
              </Field>
              <Field label="Salary sentence (only when the employee asks for salary)">
                {(p) => <textarea {...p} rows={2} maxLength={500} value={s.coe.salarySentence} onChange={(e) => C({ salarySentence: e.target.value })} />}
              </Field>
              <TextField label="Closing line" value={s.coe.closing} onChange={(v) => C({ closing: v })} maxLength={300} />
              <p className="hint">
                Fill-in fields: {FIELDS.map((f) => <code key={f}>{`{{${f}}}`} </code>)}
              </p>
              <div className="toggles">
                <Toggle label="Employees may ask for their salary to be stated" checked={s.coe.allowSalary} onChange={(v) => C({ allowSalary: v })} hint="Only someone allowed to see salaries (owner or payroll) can issue those." />
                <Toggle label="Show the logo" checked={s.coe.showLogo} onChange={(v) => C({ showLogo: v })} />
                <Toggle label="Show a details box" checked={s.coe.showDetails} onChange={(v) => C({ showDetails: v })} hint="Employee no., position, department, status, date hired and length of service, under the first paragraph." />
              </div>
              <TextField label="Reference number prefix" value={s.coe.referencePrefix} onChange={(v) => C({ referencePrefix: v.toUpperCase() })} maxLength={12} hint="Capital letters, digits and dashes" />
              <SelectField label="Paper" value={s.coe.paper} onChange={(v) => C({ paper: v as CoeLayout["paper"] })} options={paperOptions} hint="Used for every certificate drawn from wording" />
              <RequirementsEditor idPrefix="coe" value={s.coe.requirements ?? []} onChange={(requirements) => C({ requirements })} />
              <SaveRow busy={save.busy} error={save.error} />
            </Form>
          </section>
        ) : null}

        {tab === "types" ? <CertificateTypesPanel canManage={canManage} /> : null}

        {tab === "report" ? (
          <section className="card" aria-labelledby="doc-report">
            <h2 id="doc-report">Report PDFs</h2>
            <Form label="Report layout" onSubmit={onSave}>
              <SelectField label="Orientation" value={s.report.orientation} onChange={(v) => R({ orientation: v as ReportLayout["orientation"] })} options={[{ value: "landscape", label: "Landscape (wide tables)" }, { value: "portrait", label: "Portrait" }]} />
              <SelectField label="Paper" value={s.report.paper} onChange={(v) => R({ paper: v as ReportLayout["paper"] })} options={paperOptions} />
              <div className="toggles">
                <Toggle label="Show the logo" checked={s.report.showLogo} onChange={(v) => R({ showLogo: v })} />
                <Toggle label='Show "Prepared by"' checked={s.report.showPreparedBy} onChange={(v) => R({ showPreparedBy: v })} />
                <Toggle label="Show when it was generated" checked={s.report.showGeneratedOn} onChange={(v) => R({ showGeneratedOn: v })} />
                <Toggle label="Start with a cover page" checked={s.report.showCover} onChange={(v) => R({ showCover: v })} hint="A dark first page with the report's name, the period and who prepared it." />
                <Toggle label="Show the totals as number cards" checked={s.report.showSummary} onChange={(v) => R({ showSummary: v })} hint="Up to four cards above the table, worked out from the rows in the report." />
              </div>
              <SaveRow busy={save.busy} error={save.error} />
            </Form>
          </section>
        ) : null}
      </fieldset>

      <section className="card" aria-labelledby="doc-preview">
        <h2 id="doc-preview">Preview</h2>
        <p className="muted">Opens a sample PDF with what is on this screen, saved or not. Sample people and amounts are made up.</p>
        <div className="file-actions">
          <button type="button" onClick={() => void doPreview("payslip")} disabled={preview.busy}>
            Preview payslip
          </button>
          <button type="button" onClick={() => void doPreview("coe")} disabled={preview.busy}>
            Preview certificate
          </button>
          <button type="button" onClick={() => void doPreview("report")} disabled={preview.busy}>
            Preview report
          </button>
        </div>
        <ErrorNote error={preview.error} />
      </section>
      {!canManage ? <p className="hint">Only the owner and HR administrators can change these settings.</p> : null}
    </>
  );
}

function SaveRow({ busy, error }: { busy: boolean; error: string | null }) {
  return (
    <>
      <ErrorNote error={error} />
      <button type="submit" className="primary" disabled={busy}>
        {busy ? "Saving…" : "Save"}
      </button>
    </>
  );
}

/** Reads ?tab= from the address so each tab can be linked and the back button works. */
function TabFromHash({ onTab }: { onTab: (t: "brand" | "payslip" | "coe" | "types" | "report") => void }) {
  useEffect(() => {
    const read = () => {
      const t = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("tab");
      onTab(t === "payslip" || t === "coe" || t === "types" || t === "report" ? t : "brand");
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [onTab]);
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Certificates: the HR queue (D182, D284)
// ---------------------------------------------------------------------------------------------------------------------

interface Coe {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  certificateTypeId: string;
  certificateName: string;
  delivery: "generated" | "uploaded" | "template";
  purpose: string;
  includeSalary: boolean;
  status: string;
  referenceNo: string | null;
  decisionNote: string | null;
  requestedAt: string;
  decidedAt: string | null;
  attachments: CoeAttachment[];
  downloadName: string | null;
}

export function CoeQueuePage() {
  const [status, setStatus] = useState("pending");
  const list = useLoad(() => request<{ items: Coe[] }>("GET", `/v1/coe${qs({ status: status || undefined })}`), [status]);
  const [decline, setDecline] = useState<Coe | null>(null);
  const [upload, setUpload] = useState<Coe | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const act = useAction();
  const issued = (r: Coe, c: Coe) => {
    setDone(`Issued ${r.certificateName} ${r.referenceNo ?? ""} for ${c.employeeName}. They can download it now.`);
    list.reload();
  };
  const issue = async (c: Coe) => {
    if (c.delivery === "uploaded") {
      setFile(null);
      setUpload(c);
      return;
    }
    const r = await act.run(() => request<Coe>("POST", `/v1/coe/${c.id}/issue`, {}));
    if (r) issued(r, c);
  };
  return (
    <>
      <PageHeading
        info={
          <p>
            Requests from employees for any certificate your company offers. A certificate drawn from your wording is filled in with the person's record as it is today and frozen when you issue it; for
            one HR uploads, you attach the finished file. Open the documents the employee attached before you decide.
          </p>
        }
      >
        Certificate requests
      </PageHeading>
      <SelectField label="Show" value={status} onChange={setStatus} options={[{ value: "pending", label: "Waiting" }, { value: "issued", label: "Issued" }, { value: "rejected", label: "Declined" }, { value: "cancelled", label: "Cancelled" }, { value: "", label: "All" }]} />
      <Status message={done} />
      <ErrorNote error={act.error} />
      {list.loading ? <Loading what="requests" /> : <ErrorNote error={list.error} />}
      {list.data ? (
        <DataTable caption="Certificate requests">
          <thead>
            <tr>
              <th scope="col">Employee</th>
              <th scope="col">Certificate</th>
              <th scope="col">Purpose</th>
              <th scope="col">Attached</th>
              <th scope="col">Asked on</th>
              <th scope="col">Status</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {list.data.items.length === 0 ? (
              <tr>
                <td colSpan={7}>Nothing here.</td>
              </tr>
            ) : (
              list.data.items.map((c) => (
                <tr key={c.id}>
                  <th scope="row">
                    {c.employeeName} <span className="muted">({c.employeeNo})</span>
                  </th>
                  <td>
                    {c.certificateName}
                    {c.delivery === "uploaded" ? <div className="muted">HR uploads the file</div> : c.delivery === "template" ? <div className="muted">Filled in from your Word file</div> : null}
                  </td>
                  <td>
                    {c.purpose}
                    {c.includeSalary ? <div className="muted">Salary stated</div> : null}
                  </td>
                  <td>
                    <AttachmentLinks items={c.attachments} run={(fn) => void act.run(fn)} />
                  </td>
                  <td>{fmtDate(c.requestedAt.slice(0, 10))}</td>
                  <td>
                    <StatusPill status={c.status} />
                    {c.referenceNo ? <div className="muted">{c.referenceNo}</div> : null}
                    {c.decisionNote ? <div className="muted">{c.decisionNote}</div> : null}
                  </td>
                  <td>
                    {c.status === "pending" ? (
                      <div className="file-actions">
                        <button type="button" className="small primary" disabled={act.busy} onClick={() => void issue(c)} aria-label={`Issue ${c.certificateName} for ${c.employeeName}`}>
                          {c.delivery === "uploaded" ? "Upload and issue" : "Issue"}
                        </button>
                        <button
                          type="button"
                          className="small"
                          onClick={() => {
                            setNote("");
                            setDecline(c);
                          }}
                          aria-label={`Decline ${c.certificateName} for ${c.employeeName}`}
                        >
                          Decline
                        </button>
                      </div>
                    ) : c.status === "issued" ? (
                      <IconAction icon="download" tip="Download" label={`Download ${c.certificateName} ${c.referenceNo ?? ""}`} onClick={() => void act.run(() => download(`/v1/coe/${c.id}/pdf`, c.downloadName ?? `${c.referenceNo ?? "certificate"}.pdf`))} />
                    ) : null}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      {upload ? (
        <Confirm
          title={`Issue ${upload.certificateName} for ${upload.employeeName}`}
          confirmLabel={act.busy ? "Uploading…" : "Upload and issue"}
          busy={act.busy || !file}
          error={act.error}
          onCancel={() => setUpload(null)}
          onConfirm={async () => {
            if (!file) return;
            const r = await act.run(async () => request<Coe>("POST", `/v1/coe/${upload.id}/issue`, { file: { filename: file.name, contentType: file.type, contentBase64: await readBase64(file) } }));
            if (r) {
              setUpload(null);
              issued(r, upload);
            }
          }}
        >
          <p className="muted">Attach the finished, signed certificate. The employee downloads exactly this file. PDF, PNG, JPEG or Word, up to 10 MB.</p>
          <Field label="Certificate file">{(p) => <input {...p} type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}</Field>
          {upload.attachments.length > 0 ? (
            <div>
              <p className="hint">Documents the employee attached:</p>
              <AttachmentLinks items={upload.attachments} run={(fn) => void act.run(fn)} />
            </div>
          ) : null}
        </Confirm>
      ) : null}
      {decline ? (
        <Confirm
          title={`Decline ${decline.employeeName}'s request?`}
          confirmLabel="Decline request"
          busy={act.busy}
          error={act.error}
          onCancel={() => setDecline(null)}
          onConfirm={async () => {
            const r = await act.run(() => request("POST", `/v1/coe/${decline.id}/reject`, { note: note.trim() }));
            if (r !== undefined) {
              setDecline(null);
              setDone("Declined. The employee sees your reason.");
              list.reload();
            }
          }}
        >
          <TextField label="Reason (the employee sees it)" value={note} onChange={setNote} required maxLength={500} hint="For example: please attach a clearer copy of your clearance form" />
        </Confirm>
      ) : null}
    </>
  );
}
