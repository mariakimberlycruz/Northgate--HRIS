import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState, type ReactNode } from "react";
import { Image, Platform, Pressable, ScrollView, Text, View, type PressableStateCallbackType } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { approver, can, isStaff, staffCan, type Me } from "../lib/access";
import { logout, request, type DirectoryItem, type Task } from "../lib/api";
import { back, go, tab } from "../lib/nav";
import { SECTION_LABEL, table, type RouteDef, type Section } from "../lib/routeTable";
import { useSession } from "../lib/session";
import { Avatar, Badge, Item, List, Sheet, T, TextField, useDebounced, useLoad } from "./kit";
import { useRulesStatus } from "./shared";
import { useLayout, useTheme } from "./theme";

// The frame around every screen, in the "Adaptive Split" layout (concept 07). The same screens in three frames:
//  - phone (< 768 px): a header with the screen's title, and on top-level screens a bottom tab bar chosen from the person's role;
//  - tablet (768–1199 px): a dark icon rail with every screen the person may use, and a top bar;
//  - desktop / web (≥ 1200 px): the full sidebar, grouped by section exactly like the More screen and the web app's menu.
// The menu only shows what the role may use; the API checks every action again.

const LOGO = require("../../assets/brand-icon.png");
const ORDER: Section[] = ["ess", "people", "time", "payroll", "admin"];
type Icon = keyof typeof Ionicons.glyphMap;
type WebState = PressableStateCallbackType & { hovered?: boolean; focused?: boolean };

export interface TabDef {
  path: string;
  label: string;
  icon: Icon;
  badge?: "queue";
}
export function tabsFor(me: Me): TabDef[] {
  const t: TabDef[] = [];
  if (isStaff(me)) {
    t.push({ path: "/", label: "Overview", icon: "grid-outline" });
    t.push(staffCan("employee.read")(me) ? { path: "/people", label: "People", icon: "people-outline" } : { path: "/directory", label: "Directory", icon: "people-outline" });
    if (approver(me)) t.push({ path: "/approvals", label: "Approvals", icon: "checkbox-outline", badge: "queue" });
    t.push(staffCan("payroll.read")(me) ? { path: "/payroll", label: "Payroll", icon: "cash-outline" } : { path: "/time", label: "Time", icon: "time-outline" });
  } else {
    t.push({ path: "/", label: "Home", icon: "home-outline" });
    // the website's order (Home, Time clock, Requests, Payslips); someone who approves gets Approvals in place of Requests
    if (me.employee && can("attendance.punch", "attendance.request")(me)) t.push({ path: "/time", label: "Time clock", icon: "time-outline" });
    t.push(approver(me) ? { path: "/approvals", label: "Approvals", icon: "checkbox-outline", badge: "queue" } : { path: "/leave", label: "Requests", icon: "create-outline" });
    if (can("payslip.read")(me)) t.push({ path: "/payslips", label: "Payslips", icon: "receipt-outline" });
  }
  return [...t.slice(0, 4), { path: "/more", label: "More", icon: "menu-outline" }];
}

let queueCache: { at: number; n: number } | null = null;
export function useQueueCount(enabled: boolean) {
  return useLoad(async () => {
    if (!enabled) return 0;
    if (queueCache && Date.now() - queueCache.at < 15_000) return queueCache.n;
    const n = (await request<{ tasks: Task[] }>("GET", "/v1/workflows/tasks")).tasks.length;
    queueCache = { at: Date.now(), n };
    return n;
  }, [enabled]);
}
export const invalidateQueue = () => {
  queueCache = null;
  unreadCache = null;
};

/** Unread notifications, for the count on the bell (as on the website). */
let unreadCache: { at: number; n: number } | null = null;
export function useUnreadCount() {
  return useLoad(async () => {
    if (unreadCache && Date.now() - unreadCache.at < 15_000) return unreadCache.n;
    const n = (await request<{ unread: number }>("GET", "/v1/notifications?unread=true&limit=1")).unread;
    unreadCache = { at: Date.now(), n };
    return n;
  }, []);
}

