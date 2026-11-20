import * as DocumentPicker from "expo-document-picker";
import { useState, type ReactNode } from "react";
import { View } from "react-native";
import type { Me } from "../lib/access";
import { readPicked, request } from "../lib/api";
import { canRequest, canVerify, completionLine, groupByCategory, openRequests, statusText, statusToneOf, type DocRequest, type File201, type File201Item } from "../lib/file201";
import { fmtDate, fmtInstant } from "../lib/format";
import { Badge, Body, Button, Card, Confirm, DateField, Empty, ErrorNote, FormSheet, Item, List, LoadState, Note, Sheet, T, TextField, toneColors, useAction, useLoad } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { DownloadSheet } from "./people";

// The 201 file (D269, D272) on the phone. "My 201 file" for the employee: how complete it is, the checklist by category, and what HR
// asked for, each with an Upload button (the upload waits for HR to verify it). The "201 file" tab on HR's employee profile: the same
// checklist, with Verify on uploaded documents (never on your own file) and Request on missing or expired ones.

const useFile201 = (employeeId: string) => useLoad(() => request<File201>("GET", `/v1/employees/${employeeId}/file201`), [employeeId]);
const useRequests = (employeeId: string) => useLoad(() => request<{ requests: DocRequest[] }>("GET", `/v1/employees/${employeeId}/document-requests`).then((r) => r.requests), [employeeId]);

/** The completion card: the percent, "x of y verified" and a bar. */
function Completion({ file, own }: { file: File201; own: boolean }) {
  const { c } = useTheme();
  const tone = file.percent >= 100 ? "ok" : file.percent >= 50 ? "warn" : "danger";
  return (
    <Card title={own ? "How complete my 201 file is" : "How complete the 201 file is"}>
      <T v="big">{`${file.percent}%`}</T>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={`201 file ${file.percent}% complete, ${completionLine(file)}`}
        accessibilityValue={{ min: 0, max: 100, now: file.percent }}
        style={{ height: 8, borderRadius: 4, backgroundColor: c.border, overflow: "hidden" }}
      >
        <View style={{ width: `${Math.max(0, Math.min(100, file.percent))}%`, height: 8, backgroundColor: toneColors(c, tone).fg }} />
      </View>
      <T v="muted">{completionLine(file)}</T>
      <T v="small">Only required documents count, and only after HR has verified them.</T>
    </Card>
  );
}

function itemLines(item: File201Item, due: string | null): Array<string | null> {
  return [
    item.title ? `${item.title}${item.currentVersion ? ` · version ${item.currentVersion}` : ""}` : null,
    item.expiresOn ? `${item.status === "expired" ? "Expired" : "Expires"} ${fmtDate(item.expiresOn)}` : null,
    item.verifiedAt ? `Verified ${fmtInstant(item.verifiedAt)}${item.verifiedByName ? ` by ${item.verifiedByName}` : ""}` : null,
    item.requestId ? `Asked for by HR${due ? ` · due ${fmtDate(due)}` : ""}` : null,
  ];
}

