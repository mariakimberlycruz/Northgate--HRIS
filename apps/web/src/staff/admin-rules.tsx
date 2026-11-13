import { useState } from "react";
import { request, type Me } from "../api";
import { Confirm, Form, SelectField, TextField, statusLabel, useAction } from "../kit";
import { Card, DataTable, ErrorNote, Field, fmtDate, Loading, PageHeading, Status, useLoad } from "../ui";

// 13b-4: the rules a company uses and where each stands (draft, published, retired; verified or not), the publish and retire steps with the
// two-person rule stated, and the platform's own Country Pack screen: install a pack for a company, a different administrator publishes
// it, the payroll specialist verifies rule versions, and production mode stays refused while any statutory rule is unverified. No rate,
// bracket or ceiling is typed or kept in this screen: a pack is a document installed as data.

interface RuleSet {
  id: string;
  key: string;
  ruleType: string;
  origin: "platform_pack" | "tenant_policy";
  name: string;
  packKey: string | null;
}
interface Version {
  id: string;
  version: number;
  status: "draft" | "published" | "retired";
  effectiveFrom: string;
  verification: "unverified" | "verified";
  verifiedAt: string | null;
  sourceRef: string | null;
  packVersion: string | null;
  formula: string;
}

const ORIGIN = { platform_pack: "Country Pack", tenant_policy: "Company policy" } as const;

export function RulesPage() {
  const sets = useLoad(() => request<{ sets: RuleSet[] }>("GET", "/v1/rules/sets"), []);
  return (
    <>
      <PageHeading>Rules and Country Pack</PageHeading>
      <p className="muted">The rules payroll, leave and attendance use. A Country Pack holds a country's statutory rules as data, installed from official documents and checked by a payroll specialist. Until a specialist has verified a statutory rule it is marked unverified, and payroll output is for development use only.</p>
      {sets.loading ? <Loading what="rules" /> : <ErrorNote error={sets.error} />}
      {sets.data ? (
        <DataTable caption="Rules in use">
          <thead>
            <tr>
              <th scope="col">Rule</th>
              <th scope="col">Key</th>
              <th scope="col">Kind</th>
              <th scope="col">Comes from</th>
            </tr>
          </thead>
          <tbody>
            {sets.data.sets.length === 0 ? (
              <tr>
                <td colSpan={4}>No rules yet.</td>
              </tr>
            ) : (
              sets.data.sets.map((s) => (
                <tr key={s.id}>
                  <th scope="row">
                    <a href={`#/admin/rules/${s.id}`}>{s.name}</a>
                  </th>
                  <td>{s.key}</td>
                  <td>{statusLabel(s.ruleType)}</td>
                  <td>{ORIGIN[s.origin]}{s.packKey ? ` (${s.packKey})` : ""}</td>
                </tr>
              ))
            )}
          </tbody>
        </DataTable>
      ) : null}
    </>
  );
}

