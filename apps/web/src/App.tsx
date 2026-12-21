import { useEffect, useMemo, useRef, useState } from "react";
import { AnnouncementBar } from "./announcebar";
import { BirthdayToasts } from "./birthday";
import { HelpFloat } from "./help-float";
import { logout, onSession, request, resume, type Me, type Task } from "./api";
import { BrandMark, Icon } from "./icons";
import { CertificatesPage } from "./certificates";
import { MyKpiPage, TeamKpiPage } from "./kpi";
import { parseHash } from "./kit";
import { DirectoryPage, HomePage, LeavePage, LoginPage, NotificationsPage, PayslipsPage, TeamPage } from "./pages";
import { anyone, can, isStaff, resolve, SECTION_LABEL, staffCan, type RouteDef, type Section } from "./routes";
import { ActivatePage } from "./staff/admin-users";
import { ApprovalsInboxPage } from "./staff/approvals";
import { OverviewPage } from "./staff/overview";
import { MyDataPage } from "./staff/privacy";
import { STAFF_ROUTES } from "./staff/routes";
import { NotificationBell } from "./notifybell";
import { CalendarButton } from "./mycalendar";
import { CommandPalette } from "./palette";
import { applyTheme, type Theme } from "./theme";
import { HelpPage } from "./help";
import { TimeClockPage } from "./time";
import { ErrorNote, Loading, messageOf } from "./ui";

// The shell, in concept 03 "Adaptive Split" (chosen 2026-11-18, the phone app's design): a skip link; a dark side menu grouped by section
// (My work, then the staff sections) that folds to an icon rail; a top bar (section and screen, the "rules unverified" badge, search,
// notifications, theme, who is signed in); the section's screens as tabs; one main region; on a phone, bottom tabs. Routes are hash routes,
// so every screen has an address a person can bookmark or reload. The menu shows only what the person's permissions suggest they can use;
// the API is what actually decides.

const approverGate = (m: Me) => m.isManager || staffCan("leave.manage", "attendance.manage", "workflow.manage")(m);
const ESS_ROUTES: RouteDef[] = [
  { pattern: "/", label: "Home", section: "ess", menu: true, gate: anyone, render: ({ me }) => (isStaff(me) ? <OverviewPage me={me} /> : <HomePage me={me} />) },
  { pattern: "/home", label: "My home", section: "ess", menu: true, gate: (m) => isStaff(m) && m.employee !== null, render: ({ me }) => <HomePage me={me} /> },
  { pattern: "/time", label: "Time clock", section: "ess", menu: true, gate: (m) => m.employee !== null && can("attendance.punch", "attendance.request")(m), render: ({ me }) => <TimeClockPage me={me} /> },
  // "Requests" (D226, was "Leave"): file and follow every kind of request; #/leave stays its address so older links keep working
  { pattern: "/leave", label: "Requests", section: "ess", menu: true, gate: (m) => m.employee !== null && can("leave.request", "attendance.request")(m), render: ({ me, query }) => <LeavePage me={me} initialType={query.get("type") ?? undefined} /> },
  { pattern: "/requests", label: "Requests", section: "ess", menu: false, gate: (m) => m.employee !== null && can("leave.request", "attendance.request")(m), render: ({ me, query }) => <LeavePage me={me} initialType={query.get("type") ?? undefined} /> },
  { pattern: "/approvals", label: "Approvals", section: "ess", menu: true, gate: approverGate, render: ({ query }) => <ApprovalsInboxPage instance={query.get("instance")} /> },
  { pattern: "/payslips", label: "Payslips", section: "ess", menu: true, gate: can("payslip.read"), render: () => <PayslipsPage /> },
  { pattern: "/certificates", label: "Certificates", section: "ess", menu: true, gate: (m) => m.employee !== null && can("coe.request")(m), render: ({ me }) => <CertificatesPage me={me} /> },
  { pattern: "/kpi", label: "My KPIs", section: "ess", menu: true, gate: (m) => m.employee !== null && can("performance.self")(m), render: ({ me }) => <MyKpiPage me={me} /> },
  { pattern: "/kpi/team", label: "Team KPIs", section: "ess", menu: true, gate: (m) => m.isManager && can("performance.review")(m), render: ({ query }) => <TeamKpiPage initial={query.get("scorecard")} /> },
  { pattern: "/team", label: "My team", section: "ess", menu: true, gate: (m) => m.isManager, render: ({ me }) => <TeamPage me={me} /> },
  { pattern: "/directory", label: "Directory", section: "ess", menu: true, gate: can("directory.read"), render: ({ query }) => <DirectoryPage initial={query.get("q") ?? ""} /> },
  { pattern: "/notifications", label: "Notifications", section: "ess", menu: false, gate: anyone, render: () => <NotificationsPage /> },
  // the Help hub: manual, video, process diagrams and the quick-answer chat (D346); opened from the "?" in the top bar, not the menu
  { pattern: "/help", label: "Help", section: "ess", menu: false, gate: anyone, render: ({ me, query }) => <HelpPage me={me} query={query} /> },
  { pattern: "/my-data", label: "My data", section: "ess", menu: true, gate: (m) => m.employee !== null, render: () => <MyDataPage /> },
];
export const ALL_ROUTES: RouteDef[] = [...ESS_ROUTES, ...STAFF_ROUTES];
const STAFF_SECTIONS: Section[] = ["people", "time", "payroll", "admin"];
const ICON: Record<string, string> = { "/": "grid", "/home": "home", "/time": "clock", "/leave": "edit", "/approvals": "inbox", "/payslips": "payslips", "/certificates": "award", "/kpi": "chart", "/kpi/team": "people", "/team": "team", "/directory": "directory", "/notifications": "bell", "/my-data": "shield", people: "people", time: "time", payroll: "wallet", admin: "admin" };
// the side menu's groups, as in the concept (Workspace / Payroll / Admin), after the person's own screens
const GROUPS: Array<{ label: string; sections: Section[] }> = [
  { label: "Workspace", sections: ["people", "time"] },
  { label: "Payroll", sections: ["payroll"] },
  { label: "Admin", sections: ["admin"] },
];
const ROLE_LABEL: Record<string, string> = { owner: "Owner", hr_admin: "HR admin", payroll_officer: "Payroll officer", payroll_approver: "Payroll approver", auditor: "Auditor", data_protection_officer: "Privacy officer", payroll_specialist: "Payroll specialist", platform_super_admin: "Platform admin", platform_support: "Support engineer", manager: "Manager", employee: "Employee", it_device_admin: "IT / Device Admin", payroll_rule_signoff: "Payroll rules sign-off" };
const initialsOf = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");

