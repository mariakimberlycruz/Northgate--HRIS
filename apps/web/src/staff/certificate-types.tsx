import { useState } from "react";
import { download, openPosted, request } from "../api";
import { readBase64 } from "./shared";
import { Dialog, SelectField, TextField, useAction, IconAction } from "../kit";
import { DataTable, ErrorNote, Field, Loading, Status, useLoad } from "../ui";
import type { CertificateType, Requirement } from "../certificates";

// Certificates the company offers besides the certificate of employment (D284): each drawn from the company's own wording on its
// letterhead, or uploaded by HR as a finished file (a form signed elsewhere), and each with the documents an employee must or may attach.
// The starting points below are only examples to edit: the wording is the company's own, and nothing here is a legal form. A certificate can
// also be the company's own Word file with fill-in fields (D286): HR uploads it, and each issued certificate is that file filled in.

export interface TypeLayout {
  title: string;
  body: string;
  salarySentence: string;
  closing: string;
  allowSalary: boolean;
  showDetails: boolean;
  referencePrefix: string;
}
interface TypeFull extends CertificateType {
  layout: TypeLayout | null;
  sortOrder: number;
  template: { fileName: string; sizeBytes: number; fields: string[] } | null;
}
interface Draft {
  id: string | null;
  name: string;
  description: string;
  delivery: "generated" | "uploaded" | "template";
  layout: TypeLayout;
  /** The saved Word template (template types), and a new one picked on this screen and not yet saved. */
  template: TypeFull["template"];
  templateFile: File | null;
  requirements: Array<Partial<Requirement> & { label: string; hint: string; required: boolean }>;
  active: boolean;
  sortOrder: number;
}

const BASE_LAYOUT: TypeLayout = {
  title: "Certificate",
  body: "This is to certify that {{employee_name}} has been employed with {{company_name}} as {{position}}{{department_phrase}} {{employment_period}}.\n\nThis certification is issued upon the request of {{employee_name}} for {{purpose}}.",
  salarySentence: "{{employee_name}} receives a basic monthly salary of PHP {{salary_monthly}}.",
  closing: "Issued on {{issue_date}}.",
  allowSalary: false,
  showDetails: true,
  referencePrefix: "CERT",
};
const req = (label: string, required = true, hint = "") => ({ label, required, hint });