export function RuleSetPage({ me, id }: { me: Me; id: string }) {
  const set = useLoad(() => request<RuleSet & { versions: Version[] }>("GET", `/v1/rules/sets/${id}`), [id]);
  const [step, setStep] = useState<null | { kind: "publish" | "retire"; v: Version }>(null);
  const act = useAction();
  const canPublish = me.permissions.includes("rules.publish");
  return (
    <>
      <PageHeading>{set.data?.name ?? "Rule"}</PageHeading>
      <p>
        <a href="#/admin/rules">All rules</a>
      </p>
      {set.loading ? <Loading what="the rule" /> : <ErrorNote error={set.error} />}
      {set.data ? (
        <>
          <p className="muted">
            {set.data.key} · {statusLabel(set.data.ruleType)} · {ORIGIN[set.data.origin]}
          </p>
          <p role="note">A different person must publish a version than the one who wrote it. Verification of a statutory rule is done by the payroll specialist, not by the company.</p>
          <ErrorNote error={act.error} />
          <DataTable caption="Versions of this rule, newest first">
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">State</th>
                <th scope="col">Applies from</th>
                <th scope="col">Verification</th>
                <th scope="col">Source</th>
                <th scope="col">Formula</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {set.data.versions.map((v) => (
                <tr key={v.id}>
                  <th scope="row">{v.version}</th>
                  <td>{statusLabel(v.status)}</td>
                  <td>{fmtDate(v.effectiveFrom)}</td>
                  <td>{v.verification === "verified" ? `Verified${v.verifiedAt ? `, ${fmtDate(v.verifiedAt)}` : ""}` : "Unverified"}</td>
                  <td>{v.sourceRef ?? v.packVersion ?? ""}</td>
                  <td className="wrap">{v.formula}</td>
                  <td>
                    {canPublish && v.status === "draft" ? (
                      <button type="button" onClick={() => setStep({ kind: "publish", v })}>
                        Publish version {v.version}…
                      </button>
                    ) : null}
                    {canPublish && v.status === "published" ? (
                      <button type="button" onClick={() => setStep({ kind: "retire", v })}>
                        Retire version {v.version}…
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </>
      ) : null}
      {step ? (
        <Confirm
          title={`${step.kind === "publish" ? "Publish" : "Retire"} version ${step.v.version}?`}
          confirmLabel={step.kind === "publish" ? "Publish version" : "Retire version"}
          busy={act.busy}
          error={act.error}
          onCancel={() => setStep(null)}
          onConfirm={async () => {
            const ok = await act.run(async () => {
              await request("POST", `/v1/rules/versions/${step.v.id}/${step.kind}`, {});
              return true;
            });
            if (ok) {
              setStep(null);
              set.reload();
            }
          }}
        >
          <p>
            {step.kind === "publish"
              ? `Version ${step.v.version} starts to apply from ${fmtDate(step.v.effectiveFrom)}. Once published it never changes; a correction is a new version. A statutory rule stays unverified until the payroll specialist checks it.`
              : `Version ${step.v.version} stops being used for periods after it is retired. Runs already locked keep the version they used.`}
          </p>
        </Confirm>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The platform's Country Pack screen
// ---------------------------------------------------------------------------------------------------------------------

interface TenantRow {
  id: string;
  name: string;
  slug: string;
  kind: string;
  status: string;
}

interface PackRules {
  tenant: { id: string; name: string; slug: string };
  sets: Array<{ id: string; key: string; name: string; versions: Array<{ id: string; version: number; status: string; verification: string; effectiveFrom: string }> }>;
}

export function PlatformPackPage() {
  const tenants = useLoad(() => request<{ tenants: TenantRow[] }>("GET", "/v1/platform/tenants"), []);
  const [company, setCompany] = useState("");
  const [manifest, setManifest] = useState("");
  const [pack, setPack] = useState({ key: "", version: "" });
  const [vid, setVid] = useState("");
  const [note, setNote] = useState("");
  const [installed, setInstalled] = useState<string | null>(null);
  const [published, setPublished] = useState<string | null>(null);
  const [verified, setVerified] = useState<string | null>(null);
  const install = useAction();
  const publish = useAction();
  const verify = useAction();
  const prod = useAction();

  function parsed(text: string): { packKey?: string; packVersion?: string } {
    try {
      const m = JSON.parse(text) as { packKey?: string; packVersion?: string };
      return { ...(m.packKey ? { packKey: m.packKey } : {}), ...(m.packVersion ? { packVersion: m.packVersion } : {}) };
    } catch {
      return {};
    }
  }
  const key = pack.key || parsed(manifest).packKey || "";
  const version = pack.version || parsed(manifest).packVersion || "";
  const companies = (tenants.data?.tenants ?? []).filter((t) => t.kind === "customer");
  const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(company.trim());
  const rules = useLoad(() => (isId ? request<PackRules>("GET", `/v1/platform/tenants/${company.trim()}/rules`) : Promise.resolve(null)), [company, isId]);
  const versionOptions = (rules.data?.sets ?? []).flatMap((s) =>
    s.versions.map((v) => ({ value: v.id, label: `${s.key}, version ${v.version} (${statusLabel(v.status)}, ${v.verification}, from ${fmtDate(v.effectiveFrom)})` })),
  );

  return (
    <>
      <PageHeading>Country Pack (platform)</PageHeading>
      <p className="muted">For the vendor's platform staff. A pack is installed for one company from the documents it was built from, by one administrator, and published by a different one. A payroll specialist then verifies the rules one version at a time. Nothing here types or changes a rate, bracket or ceiling.</p>
      {tenants.loading ? <Loading what="companies" /> : null}
      {tenants.error ? (
        <TextField label="Company" value={company} onChange={setCompany} hint="Your role cannot list companies. Paste the company's id (ask a platform administrator); its rule versions are then listed below." autoComplete="off" />
      ) : (
        <SelectField label="Company" value={company} onChange={setCompany} options={companies.map((t) => ({ value: t.id, label: `${t.name} (${t.slug})` }))} empty="Choose a company" />
      )}

      <Card title="Install and publish a pack">
        <Form
          label="Install a Country Pack"
          onSubmit={async () => {
            let body: unknown;
            try {
              body = JSON.parse(manifest);
            } catch {
              await install.run(async () => { throw new Error("The manifest is not valid JSON."); });
              return;
            }
            await install.run(async () => {
              const r = await request<{ packKey: string; packVersion: string; rules: number }>("POST", `/v1/platform/tenants/${company}/country-pack`, { manifest: body });
              setPack({ key: r.packKey, version: r.packVersion });
              setInstalled(`Installed: pack ${r.packKey} ${r.packVersion}, ${r.rules} rules, as drafts. A different administrator must publish it.`);
              return r;
            });
          }}
        >
          <Field label="Pack manifest (JSON)" hint="The pack document, as prepared from the official issuances and listed in the sources register.">
            {(p) => <textarea {...p} rows={6} value={manifest} onChange={(e) => setManifest(e.target.value)} />}
          </Field>
          <ErrorNote error={install.error} />
          <Status message={installed} />
          <button type="submit" className="primary" disabled={install.busy || !company || !manifest.trim()}>
            Install pack
          </button>
        </Form>
        <div className="row top">
          <TextField label="Pack key" value={key} onChange={(v) => setPack({ ...pack, key: v })} />
          <TextField label="Pack version" value={version} onChange={(v) => setPack({ ...pack, version: v })} />
        </div>
        <ErrorNote error={publish.error} />
        <Status message={published} />
        <button
          type="button"
          disabled={publish.busy || !company || !key || !version}
          onClick={() =>
            void publish.run(async () => {
              const r = await request<{ published: number }>("POST", `/v1/platform/tenants/${company}/country-pack/publish`, { packKey: key, packVersion: version });
              setPublished(`Published ${r.published} rule versions. They are still unverified until the payroll specialist checks them.`);
              return r;
            })
          }
        >
          Publish pack
        </button>
      </Card>

      <Card title="Verify a rule version">
        <p className="muted">Only the payroll specialist can verify. Choose the company above, then the rule version, and say what it was checked against.</p>
        {isId && rules.loading ? <Loading what="the company's rule versions" /> : null}
        <ErrorNote error={isId ? rules.error : null} />
        <Form
          label="Verify a rule version"
          onSubmit={async () => {
            await verify.run(async () => {
              const r = await request<{ key: string; version: number }>("POST", `/v1/platform/tenants/${company}/rule-versions/${vid.trim()}/verify`, { note: note.trim() });
              setVerified(`Verified: ${r.key}, version ${r.version}.`);
              rules.reload();
              return r;
            });
          }}
        >
          <SelectField label="Rule version" value={vid} onChange={setVid} options={versionOptions} empty={isId ? "Choose a rule version" : "Choose a company first"} />
          <TextField label="Note" value={note} onChange={setNote} hint="What it was checked against, for the record" />
          <ErrorNote error={verify.error} />
          <Status message={verified} />
          <button type="submit" className="primary" disabled={verify.busy || !company || !vid.trim()}>
            Verify rule version
          </button>
        </Form>
      </Card>

      <Card title="Production mode">
        <p className="muted">A company may only run payroll for real once every statutory rule it uses is verified. Turning production mode on is refused, naming the rules, while any is not.</p>
        <ErrorNote error={prod.error} />
        <Status message={prod.done} />
        <div className="row">
          <button type="button" disabled={prod.busy || !company} onClick={() => void prod.run(() => request("PATCH", `/v1/platform/tenants/${company}/production-mode`, { enabled: true }), "Production mode is on.")}>
            Turn production mode on
          </button>
          <button type="button" disabled={prod.busy || !company} onClick={() => void prod.run(() => request("PATCH", `/v1/platform/tenants/${company}/production-mode`, { enabled: false }), "Production mode is off.")}>
            Turn production mode off
          </button>
        </div>
      </Card>
    </>
  );
}
