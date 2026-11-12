import { useEffect, useState } from "react";
import { logout, onSession, request, resume, type Me } from "./api";
import { ApprovalsPage, DirectoryPage, HomePage, LeavePage, LoginPage, NotificationsPage, PayslipsPage, TeamPage } from "./pages";
import { ErrorNote, Loading, messageOf } from "./ui";

// The self-service shell: a skip link, a header with the signed-in person, a navigation landmark and one main region. Routes are
// hash routes (no router library), so every screen has an address a person can bookmark or reload.

const ROUTES = [
  { path: "/", label: "Home", show: () => true },
  { path: "/leave", label: "Leave", show: (m: Me) => m.permissions.includes("leave.request") },
  { path: "/approvals", label: "Approvals", show: (m: Me) => m.isManager },
  { path: "/payslips", label: "Payslips", show: (m: Me) => m.permissions.includes("payslip.read") },
  { path: "/team", label: "My team", show: (m: Me) => m.isManager },
  { path: "/directory", label: "Directory", show: (m: Me) => m.permissions.includes("directory.read") },
  { path: "/notifications", label: "Notifications", show: () => true },
] as const;

const routeOf = (): string => (window.location.hash.replace(/^#/, "") || "/").split("?")[0]!;

export function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [route, setRoute] = useState(routeOf());
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => onSession(setSignedIn), []);
  useEffect(() => {
    void resume().then((ok) => setSignedIn(ok));
  }, []);
  useEffect(() => {
    const f = () => setRoute(routeOf());
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  useEffect(() => {
    if (!signedIn) {
      setMe(null);
      return;
    }
    request<Me>("GET", "/v1/me").then(setMe, (e: unknown) => setError(messageOf(e)));
  }, [signedIn]);

  const current = ROUTES.find((r) => r.path === route) ?? ROUTES[0];
  useEffect(() => {
    document.title = signedIn ? `${current.label} · Northgate HRIS` : "Sign in · Northgate HRIS";
  }, [current, signedIn]);

  if (signedIn === null) return <Loading what="your session" />;
  if (!signedIn) return <LoginPage />;

  return (
    <>
      <a className="skip" href="#main">
        Skip to main content
      </a>
      <header className="bar">
        <span className="brand">Northgate HRIS</span>
        <span className="who">{me?.displayName ?? ""}</span>
        <button type="button" onClick={() => void logout()}>
          Sign out
        </button>
      </header>
      <nav aria-label="Main" className="nav">
        <ul>
          {me
            ? ROUTES.filter((r) => r.show(me)).map((r) => (
                <li key={r.path}>
                  <a href={`#${r.path}`} aria-current={r.path === current.path ? "page" : undefined}>
                    {r.label}
                  </a>
                </li>
              ))
            : null}
        </ul>
      </nav>
      <main id="main" tabIndex={-1}>
        <ErrorNote error={error} />
        {!me ? (
          <Loading what="your details" />
        ) : current.path === "/leave" ? (
          <LeavePage me={me} />
        ) : current.path === "/approvals" ? (
          <ApprovalsPage />
        ) : current.path === "/payslips" ? (
          <PayslipsPage />
        ) : current.path === "/team" ? (
          <TeamPage />
        ) : current.path === "/directory" ? (
          <DirectoryPage />
        ) : current.path === "/notifications" ? (
          <NotificationsPage />
        ) : (
          <HomePage me={me} />
        )}
      </main>
    </>
  );
}