/** Starting points HR can pick and then change; the company decides the final wording and what to ask for. */
const TEMPLATES: Array<{ key: string; label: string; draft: Omit<Draft, "id" | "active" | "sortOrder" | "template" | "templateFile"> }> = [
  {
    key: "word", label: "Your own Word certificate (upload your format)",
    draft: { name: "Certificate of Employment (our format)", description: "Our own certificate, filled in with your details.", delivery: "template", requirements: [], layout: { ...BASE_LAYOUT, referencePrefix: "COEW" } },
  },
  {
    key: "compensation", label: "Certificate of employment and compensation",
    draft: { name: "Certificate of Employment and Compensation", description: "Employment details with the monthly salary stated, for loans and visas.", delivery: "generated", requirements: [],
      layout: { ...BASE_LAYOUT, title: "Certificate of Employment and Compensation", allowSalary: true, referencePrefix: "COEC" } },
  },
  {
    key: "clearance", label: "Certificate of clearance",
    draft: { name: "Certificate of Clearance", description: "For people who have left: confirms they were cleared of accountabilities.", delivery: "generated",
      requirements: [req("Signed clearance form", true, "With the signatures of each department"), req("Exit interview form", false)],
      layout: { ...BASE_LAYOUT, title: "Certificate of Clearance", referencePrefix: "CLR",
        body: "This is to certify that {{employee_name}}, formerly {{position}}{{department_phrase}} of {{company_name}} {{employment_period}}, has been cleared of all accountabilities with the company.\n\nThis certification is issued upon the request of {{employee_name}} for {{purpose}}." } },
  },
  {
    key: "separation", label: "Certificate of separation (last day)",
    draft: { name: "Certificate of Separation", description: "States the period of employment and the last day of work.", delivery: "generated", requirements: [],
      layout: { ...BASE_LAYOUT, title: "Certificate of Separation", referencePrefix: "SEP",
        body: "This is to certify that {{employee_name}} was employed with {{company_name}} as {{position}}{{department_phrase}} {{employment_period}}. The last day of work was {{date_separated}}.\n\nThis certification is issued upon the request of {{employee_name}} for {{purpose}}." } },
  },
  {
    key: "travel", label: "Certificate of employment for travel or visa",
    draft: { name: "Certificate of Employment for Travel", description: "For a visa or travel abroad. Attach your passport and approved leave.", delivery: "generated",
      requirements: [req("Passport (photo page)"), req("Approved leave", false, "A screenshot of the approved leave is fine"), req("Flight itinerary", false)],
      layout: { ...BASE_LAYOUT, title: "Certificate of Employment", allowSalary: true, referencePrefix: "COET",
        body: "This is to certify that {{employee_name}} has been employed with {{company_name}} as {{position}}{{department_phrase}} {{employment_period}}.\n\nThis certification is issued upon the request of {{employee_name}} in support of {{purpose}}." } },
  },
  {
    key: "standing", label: "Certificate of good standing",
    draft: { name: "Certificate of Good Standing", description: "Confirms there is no pending administrative case.", delivery: "generated", requirements: [],
      layout: { ...BASE_LAYOUT, title: "Certificate of Good Standing", referencePrefix: "CGS",
        body: "This is to certify that {{employee_name}}, {{position}}{{department_phrase}} of {{company_name}}, has no pending administrative case with the company as of {{issue_date}}.\n\nThis certification is issued upon the request of {{employee_name}} for {{purpose}}." } },
  },
  {
    key: "bir2316", label: "BIR Form 2316 (HR uploads the signed form)",
    draft: { name: "BIR Form 2316", description: "Certificate of compensation and tax withheld. HR attaches the signed form.", delivery: "uploaded", requirements: [], layout: { ...BASE_LAYOUT, referencePrefix: "2316" } },
  },
  {
    key: "contributions", label: "Government contributions certificate (HR uploads)",
    draft: { name: "Certificate of Contributions", description: "SSS, PhilHealth or Pag-IBIG contributions. Say which one under \"What is it for?\". HR attaches the certificate or printout.", delivery: "uploaded", requirements: [], layout: { ...BASE_LAYOUT, referencePrefix: "CONT" } },
  },
];

const FIELDS = ["employee_name", "employee_no", "position", "department", "employment_type", "date_hired", "date_separated", "employment_period", "company_name", "company_address", "purpose", "issue_date", "reference_no", "salary_monthly"];

/** The documents an employee attaches: a label, a hint, required or not. Used for every type and for the certificate of employment. */
export function RequirementsEditor({ value, onChange, idPrefix }: { value: Draft["requirements"]; onChange: (v: Draft["requirements"]) => void; idPrefix: string }) {
  const set = (i: number, patch: Partial<Draft["requirements"][number]>) => onChange(value.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="ct-reqedit" role="group" aria-labelledby={`${idPrefix}-docs`}>
      <h3 id={`${idPrefix}-docs`}>Documents the employee attaches</h3>
      {value.length === 0 ? <p className="hint">Nothing to attach. Add a document if HR needs one before issuing.</p> : null}
      <ol>
        {value.map((r, i) => (
          <li key={r.key ?? `new-${i}`} className="ct-reqrow">
            <TextField label={`Document ${i + 1}`} value={r.label} onChange={(v) => set(i, { label: v })} required maxLength={120} />
            <TextField label="Hint (optional)" value={r.hint} onChange={(v) => set(i, { hint: v })} maxLength={200} />
            <label className="check">
              <input type="checkbox" checked={r.required} onChange={(e) => set(i, { required: e.target.checked })} /> Required
            </label>
            <button type="button" className="small" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label={`Remove document ${i + 1}${r.label ? `: ${r.label}` : ""}`}>
              Remove
            </button>
          </li>
        ))}
      </ol>
      {value.length < 10 ? (
        <button type="button" className="small" onClick={() => onChange([...value, { label: "", hint: "", required: true }])}>
          + Add a document
        </button>
      ) : (
        <p className="hint">At most 10 documents.</p>
      )}
    </div>
  );
}

