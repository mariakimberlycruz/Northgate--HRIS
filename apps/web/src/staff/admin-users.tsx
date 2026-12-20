import { useState } from "react";
import { request, type Me } from "../api";
import { Confirm, Dialog, Form, TextField, statusLabel, useAction, StatusPill, AddButton } from "../kit";
import { RoleBuilderCard } from "./role-builder";
import { Card, DataTable, ErrorNote, fmtDate, Loading, PageHeading, Status, useLoad } from "../ui";

// 13b-4: users and roles, invitations, the account controls for a compromised or departing person, seat usage, and the page where an invited
// person (or someone whose password was reset) sets their password. The API decides what each person may do: an owner for anyone with a
// privileged role, never on yourself, and an HR administrator for ordinary users. The screen only offers what is likely to be allowed.

interface UserRow {
  id: string;
  email: string;
  displayName: string;
  status: "invited" | "active" | "disabled";
  roles: string[];
  mfaEnrolled: boolean;
  /** Still on the company's starting password (D239). */
  startingPassword?: boolean;
}
interface RoleRow {
  id: string;
  key: string;
  name: string;
  custom?: boolean;
  areas?: string[];
  people?: number;
}
const PRIVILEGED = ["owner", "hr_admin", "payroll_officer", "payroll_approver", "payroll_specialist", "it_device_admin", "payroll_rule_signoff"];
/** Roles only an owner may give or manage: the built-in privileged ones and a made role with a sensitive area (D327). */
const isPriv = (k: string) => PRIVILEGED.includes(k) || k.startsWith("custompriv_");
const NOT_GRANTABLE = ["integration_client", "platform_super_admin", "payroll_specialist"];

type Action = "roles" | "disable" | "sessions" | "mfa" | "password" | "resend" | "enable" | "starting";

