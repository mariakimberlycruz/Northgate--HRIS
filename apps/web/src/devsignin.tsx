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
  { email: "marco.dizon@acme-demo.test", name: "Marco Dizon", role: "IT / Device Admin" },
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

/**
 * DEVELOPMENT ONLY. The current two-step code for a demo staff account whose authenticator key is in apps/web/.env.local
 * (VITE_DEMO_TOTP_KEYS="owner@acme-demo.test=KEY;liza.ramos@acme-demo.test=KEY", git-ignored), computed like an authenticator app
 * (RFC 6238: SHA-1, 30 s, 6 digits) with the browser's own crypto. Null when there is no key for that person, or no crypto (an
 * http:// page that is not localhost). The server still checks the code exactly as it checks a phone's.
 */
export async function demoCode(email: string): Promise<{ code: string; msLeft: number } | null> {
  const raw = String(import.meta.env["VITE_DEMO_TOTP_KEYS"] ?? "");
  const entry = raw.split(";").map((p) => p.trim().split("=")).find(([e]) => e?.toLowerCase() === email.toLowerCase());
  const key = entry?.[1]?.replace(/[\s=-]/g, "").toUpperCase();
  if (!key || !globalThis.crypto?.subtle) return null;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of key) {
    const v = alphabet.indexOf(ch);
    if (v < 0) return null;
    bits += v.toString(2).padStart(5, "0");
  }
  const secret = new Uint8Array(Math.floor(bits.length / 8)).map((_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2));
  const now = Date.now();
  const step = Math.floor(now / 30_000);
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setUint32(4, step);
  const k = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, counter));
  const o = mac[mac.length - 1]! & 0x0f;
  const n = (((mac[o]! & 0x7f) << 24) | (mac[o + 1]! << 16) | (mac[o + 2]! << 8) | mac[o + 3]!) % 1_000_000;
  return { code: String(n).padStart(6, "0"), msLeft: (step + 1) * 30_000 - now };
}
