import { useState } from "react";
import { download, request, type Me } from "./api";
import { Form, TextField, useAction, StatusPill } from "./kit";
import { DataTable, ErrorNote, fmtDate, Loading, PageHeading, Status, useLoad } from "./ui";

// The employee's certificates of employment (D182): ask for one, follow it, download it once HR has issued it.

interface Coe {
  id: string;
  purpose: string;
  includeSalary: boolean;
  status: string;
  referenceNo: string | null;
  decisionNote: string | null;
  requestedAt: string;
}

export function CertificatesPage({ me }: { me: Me }) {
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
      setDone("Sent to HR. You will be able to download it here once it is issued.");
      mine.reload();
    }
  }
  return (
    <>
      <PageHeading>Certificates of employment</PageHeading>
      <p className="muted">Ask HR for a certificate that you work at {me.employee ? "the company" : "your company"}, for a bank, a visa, a school or anything else.</p>
      <Status message={done} />
      <section className="card" aria-labelledby="coe-ask">
        <h2 id="coe-ask">Ask for a certificate</h2>
        <Form label="Ask for a certificate" onSubmit={submit}>
          <TextField label="What is it for?" value={purpose} onChange={setPurpose} required maxLength={200} hint="For example: a bank loan application" />
          <label className="check">
            <input type="checkbox" checked={salary} onChange={(e) => setSalary(e.target.checked)} /> State my monthly salary on it
          </label>
          <ErrorNote error={send.error} />
          <button type="submit" className="primary" disabled={send.busy || !purpose.trim()}>
            Send request
          </button>
        </Form>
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
                <th scope="col">Purpose</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {mine.data.items.length === 0 ? (
                <tr>
                  <td colSpan={4}>No requests yet.</td>
                </tr>
              ) : (
                mine.data.items.map((c) => (
                  <tr key={c.id}>
                    <th scope="row">{fmtDate(c.requestedAt.slice(0, 10))}</th>
                    <td>
                      {c.purpose}
                      {c.includeSalary ? <span className="muted"> (with salary)</span> : null}
                    </td>
                    <td>
                      <StatusPill status={c.status} />
                      {c.decisionNote && c.status === "rejected" ? <div className="muted">{c.decisionNote}</div> : null}
                    </td>
                    <td>
                      {c.status === "issued" ? (
                        <button type="button" className="small primary" onClick={() => void act.run(() => download(`/v1/coe/${c.id}/pdf`, `${c.referenceNo ?? "certificate"}.pdf`))} aria-label={`Download certificate ${c.referenceNo ?? ""}`}>
                          Download
                        </button>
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