const toDraft = (t: TypeFull): Draft => ({
  id: t.id, name: t.name, description: t.description ?? "", delivery: t.delivery, layout: t.layout ?? BASE_LAYOUT, requirements: t.requirements, active: t.active, sortOrder: t.sortOrder,
  template: t.template, templateFile: null,
});
const payload = async (d: Draft) => ({
  name: d.name.trim(), description: d.description.trim() || null, delivery: d.delivery, layout: d.layout, active: d.active, sortOrder: d.sortOrder,
  requirements: d.requirements.map((r) => ({ ...(r.key ? { key: r.key } : {}), label: r.label.trim(), hint: r.hint.trim(), required: r.required })),
  ...(d.delivery === "template" && d.templateFile ? { template: { filename: d.templateFile.name, contentBase64: await readBase64(d.templateFile) } } : {}),
});
const HOW: Record<Draft["delivery"], string> = { generated: "Drawn from your wording", uploaded: "HR uploads the file", template: "Filled in from your Word file" };

/** The list of certificates on offer, with a new one and changes made in a dialog. */
export function CertificateTypesPanel({ canManage }: { canManage: boolean }) {
  const list = useLoad(() => request<{ items: TypeFull[] }>("GET", "/v1/certificate-types"), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [done, setDone] = useState<string | null>(null);
  return (
    <section className="card" aria-labelledby="doc-types">
      <div className="card-head">
        <h2 id="doc-types">Certificates employees can ask for</h2>
        {canManage ? (
          <button type="button" className="primary small" onClick={() => setDraft({ id: null, name: "", description: "", delivery: "generated", layout: BASE_LAYOUT, requirements: [], active: true, sortOrder: 100, template: null, templateFile: null })}>
            + New certificate
          </button>
        ) : null}
      </div>
      <p className="muted">
        The certificate of employment is always offered (its wording is on the Certificate of employment tab). Add others here: drawn from your own wording on your letterhead, filled in from your own
        Word file, or uploaded by HR when the certificate is signed elsewhere. Each can ask the employee to attach documents.
      </p>
      <Status message={done} />
      {list.loading ? <Loading what="certificates" /> : <ErrorNote error={list.error} />}
      {list.data ? (
        <DataTable caption="Certificates on offer" filter={false}>
          <thead>
            <tr>
              <th scope="col">Certificate</th>
              <th scope="col">How it is issued</th>
              <th scope="col">Documents to attach</th>
              <th scope="col">Offered</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {list.data.items.map((t) => (
              <tr key={t.id}>
                <th scope="row">
                  {t.name}
                  {t.description ? <div className="muted">{t.description}</div> : null}
                </th>
                <td>
                  {HOW[t.delivery]}
                  {t.template ? <div className="muted">{t.template.fileName}</div> : null}
                </td>
                <td>{t.requirements.length === 0 ? <span className="muted">None</span> : t.requirements.map((r) => `${r.label}${r.required ? "" : " (optional)"}`).join(", ")}</td>
                <td>{t.active ? <span className="badge badge-ok">Yes</span> : <span className="badge badge-cancelled">Switched off</span>}</td>
                <td>
                  {t.builtin ? (
                    <a className="link" href="#/admin/documents?tab=coe">
                      Edit wording
                    </a>
                  ) : canManage ? (
                    <IconAction icon="edit" tip="Edit" label={`Edit ${t.name}`} onClick={() => setDraft(toDraft(t))} />
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
      {draft ? (
        <TypeEditor
          draft={draft}
          onClose={() => setDraft(null)}
          onSaved={(name, isNew) => {
            setDraft(null);
            setDone(isNew ? `${name} added. Employees can ask for it now.` : `${name} saved.`);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function TypeEditor({ draft: initial, onClose, onSaved }: { draft: Draft; onClose: () => void; onSaved: (name: string, isNew: boolean) => void }) {
  const [d, setD] = useState<Draft>(initial);
  const save = useAction();
  const preview = useAction();
  const L = (patch: Partial<TypeLayout>) => setD({ ...d, layout: { ...d.layout, ...patch } });
  const isNew = d.id === null;
  async function onSave() {
    const r = await save.run(async () => (isNew ? request<TypeFull>("POST", "/v1/certificate-types", await payload(d)) : request<TypeFull>("PUT", `/v1/certificate-types/${d.id}`, await payload(d))));
    if (r) onSaved(r.name, isNew);
  }
  return (
    <Dialog title={isNew ? "New certificate" : `Edit ${initial.name}`} onClose={onClose}>
      <form
        className="ct-editor"
        aria-label="Certificate"
        onSubmit={(e) => {
          e.preventDefault();
          void onSave();
        }}
      >
        {isNew ? (
          <SelectField
            label="Start from"
            value=""
            onChange={(k) => {
              const t = TEMPLATES.find((x) => x.key === k);
              if (t) setD({ ...d, ...t.draft, layout: { ...t.draft.layout }, requirements: t.draft.requirements.map((r) => ({ ...r })) });
            }}
            empty="A blank certificate"
            options={TEMPLATES.map((t) => ({ value: t.key, label: t.label }))}
            hint="An example to change as you like. Check the wording with whoever signs your certificates."
          />
        ) : null}
        <div className="ct-grid">
          <TextField label="Name employees see" value={d.name} onChange={(v) => setD({ ...d, name: v })} required maxLength={80} />
          <SelectField
            label="How it is issued"
            value={d.delivery}
            onChange={(v) => setD({ ...d, delivery: v as Draft["delivery"] })}
            options={[{ value: "generated", label: "Drawn from your wording on the letterhead" }, { value: "template", label: "Filled in from your Word template" }, { value: "uploaded", label: "HR uploads the finished file" }]}
          />
        </div>
        <Field label="Short description (optional)" hint="Shown to employees when they choose">
          {(p) => <textarea {...p} rows={2} maxLength={300} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} />}
        </Field>
        {d.delivery === "generated" ? (
          <fieldset className="ct-wording">
            <legend>Wording</legend>
            <TextField label="Title on the certificate" value={d.layout.title} onChange={(v) => L({ title: v })} required maxLength={80} />
            <Field label="Wording" hint="Use the fill-in fields below in double braces. A blank line starts a new paragraph.">
              {(p) => <textarea {...p} rows={6} maxLength={4000} value={d.layout.body} onChange={(e) => L({ body: e.target.value })} />}
            </Field>
            <TextField label="Closing line" value={d.layout.closing} onChange={(v) => L({ closing: v })} maxLength={300} />
            <label className="check">
              <input type="checkbox" checked={d.layout.allowSalary} onChange={(e) => L({ allowSalary: e.target.checked })} /> Employees may ask for their salary to be stated
              <span className="hint"> Only someone allowed to see salaries (owner or payroll) can issue those.</span>
            </label>
            {d.layout.allowSalary ? (
              <Field label="Salary sentence">
                {(p) => <textarea {...p} rows={2} maxLength={500} value={d.layout.salarySentence} onChange={(e) => L({ salarySentence: e.target.value })} />}
              </Field>
            ) : null}
            <label className="check">
              <input type="checkbox" checked={d.layout.showDetails} onChange={(e) => L({ showDetails: e.target.checked })} /> Show a details box (employee no., position, department, status, date hired, length of service)
            </label>
            <p className="hint">
              Fill-in fields: {FIELDS.map((f) => <code key={f}>{`{{${f}}}`} </code>)}
            </p>
          </fieldset>
        ) : d.delivery === "template" ? (
          <TemplatePicker d={d} setD={setD} />
        ) : (
          <p className="hint">When HR issues it, they attach the finished certificate (PDF, PNG, JPEG or Word). The employee downloads that file.</p>
        )}
        <RequirementsEditor idPrefix="ct" value={d.requirements} onChange={(requirements) => setD({ ...d, requirements })} />
        <div className="ct-grid">
          <TextField label="Reference number prefix" value={d.layout.referencePrefix} onChange={(v) => L({ referencePrefix: v.toUpperCase() })} maxLength={12} hint="Capital letters, digits and dashes" />
          <TextField label="Order in the list" type="number" value={String(d.sortOrder)} onChange={(v) => setD({ ...d, sortOrder: Math.max(0, Math.min(9999, Number(v) || 0)) })} hint="Smaller numbers come first" />
        </div>
        <label className="check">
          <input type="checkbox" checked={d.active} onChange={(e) => setD({ ...d, active: e.target.checked })} /> Offered to employees
          <span className="hint"> Switch off to stop new requests; requests already waiting can still be issued.</span>
        </label>
        <ErrorNote error={save.error ?? preview.error} />
        <div className="row">
          {d.delivery !== "uploaded" ? (
            <button
              type="button"
              onClick={() => void preview.run(async () => openPosted("/v1/certificate-types/preview", { ...(await payload(d)), ...(d.id && !d.templateFile ? { typeId: d.id } : {}) }, d.delivery === "template" ? "certificate-preview.docx" : "certificate-preview.pdf"))}
              disabled={preview.busy || (d.delivery === "template" && !d.templateFile && !d.template)}
            >
              Preview
            </button>
          ) : null}
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={save.busy || !d.name.trim() || (d.delivery === "template" && !d.templateFile && !d.template)}>
            {save.busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** The Word template of a template type: samples to start from, the saved file, and a new one to upload. */
function TemplatePicker({ d, setD }: { d: Draft; setD: (d: Draft) => void }) {
  const get = useAction();
  return (
    <fieldset className="ct-wording">
      <legend>Your Word template</legend>
      <p className="hint">
        Make your certificate in Word exactly as you want it printed (letterhead, logo, signature) and type the fill-in fields where the person's details go, for example <code>{"{{employee_name}}"}</code>.
        Each issued certificate is your file with the fields filled in, and the employee downloads it as a Word file.
      </p>
      <div className="file-actions">
        <button type="button" className="small" onClick={() => void get.run(() => download("/v1/certificate-types/sample-template", "certificate-template.docx"))}>
          Download a sample template
        </button>
        <button type="button" className="small" onClick={() => void get.run(() => download("/v1/certificate-types/sample-template?salary=true", "certificate-template-with-salary.docx"))}>
          Sample with salary
        </button>
        {d.template && d.id ? (
          <button type="button" className="small" onClick={() => void get.run(() => download(`/v1/certificate-types/${d.id}/template`, d.template!.fileName))}>
            Download current template
          </button>
        ) : null}
      </div>
      <ErrorNote error={get.error} />
      {d.template && !d.templateFile ? (
        <p className="ct-tpl-now">
          Current template: <strong>{d.template.fileName}</strong>
          <span className="muted"> · fields: {d.template.fields.length > 0 ? d.template.fields.map((f) => `{{${f}}}`).join(", ") : "none"}</span>
        </p>
      ) : null}
      <Field label={d.template ? "Replace with a new template (optional)" : "Upload your template"} hint="A Word .docx file, up to 2 MB. The fields are checked when you save.">
        {(p) => <input {...p} type="file" accept={`${DOCX},.docx`} onChange={(e) => setD({ ...d, templateFile: e.target.files?.[0] ?? null })} />}
      </Field>
      {d.templateFile ? <p className="hint">Will be saved: {d.templateFile.name}</p> : null}
      <p className="hint">
        If the template has <code>{"{{salary_monthly}}"}</code> in it, every certificate of this kind states the salary, and only the owner or payroll can issue it.
      </p>
      <p className="hint">
        Fill-in fields: {[...FIELDS, "department_phrase"].map((f) => <code key={f}>{`{{${f}}}`} </code>)}
      </p>
    </fieldset>
  );
}
