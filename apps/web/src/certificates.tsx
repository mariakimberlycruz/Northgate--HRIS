import { useEffect, useState } from "react";
import { download, request, type Me } from "./api";
import { Form, TextField, useAction, StatusPill, IconAction } from "./kit";
import { readBase64 } from "./staff/shared";
import { DataTable, ErrorNote, fmtDate, Loading, PageHeading, Status, useLoad } from "./ui";

// The employee's certificates (D182, D284): pick one the company offers (certificate of employment, clearance, BIR 2316...), attach the
// documents it asks for, follow the request, and download the certificate once HR has issued it.

export interface Requirement {
  key: string;
  label: string;
  hint: string;
  required: boolean;
}
export interface CertificateType {
  id: string;
  builtin: boolean;
  name: string;
  description: string | null;
  delivery: "generated" | "uploaded" | "template";
  requirements: Requirement[];
  allowSalary: boolean;
  statesSalary: boolean;
  active: boolean;
}
export interface CoeAttachment {
  id: string;
  requirementKey: string;
  label: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
}
interface Coe {
  id: string;
  certificateTypeId: string;
  certificateName: string;
  delivery: "generated" | "uploaded" | "template";
  purpose: string;
  includeSalary: boolean;
  status: string;
  referenceNo: string | null;
  decisionNote: string | null;
  requestedAt: string;
  attachments: CoeAttachment[];
  downloadName: string | null;
}

/** Same limit as the server (5 MB a file); checked here first so a large photo is caught before it is sent. */
const MAX_FILE = 5 * 1024 * 1024;
export const ACCEPT = "application/pdf,image/png,image/jpeg,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const fileSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The attached documents of a request as download buttons; every opening is logged on the server. */
export function AttachmentLinks({ items, run }: { items: CoeAttachment[]; run: (fn: () => Promise<void>) => void }) {
  if (items.length === 0) return <span className="muted">None</span>;
  return (
    <ul className="ct-files">
      {items.map((a) => (
        <li key={a.id}>
          <button type="button" className="linkish" onClick={() => run(() => download(`/v1/coe/attachments/${a.id}`, a.fileName))} aria-label={`Download ${a.label}: ${a.fileName}`} title={a.fileName}>
            {a.label}
          </button>
          <span className="muted"> · {fileSize(a.sizeBytes)}</span>
        </li>
      ))}
    </ul>
  );
}

