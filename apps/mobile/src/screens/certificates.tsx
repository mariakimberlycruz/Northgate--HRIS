import * as DocumentPicker from "expo-document-picker";
import { useEffect, useState } from "react";
import { download, readPicked, request } from "../lib/api";
import { fmtDate } from "../lib/format";
import { Badge, Body, Button, Card, Check, ErrorNote, Item, List, LoadState, Note, RowWrap, SelectField, statusTone, T, TextField, useAction, useLoad, IconButton } from "../ui/kit";

// Certificates on the phone (D182, D284), same as the web app: pick one the company offers, attach the documents it asks for (from files
// or photos on the phone), follow the request, and download the certificate (the share sheet on a phone, a download in the browser) once
// it is issued.

interface Requirement {
  key: string;
  label: string;
  hint: string;
  required: boolean;
}
interface CertificateType {
  id: string;
  name: string;
  description: string | null;
  delivery: "generated" | "uploaded" | "template";
  requirements: Requirement[];
  allowSalary: boolean;
  statesSalary: boolean;
}
interface Attachment {
  id: string;
  label: string;
  fileName: string;
  sizeBytes: number;
}
interface Coe {
  id: string;
  certificateName: string;
  purpose: string;
  includeSalary: boolean;
  status: string;
  referenceNo: string | null;
  decisionNote: string | null;
  requestedAt: string;
  attachments: Attachment[];
  downloadName: string | null;
}
interface Picked {
  uri: string;
  name: string;
  mimeType: string;
  size: number;
  blob?: File;
}