export function UsersPage({ me }: { me: Me }) {
  const users = useLoad(() => request<{ users: UserRow[] }>("GET", "/v1/users"), []);
  const roles = useLoad(() => request<{ roles: RoleRow[] }>("GET", "/v1/roles"), []);
  const seats = useLoad(() => request<{ limit: number; used: number; available: number }>("GET", "/v1/tenant/seats").catch(() => null), []);
  const [inviting, setInviting] = useState(false);
  const [target, setTarget] = useState<{ user: UserRow; action: Action } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const isOwner = me.roles.includes("owner");
  const canManage = me.permissions.includes("user.manage");
  const roleName = (k: string) => roles.data?.roles.find((r) => r.key === k)?.name ?? statusLabel(k);
  const mayAct = (u: UserRow) => canManage && u.id !== me.userId && (isOwner || !u.roles.some((r) => isPriv(r)));

  return (
    <>
      {/* title, seats and the main action on one line (D291); the explanations behind the "i" */}
      <div className="page-head">
        <PageHeading
          info={
            <>
              <p>An owner can change anyone except themselves. An HR administrator can manage people who do not hold a privileged role (owner, HR administrator, payroll officer, payroll approver). Disabling a person ends their sessions at once and frees the seat; it cannot be undone from here.</p>
              <p>A seat is each active employee, whether or not they have a sign-in; this list shows only the people who can sign in.</p>
            </>
          }
        >
          Users and roles
        </PageHeading>
        {seats.data ? (
          <span className="seat-chip">
            <strong>
              {seats.data.used} of {seats.data.limit} seats in use
            </strong>{" "}
            · {seats.data.available} free
          </span>
        ) : null}
        {canManage ? <AddButton label="Invite a user" onClick={() => setInviting(true)} /> : null}
      </div>
      <Status message={note} />
      <ErrorNote error={problem} />
      {canManage ? <EmployeeAccountsCard onChanged={() => users.reload()} /> : null}
      {users.loading ? <Loading what="people" /> : <ErrorNote error={users.error} />}
      {users.data ? (
        <DataTable caption="People who can sign in">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Roles</th>
              <th scope="col">Status</th>
              <th scope="col">Two-step</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.data.users.map((u) => (
              <tr key={u.id}>
                <th scope="row">{u.displayName}</th>
                <td>{u.email}</td>
                <td>{u.roles.map(roleName).join(", ")}</td>
                <td>
                  <StatusPill status={u.status} />
                  {u.startingPassword ? <span className="muted sm"> Starting password</span> : null}
                </td>
                <td>{u.mfaEnrolled ? <span className="pill pill-ok">On</span> : <span className="pill pill-warn">Not set up</span>}</td>
                <td>
                  {u.id === me.userId ? (
                    <span className="muted">This is you</span>
                  ) : mayAct(u) && u.status === "disabled" && isOwner ? (
                    <button type="button" onClick={() => setTarget({ user: u, action: "enable" })} aria-label={`Enable ${u.displayName}`}>
                      Enable
                    </button>
                  ) : mayAct(u) && u.status !== "disabled" ? (
                    <div className="row-actions">
                      {u.status === "invited" ? (
                        <button type="button" className="small" onClick={() => setTarget({ user: u, action: "resend" })} aria-label={`Resend invitation to ${u.displayName}`}>
                          Resend invitation
                        </button>
                      ) : null}
                      <button type="button" className="small" onClick={() => setTarget({ user: u, action: "roles" })} aria-label={`Change roles of ${u.displayName}`}>
                        Roles
                      </button>
                      {/* the rarer actions in a small menu, so each row stays on one line (D230) */}
                      <details className="more-menu">
                        <summary aria-label={`More actions for ${u.displayName}`}>More</summary>
                        <div className="more-items" onClick={(e) => e.currentTarget.closest("details")?.removeAttribute("open")}>
                          <button type="button" onClick={() => setTarget({ user: u, action: "sessions" })} aria-label={`End sessions of ${u.displayName}`}>
                            End sessions
                          </button>
                          {u.status === "active" ? (
                            <>
                              <button type="button" onClick={() => setTarget({ user: u, action: "mfa" })} aria-label={`Reset two-step verification of ${u.displayName}`}>
                                Reset two-step
                              </button>
                              <button type="button" onClick={() => setTarget({ user: u, action: "password" })} aria-label={`Reset password of ${u.displayName}`}>
                                Reset password
                              </button>
                            </>
                          ) : null}
                          {!u.roles.some((r) => isPriv(r)) ? (
                            <button type="button" onClick={() => setTarget({ user: u, action: "starting" })} aria-label={`Give the starting password to ${u.displayName}`}>
                              Give starting password
                            </button>
                          ) : null}
                          <button type="button" className="danger-text" onClick={() => setTarget({ user: u, action: "disable" })} aria-label={`Disable ${u.displayName}`}>
                            Disable
                          </button>
                        </div>
                      </details>
                    </div>
                  ) : (
                    <span className="muted">{u.status === "disabled" ? "No actions" : mayAct(u) ? "" : "Only an owner can change this person"}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
      {me.permissions.includes("role.manage") && roles.data ? <RoleBuilderCard roles={roles.data.roles} onChanged={() => { roles.reload(); users.reload(); }} /> : null}
      {inviting && roles.data ? (
        <InviteDialog
          roles={roles.data.roles.filter((r) => !NOT_GRANTABLE.includes(r.key) && (isOwner || !isPriv(r.key)))}
          onClose={() => setInviting(false)}
          onDone={(email, name, emailed) => {
            setInviting(false);
            users.reload();
            seats.reload();
            setProblem(null);
            if (emailed) setNote(`Invitation e-mailed to ${email}.`);
            else {
              setNote(null);
              setProblem(`${name} was invited, but the e-mail could not be sent. Use "Resend invitation" when the mail server is back.`);
            }
          }}
        />
      ) : null}
      {target?.action === "roles" && roles.data ? (
        <RolesDialog user={target.user} roles={roles.data.roles.filter((r) => !NOT_GRANTABLE.includes(r.key) && (isOwner || !isPriv(r.key)))} onClose={() => setTarget(null)} onDone={() => { setTarget(null); users.reload(); }} />
      ) : null}
      {target && target.action !== "roles" ? (
        <AccountAction
          user={target.user}
          action={target.action}
          onClose={() => setTarget(null)}
          onDone={(message, trouble) => {
            setTarget(null);
            users.reload();
            setNote(trouble ? null : message);
            setProblem(trouble ?? null);
          }}
        />
      ) : null}
    </>
  );
}

function InviteDialog({ roles, onClose, onDone }: { roles: RoleRow[]; onClose: () => void; onDone: (email: string, name: string, emailed: boolean) => void }) {
  const [f, setF] = useState({ email: "", name: "" });
  const [keys, setKeys] = useState<string[]>([]);
  const act = useAction();
  return (
    <Dialog title="Invite a user" onClose={onClose}>
      <Form label="Invite a user" onSubmit={async () => { const r = await act.run(() => request<{ emailed: boolean }>("POST", "/v1/users", { email: f.email.trim(), displayName: f.name.trim(), roleKeys: keys })); if (r) onDone(f.email.trim(), f.name.trim(), r.emailed); }}>
        <TextField label="Work email" type="email" value={f.email} onChange={(v) => setF({ ...f, email: v })} required autoComplete="off" />
        <TextField label="Name" value={f.name} onChange={(v) => setF({ ...f, name: v })} required autoComplete="off" />
        <fieldset>
          <legend>Roles</legend>
          {roles.map((r) => (
            <label key={r.key} className="check">
              <input type="checkbox" checked={keys.includes(r.key)} onChange={(e) => setKeys((s) => (e.target.checked ? [...s, r.key] : s.filter((x) => x !== r.key)))} />
              {r.name}
            </label>
          ))}
        </fieldset>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || !f.email.trim() || !f.name.trim() || keys.length === 0}>
            {act.busy ? "Creating…" : "Send invitation"}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function RolesDialog({ user, roles, onClose, onDone }: { user: UserRow; roles: RoleRow[]; onClose: () => void; onDone: () => void }) {
  const [keys, setKeys] = useState<string[]>(user.roles);
  const act = useAction();
  return (
    <Dialog title={`Change roles of ${user.displayName}`} onClose={onClose}>
      <Form label="Change roles" onSubmit={async () => { const r = await act.run(() => request("PUT", `/v1/users/${user.id}/roles`, { roleKeys: keys })); if (r !== undefined) onDone(); }}>
        <fieldset>
          <legend>Roles</legend>
          {roles.map((r) => (
            <label key={r.key} className="check">
              <input type="checkbox" checked={keys.includes(r.key)} onChange={(e) => setKeys((s) => (e.target.checked ? [...s, r.key] : s.filter((x) => x !== r.key)))} />
              {r.name}
            </label>
          ))}
        </fieldset>
        <p className="muted">A person must keep at least one role, and a company must keep at least one owner.</p>
        <ErrorNote error={act.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={act.busy || keys.length === 0}>
            Save roles
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

interface AccountSettings {
  autoCreate: boolean;
  startingPasswordSet: boolean;
  startingPasswordSetAt: string | null;
  validDays: number;
  withoutAccount: number;
}
interface CreateReport {
  dryRun: boolean;
  total: number;
  created: number;
  linked: number;
  skipped: Array<{ employeeNo: string; name: string; reason: string }>;
}
const SKIP_REASON: Record<string, string> = {
  no_email: "no work e-mail on their record",
  has_account: "already has an account",
  email_in_use: "their work e-mail is already another person's sign-in",
  no_employee_role: "the Employee role is missing",
  off: "no starting password set",
};

/**
 * Sign-in accounts for employees without e-mail (D239): the company's starting password, automatic accounts for new hires, and accounts for
 * everyone already on file. The starting password is typed here and never shown again.
 */
function EmployeeAccountsCard({ onChanged }: { onChanged: () => void }) {
  const s = useLoad(() => request<AccountSettings>("GET", "/v1/employee-accounts/settings"), []);
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [auto, setAuto] = useState<boolean | null>(null);
  const [preview, setPreview] = useState<CreateReport | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const save = useAction();
  const bulk = useAction();
  const autoNow = auto ?? s.data?.autoCreate ?? false;
  const mismatch = again !== "" && pw !== again;
  const changed = pw !== "" || (s.data !== null && autoNow !== s.data.autoCreate);
  return (
    <Card
      title="Accounts for employees"
      info={
        <p>
          Every employee can have their own sign-in without e-mail. Their work e-mail is the sign-in name, and the first password is the company&apos;s starting password below. At the first
          sign-in they must choose their own. A starting password that is not used within {s.data?.validDays ?? 14} days stops working; you can give it again from the person&apos;s More menu.
          Tell people the starting password in person or by private message, never where others can read it.
        </p>
      }
    >
      {s.loading ? <Loading what="the account settings" /> : <ErrorNote error={s.error} />}
      {s.data ? (
        <>
          <ul className="muted">
            <li>Starting password: {s.data.startingPasswordSet ? `set${s.data.startingPasswordSetAt ? ` on ${fmtDate(s.data.startingPasswordSetAt)}` : ""}` : "not set"}</li>
            <li>Accounts for new employees: {s.data.autoCreate ? "created automatically" : "off"}</li>
            <li>Employees with a work e-mail and no account yet: {s.data.withoutAccount}</li>
          </ul>
          <Form
            label="Starting password and automatic accounts"
            onSubmit={async () => {
              if (mismatch) return;
              const ok = await save.run(() => request("PUT", "/v1/employee-accounts/settings", { ...(pw ? { startingPassword: pw } : {}), autoCreate: autoNow }), "Saved.");
              if (ok) {
                setPw("");
                setAgain("");
                setAuto(null);
                s.reload();
              }
            }}
          >
            <div className="row top">
              <TextField
                label={s.data.startingPasswordSet ? "New starting password (leave empty to keep it)" : "Starting password"}
                type="password"
                value={pw}
                onChange={setPw}
                autoComplete="new-password"
                hint="At least your company's minimum length. Accounts made before a change keep the old one until it is used or expires."
              />
              <TextField label="Repeat the starting password" type="password" value={again} onChange={setAgain} autoComplete="new-password" error={mismatch ? "The passwords do not match." : null} />
            </div>
            <label className="check">
              <input type="checkbox" checked={autoNow} onChange={(e) => setAuto(e.target.checked)} /> Create an account for each new employee automatically (one at a time or by import)
            </label>
            <ErrorNote error={save.error} />
            <Status message={save.done} />
            <div className="row">
              <button type="submit" className="primary" disabled={save.busy || !changed || mismatch || (pw !== "" && pw !== again) || (autoNow && !s.data.startingPasswordSet && !pw)}>
                Save
              </button>
              <button
                type="button"
                disabled={bulk.busy || !s.data.startingPasswordSet || s.data.withoutAccount === 0}
                onClick={async () => {
                  setResult(null);
                  const r = await bulk.run(() => request<CreateReport>("POST", "/v1/employee-accounts/create-missing", { dryRun: true }));
                  if (r) setPreview(r);
                }}
              >
                Create accounts for the {s.data.withoutAccount} without one…
              </button>
            </div>
            <ErrorNote error={preview ? null : bulk.error} />
            <Status message={result} />
          </Form>
        </>
      ) : null}
      {preview ? (
        <Confirm
          title="Create accounts for employees?"
          confirmLabel={`Create ${preview.created + preview.linked} accounts`}
          busy={bulk.busy}
          error={bulk.error}
          onCancel={() => setPreview(null)}
          onConfirm={async () => {
            const r = await bulk.run(() => request<CreateReport>("POST", "/v1/employee-accounts/create-missing", { dryRun: false }));
            if (!r) return;
            setPreview(null);
            setResult(
              `${r.created} ${r.created === 1 ? "account" : "accounts"} created${r.linked ? `, ${r.linked} existing linked` : ""}${r.skipped.length ? `, ${r.skipped.length} skipped` : ""}. Each person signs in with their work e-mail and the starting password.`,
            );
            s.reload();
            onChanged();
          }}
        >
          <p>
            {preview.created} new {preview.created === 1 ? "account" : "accounts"} with the starting password and the Employee role
            {preview.linked ? `, and ${preview.linked} existing ${preview.linked === 1 ? "account" : "accounts"} with the same work e-mail linked to their records` : ""}. No e-mail is sent.
          </p>
          {preview.skipped.length > 0 ? (
            <>
              <p>Not given an account:</p>
              <ul>
                {preview.skipped.slice(0, 20).map((x) => (
                  <li key={x.employeeNo}>
                    {x.name} ({x.employeeNo}): {SKIP_REASON[x.reason] ?? x.reason}
                  </li>
                ))}
                {preview.skipped.length > 20 ? <li>and {preview.skipped.length - 20} more</li> : null}
              </ul>
            </>
          ) : null}
        </Confirm>
      ) : null}
    </Card>
  );
}

const COPY: Record<Exclude<Action, "roles">, { title: string; confirm: string; body: (n: string) => string; path: string; done: string }> = {
  disable: { title: "Disable this account?", confirm: "Disable account", body: (n) => `${n} will be signed out everywhere at once and will not be able to sign in. Their seat is freed. This cannot be undone from this screen.`, path: "disable", done: "Account disabled." },
  sessions: { title: "End all sessions?", confirm: "End sessions", body: (n) => `${n} will be signed out of every device now. They can sign in again with their password.`, path: "revoke-sessions", done: "Sessions ended." },
  mfa: { title: "Reset two-step verification?", confirm: "Reset two-step verification", body: (n) => `${n}'s authenticator is removed and every session ends. They must set up two-step verification again when they next sign in.`, path: "reset-mfa", done: "Two-step verification reset." },
  password: { title: "Reset password?", confirm: "Reset password", body: (n) => `${n}'s password stops working now and every session ends. A one-time link to choose a new one is e-mailed to them; it is not shown here.`, path: "reset-password", done: "Reset link e-mailed" },
  resend: { title: "Send the invitation again?", confirm: "Send invitation", body: (n) => `${n} has not set a password yet. A new link is e-mailed to them and the old one stops working.`, path: "resend-invitation", done: "Invitation e-mailed" },
  starting: {
    title: "Give the starting password?",
    confirm: "Give starting password",
    body: (n) => `${n}'s password is replaced by the company's starting password and every session ends. Tell them to sign in with their work e-mail and the starting password; they must choose their own at once. It works for 14 days. No e-mail is sent.`,
    path: "starting-password",
    done: "Starting password given",
  },
  enable: { title: "Enable this account?", confirm: "Enable account", body: (n) => `${n} will be able to sign in again with their old password (or, if they never set one, after a new invitation). Their old sessions stay ended. Only an owner can do this, and it is recorded in the audit log.`, path: "enable", done: "Account enabled" },
};

function AccountAction({ user, action, onClose, onDone }: { user: UserRow; action: Exclude<Action, "roles">; onClose: () => void; onDone: (message: string, problem?: string) => void }) {
  const c = COPY[action];
  const act = useAction();
  return (
    <Confirm
      title={c.title}
      confirmLabel={c.confirm}
      busy={act.busy}
      error={act.error}
      onCancel={onClose}
      onConfirm={async () => {
        const r = await act.run(() => request<{ emailed?: boolean }>("POST", `/v1/users/${user.id}/${c.path}`, {}));
        if (!r) return;
        // a link goes to the person by e-mail; if the mail did not go, say so and where to go next
        if (r.emailed === false) onDone("", `${c.done.replace(" e-mailed", "")} for ${user.displayName}, but the e-mail could not be sent. Use "Resend invitation" when the mail server is back.`);
        else if (r.emailed === true) onDone(`${c.done} to ${user.displayName}.`);
        else onDone(`${c.done} (${user.displayName}).`);
      }}
    >
      <p>{c.body(user.displayName)}</p>
    </Confirm>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Activation: the page an invitation or password-reset link opens (no sign-in needed)
// ---------------------------------------------------------------------------------------------------------------------

export function ActivatePage({ company, token }: { company: string; token: string }) {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [done, setDone] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const act = useAction();
  async function go() {
    setMismatch(false);
    if (pw !== again) {
      setMismatch(true);
      return;
    }
    const ok = await act.run(async () => {
      await request("POST", "/v1/auth/activate", { tenantSlug: company, token, password: pw });
      return true;
    });
    setPw("");
    setAgain("");
    if (ok) setDone(true);
  }
  return (
    <main id="main" className="login">
      <PageHeading>Activate your account</PageHeading>
      {done ? (
        <>
          <p role="status">Your account is ready. You can sign in now.</p>
          <a className="button primary" href="#/">
            Go to sign in
          </a>
        </>
      ) : !company || !token ? (
        <p role="alert" className="note note-error">
          This link is incomplete. Ask your administrator for a new one.
        </p>
      ) : (
        <Form label="Choose a password" onSubmit={go}>
          <p>Company: {company}. Choose a password you do not use anywhere else.</p>
          <TextField label="New password" type="password" value={pw} onChange={setPw} autoComplete="new-password" required hint="Your company sets the minimum length. A long phrase is best." />
          <TextField label="Repeat the password" type="password" value={again} onChange={setAgain} autoComplete="new-password" required error={mismatch ? "The passwords do not match." : null} />
          <ErrorNote error={act.error} />
          <button type="submit" className="primary" disabled={act.busy || !pw || !again}>
            {act.busy ? "Saving…" : "Activate account"}
          </button>
        </Form>
      )}
    </main>
  );
}
