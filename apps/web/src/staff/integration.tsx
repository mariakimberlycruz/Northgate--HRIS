import { useState } from "react";
import { request } from "../api";
import { Confirm, Dialog, Form, SubNav, TextField, statusLabel, useAction, StatusPill, IconAction, AddButton } from "../kit";
import { Card, DataTable, ErrorNote, fmtDate, Loading, PageHeading, Status, useLoad } from "../ui";

// The integration screens (an owner only): API keys for other systems to read or write on the company's behalf, and webhooks that tell another
// system when something happens. A key and a webhook's signing secret are shown ONCE, when they are made; the system keeps only a hash of the key
// and the secret encrypted, so neither can be shown again. The API decides who may do what; this screen only offers it to an owner.

const NAV = [
  { key: "keys", label: "API keys", href: "#/admin/integrations" },
  { key: "webhooks", label: "Webhooks", href: "#/admin/integrations/webhooks" },
];
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" }).format(new Date(iso)) : "");

/** A secret shown once, in a dialog that holds it only while it is open: nothing is kept in the page, the address or the browser's storage. */
function ShownOnce({ title, label, value, onClose }: { title: string; label: string; value: string; onClose: () => void }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p>
        Copy the {label} now. It is shown this one time: the system does not keep it in a form that can be shown again, so if it is lost, make a new one and remove this one.
      </p>
      <p>
        <code className="wrap">{value}</code>
      </p>
      <button type="button" className="primary" onClick={onClose}>
        Close
      </button>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------------------------------------------------

interface Client {
  id: string;
  name: string;
  clientId: string;
  scopes: string[];
  rateLimitPerMinute: number;
  status: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
}
interface Scope {
  key: string;
  label: string;
  allows: string[];
}

export function ApiKeysPage() {
  const clients = useLoad(() => request<{ items: Client[] }>("GET", "/v1/integration/clients"), []);
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<Client | null>(null);
  const act = useAction();
  return (
    <>
      <div className="page-head">
        <PageHeading
          info={<p>An API key lets another system read, or read and change, parts of the company's records. A key never sees government numbers, bank accounts or salaries. Give each system its own key and only the scopes it needs.</p>}
        >
          API keys and webhooks
        </PageHeading>
        <AddButton label="New API key" onClick={() => setCreating(true)} />
      </div>
      <SubNav label="Integration" items={NAV} current="keys" />
      {clients.loading ? <Loading what="API keys" /> : <ErrorNote error={clients.error} />}
      <ErrorNote error={act.error} />
      {clients.data ? (
        <DataTable caption="API keys">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Key id</th>
              <th scope="col">Scopes</th>
              <th scope="col">Per minute</th>
              <th scope="col">Status</th>
              <th scope="col">Expires</th>
              <th scope="col">Last used</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {clients.data.items.length === 0 ? (
              <tr>
                <td colSpan={8}>No API keys yet.</td>
              </tr>
            ) : (
              clients.data.items.map((c) => (
                <tr key={c.id}>
                  <th scope="row">{c.name}</th>
                  <td className="wrap">{c.clientId}</td>
                  <td className="wrap">{c.scopes.join(", ")}</td>
                  <td>{c.rateLimitPerMinute}</td>
                  <td><StatusPill status={c.status} /></td>
                  <td>{c.expiresAt ? when(c.expiresAt) : "Never"}</td>
                  <td>{c.lastUsedAt ? when(c.lastUsedAt) : "Not yet"}</td>
                  <td>
                    {c.status === "active" ? (
                      <button type="button" onClick={() => setRevoking(c)} aria-label={`Revoke ${c.name}`}>
                        Revoke
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
      {creating ? <NewKey onClose={() => setCreating(false)} onDone={(key) => { setCreating(false); clients.reload(); setShown(key); }} /> : null}
      {shown ? <ShownOnce title="Your new API key" label="key" value={shown} onClose={() => setShown(null)} /> : null}
      {revoking ? (
        <Confirm
          title="Revoke this key?"
          confirmLabel="Revoke key"
          busy={act.busy}
          error={act.error}
          onCancel={() => setRevoking(null)}
          onConfirm={async () => {
            if (await act.run(() => request("POST", `/v1/integration/clients/${revoking.id}/revoke`, {}))) {
              setRevoking(null);
              clients.reload();
            }
          }}
        >
          <p>
            {revoking.name} stops working at once, and its short-lived tokens are removed. The other system will be refused until it is given a new key. This cannot be undone.
          </p>
        </Confirm>
      ) : null}
    </>
  );
}

function NewKey({ onClose, onDone }: { onClose: () => void; onDone: (key: string) => void }) {
  const scopes = useLoad(() => request<{ scopes: Scope[] }>("GET", "/v1/integration/scopes"), []);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [rate, setRate] = useState("");
  const [expires, setExpires] = useState("");
  const act = useAction();
  return (
    <Dialog title="New API key" onClose={onClose}>
      <Form
        label="New API key"
        onSubmit={async () => {
          const r = await act.run(() => request<{ key: string }>("POST", "/v1/integration/clients", { name: name.trim(), scopes: picked, ...(rate.trim() ? { rateLimitPerMinute: Number(rate) } : {}), ...(expires ? { expiresAt: `${expires}T23:59:59+08:00` } : {}) }));
          if (r) onDone(r.key);
        }}
      >
        <TextField label="Name" value={name} onChange={setName} hint="Which system will use it" autoComplete="off" />
        {scopes.loading ? <Loading what="scopes" /> : <ErrorNote error={scopes.error} />}
        <fieldset>
          <legend>What it may do</legend>
          {(scopes.data?.scopes ?? []).map((s) => (
            <label key={s.key} className="check">
              <input type="checkbox" checked={picked.includes(s.key)} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, s.key] : x.filter((k) => k !== s.key)))} />
              {s.label}
            </label>
          ))}
        </fieldset>
        <div className="row top">
          <TextField label="Requests allowed per minute" value={rate} onChange={setRate} inputMode="numeric" hint="60 if left empty" />
          <TextField label="Expires on" type="date" value={expires} onChange={setExpires} hint="Never if left empty" />
        </div>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !name.trim() || picked.length === 0}>
            Create key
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
// Webhooks
// ---------------------------------------------------------------------------------------------------------------------

interface Endpoint {
  id: string;
  name: string;
  url: string;
  topics: string[];
  active: boolean;
}
interface Delivery {
  id: string;
  endpointId: string;
  topic: string;
  status: string;
  attempts: number;
  nextAttemptAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  deliveredAt: string | null;
}

export function WebhooksPage() {
  const eps = useLoad(() => request<{ items: Endpoint[] }>("GET", "/v1/integration/webhooks"), []);
  const dels = useLoad(() => request<{ items: Delivery[] }>("GET", "/v1/integration/deliveries"), []);
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Endpoint | null>(null);
  const act = useAction();
  const nameOf = (id: string) => eps.data?.items.find((e) => e.id === id)?.name ?? "(removed)";
  return (
    <>
      <div className="page-head">
        <PageHeading
          info={
            <>
              <p>A webhook tells another system, at an address you give, when something happens (for example an employee is created).</p>
              <ul>
                <li>Each message is signed with the endpoint's secret so the other system can check it came from here.</li>
                <li>Only https addresses on the public internet are accepted.</li>
                <li>A message that fails is tried again after 1, 5, 30 minutes, 2 and 6 hours, six tries in all.</li>
              </ul>
            </>
          }
        >
          Webhooks
        </PageHeading>
        <AddButton label="New webhook" onClick={() => setCreating(true)} />
      </div>
      <SubNav label="Integration" items={NAV} current="webhooks" />
      <ErrorNote error={act.error} />
      <Status message={act.done} />
      {eps.loading ? <Loading what="webhooks" /> : <ErrorNote error={eps.error} />}
      {eps.data ? (
        <DataTable caption="Webhook endpoints">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Address</th>
              <th scope="col">Events</th>
              <th scope="col">Status</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {eps.data.items.length === 0 ? (
              <tr>
                <td colSpan={5}>No webhooks yet.</td>
              </tr>
            ) : (
              eps.data.items.map((e) => (
                <tr key={e.id}>
                  <th scope="row">{e.name}</th>
                  <td className="wrap">{e.url}</td>
                  <td className="wrap">{e.topics.join(", ")}</td>
                  <td>{e.active ? "Active" : "Switched off"}</td>
                  <td>
                    <div className="row">
                      <button
                        type="button"
                        disabled={act.busy}
                        aria-label={`${e.active ? "Switch off" : "Switch on"} ${e.name}`}
                        onClick={() => void act.run(async () => { await request("PATCH", `/v1/integration/webhooks/${e.id}`, { active: !e.active }); eps.reload(); })}
                      >
                        {e.active ? "Switch off" : "Switch on"}
                      </button>
                      <IconAction icon="trash" tip="Delete" label={`Delete ${e.name}`} onClick={() => setRemoving(e)} danger />
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}

      <Card title="Recent deliveries">
        {dels.loading ? <Loading what="deliveries" /> : <ErrorNote error={dels.error} />}
        {dels.data ? (
          <DataTable caption="Deliveries, newest first">
            <thead>
              <tr>
                <th scope="col">Event</th>
                <th scope="col">Endpoint</th>
                <th scope="col">Status</th>
                <th scope="col">Tries</th>
                <th scope="col">Last answer</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {dels.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6}>Nothing has been sent yet.</td>
                </tr>
              ) : (
                dels.data.items.map((d) => (
                  <tr key={d.id}>
                    <th scope="row">{d.topic}</th>
                    <td>{nameOf(d.endpointId)}</td>
                    <td>{statusLabel(d.status)}{d.status === "pending" && d.nextAttemptAt ? `, next try ${when(d.nextAttemptAt)}` : ""}</td>
                    <td>{d.attempts}</td>
                    <td className="wrap">{d.lastError ?? (d.lastStatus ? `HTTP ${d.lastStatus}` : d.deliveredAt ? `Delivered ${fmtDate(d.deliveredAt.slice(0, 10))}` : "")}</td>
                    <td>
                      {d.status === "failed" ? (
                        <button
                          type="button"
                          disabled={act.busy}
                          aria-label={`Send again: ${d.topic}`}
                          onClick={() => void act.run(async () => { await request("POST", `/v1/integration/deliveries/${d.id}/redeliver`, {}); dels.reload(); }, "Queued to be sent again.")}
                        >
                          Send again
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
        ) : null}
      </Card>

      {creating ? <NewWebhook onClose={() => setCreating(false)} onDone={(secret) => { setCreating(false); eps.reload(); setShown(secret); }} /> : null}
      {shown ? <ShownOnce title="Your webhook's signing secret" label="signing secret" value={shown} onClose={() => setShown(null)} /> : null}
      {removing ? (
        <Confirm
          title="Delete this webhook?"
          confirmLabel="Delete webhook"
          busy={act.busy}
          error={act.error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await act.run(() => request("DELETE", `/v1/integration/webhooks/${removing.id}`))) {
              setRemoving(null);
              eps.reload();
              dels.reload();
            }
          }}
        >
          <p>{removing.name} stops receiving messages now, and anything still waiting to be sent to it is dropped. This cannot be undone.</p>
        </Confirm>
      ) : null}
    </>
  );
}

function NewWebhook({ onClose, onDone }: { onClose: () => void; onDone: (secret: string) => void }) {
  const [f, setF] = useState({ name: "", url: "", topics: "" });
  const act = useAction();
  const topics = f.topics.split(",").map((t) => t.trim()).filter(Boolean);
  return (
    <Dialog title="New webhook" onClose={onClose}>
      <Form
        label="New webhook"
        onSubmit={async () => {
          const r = await act.run(() => request<{ secret: string }>("POST", "/v1/integration/webhooks", { name: f.name.trim(), url: f.url.trim(), topics }));
          if (r) onDone(r.secret);
        }}
      >
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} autoComplete="off" />
        <TextField label="Address (https)" type="url" value={f.url} onChange={(v) => setF({ ...f, url: v })} autoComplete="off" />
        <TextField label="Events" value={f.topics} onChange={(v) => setF({ ...f, topics: v })} hint="Comma separated: an action like employee.create, a family like employee.*, or * for everything" autoComplete="off" />
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.name.trim() || !f.url.trim() || topics.length === 0}>
            Create webhook
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}
