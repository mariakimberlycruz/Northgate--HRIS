import { useEffect, useMemo, useState } from "react";
import { logout, onSession, request, resume, type Me, type Task } from "./api";
import { BrandMark, Icon } from "./icons";
import { CertificatesPage } from "./certificates";
import { parseHash } from "./kit";
import { DirectoryPage, HomePage, LeavePage, LoginPage, NotificationsPage, PayslipsPage, TeamPage } from "./pages";
import { anyone, can, isStaff, resolve, SECTION_LABEL, staffCan, type RouteDef, type Section } from "./routes";
import { ActivatePage } from "./staff/admin-users";
import { ApprovalsInboxPage } from "./staff/approvals";
import { OverviewPage } from "./staff/overview";
import { MyDataPage } from "./staff/privacy";
import { STAFF_ROUTES } from "./staff/routes";
import { CommandPalette } from "./palette";
import { applyTheme, type Theme } from "./theme";
import { TimeClockPage } from "./time";
import { ErrorNote, Loading, messageOf } from "./ui";

// The shell, in the UI concept's layout: a skip link, a header (company and screen, the "rules unverified" badge, search, status, theme,
// who is signed in), the main navigation as a rail of icons down the left (a strip under the header on a phone), and one main region.
// Routes are hash routes, so every screen has an address a person can bookmark or reload. The menu shows only what the person's
// permissions suggest they can use; the API is what actually decides.

const approverGate = (m: Me) => m.isManager || staffCan("leave.manage", "attendance.manage", "workflow.manage")(m);
const ESS_ROUTES: RouteDef[] = [
  { pattern: "/", label: "Home", section: "ess", menu: true, gate: anyone, render: ({ me }) => (isStaff(me) ? <OverviewPage me={me} /> : <HomePage me={me} />) },
  { pattern: "/home", label: "My home", section: "ess", menu: true, gate: (m) => isStaff(m) && m.employee !== null, render: ({ me }) => <HomePage me={me} /> },
  { pattern: "/time", label: "Time clock", section: "ess", menu: true, gate: (m) => m.employee !== null && can("attendance.punch", "attendance.request")(m), render: ({ me }) => <TimeClockPage me={me} /> },
  { pattern: "/leave", label: "Leave", section: "ess", menu: true, gate: can("leave.request"), render: ({ me, query }) => <LeavePage me={me} initialType={query.get("type") ?? undefined} /> },
  { pattern: "/approvals", label: "Approvals", section: "ess", menu: true, gate: approverGate, render: ({ query }) => <ApprovalsInboxPage instance={query.get("instance")} /> },
  { pattern: "/payslips", label: "Payslips", section: "ess", menu: true, gate: can("payslip.read"), render: () => <PayslipsPage /> },
  { pattern: "/certificates", label: "Certificates", section: "ess", menu: true, gate: (m) => m.employee !== null && can("coe.request")(m), render: ({ me }) => <CertificatesPage me={me} /> },
  { pattern: "/team", label: "My team", section: "ess", menu: true, gate: (m) => m.isManager, render: ({ me }) => <TeamPage me={me} /> },
  { pattern: "/directory", label: "Directory", section: "ess", menu: true, gate: can("directory.read"), render: ({ query }) => <DirectoryPage initial={query.get("q") ?? ""} /> },
  { pattern: "/notifications", label: "Notifications", section: "ess", menu: true, gate: anyone, render: () => <NotificationsPage /> },
  { pattern: "/my-data", label: "My data", section: "ess", menu: true, gate: (m) => m.employee !== null, render: () => <MyDataPage /> },
];
export const ALL_ROUTES: RouteDef[] = [...ESS_ROUTES, ...STAFF_ROUTES];
const STAFF_SECTIONS: Section[] = ["people", "time", "payroll", "admin"];
const ICON: Record<string, string> = { "/": "grid", "/home": "home", "/time": "clock", "/leave": "leave", "/approvals": "approvals", "/payslips": "payslips", "/certificates": "directory", "/team": "team", "/directory": "directory", "/notifications": "bell", "/my-data": "shield", people: "people", time: "time", payroll: "payroll", admin: "admin" };
const initialsOf = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");

