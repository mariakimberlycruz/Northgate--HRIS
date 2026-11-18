// DEVELOPMENT ONLY. One-click sign-in as a person of the fake demo company (apps/api/src/demo.ts).
// It is rendered only when the app runs on the Vite dev server (import.meta.env.DEV) AND a demo password is set in apps/web/.env.local
// (VITE_DEMO_PASSWORD, git-ignored). A production build replaces import.meta.env.DEV with false, so this module is dropped from the
// bundle; csp.test.ts builds the real bundle and checks that it is. It changes nothing on the server: the normal sign-in call is made
// with the demo password, and two-step verification is still asked for where the role requires it.

export const DEMO_PEOPLE: Array<{ email: string; name: string; role: string }> = [
  { email: "ana.reyes@acme-demo.test", name: "Ana Reyes", role: "Employee" },
  { email: "ben.aquino@acme-demo.test", name: "Ben Aquino", role: "Manager" },
  { email: "liza.ramos@acme-demo.test", name: "Liza Ramos", role: "HR admin" },
  { email: "paolo.cruz@acme-demo.test", name: "Paolo Cruz", role: "Payroll officer" },
  { email: "grace.villanueva@acme-demo.test", name: "Grace Villanueva", role: "Payroll approver" },
  { email: "rina.bautista@acme-demo.test", name: "Rina Bautista", role: "Privacy officer" },
  { email: "owner@acme-demo.test", name: "Olivia Santos", role: "Owner" },
];

export function DevSignIn({ busy, onPick }: { busy: boolean; onPick: (email: string) => void }) {
  return (
    <section className="dev-signin" aria-labelledby="dev-signin-h">
      <h2 id="dev-signin-h">Developer sign-in (demo data only)</h2>
      <p className="hint">Shown only on the development server. Staff roles still ask for their two-step code.</p>
      <div className="dev-signin-list">
        {DEMO_PEOPLE.map((p) => (
          <button key={p.email} type="button" className="small" disabled={busy} onClick={() => onPick(p.email)}>
            {p.name} · {p.role}
          </button>
        ))}
      </div>
    </section>
  );
}