/** The bell, with the unread count on it. */
function Bell() {
  const { c } = useTheme();
  const u = useUnreadCount();
  const n = u.data ?? 0;
  return (
    <View>
      <IconButton icon="notifications-outline" label={n ? `Notifications, ${n} unread` : "Notifications"} onPress={() => go("/notifications")} />
      <View pointerEvents="none" style={{ position: "absolute", top: -5, right: -5 }}>
        <CountBubble n={n} color={c.mode === "dark" ? "#DC2626" : c.danger} ring={c.bg} />
      </View>
    </View>
  );
}

const initialsOf = (me: Me) => (me.displayName ?? me.email ?? "?");
const findRoute = (pattern: string): RouteDef | undefined => table.routes.find((r) => r.pattern === pattern);
/** The menu entry a screen belongs to: itself, or the closest menu screen above it (/payroll/runs/:id → /payroll). */
function activeFor(path: string, items: RouteDef[]): string | null {
  if (path === "/") return "/";
  let best: RouteDef | null = null;
  for (const r of items) if (r.pattern !== "/" && (path === r.pattern || path.startsWith(`${r.pattern}/`)) && (!best || r.pattern.length > best.pattern.length)) best = r;
  return best?.pattern ?? null;
}
const CountBubble = ({ n, color, ring }: { n: number; color: string; ring: string }) =>
  n > 0 ? (
    <View style={{ minWidth: 18, height: 18, borderRadius: 9, backgroundColor: color, alignItems: "center", justifyContent: "center", paddingHorizontal: 4, borderWidth: 2, borderColor: ring }}>
      <Text style={{ color: "#fff", fontSize: 10, fontWeight: "800" }}>{n > 99 ? "99+" : n}</Text>
    </View>
  ) : null;

// ---------------------------------------------------------------------------------------------------------------------
// Phone
// ---------------------------------------------------------------------------------------------------------------------

