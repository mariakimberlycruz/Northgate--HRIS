import { createContext, useContext, type ReactNode } from "react";
import type { Me } from "./access";
import type { ReactElement } from "react";

// The signed-in person, available to every screen.

export interface SessionValue {
  me: Me;
  company: string;
  reloadMe: () => void;
}
const Ctx = createContext<SessionValue | null>(null);
export const SessionProvider = ({ value, children }: { value: SessionValue; children: ReactNode }): ReactElement => <Ctx.Provider value={value}>{children}</Ctx.Provider>;
export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside a signed-in session");
  return v;
}