export function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [hash, setHash] = useState(window.location.hash);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset["theme"] === "dark" ? "dark" : "light"));
  const [searching, setSearching] = useState(false);
  const [queue, setQueue] = useState<number | null>(null);
  const [queueOk, setQueueOk] = useState<boolean | null>(null);
  const [unverified, setUnverified] = useState<string[] | null | undefined>(undefined);

  useEffect(() => onSession(setSignedIn), []);
  useEffect(() => {
    void resume().then((ok) => setSignedIn(ok));
  }, []);
  useEffect(() => {
    const f = () => {
      setHash(window.location.hash);
      setSearching(false);
    };
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  // Ctrl+K (or Cmd+K) opens the search, as in the concept
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && signedIn) {
        e.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [signedIn]);
  useEffect(() => {
    if (!signedIn) {
      setMe(null);
      return;
    }
    request<Me>("GET", "/v1/me").then(setMe, (e: unknown) => setError(messageOf(e)));
  }, [signedIn]);
  // the header's status: how many approvals wait, and whether a statutory rule in use is unverified (each only for those who may see it)
  useEffect(() => {
    if (!me || !approverGate(me)) return;
    request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks").then(
      (r) => { setQueue(r.tasks.length); setQueueOk(true); },
      () => setQueueOk(false),
    );
  }, [me, hash]);
  useEffect(() => {
    if (!me || !staffCan("payroll.read")(me)) return;
    request<{ unverified: string[] }>("GET", "/v1/payroll/rules-status").then((r) => setUnverified(r.unverified), () => setUnverified(null));
  }, [me]);

  const { path, query } = useMemo(() => parseHash(), [hash]);
  const hit = resolve(ALL_ROUTES, path) ?? { def: ESS_ROUTES[0]!, params: {} };
  const allowed = me ? hit.def.gate(me) : true;
  const current = hit.def;
  const labelOf = (r: RouteDef) => (r.pattern === "/" && me && isStaff(me) ? "Overview" : r.label);
  useEffect(() => {
    document.title = signedIn ? `${labelOf(current)} · Northgate HRIS` : "Sign in · Northgate HRIS";
  }, [current, signedIn, me]);

  if (signedIn === null) return <Loading what="your session" />;
  if (!signedIn) return path === "/activate" ? <ActivatePage company={query.get("company") ?? ""} token={query.get("token") ?? ""} /> : <LoginPage />;

  const menu = (section: Section) => (me ? ALL_ROUTES.filter((r) => r.section === section && r.menu && r.gate(me)) : []);
  const staffLinks = STAFF_SECTIONS.map((s) => ({ section: s, first: menu(s)[0] })).filter((x) => x.first);
  const sub = current.section !== "ess" ? menu(current.section) : [];
  const subCurrent = [...sub].filter((r) => current.pattern === r.pattern || current.pattern.startsWith(`${r.pattern}/`)).sort((x, y) => y.pattern.length - x.pattern.length)[0];
  let company = "";
  try {
    company = localStorage.getItem("ng.company") ?? "";
  } catch {
    /* optional */
  }
  const name = me?.displayName ?? me?.email ?? "";
  const switchTheme = () => {
    const t: Theme = theme === "dark" ? "light" : "dark";
    applyTheme(t);
    setTheme(t);
  };

  return (
    <>
      <a className="skip" href="#main">
        Skip to main content
      </a>
      <div className="shell">
        <header className="bar">
          <a className="brand" href="#/" aria-label="Northgate HRIS home">
            <BrandMark />
          </a>
          <span className="crumbs">
            {company || "northgate"} / <strong>{labelOf(current).toLowerCase()}</strong>
          </span>
          {unverified === null || (unverified && unverified.length > 0) ? <span className="env">{unverified === null ? "dev · rules not checked" : "dev · rules unverified"}</span> : null}
          <div className="tools">
            <button type="button" className="searchbox small" onClick={() => setSearching(true)}>
              <Icon name="search" />
              <span className="search-text">Search or run a command</span>
              <kbd aria-hidden="true">Ctrl K</kbd>
            </button>
            <ul className="dots" aria-label="System status">
              <li>
                <span className={`dot ${me ? "on" : ""}`} aria-hidden="true" />
                api<span className="sr-only">{me ? " working" : " not checked"}</span>
              </li>
              {me && approverGate(me) ? (
                <li>
                  <span className={`dot ${queueOk ? "on" : queueOk === false ? "off" : ""}`} aria-hidden="true" />
                  queue<span className="sr-only">{queueOk ? " working" : queueOk === false ? " not reachable" : " not checked"}</span>
                </li>
              ) : null}
            </ul>
            <button type="button" className="small" onClick={switchTheme} aria-label={theme === "dark" ? "Light theme" : "Dark theme"}>
              <Icon name={theme === "dark" ? "sun" : "moon"} />
              <span className="theme-text">{theme === "dark" ? "Light" : "Dark"}</span>
            </button>
            <span className="avatar" aria-hidden="true">
              {initialsOf(name) || "?"}
            </span>
            <span className="who">{me?.displayName ?? ""}</span>
            <button type="button" className="small" onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        </header>
        <nav aria-label="Main" className="nav">
          <ul>
            {me
              ? [
                  ...menu("ess").map((r) => ({ key: r.pattern, href: r.pattern, label: labelOf(r), icon: ICON[r.pattern] ?? "grid", active: current.section === "ess" && r.pattern === current.pattern, count: r.pattern === "/approvals" ? queue : null })),
                  ...staffLinks.map((x) => ({ key: x.section, href: x.first!.pattern, label: SECTION_LABEL[x.section], icon: ICON[x.section] ?? "grid", active: current.section === x.section, count: null })),
                ].map((i) => (
                  <li key={i.key}>
                    <a href={`#${i.href}`} aria-current={i.active ? "page" : undefined}>
                      <Icon name={i.icon} />
                      {i.label}
                      {i.count ? (
                        <span className="count">
                          {i.count}
                          <span className="sr-only"> waiting</span>
                        </span>
                      ) : null}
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
      </div>
      {searching && me ? <CommandPalette me={me} routes={ALL_ROUTES.filter((r) => r.menu && r.gate(me))} labelOf={labelOf} onClose={() => setSearching(false)} /> : null}
    </>
  );
}