export function CertificatesPage({ me }: { me: Me }) {
  const types = useLoad(() => request<{ items: CertificateType[] }>("GET", "/v1/certificate-types"), []);
  const mine = useLoad(() => request<{ items: Coe[] }>("GET", "/v1/me/coe"), []);
  const [typeId, setTypeId] = useState("coe");
  const [purpose, setPurpose] = useState("");
  const [salary, setSalary] = useState(false);
  const [files, setFiles] = useState<Record<string, File>>({});
  const [fileError, setFileError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const send = useAction();
  const act = useAction();
  const type = types.data?.items.find((t) => t.id === typeId) ?? types.data?.items[0] ?? null;
  useEffect(() => {
    // a different certificate asks for different documents
    setFiles({});
    setSalary(false);
    setFileError(null);
  }, [typeId]);

  const missing = type ? type.requirements.filter((r) => r.required && !files[r.key]) : [];
  function pick(r: Requirement, f: File | undefined) {
    setFileError(null);
    if (!f) return;
    if (f.size > MAX_FILE) {
      setFileError(`"${f.name}" is ${fileSize(f.size)}. Each file can be at most 5 MB; a scan at a lower resolution or a PDF usually fits.`);
      return;
    }
    setFiles((prev) => ({ ...prev, [r.key]: f }));
  }
  async function submit() {
    if (!type) return;
    const r = await send.run(async () => {
      const attachments = await Promise.all(
        type.requirements.filter((q) => files[q.key]).map(async (q) => ({ requirementKey: q.key, filename: files[q.key]!.name, contentType: files[q.key]!.type, contentBase64: await readBase64(files[q.key]!) })),
      );
      return request<Coe>("POST", "/v1/me/coe", { certificateTypeId: type.id, purpose: purpose.trim(), includeSalary: type.allowSalary && salary, attachments });
    });
    if (r) {
      setPurpose("");
      setSalary(false);
      setFiles({});
      setDone(`Your request for a ${r.certificateName} was sent to HR. You can download it here once it is issued.`);
      mine.reload();
    }
  }

  return (
    <>
      <PageHeading info={<p>Ask HR for a certificate: that you work at {me.employee ? "the company" : "your company"}, a clearance, a tax certificate, or any other your company offers. Attach the documents it asks for; HR sees them with your request.</p>}>Certificates</PageHeading>
      <Status message={done} />
      <section className="card" aria-labelledby="coe-ask">
        <h2 id="coe-ask">Ask for a certificate</h2>
        {types.loading ? <Loading what="the certificates you can ask for" /> : <ErrorNote error={types.error} />}
        {types.data && type ? (
          <Form label="Ask for a certificate" onSubmit={submit}>
            <fieldset className="ct-choice">
              <legend>Which certificate?</legend>
              {types.data.items.map((t) => (
                <label key={t.id} className={`ct-opt${t.id === type.id ? " on" : ""}`}>
                  <input type="radio" name="certificate-type" value={t.id} checked={t.id === type.id} onChange={() => setTypeId(t.id)} />
                  <span className="ct-opt-text">
                    <strong>{t.name}</strong>
                    {t.description ? <span className="muted">{t.description}</span> : null}
                    <span className="ct-meta">
                      {t.requirements.length > 0 ? `${t.requirements.length} document${t.requirements.length === 1 ? "" : "s"} to attach` : "Nothing to attach"}
                      {t.delivery === "uploaded" ? " · HR sends the file" : t.delivery === "template" ? " · a Word file" : ""}
                      {t.statesSalary ? " · states your salary" : ""}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            <TextField label="What is it for?" value={purpose} onChange={setPurpose} required maxLength={200} hint="For example: a bank loan application, a new employer, a visa" />
            {type.allowSalary ? (
              <label className="check">
                <input type="checkbox" checked={salary} onChange={(e) => setSalary(e.target.checked)} /> State my monthly salary on it
              </label>
            ) : null}
            {type.requirements.length > 0 ? (
              <div className="ct-reqs" role="group" aria-labelledby="coe-docs">
                <h3 id="coe-docs">Documents to attach</h3>
                <p className="hint">PDF, PNG, JPEG or Word, up to 5 MB each.</p>
                <ul>
                  {type.requirements.map((r) => {
                    const f = files[r.key];
                    const inputId = `coe-file-${r.key}`;
                    return (
                      <li key={r.key} className={`ct-req${f ? " done" : ""}`}>
                        <div className="ct-req-head">
                          <label htmlFor={inputId}>
                            <strong>{r.label}</strong> <span className={`badge ${r.required ? "badge-warn" : "badge-info"}`}>{r.required ? "Required" : "Optional"}</span>
                          </label>
                          {r.hint ? <span className="muted">{r.hint}</span> : null}
                        </div>
                        {f ? (
                          <div className="ct-picked">
                            <span>
                              {f.name} <span className="muted">· {fileSize(f.size)}</span>
                            </span>
                            <button type="button" className="small" onClick={() => setFiles(({ [r.key]: _, ...rest }) => rest)} aria-label={`Remove ${f.name}`}>
                              Remove
                            </button>
                          </div>
                        ) : (
                          <input id={inputId} type="file" accept={ACCEPT} onChange={(e) => pick(r, e.target.files?.[0])} />
                        )}
                      </li>
                    );
                  })}
                </ul>
                <ErrorNote error={fileError} />
              </div>
            ) : null}
            <ErrorNote error={send.error} />
            {missing.length > 0 ? <p className="hint">Still needed: {missing.map((r) => r.label).join(", ")}.</p> : null}
            <button type="submit" className="primary" disabled={send.busy || !purpose.trim() || missing.length > 0}>
              {send.busy ? "Sending…" : "Send request"}
            </button>
          </Form>
        ) : null}
      </section>
      <section className="card" aria-labelledby="coe-mine">
        <h2 id="coe-mine">My requests</h2>
        {mine.loading ? <Loading what="your requests" /> : <ErrorNote error={mine.error} />}
        <ErrorNote error={act.error} />
        {mine.data ? (
          <DataTable caption="My certificate requests">
            <thead>
              <tr>
                <th scope="col">Asked on</th>
                <th scope="col">Certificate</th>
                <th scope="col">Purpose</th>
                <th scope="col">Attached</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {mine.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6}>No requests yet.</td>
                </tr>
              ) : (
                mine.data.items.map((c) => (
                  <tr key={c.id}>
                    <th scope="row">{fmtDate(c.requestedAt.slice(0, 10))}</th>
                    <td>{c.certificateName}</td>
                    <td>
                      {c.purpose}
                      {c.includeSalary ? <span className="muted"> (with salary)</span> : null}
                    </td>
                    <td>
                      <AttachmentLinks items={c.attachments} run={(fn) => void act.run(fn)} />
                    </td>
                    <td>
                      <StatusPill status={c.status} />
                      {c.decisionNote && c.status === "rejected" ? <div className="muted">{c.decisionNote}</div> : null}
                    </td>
                    <td>
                      {c.status === "issued" ? (
                        <IconAction icon="download" tip="Download" label={`Download ${c.certificateName} ${c.referenceNo ?? ""}`} onClick={() => void act.run(() => download(`/v1/coe/${c.id}/pdf`, c.downloadName ?? `${c.referenceNo ?? "certificate"}.pdf`))} />
                      ) : c.status === "pending" ? (
                        <button
                          type="button"
                          className="small"
                          onClick={async () => {
                            const r = await act.run(() => request("POST", `/v1/me/coe/${c.id}/cancel`));
                            if (r !== undefined) mine.reload();
                          }}
                          aria-label={`Cancel request for ${c.purpose}`}
                        >
                          Cancel
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </section>
    </>
  );
}