/** The checklist grouped by category; `right` adds the actions for one item. */
function Checklist({ file, requests, right }: { file: File201; requests: DocRequest[]; right?: (item: File201Item) => ReactNode }) {
  const dueOf = (id: string | null) => requests.find((r) => r.id === id)?.dueOn ?? null;
  const groups = groupByCategory(file.items);
  if (groups.length === 0) return <Card title="Checklist"><Empty text="Nothing is required in this 201 file yet." /></Card>;
  return (
    <>
      {groups.map((g) => (
        <Card key={g.category} title={g.label}>
          <List>
            {g.items.map((item) => (
              <Item
                key={item.documentTypeId}
                title={item.name}
                sub={item.required ? "Required" : "Optional"}
                badge={<Badge text={statusText(item.status)} tone={statusToneOf(item.status)} />}
                accent={statusToneOf(item.status)}
                lines={itemLines(item, dueOf(item.requestId))}
                right={right ? right(item) : undefined}
              />
            ))}
          </List>
        </Card>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The employee's own
// ---------------------------------------------------------------------------------------------------------------------

export function MyFile201Screen({ me }: { me: Me }) {
  const employeeId = me.employee?.id ?? "";
  if (!employeeId) return <Body><ErrorNote error="Your sign-in is not linked to an employee record, so there is no 201 file to show." /></Body>;
  return <MyFile201 employeeId={employeeId} />;
}

function MyFile201({ employeeId }: { employeeId: string }) {
  const file = useFile201(employeeId);
  const reqs = useRequests(employeeId);
  const [upload, setUpload] = useState<DocRequest | null>(null);
  const [download, setDownload] = useState<File201Item | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const open = openRequests(reqs.data ?? []);
  const itemFor = (r: DocRequest) => file.data?.items.find((i) => i.documentTypeId === r.documentTypeId);
  return (
    <Body>
      <T v="muted">Your 201 file is the company's personnel file about you. HR asks for the documents it still needs; what you upload counts once HR has checked it.</T>
      <Note message={done} />
      <LoadState l={file} what="your 201 file" />
      {file.data ? <Completion file={file.data} own /> : null}
      <Card title="Asked for by HR">
        <LoadState l={reqs} what="what HR asked for" empty="HR has not asked you for anything." isEmpty={(d) => openRequests(d).length === 0} />
        <List>
          {open.map((r) => (
            <Item
              key={r.id}
              title={r.documentTypeName}
              sub={`Asked ${fmtDate(r.createdAt)}${r.dueOn ? ` · due ${fmtDate(r.dueOn)}` : ""}`}
              lines={[r.note ? `Note from HR: ${r.note}` : null, itemFor(r)?.status === "uploaded" ? "Uploaded. Waiting for HR to verify." : null]}
              right={<Button small kind="primary" icon="cloud-upload-outline" label="Upload" a11y={`Upload ${r.documentTypeName}`} onPress={() => setUpload(r)} />}
            />
          ))}
        </List>
      </Card>
      {file.data ? (
        <Checklist
          file={file.data}
          requests={reqs.data ?? []}
          right={(item) => (item.documentId ? <Button small icon="download-outline" label="Download" a11y={`Download ${item.name}`} onPress={() => setDownload(item)} /> : null)}
        />
      ) : null}
      {download?.documentId ? <DownloadSheet doc={{ id: download.documentId, title: download.title ?? download.name }} onClose={() => setDownload(null)} /> : null}
      {upload ? (
        <RequestUploadSheet
          req={upload}
          hasExpiry={itemFor(upload)?.hasExpiry ?? false}
          onClose={() => setUpload(null)}
          onSaved={() => {
            setDone(`${upload.documentTypeName} was uploaded. It is waiting for HR to verify.`);
            setUpload(null);
            file.reload();
            reqs.reload();
          }}
        />
      ) : null}
    </Body>
  );
}

function RequestUploadSheet({ req, hasExpiry, onClose, onSaved }: { req: DocRequest; hasExpiry: boolean; onClose: () => void; onSaved: () => void }) {
  const [file, setFile] = useState<{ uri: string; name: string; mimeType: string; blob?: Blob } | null>(null);
  const [title, setTitle] = useState("");
  const [expires, setExpires] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const act = useAction();
  async function pick() {
    const r = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/png", "image/jpeg", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"], copyToCacheDirectory: true });
    if (!r.canceled && r.assets[0]) setFile({ uri: r.assets[0].uri, name: r.assets[0].name, mimeType: r.assets[0].mimeType ?? "application/octet-stream", ...(r.assets[0].file ? { blob: r.assets[0].file } : {}) });
  }
  async function save() {
    if (!file) return;
    const r = await act.run(async () => {
      const contentBase64 = await readPicked({ uri: file.uri, ...(file.blob ? { file: file.blob } : {}) }, "base64");
      return request<{ id: string; version: number; scanStatus: string }>("POST", `/v1/document-requests/${req.id}/upload`, {
        contentType: file.mimeType,
        filename: file.name,
        contentBase64,
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(expires ? { expiresOn: expires } : {}),
      });
    });
    if (r && typeof r === "object") setResult(`Uploaded. Virus scan: ${r.scanStatus}. It is now waiting for HR to verify.`);
  }
  if (result)
    return (
      <Sheet title="Document sent" onClose={onSaved}>
        <Note message={result} />
        <Button kind="primary" label="OK" onPress={onSaved} />
      </Sheet>
    );
  return (
    <FormSheet title={`Upload ${req.documentTypeName}`} submit={act.busy ? "Uploading…" : "Upload"} busy={act.busy} error={act.error} disabled={!file} onClose={onClose} onSubmit={() => void save()}>
      {req.note ? <T v="muted">{`Note from HR: ${req.note}`}</T> : null}
      <Button icon="document-attach-outline" label={file ? file.name : "Choose a file"} a11y={file ? `Chosen file ${file.name}. Choose another file` : `Choose a file for ${req.documentTypeName}`} onPress={() => void pick()} />
      <T v="small">PDF, PNG, JPEG or Word (.docx), up to 10 MB. It is checked for viruses and stored encrypted.</T>
      <TextField label="Title (optional)" hint="Defaults to the file name" value={title} onChange={setTitle} />
      {hasExpiry ? <DateField label="Expires on (optional)" value={expires} onChange={setExpires} optional /> : null}
    </FormSheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// HR: the "201 file" tab on the employee profile
// ---------------------------------------------------------------------------------------------------------------------

export function File201Tab({ me, employeeId, employeeName }: { me: Me; employeeId: string; employeeName: string }) {
  const file = useFile201(employeeId);
  const reqs = useRequests(employeeId);
  const own = me.employee?.id === employeeId;
  const [verify, setVerify] = useState<File201Item | null>(null);
  const [ask, setAsk] = useState<File201Item | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const act = useAction();
  const reload = () => {
    file.reload();
    reqs.reload();
  };
  const actions = (item: File201Item) => {
    if (canVerify(item, own)) return <Button small kind="primary" icon="checkmark-done-outline" label="Verify" a11y={`Verify ${item.name}`} onPress={() => { act.clear(); setVerify(item); }} />;
    if (canRequest(item)) return <Button small icon="mail-outline" label="Request" a11y={`Request ${item.name} from ${employeeName}`} onPress={() => setAsk(item)} />;
    return null;
  };
  return (
    <>
      <Note message={done} />
      {own ? <Note tone="info" message="This is your own 201 file. Someone else in HR verifies your documents." /> : null}
      <LoadState l={file} what="the 201 file" />
      {file.data ? <Completion file={file.data} own={false} /> : null}
      {file.data ? <Checklist file={file.data} requests={reqs.data ?? []} right={actions} /> : null}
      {verify && verify.documentId ? (
        <Confirm
          title={`Verify ${verify.name}?`}
          confirmLabel="Verify"
          busy={act.busy}
          error={act.error}
          onCancel={() => setVerify(null)}
          onConfirm={async () => {
            const id = verify.documentId!;
            if (await act.run(() => request("POST", `/v1/documents/${id}/verify`))) {
              setDone(`${verify.name} is verified.`);
              setVerify(null);
              reload();
            }
          }}
        >
          {`You confirm that ${verify.title ?? "the uploaded document"} is a true and readable copy of the ${verify.name}. It then counts toward the 201 file. This is recorded.`}
        </Confirm>
      ) : null}
      {ask ? (
        <RequestSheet
          employeeId={employeeId}
          employeeName={employeeName}
          item={ask}
          onClose={() => setAsk(null)}
          onSaved={() => {
            setDone(`${employeeName} was asked for the ${ask.name}.`);
            setAsk(null);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function RequestSheet({ employeeId, employeeName, item, onClose, onSaved }: { employeeId: string; employeeName: string; item: File201Item; onClose: () => void; onSaved: () => void }) {
  const [note, setNote] = useState("");
  const [due, setDue] = useState("");
  const act = useAction();
  async function save() {
    const r = await act.run(() => request("POST", `/v1/employees/${employeeId}/document-requests`, { documentTypeId: item.documentTypeId, ...(note.trim() ? { note: note.trim() } : {}), ...(due ? { dueOn: due } : {}) }));
    if (r) onSaved();
  }
  return (
    <FormSheet title={`Request ${item.name}`} submit={act.busy ? "Sending…" : "Send request"} busy={act.busy} error={act.error} onClose={onClose} onSubmit={() => void save()}>
      <T v="muted">{`${employeeName} sees this on their phone and on the website, and can upload the document there.`}</T>
      <TextField label="Note (optional)" hint="Up to 500 characters, for example which copy you need" value={note} onChange={setNote} maxLength={500} multiline />
      <DateField label="Due on (optional)" value={due} onChange={setDue} optional />
    </FormSheet>
  );
}