function TabBar({ current }: { current: string }) {
  const { c } = useTheme();
  const { me } = useSession();
  const insets = useSafeAreaInsets();
  const tabs = tabsFor(me);
  const q = useQueueCount(tabs.some((t) => t.badge === "queue"));
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: "row", backgroundColor: c.surface, borderTopWidth: 1, borderTopColor: c.border, paddingBottom: Math.max(insets.bottom, 8), paddingTop: 6 }}>
      {tabs.map((t) => {
        const on = t.path === current;
        const count = t.badge === "queue" ? (q.data ?? 0) : 0;
        return (
          <Pressable key={t.path} onPress={() => (on ? undefined : tab(t.path))} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={count ? `${t.label}, ${count} waiting` : t.label} style={{ flex: 1, alignItems: "center", gap: 3, paddingVertical: 4, minHeight: 48 }}>
            <View>
              <Ionicons name={(on ? t.icon.replace("-outline", "") : t.icon) as Icon} size={23} color={on ? c.accent : c.muted} />
              <View style={{ position: "absolute", top: -6, left: 14 }}>
                <CountBubble n={count} color={c.mode === "dark" ? "#DC2626" : c.danger} ring={c.surface} />
              </View>
            </View>
            <Text style={{ color: on ? c.accent : c.muted, fontSize: 10.5, fontWeight: on ? "700" : "600" }}>{t.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function RulesBadge() {
  const { me } = useSession();
  const seePay = staffCan("payroll.read")(me);
  const rules = useRulesStatus(seePay);
  const unverified = rules.data === null || (rules.data?.length ?? 0) > 0;
  if (!seePay || !unverified || rules.loading) return null;
  return <Badge tone="warn" text={rules.data === null ? "Rules not checked · dev" : "Rules unverified · dev only"} />;
}

function IconButton({ icon, label, onPress, dark }: { icon: Icon; label: string; onPress: () => void; dark?: boolean }) {
  const { c } = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={6} style={(s: WebState) => ({ width: 40, height: 40, borderRadius: 10, borderWidth: 1, borderColor: dark ? "transparent" : c.border, backgroundColor: s.hovered || s.pressed ? c.surface2 : c.surface, alignItems: "center", justifyContent: "center" })}>
      <Ionicons name={icon} size={19} color={c.text} />
    </Pressable>
  );
}

function PhoneHeader({ title, sub, top, onSearch }: { title: string; sub: string; top: boolean; onSearch: () => void }) {
  const { c, toggle } = useTheme();
  const { me } = useSession();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ backgroundColor: c.bg, paddingTop: insets.top + 8, paddingBottom: 10, paddingHorizontal: 14, gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {top ? null : <IconButton icon="chevron-back" label="Back" onPress={() => back()} />}
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" numberOfLines={1} style={{ color: c.text, fontSize: top ? 24 : 20, fontWeight: "700", letterSpacing: -0.4 }}>
            {title}
          </Text>
          <Text numberOfLines={1} style={{ color: c.muted, fontSize: 12.5 }}>
            {sub}
          </Text>
        </View>
        <IconButton icon="search" label="Search people and screens" onPress={onSearch} />
        <Bell />
        {top ? <IconButton icon={c.mode === "dark" ? "sunny-outline" : "moon-outline"} label={c.mode === "dark" ? "Switch to the light theme" : "Switch to the dark theme"} onPress={toggle} /> : null}
        {top ? (
          <Pressable onPress={() => go("/more")} accessibilityRole="button" accessibilityLabel="Your account and settings">
            <Avatar name={initialsOf(me)} size={40} />
          </Pressable>
        ) : null}
      </View>
      <View style={{ flexDirection: "row" }}>
        <RulesBadge />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Tablet and desktop / web
// ---------------------------------------------------------------------------------------------------------------------

function Sidebar({ path, rail }: { path: string; rail: boolean }) {
  const { c } = useTheme();
  const { me, company } = useSession();
  const insets = useSafeAreaInsets();
  const q = useQueueCount(approver(me));
  const home: RouteDef = { ...(findRoute("/") as RouteDef), label: isStaff(me) ? "Overview" : "Home", icon: isStaff(me) ? "grid-outline" : "home-outline" };
  const sections = ORDER.map((s) => ({ s, routes: table.routes.filter((r) => r.section === s && r.menu && r.gate(me)) })).filter((x) => x.routes.length > 0);
  const all = [home, ...sections.flatMap((x) => x.routes)];
  const active = activeFor(path, all);
  const entry = (r: RouteDef) => {
    const on = r.pattern === active;
    const count = r.pattern === "/approvals" ? (q.data ?? 0) : 0;
    return (
      <Pressable
        key={r.pattern}
        onPress={() => (on && r.pattern === path ? undefined : tab(r.pattern))}
        accessibilityRole="link"
        accessibilityState={{ selected: on }}
        accessibilityLabel={count ? `${r.label}, ${count} waiting` : r.label}
        style={(s: WebState) => ({ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: rail ? 0 : 10, justifyContent: rail ? "center" : "flex-start", height: rail ? 44 : 36, borderRadius: 8, backgroundColor: on ? c.sideActive : s.hovered || s.pressed ? c.sideHover : "transparent" })}
      >
        <View>
          <Ionicons name={((on ? (r.icon ?? "ellipse-outline").replace("-outline", "") : r.icon) ?? "ellipse-outline") as Icon} size={rail ? 21 : 17} color={on ? "#fff" : c.sideMuted} />
          {rail && count ? (
            <View style={{ position: "absolute", top: -7, left: 12 }}>
              <CountBubble n={count} color="#DC2626" ring={c.side} />
            </View>
          ) : null}
        </View>
        {rail ? null : (
          <>
            <Text numberOfLines={1} style={{ flex: 1, color: on ? "#fff" : c.sideText, fontSize: 13.5, fontWeight: on ? "600" : "500" }}>
              {r.label}
            </Text>
            <CountBubble n={count} color="#DC2626" ring={on ? c.sideActive : c.side} />
          </>
        )}
      </Pressable>
    );
  };
  return (
    <View accessibilityRole="navigation" style={{ width: rail ? 76 : 248, backgroundColor: c.side, paddingTop: insets.top + 14, paddingBottom: insets.bottom + 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: rail ? 0 : 16, justifyContent: rail ? "center" : "flex-start", marginBottom: 14 }}>
        <Image source={LOGO} style={{ width: 34, height: 34, borderRadius: 9 }} accessibilityIgnoresInvertColors accessibilityLabel="Northgate HRIS" />
        {rail ? null : (
          <View style={{ flex: 1 }}>
            <Text style={{ color: "#fff", fontWeight: "700", fontSize: 15 }}>Northgate</Text>
            <Text numberOfLines={1} style={{ color: c.sideMuted, fontSize: 11.5 }}>
              {company || "HRIS"}
            </Text>
          </View>
        )}
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: rail ? 12 : 12, gap: 2, paddingBottom: 12 }} showsVerticalScrollIndicator={false}>
        {entry(home)}
        {sections.map(({ s, routes }) => (
          <View key={s} style={{ gap: 2 }}>
            {rail ? <View style={{ height: 1, backgroundColor: c.sideHover, marginVertical: 8 }} /> : <Text style={{ color: c.sideMuted, fontSize: 10.5, fontWeight: "700", letterSpacing: 0.9, textTransform: "uppercase", paddingHorizontal: 10, paddingTop: 16, paddingBottom: 6 }}>{SECTION_LABEL[s]}</Text>}
            {routes.map(entry)}
          </View>
        ))}
      </ScrollView>
      <Pressable
        onPress={() => tab("/more")}
        accessibilityRole="link"
        accessibilityLabel="Your account and settings"
        style={(s: WebState) => ({ flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 12, marginTop: 6, padding: rail ? 6 : 8, justifyContent: rail ? "center" : "flex-start", borderRadius: 10, borderTopWidth: 0, backgroundColor: path === "/more" ? c.sideActive : s.hovered ? c.sideHover : "transparent" })}
      >
        <Avatar name={initialsOf(me)} size={34} />
        {rail ? null : (
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={{ color: "#fff", fontSize: 12.5, fontWeight: "600" }}>
              {me.displayName ?? me.email}
            </Text>
            <Text numberOfLines={1} style={{ color: c.sideMuted, fontSize: 11 }}>
              {me.employee?.position ?? me.roles.join(" · ")}
            </Text>
          </View>
        )}
      </Pressable>
      <Pressable
        onPress={() => void logout()}
        accessibilityRole="button"
        accessibilityLabel="Sign out"
        style={(s: WebState) => ({ flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 12, marginTop: 4, height: 38, paddingHorizontal: rail ? 0 : 10, justifyContent: rail ? "center" : "flex-start", borderRadius: 8, backgroundColor: s.hovered || s.pressed ? c.sideHover : "transparent" })}
      >
        <Ionicons name="log-out-outline" size={rail ? 21 : 17} color={c.sideMuted} />
        {rail ? null : <Text style={{ color: c.sideText, fontSize: 13.5, fontWeight: "500" }}>Sign out</Text>}
      </Pressable>
    </View>
  );
}

function TopBar({ title, crumb, top, onSearch }: { title: string; crumb: string; top: boolean; onSearch: () => void }) {
  const { c, toggle } = useTheme();
  const { desktop } = useLayout();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ backgroundColor: c.surface, borderBottomWidth: 1, borderBottomColor: c.border, paddingTop: insets.top + 10, paddingBottom: 10, paddingHorizontal: 24, flexDirection: "row", alignItems: "center", gap: 12 }}>
      {top ? null : <IconButton icon="chevron-back" label="Back" onPress={() => back()} />}
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={{ color: c.muted, fontSize: 12 }}>
          {crumb}
        </Text>
        <Text accessibilityRole="header" numberOfLines={1} style={{ color: c.text, fontSize: 20, fontWeight: "700", letterSpacing: -0.3 }}>
          {title}
        </Text>
      </View>
      <RulesBadge />
      {desktop ? (
        <Pressable onPress={onSearch} accessibilityRole="search" accessibilityLabel="Search people and screens (Control K)" style={(s: WebState) => ({ width: 300, height: 40, borderRadius: 10, borderWidth: 1, borderColor: s.hovered ? c.faint : c.border, backgroundColor: c.bg, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12 })}>
          <Ionicons name="search" size={16} color={c.muted} />
          <Text style={{ flex: 1, color: c.muted, fontSize: 13.5 }}>Search people and screens…</Text>
          <Text style={{ color: c.muted, fontSize: 11, borderWidth: 1, borderColor: c.border, borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1 }}>{Platform.OS === "web" ? "Ctrl K" : "⌘K"}</Text>
        </Pressable>
      ) : (
        <IconButton icon="search" label="Search people and screens" onPress={onSearch} />
      )}
      <IconButton icon={c.mode === "dark" ? "sunny-outline" : "moon-outline"} label={c.mode === "dark" ? "Switch to the light theme" : "Switch to the dark theme"} onPress={toggle} />
      <Bell />
    </View>
  );
}

