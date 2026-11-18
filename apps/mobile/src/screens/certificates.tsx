import { useState } from "react";
import { download, request } from "../lib/api";
import { fmtDate } from "../lib/format";
import { Badge, Body, Button, Card, Check, ErrorNote, Item, List, LoadState, Note, RowWrap, statusTone, T, TextField, useAction, useLoad } from "../ui/kit";

// Certificates of employment on the phone (D182), same as the web app: ask HR for one, follow it, download it (the share sheet on a
// phone, a download in the browser) once it is issued.

interface Coe {
  id: string;
  purpose: string;
  includeSalary: boolean;
  status: string;
  referenceNo: string | null;
  decisionNote: string | null;
  requestedAt: string;
}

const LABEL: Record<string, string> = { pending: "Waiting", issued: "Issued", rejected: "Declined", cancelled: "Cancelled" };

export function CertificatesScreen() {
  const mine = useLoad(() => request<{ items: Coe[] }>("GET", "/v1/me/coe"), []);
  const [purpose, setPurpose] = useState("");
  const [salary, setSalary] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const send = useAction();
  const act = useAction();
  async function submit() {
    const r = await send.run(() => request<Coe>("POST", "/v1/me/coe", { purpose: purpose.trim(), includeSalary: salary }));
    if (r) {
      setPurpose("");
      setSalary(false);
      setDone("Sent to HR. You can download it here once it is issued.");
      mine.reload();
    }
  }
  return (
    <Body>
      <Card title="Ask for a certificate of employment">
        <TextField label="What is it for?" value={purpose} onChange={setPurpose} hint="For example: a bank loan application" maxLength={200} />
        <Check label="State my monthly salary on it" value={salary} onChange={setSalary} />
        <ErrorNote error={send.error} />
        <Note message={done} />
        <Button kind="primary" icon="send-outline" label="Send request" busy={send.busy} disabled={!purpose.trim()} onPress={() => void submit()} />
      </Card>
      <Card title="My requests">
        <LoadState l={mine} what="your requests" empty="No requests yet." isEmpty={(d) => d.items.length === 0} />
        <ErrorNote error={act.error} />
        <List>
          {mine.data?.items.map((c) => (
            <Item
              key={c.id}
              title={c.purpose}
              sub={`${fmtDate(c.requestedAt.slice(0, 10))}${c.includeSalary ? " · with salary" : ""}${c.referenceNo ? ` · ${c.referenceNo}` : ""}`}
              lines={[c.status === "rejected" ? c.decisionNote : null]}
              right={
                <RowWrap gap={6}>
                  <Badge text={LABEL[c.status] ?? c.status} tone={statusTone(c.status)} />
                  {c.status === "issued" ? <Button small kind="primary" icon="download-outline" label="Get" a11y={`Download certificate ${c.referenceNo ?? ""}`} onPress={() => void act.run(() => download(`/v1/coe/${c.id}/pdf`, `${c.referenceNo ?? "certificate"}.pdf`))} /> : null}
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
      <T v="small">HR issues the certificate from your record as it is on the day. Your company's letterhead and wording are used.</T>
    </Body>
  );
}