const LABEL: Record<string, string> = { pending: "Waiting", issued: "Issued", rejected: "Declined", cancelled: "Cancelled" };
const MAX_FILE = 5 * 1024 * 1024;
const TYPES = ["application/pdf", "image/png", "image/jpeg", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"];
const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function CertificatesScreen() {
  const types = useLoad(() => request<{ items: CertificateType[] }>("GET", "/v1/certificate-types"), []);
  const mine = useLoad(() => request<{ items: Coe[] }>("GET", "/v1/me/coe"), []);
  const [typeId, setTypeId] = useState("coe");
  const [purpose, setPurpose] = useState("");
  const [salary, setSalary] = useState(false);
  const [files, setFiles] = useState<Record<string, Picked>>({});
  const [fileError, setFileError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const send = useAction();
  const act = useAction();
  const type = types.data?.items.find((t) => t.id === typeId) ?? types.data?.items[0] ?? null;
  useEffect(() => {
    setFiles({});
    setSalary(false);
    setFileError(null);
  }, [typeId]);
  const missing = type ? type.requirements.filter((r) => r.required && !files[r.key]) : [];

  async function pick(r: Requirement) {
    setFileError(null);
    const res = await DocumentPicker.getDocumentAsync({ type: TYPES, copyToCacheDirectory: true });
    const a = !res.canceled ? res.assets[0] : undefined;
    if (!a) return;
    if ((a.size ?? 0) > MAX_FILE) {
      setFileError(`"${a.name}" is ${size(a.size ?? 0)}. Each file can be at most 5 MB.`);
      return;
    }
    setFiles((prev) => ({ ...prev, [r.key]: { uri: a.uri, name: a.name, mimeType: a.mimeType ?? "application/octet-stream", size: a.size ?? 0, ...(a.file ? { blob: a.file } : {}) } }));
  }
  async function submit() {
    if (!type) return;
    const r = await send.run(async () => {
      const attachments = [];
      for (const q of type.requirements) {
        const f = files[q.key];
        if (!f) continue;
        attachments.push({ requirementKey: q.key, filename: f.name, contentType: f.mimeType, contentBase64: await readPicked({ uri: f.uri, ...(f.blob ? { file: f.blob } : {}) }, "base64") });
      }
      return request<Coe>("POST", "/v1/me/coe", { certificateTypeId: type.id, purpose: purpose.trim(), includeSalary: type.allowSalary && salary, attachments });
    });
    if (r) {
      setPurpose("");
      setSalary(false);
      setFiles({});
      setDone(`Sent to HR. You can download your ${r.certificateName} here once it is issued.`);
      mine.reload();
    }
  }
  return (
    <Body>
      <Card title="Ask for a certificate">
        <LoadState l={types} what="the certificates you can ask for" />
        {types.data && type ? (
          <>
            <SelectField label="Which certificate?" value={type.id} onChange={setTypeId} options={types.data.items.map((t) => ({ value: t.id, label: t.name }))} hint={[type.description, type.statesSalary ? "This certificate states your salary." : null].filter(Boolean).join(" ") || undefined} />
            <TextField label="What is it for?" value={purpose} onChange={setPurpose} hint="For example: a bank loan application, a new employer" maxLength={200} />
            {type.allowSalary ? <Check label="State my monthly salary on it" value={salary} onChange={setSalary} /> : null}
            {type.requirements.length > 0 ? (
              <>
                <T v="h3">Documents to attach</T>
                <T v="small">PDF, PNG, JPEG or Word, up to 5 MB each.</T>
                <List>
                  {type.requirements.map((r) => {
                    const f = files[r.key];
                    return (
                      <Item
                        key={r.key}
                        title={r.label}
                        sub={f ? `${f.name} · ${size(f.size)}` : r.hint || null}
                        badge={<Badge text={f ? "Attached" : r.required ? "Required" : "Optional"} tone={f ? "ok" : r.required ? "warn" : "info"} />}
                        right={
                          f ? (
                            <IconButton icon="trash-outline" label={`Remove ${f.name}`} onPress={() => setFiles(({ [r.key]: _, ...rest }) => rest)} danger />
                          ) : (
                            <Button small icon="attach-outline" label="Attach" a11y={`Attach ${r.label}`} onPress={() => void pick(r)} />
                          )
                        }
                      />
                    );
                  })}
                </List>
                <ErrorNote error={fileError} />
              </>
            ) : null}
            <ErrorNote error={send.error} />
            <Note message={done} />
            {missing.length > 0 ? <T v="small">Still needed: {missing.map((r) => r.label).join(", ")}.</T> : null}
            <Button kind="primary" icon="send-outline" label="Send request" busy={send.busy} disabled={!purpose.trim() || missing.length > 0} onPress={() => void submit()} />
          </>
        ) : null}
      </Card>
      <Card title="My requests">
        <LoadState l={mine} what="your requests" empty="No requests yet." isEmpty={(d) => d.items.length === 0} />
        <ErrorNote error={act.error} />
        <List>
          {mine.data?.items.map((c) => (
            <Item
              key={c.id}
              title={c.certificateName}
              sub={`${fmtDate(c.requestedAt.slice(0, 10))} · ${c.purpose}${c.includeSalary ? " · with salary" : ""}${c.referenceNo ? ` · ${c.referenceNo}` : ""}`}
              lines={[c.status === "rejected" ? c.decisionNote : null, c.attachments.length > 0 ? `Attached: ${c.attachments.map((a) => a.label).join(", ")}` : null]}
              right={
                <RowWrap gap={6}>
                  <Badge text={LABEL[c.status] ?? c.status} tone={statusTone(c.status)} />
                  {c.status === "issued" ? <IconButton icon="download-outline" label={`Download ${c.certificateName} ${c.referenceNo ?? ""}`} onPress={() => void act.run(() => download(`/v1/coe/${c.id}/pdf`, c.downloadName ?? `${c.referenceNo ?? "certificate"}.pdf`))} /> : null}
                  {c.status === "pending" ? (
                    <Button
                      small
                      kind="ghost"
                      label="Cancel"
                      a11y={`Cancel request for ${c.purpose}`}
                      onPress={() =>
                        void act.run(async () => {
                          await request("POST", `/v1/me/coe/${c.id}/cancel`);
                          mine.reload();
                        })
                      }
                    />
                  ) : null}
                </RowWrap>
              }
            />
          ))}
        </List>
      </Card>
      <T v="small">HR issues the certificate from your record as it is on the day, on your company's letterhead, or attaches the signed file.</T>
    </Body>
  );
}