export function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [hash, setHash] = useState(window.location.hash);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset["theme"] === "dark" ? "dark" : "light"));
  const [searching, setSearching] = useState(false);
  const [queue, setQueue] = useState<number | null>(null);
  const [unverified, setUnverified] = useState<string[] | null | undefined>(undefined);
  // the side menu on a wide screen: icons with their names (the default, as in the concept) or icons only; remembered in this browser only
  const [navWide, setNavWide] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ng.nav") !== "narrow";
    } catch {
      return true;
    }
  });
  const toggleNav = () => {
    const next = !navWide;
    setNavWide(next);
    try {
      localStorage.setItem("ng.nav", next ? "wide" : "narrow");
    } catch {
      /* optional */
    }
  };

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
  // the menu's count of approvals waiting, and the top bar's badge: whether a statutory rule in use is unverified (each only for those who may see it)
  useEffect(() => {
    if (!me || !approverGate(me)) return;
    request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks").then(
      (r) => setQueue(r.tasks.length),
      () => setQueue(null),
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
  // a person whose only screen in Time and leave is Biometric devices (the IT / Device Admin role) sees that group named for what it is
  const sectionLabel = (section: Section): string => {
    if (section !== "time") return SECTION_LABEL[section];
    const own = menu("time");
    return own.length === 1 && own[0]!.pattern === "/attendance/devices" ? "Biometric setup" : SECTION_LABEL[section];
  };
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

  type Item = { key: string; href: string; label: string; icon: string; active: boolean; count: number | null };
  const essItems: Item[] = me ? menu("ess").map((r) => ({ key: r.pattern, href: r.pattern, label: labelOf(r), icon: ICON[r.pattern] ?? "grid", active: current.section === "ess" && r.pattern === current.pattern, count: r.pattern === "/approvals" ? queue : null })) : [];
  const staffItem = (x: { section: Section; first: RouteDef | undefined }): Item => ({ key: x.section, href: x.first!.pattern, label: sectionLabel(x.section), icon: ICON[x.section] ?? "grid", active: current.section === x.section, count: null });
  const groups = [
    { label: "My work", items: essItems },
    ...GROUPS.map((g) => ({ label: g.label, items: staffLinks.filter((x) => g.sections.includes(x.section)).map(staffItem) })),
  ].filter((g) => g.items.length > 0);
  // the phone's four tabs, as in the concept: Overview, Approvals, People, Payroll first, then the person's own screens
  const TAB_ORDER = ["/", "/approvals", "people", "payroll", "/time", "/leave", "/payslips", "/directory"];
  const flat = groups.flatMap((g) => g.items);
  const rank = (i: Item) => (TAB_ORDER.indexOf(i.key) < 0 ? TAB_ORDER.length : TAB_ORDER.indexOf(i.key));
  const tabs = [...flat].sort((x, y) => rank(x) - rank(y)).slice(0, 4);
  const rulesBadge = unverified === null || (unverified !== undefined && unverified.length > 0);
  const roleLabel = me ? (ROLE_LABEL[me.roles.find((r) => ROLE_LABEL[r]) ?? ""] ?? "") : "";
  const subtitle = me?.employee?.position ?? roleLabel;
  // Every staff section's screens sit under its menu item when the side menu is wide, instead of the bar across the top; a narrow menu
  // (collapsed, or a smaller screen) keeps the bar instead (D224)
  const inSide = STAFF_SECTIONS.includes(current.section) && sub.length > 1;
  const navLink = (i: Item) => {
    const open = inSide && i.key === current.section;
    return (
      <div key={i.key} className="nv-w">
        <a className="nv" href={`#${i.href}`} aria-current={i.active ? (open ? "true" : "page") : undefined} title={i.label}>
          <Icon name={i.icon} />
          <span className="nv-l">{i.label}</span>
          {i.count ? (
            <span className="nv-c">
              {i.count}
              <span className="sr-only"> waiting</span>
            </span>
          ) : null}
        </a>
        {open ? (
          <ul className="nv-sub" aria-label={`${sectionLabel(current.section)} screens`}>
            {sub.map((r) => (
              <li key={r.pattern}>
                <a className="nv-s" href={`#${r.pattern}`} aria-current={r === subCurrent ? "page" : undefined}>
                  {r.label}
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <a className="skip" href="#main">
        Skip to main content
      </a>
      <div className={`shell${navWide ? " nav-wide" : ""}`}>
        <aside className="side">
          <div className="side-top">
            <a className="logo" href="#/" aria-label="Northgate HRIS home">
              <BrandMark />
            </a>
            <div className="tenant">
              <span className="tenant-n">{company || "Northgate HRIS"}</span>
              <span className="tenant-s">{company ? "Northgate HRIS" : "People and payroll"}</span>
            </div>
          </div>
          <nav aria-label="Main" className="side-nav" id="main-nav-list">
            {groups.map((g) => (
              <div className="nv-g" key={g.label}>
                <p className="nv-h">{g.label}</p>
                {g.items.map(navLink)}
              </div>
            ))}
          </nav>
          {/* who is signed in, Sign out and the menu toggle sit in the top bar (D298, D292) */}
        </aside>
        <div className="main">
          <header className="topbar">
            {/* collapse or expand the side menu; hidden where the menu is always an icon rail (tablet) or bottom tabs (phone) */}
            <button type="button" className="ib nav-toggle" aria-expanded={navWide} aria-controls="main-nav-list" title={navWide ? "Collapse menu" : "Expand menu"} onClick={toggleNav}>
              <Icon name="sidebar" />
              <span className="sr-only">{navWide ? "Collapse menu" : "Expand menu"}</span>
            </button>
            <div className="crumbs">
              {/* the section crumb goes back to the section's first screen (My work: Home) (D292) */}
              {/* ... but only when the person may open a screen there: on a refused screen it is plain text, not a dead-end link */}
              {current.section === "ess" || menu(current.section).length > 0 ? (
                <a className="crumb-t" href={`#${current.section === "ess" ? "/" : menu(current.section)[0]!.pattern}`}>
                  {current.section === "ess" ? "My work" : sectionLabel(current.section)}
                </a>
              ) : (
                <span className="crumb-t">{sectionLabel(current.section)}</span>
              )}
              <span className="crumb-s" aria-hidden="true">
                /
              </span>
              <strong>{labelOf(current)}</strong>
            </div>
            {rulesBadge ? (
              <span className="badge-rules" title="Statutory rules are not yet verified by a payroll specialist">
                <Icon name="alert" />
                <span className="badge-text">{unverified === null ? "Rules not checked" : "Rules unverified"}</span>
              </span>
            ) : null}
            <button type="button" className="search" onClick={() => setSearching(true)} aria-label="Search or run a command">
              <Icon name="search" />
              <span className="search-text">Search people, screens…</span>
              <kbd aria-hidden="true">Ctrl K</kbd>
            </button>
            {me ? <CalendarButton me={me} routeKey={hash} /> : null}
            <a className="ib help-btn" href="#/help" aria-label="Help" title="Help: guide, video, diagrams and quick answers" aria-current={current.pattern === "/help" ? "page" : undefined}>
              <Icon name="help" />
            </a>
            <NotificationBell routeKey={hash} />
            <button type="button" className="ib" onClick={switchTheme} aria-label={theme === "dark" ? "Light theme" : "Dark theme"}>
              <Icon name={theme === "dark" ? "sun" : "moon"} />
            </button>
            <div className="top-me">
              <span className="av av-side" aria-hidden="true">
                {initialsOf(name) || "?"}
              </span>
              <span className="top-me-t">
                <strong>{me?.displayName ?? name}</strong>
                <span>{subtitle}</span>
              </span>
            </div>
            <button type="button" className="ib top-out" onClick={() => void logout()} aria-label="Sign out" title="Sign out">
              <Icon name="logout" />
            </button>
          </header>
          {sub.length > 1 ? <SectionTabs label={`${sectionLabel(current.section)} screens`} side={inSide} items={sub} current={subCurrent} /> : null}
          {/* data-section lets a section carry its own look, for example the Administration pages (D230) */}
          <main id="main" tabIndex={-1} data-section={current?.section ?? "none"}>
            <ErrorNote error={error} />
            {!me ? (
              <Loading what="your details" />
            ) : !allowed ? (
              <p role="alert" className="note note-error">
                You do not have access to this screen.
              </p>
            ) : (
              <>
                {/* the newest announcement, first on every screen until dismissed (D199); Home shows them all first in its own card */}
                {current.pattern === "/home" || (current.pattern === "/" && !isStaff(me)) ? null : <AnnouncementBar route={hash} />}
                {current.render({ me, params: hit.params, query })}
                {/* birthday greetings pop up at the bottom of every screen, Home too, with fireworks for the birthday person (D217) */}
                <BirthdayToasts route={hash} />
              </>
            )}
          </main>
          {/* the floating assistant, on every screen except Help itself, which already has the chat (D352) */}
          {me && current.pattern !== "/help" ? <HelpFloat me={me} /> : null}
          {tabs.length > 0 ? (
            <nav className="tabs" aria-label="Shortcuts">
              {tabs.map((i) => (
                <a key={i.key} href={`#${i.href}`} aria-current={i.active ? "page" : undefined}>
                  <Icon name={i.icon} />
                  <span>{i.label}</span>
                  {i.count ? <span className="tab-c">{i.count}</span> : null}
                </a>
              ))}
              <button type="button" onClick={() => setSearching(true)}>
                <Icon name="menu" />
                <span>More</span>
              </button>
            </nav>
          ) : null}
        </div>
      </div>
      {searching && me ? <CommandPalette me={me} routes={ALL_ROUTES.filter((r) => r.menu && r.gate(me))} labelOf={labelOf} onClose={() => setSearching(false)} /> : null}
    </>
  );
}

/** The screens of the current section as a strip of tabs. On a narrow screen the strip scrolls sideways: the current tab is scrolled
 *  into view, and a fade at an edge shows there are more tabs that way (D287). */
function SectionTabs({ label, side, items, current }: { label: string; side: boolean; items: RouteDef[]; current: RouteDef | undefined }) {
  const ref = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const ul = ref.current;
    if (!ul) return;
    const read = () => setEdges((e) => {
      const n = { left: ul.scrollLeft > 4, right: ul.scrollLeft + ul.clientWidth < ul.scrollWidth - 4 };
      return n.left === e.left && n.right === e.right ? e : n;
    });
    const a = ul.querySelector<HTMLElement>('a[aria-current="page"]');
    if (a && (a.offsetLeft < ul.scrollLeft || a.offsetLeft + a.offsetWidth > ul.scrollLeft + ul.clientWidth)) ul.scrollLeft = a.offsetLeft - 16;
    read();
    ul.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => {
      ul.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, [current, items.length]);
  return (
    <nav aria-label={label} className={`subnav-bar${side ? " subnav-side" : ""}${edges.left ? " fade-l" : ""}${edges.right ? " fade-r" : ""}`}>
      <ul ref={ref}>
        {items.map((r) => (
          <li key={r.pattern}>
            <a href={`#${r.pattern}`} aria-current={r === current ? "page" : undefined}>
              {r.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
