import { Button, Card, RowWrap, T } from "../ui/kit";

// DEVELOPMENT ONLY. One-click sign-in as a person of the fake demo company (apps/api/src/demo.ts), same as apps/web/src/devsignin.tsx.
// Shown only in a development bundle (__DEV__, Expo Go / `expo start`) AND when apps/mobile/.env.local sets EXPO_PUBLIC_DEMO_PASSWORD
// (git-ignored). A release build has __DEV__ false, so the branch that renders it is removed. The normal sign-in call is made; staff
// roles are still asked for their two-step code.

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
    <Card title="Developer sign-in (demo data only)" accent="warn">
      <T v="small">Shown only in development builds. Staff roles still ask for their two-step code.</T>
      <RowWrap gap={8}>
        {DEMO_PEOPLE.map((p) => (
          <Button key={p.email} small label={`${p.name} · ${p.role}`} disabled={busy} onPress={() => onPick(p.email)} />
        ))}
      </RowWrap>
    </Card>
  );
}