/** Search or run a command: jump to any screen the person may use, or find a person. */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const { me } = useSession();
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 250);
  const screens = table.routes.filter((r) => r.menu && r.gate(me) && (!dq || `${r.label} ${r.section}`.toLowerCase().includes(dq.toLowerCase())));
  const people = useLoad(() => (dq.length >= 2 && can("directory.read")(me) ? request<{ items: DirectoryItem[] }>("GET", `/v1/directory?limit=8&q=${encodeURIComponent(dq)}`) : Promise.resolve({ items: [] as DirectoryItem[] })), [dq]);
  const open = (path: string) => {
    onClose();
    go(path);
  };
  return (
    <Sheet title="Search" onClose={onClose}>
      <TextField label="Search people and screens" value={q} onChange={setQ} autoCapitalize="none" placeholder="Type a name or a screen…" />
      {people.data && people.data.items.length > 0 ? (
        <>
          <T v="label">People</T>
          <List>
            {people.data.items.map((p) => (
              <Item key={p.id} left={<Avatar name={p.name} />} title={p.name} sub={[p.position, p.department].filter(Boolean).join(" · ")} onPress={() => open(staffCan("employee.read")(me) ? `/people/${p.id}` : `/directory?q=${encodeURIComponent(p.name)}`)} />
            ))}
          </List>
        </>
      ) : null}
      <T v="label">Screens</T>
      <List>
        {screens.slice(0, 30).map((r) => (
          <Item key={r.pattern} title={r.label} sub={SECTION_LABEL[r.section]} onPress={() => open(r.pattern)} />
        ))}
      </List>
    </Sheet>
  );
}

