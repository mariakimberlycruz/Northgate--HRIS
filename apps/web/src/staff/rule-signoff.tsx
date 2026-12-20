import { useState } from "react";
import { download, request } from "../api";
import { Banner, Dialog, Form, StatusPill, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, useLoad } from "../ui";
import { readBase64 } from "./shared";

// D336: for a deployment in the client's own cloud, the company's payroll head confirms each statutory rule (SSS, PhilHealth, Pag-IBIG,
// BIR, 13th month, holidays) against the official issuance before payroll may run in production. Off on the shared service, where the
// vendor's payroll specialist verifies. No figure is typed here: the screen only records who checked which version, and against what.

interface SignoffVersion {
  id: string;
  key: string;
  name: string;
  version: number;
  effectiveFrom: string;
  verification: "verified" | "unverified";
  sourceRef: string;
  verifiedAt: string | null;
  verificationNote: string | null;
  /** D337: each document the version cites, and the uploaded copy if there is one. */
  sources: Array<{ path: string; document: { id: string; fileName: string; sizeBytes: number; sha256: string; uploadedAt: string } | null }>;
}

export function RuleSignoffPage() {
  const data = useLoad(() => request<{ enabled: boolean; canSignOff: boolean; canUpload: boolean; versions: SignoffVersion[] }>("GET", "/v1/rules/signoff"), []);
  const [open, setOpen] = useState<SignoffVersion | null>(null);
  const left = data.data?.versions.filter((v) => v.verification !== "verified").length ?? 0;
  return (
    <>
      <PageHeading
        info={
          <p>
            Every government rate, table and ceiling payroll uses comes from a Country Pack rule with its source. Payroll can only run for real once each rule in force has been checked against the official issuance it names, by someone who did not write it.
          </p>
        }
      >
        Statutory rules sign-off
      </PageHeading>
      {data.loading ? <Loading what="the rules" /> : <ErrorNote error={data.error} />}
      {data.data && !data.data.enabled ? <Banner tone="info">Sign-off by your company is switched off on this deployment: the vendor's payroll specialist verifies the rules.</Banner> : null}
      {data.data ? (
        <Card title={left === 0 ? "All rules in force are verified" : `${left} rule version${left === 1 ? "" : "s"} still to check`}>
          <DataTable caption="Statutory rules in force">
            <thead>
              <tr>
                <th scope="col">Rule</th>
                <th scope="col">From</th>
                <th scope="col">Source</th>
                <th scope="col">Status</th>
                {data.data.canSignOff ? <th scope="col">Action</th> : null}
              </tr>
            </thead>
            <tbody>
              {data.data.versions.length === 0 ? (
                <tr>
                  <td colSpan={data.data.canSignOff ? 5 : 4}>No Country Pack is installed for this company yet.</td>
                </tr>
              ) : (
                data.data.versions.map((v) => (
                  <tr key={v.id}>
                    <th scope="row">
                      {v.name}
                      <br />
                      <code>{v.key}</code> v{v.version}
                    </th>
                    <td>{fmtDate(v.effectiveFrom)}</td>
                    <td>
                      {v.sourceRef.split(" ;; ").map((s) => <div key={s}>{s}</div>)}
                      {v.sources.map((src) => (
                        <SourceDoc key={src.path} path={src.path} doc={src.document} canUpload={data.data!.canUpload} onUploaded={data.reload} />
                      ))}
                    </td>
                    <td>
                      <StatusPill status={v.verification} />
                      {v.verifiedAt ? <div className="muted">{fmtDate(v.verifiedAt.slice(0, 10))}: {v.verificationNote}</div> : null}
                    </td>
                    {data.data!.canSignOff ? (
                      <td>
                        {v.verification === "verified" ? null : v.sources.some((x) => !x.document) ? (
                          <span className="muted">Upload the source first</span>
                        ) : (
                          <button type="button" onClick={() => setOpen(v)}>Sign off</button>
                        )}
                      </td>
                    ) : null}
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        </Card>
      ) : null}
      {open ? <SignoffDialog version={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); data.reload(); }} /> : null}
    </>
  );
}

function SignoffDialog({ version, onClose, onDone }: { version: SignoffVersion; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const act = useAction();
  async function save() {
    const r = await act.run(() => request("POST", `/v1/rules/versions/${version.id}/verify`, { note: note.trim() }));
    if (r !== undefined) onDone();
  }
  return (
    <Dialog title={`Sign off ${version.name}`} onClose={onClose}>
      <Form label={`Sign off ${version.name}`} onSubmit={save}>
        <p>
          Open the source below, compare every rate, bracket and ceiling with the rule, then say what you checked. Your name, the date and this note are kept with the rule version and in the audit trail.
        </p>
        <p>
          <code>{version.sourceRef}</code>
        </p>
        <Field label="What you checked it against" hint="For example: Circular 460 table, both bands and the P10,000 ceiling, checked line by line. Up to 500 characters.">
          {(p) => <textarea {...p} rows={4} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} required />}
        </Field>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !note.trim()}>
            {act.busy ? "Saving…" : "Sign off this rule"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

/** One cited document: the uploaded copy (open it, or replace it) or an upload box (D337). One upload covers every rule citing the same document. */
function SourceDoc({ path, doc, canUpload, onUploaded }: { path: string; doc: SignoffVersion["sources"][number]["document"]; canUpload: boolean; onUploaded: () => void }) {
  const act = useAction();
  async function upload(file: File) {
    const r = await act.run(async () => request("POST", "/v1/rules/sources", { path, filename: file.name, contentType: file.type || "application/pdf", contentBase64: await readBase64(file) }));
    if (r !== undefined) onUploaded();
  }
  return (
    <div className="rule-source">
      {doc ? (
        <>
          <button type="button" className="link" onClick={() => void download(`/v1/rules/sources/${doc.id}/file`, doc.fileName)}>
            Open {doc.fileName}
          </button>{" "}
          <span className="muted">uploaded {fmtDate(doc.uploadedAt.slice(0, 10))}</span>
        </>
      ) : (
        <span className="muted">No copy of inputs/{path} uploaded yet.</span>
      )}
      {canUpload ? (
        <Field label={doc ? `Replace inputs/${path}` : `Upload inputs/${path}`} hint="The official PDF or scan (PDF, PNG or JPEG, up to 10 MB). Every rule that cites it uses this copy.">
          {(p) => <input {...p} type="file" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg" disabled={act.busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />}
        </Field>
      ) : null}
      {act.busy ? <p role="status">Uploading…</p> : null}
      <ErrorNote error={act.error} />
    </div>
  );
}
