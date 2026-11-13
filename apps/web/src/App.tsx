import { useEffect, useMemo, useState } from "react";
import { logout, onSession, request, resume, type Me } from "./api";
import { parseHash } from "./kit";
import { DirectoryPage, HomePage, LeavePage, LoginPage, NotificationsPage, PayslipsPage, TeamPage } from "./pages";
import { anyone, can, resolve, SECTION_LABEL, staffCan, type RouteDef, type Section } from "./routes";
import { ActivatePage } from "./staff/admin-users";
import { ApprovalsInboxPage } from "./staff/approvals";
import { MyDataPage } from "./staff/privacy";
import { STAFF_ROUTES } from "./staff/routes";
import { ErrorNote, Loading, messageOf } from "./ui";

// The shell: a skip link, a header with the signed-in person, a navigation landmark and one main region. Routes are hash routes (no
// router library), so every screen has an address a person can bookmark or reload. The menu shows only what the person's permissions
// suggest they can use; the API is what actually decides.

const ESS_ROUTES: RouteDef[] = [
  { pattern: "/", label: "Home", section: "ess", menu: true, gate: anyone, render: ({ me }) => <HomePage me={me} /> },
  { pattern: "/leave", label: "Leave", section: "ess", menu: true, gate: can("leave.request"), render: ({ me }) => <LeavePage me={me} /> },
  { pattern: "/approvals", label: "Approvals", section: "ess", menu: true, gate: (m) => m.isManager || staffCan("leave.manage", "attendance.manage", "workflow.manage")(m), render: () => <ApprovalsInboxPage /> },
  { pattern: "/payslips", label: "Payslips", section: "ess", menu: true, gate: can("payslip.read"), render: () => <PayslipsPage /> },
  { pattern: "/team", label: "My team", section: "ess", menu: true, gate: (m) => m.isManager, render: () => <TeamPage /> },
  { pattern: "/directory", label: "Directory", section: "ess", menu: true, gate: can("directory.read"), render: () => <DirectoryPage /> },
  { pattern: "/notifications", label: "Notifications", section: "ess", menu: true, gate: anyone, render: () => <NotificationsPage /> },
  { pattern: "/my-data", label: "My data", section: "ess", menu: true, gate: (m) => m.employee !== null, render: () => <MyDataPage /> },
];
const ALL_ROUTES: RouteDef[] = [...ESS_ROUTES, ...STAFF_ROUTES];
const STAFF_SECTIONS: Section[] = ["people", "time", "payroll", "admin"];

export function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [hash, setHash] = useState(window.location.hash);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => onSession(setSignedIn), []);
  useEffect(() => {
    void resume().then((ok) => setSignedIn(ok));
  }, []);
  useEffect(() => {
    const f = () => setHash(window.location.hash);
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

  const { path, query } = useMemo(() => parseHash(), [hash]);
  const hit = resolve(ALL_ROUTES, path) ?? { def: ESS_ROUTES[0]!, params: {} };
  const allowed = me ? hit.def.gate(me) : true;
  const current = hit.def;
  useEffect(() => {
    document.title = signedIn ? `${current.label} · Northgate HRIS` : "Sign in · Northgate HRIS";
  }, [current, signedIn]);

  if (signedIn === null) return <Loading what="your session" />;
  if (!signedIn) return path === "/activate" ? <ActivatePage company={query.get("company") ?? ""} token={query.get("token") ?? ""} /> : <LoginPage />;

  const menu = (section: Section) => (me ? ALL_ROUTES.filter((r) => r.section === section && r.menu && r.gate(me)) : []);
  const staffLinks = STAFF_SECTIONS.map((s) => ({ section: s, first: menu(s)[0] })).filter((x) => x.first);
  const sub = current.section !== "ess" ? menu(current.section) : [];
  // the most specific menu entry that the current screen is, or sits under (so an employee's profile is under People)
  const subCurrent = [...sub].filter((r) => current.pattern === r.pattern || current.pattern.startsWith(`${r.pattern}/`)).sort((x, y) => y.pattern.length - x.pattern.length)[0];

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
            ? [
                ...menu("ess").map((r) => ({ key: r.pattern, href: r.pattern, label: r.label, active: current.section === "ess" && r.pattern === current.pattern })),
                ...staffLinks.map((x) => ({ key: x.section, href: x.first!.pattern, label: SECTION_LABEL[x.section], active: current.section === x.section })),
              ].map((i) => (
                <li key={i.key}>
                  <a href={`#${i.href}`} aria-current={i.active ? "page" : undefined}>
                    {i.label}
                  </a>
                </li>
              ))
            : null}
        </ul>
      </nav>
      {sub.length > 1 ? (
        <nav aria-label={`${SECTION_LABEL[current.section]} screens`} className="nav subnav-bar">
          <ul>
            {sub.map((r) => (
              <li key={r.pattern}>
                <a href={`#${r.pattern}`} aria-current={r === subCurrent ? "page" : undefined}>
                  {r.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
      <main id="main" tabIndex={-1}>
        <ErrorNote error={error} />
        {!me ? (
          <Loading what="your details" />
        ) : !allowed ? (
          <p role="alert" className="note note-error">
            You do not have access to this screen.
          </p>
        ) : (
          current.render({ me, params: hit.params, query })
        )}
      </main>
    </>
  );
}