/** The whole frame. `path` is the route's pattern. Top-level screens get no back button; on a phone they also get the tab bar. */
export function Page({ title, path, children }: { title: string; path: string; children: ReactNode }) {
  const { c } = useTheme();
  const { me, company } = useSession();
  const { size } = useLayout();
  const [search, setSearch] = useState(false);
  const def = findRoute(path);
  const tabs = tabsFor(me);
  const onTab = tabs.some((t) => t.path === path);
  const top = onTab || path === "/" || !!def?.menu;
  const shown = path === "/" ? (isStaff(me) ? "Overview" : "Home") : title;

  // Ctrl+K / ⌘K opens search in the browser (and with a hardware keyboard on a tablet running the web app)
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearch(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (Platform.OS === "web" && typeof document !== "undefined") document.title = `${shown} · Northgate HRIS`;
  }, [shown]);

  const palette = search ? <CommandPalette onClose={() => setSearch(false)} /> : null;
  if (size === "phone") {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg }}>
        <PhoneHeader title={shown} sub={onTab || !def ? company : SECTION_LABEL[def.section]} top={onTab} onSearch={() => setSearch(true)} />
        <View style={{ flex: 1 }}>{children}</View>
        {onTab ? <TabBar current={path} /> : null}
        {palette}
      </View>
    );
  }
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: c.bg }}>
      <Sidebar path={path} rail={size === "tablet"} />
      <View style={{ flex: 1 }}>
        <TopBar title={shown} crumb={[company, def ? SECTION_LABEL[def.section] : ""].filter(Boolean).join(" · ")} top={top} onSearch={() => setSearch(true)} />
        <View style={{ flex: 1 }}>{children}</View>
      </View>
      {palette}
    </View>
  );
}
