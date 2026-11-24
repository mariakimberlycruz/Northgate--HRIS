import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type KeyboardTypeOptions,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { messageOf } from "../lib/api";
import { addDays, initials, isIsoDate, todayIso } from "../lib/format";
import { MONO, NUM, useLayout, useTheme, type Palette } from "./theme";

// Building blocks shared by every screen, in the "Adaptive Split" design (concept 07). Same rules as the web kit: every control has a
// visible label (and an accessibility label), every failure becomes a message (never a blank screen), and a second press while something
// works is ignored. Blue (accent) means "you can act"; green, amber and red are used only for status.

export type Tone = "accent" | "ok" | "warn" | "danger" | "info" | "muted";
export const toneColors = (c: Palette, t: Tone) =>
  t === "accent" ? { fg: c.accent, bg: c.accentSoft } : t === "ok" ? { fg: c.ok, bg: c.okSoft } : t === "warn" ? { fg: c.warn, bg: c.warnSoft } : t === "danger" ? { fg: c.danger, bg: c.dangerSoft } : t === "info" ? { fg: c.info, bg: c.infoSoft } : { fg: c.muted, bg: c.surface2 };

// ---------------------------------------------------------------------------------------------------------------------
// Loading data, with pull-to-refresh reaching every loader on the screen
// ---------------------------------------------------------------------------------------------------------------------

const RefreshCtx = createContext<{ add: (f: () => void) => () => void } | null>(null);

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}
/** Loads something once (and again on reload() or pull-to-refresh). A failure becomes a message. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const refresh = useContext(RefreshCtx);
  useEffect(() => refresh?.add(reload), [refresh, reload]);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    run().then(
      (data) => live && setState({ data, error: null, loading: false }),
      (e: unknown) => live && setState({ data: null, error: messageOf(e), loading: false }),
    );
    return () => {
      live = false;
    };
  }, [run, tick]);
  return { ...state, reload };
}

/** Runs a write with a busy flag; a failure becomes a message; `then` is the result or undefined. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const lock = useRef(false);
  async function run<T>(fn: () => Promise<T>, message?: string): Promise<T | undefined> {
    if (lock.current) return undefined;
    lock.current = true;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await fn();
      if (message) setDone(message);
      return r === undefined ? (true as unknown as T) : r;
    } catch (e) {
      setError(messageOf(e));
      return undefined;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { busy, error, done, run, setError, clear: () => { setError(null); setDone(null); } };
}

/** A short "done" vibration on phones (nothing in the browser). */
export const buzz = (): void => {
  if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
};

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

// ---------------------------------------------------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------------------------------------------------

type Variant = "h1" | "h2" | "h3" | "body" | "muted" | "small" | "label" | "mono" | "big";
export function T({ v = "body", style, children, tone, numberOfLines, selectable }: { v?: Variant; style?: StyleProp<TextStyle>; children: ReactNode; tone?: Tone; numberOfLines?: number; selectable?: boolean }) {
  const { c } = useTheme();
  const base: TextStyle =
    v === "h1" ? { fontSize: 22, fontWeight: "700", color: c.text, letterSpacing: -0.3 }
    : v === "h2" ? { fontSize: 17, fontWeight: "700", color: c.text, letterSpacing: -0.2 }
    : v === "h3" ? { fontSize: 14.5, fontWeight: "600", color: c.text }
    : v === "muted" ? { fontSize: 13.5, color: c.muted, lineHeight: 19 }
    : v === "small" ? { fontSize: 12, color: c.muted, lineHeight: 16 }
    : v === "label" ? { fontSize: 11, color: c.muted, letterSpacing: 0.6, textTransform: "uppercase", fontWeight: "600" }
    : v === "mono" ? { fontSize: 12, color: c.muted, ...NUM }
    : v === "big" ? { fontSize: 28, fontWeight: "700", color: c.text, letterSpacing: -0.5, ...NUM }
    : { fontSize: 14.5, color: c.text, lineHeight: 20 };
  const color = tone ? { color: toneColors(c, tone).fg } : null;
  return (
    <Text style={[base, color, style]} numberOfLines={numberOfLines} selectable={selectable} accessibilityRole={v === "h1" || v === "h2" ? "header" : undefined}>
      {children}
    </Text>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------------------------------

/** A screen's scrolling body, with pull-to-refresh that reloads every useLoad inside it. */
export function Body({ children, padded = true }: { children: ReactNode; padded?: boolean }) {
  const { c } = useTheme();
  const { wide } = useLayout();
  const loaders = useRef(new Set<() => void>());
  const ctx = useMemo(() => ({ add: (f: () => void) => { loaders.current.add(f); return () => void loaders.current.delete(f); } }), []);
  const [refreshing, setRefreshing] = useState(false);
  const insets = useSafeAreaInsets();
  return (
    <RefreshCtx.Provider value={ctx}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView
          style={{ flex: 1, backgroundColor: c.bg }}
          contentContainerStyle={[padded ? (wide ? { padding: 24, gap: 16 } : { padding: 14, gap: 12 }) : null, wide ? { width: "100%", maxWidth: 1240, alignSelf: "center" } : null, { paddingBottom: 24 + insets.bottom }]}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              tintColor={c.accent}
              colors={[c.accent]}
              onRefresh={() => {
                setRefreshing(true);
                loaders.current.forEach((f) => f());
                setTimeout(() => setRefreshing(false), 600);
              }}
            />
          }
        >
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </RefreshCtx.Provider>
  );
}

export function Card({ title, right, children, style, accent }: { title?: string; right?: ReactNode; children?: ReactNode; style?: StyleProp<ViewStyle>; accent?: Tone }) {
  const { c } = useTheme();
  return (
    <View style={[{ backgroundColor: c.surface, borderColor: c.border, borderWidth: 1, borderRadius: 8, padding: 14, gap: 10 }, accent ? { borderLeftWidth: 3, borderLeftColor: toneColors(c, accent).fg } : null, style]}>
      {title || right ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 24 }}>
          {title ? <View style={{ flex: 1 }}><Text accessibilityRole="header" style={{ color: c.text, fontSize: 14.5, fontWeight: "700" }}>{title}</Text></View> : <View />}
          {right ? <View style={{ flexShrink: 1, alignItems: "flex-end" }}>{right}</View> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export const Gap = ({ h = 8 }: { h?: number }) => <View style={{ height: h }} />;
/** Cards side by side when there is room (tablet, web), one under another on a phone. `min` is a card's narrowest width. */
export function Grid({ children, min = 360, gap }: { children: ReactNode; min?: number; gap?: number }) {
  const { wide } = useLayout();
  const kids = (Array.isArray(children) ? children.flat() : [children]).filter(Boolean) as ReactNode[];
  if (!wide) return <View style={{ gap: gap ?? 12 }}>{kids}</View>;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: gap ?? 16, alignItems: "flex-start" }}>
      {kids.map((k, i) => (
        <View key={i} style={{ flexGrow: 1, flexShrink: 1, flexBasis: min, minWidth: Math.min(min, 300), gap: gap ?? 16 }}>
          {k}
        </View>
      ))}
    </View>
  );
}

/** List and detail. Wide screens show both, side by side; a phone shows the list (the screen opens the detail in a sheet). */
export function Split({ list, detail, listWidth = 380 }: { list: ReactNode; detail: ReactNode; listWidth?: number }) {
  const { c } = useTheme();
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: c.bg }}>
      <View style={{ width: listWidth, borderRightWidth: 1, borderRightColor: c.border }}>{list}</View>
      <View style={{ flex: 1, backgroundColor: c.surface }}>{detail}</View>
    </View>
  );
}

export const RowWrap = ({ children, gap = 8, style }: { children: ReactNode; gap?: number; style?: StyleProp<ViewStyle> }) => <View style={[{ flexDirection: "row", flexWrap: "wrap", gap, alignItems: "center" }, style]}>{children}</View>;

// ---------------------------------------------------------------------------------------------------------------------
// Buttons, badges, links
// ---------------------------------------------------------------------------------------------------------------------

export function Button({ label, onPress, kind = "secondary", disabled, busy, small, icon, a11y, style }: { label: string; onPress: () => void; kind?: "primary" | "secondary" | "danger" | "ghost"; disabled?: boolean; busy?: boolean; small?: boolean; icon?: keyof typeof Ionicons.glyphMap; a11y?: string; style?: StyleProp<ViewStyle> }) {
  const { c } = useTheme();
  const off = disabled || busy;
  const bg = kind === "primary" ? c.accent : kind === "danger" ? c.danger : kind === "ghost" ? "transparent" : c.surface;
  const fg = kind === "primary" ? c.accentText : kind === "danger" ? (c.mode === "dark" ? "#1A0505" : "#fff") : kind === "ghost" ? c.accent : c.text;
  return (
    <Pressable
      onPress={off ? undefined : onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      style={({ pressed }) => [
        { backgroundColor: bg, borderRadius: 8, paddingVertical: small ? 7 : 11, paddingHorizontal: small ? 12 : 16, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, opacity: off ? 0.45 : pressed ? 0.82 : 1, minHeight: small ? 36 : 44 },
        kind === "secondary" ? { borderWidth: 1, borderColor: c.mode === "dark" ? c.border : "#CBD5E1" } : null,
        style,
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={fg} /> : icon ? <Ionicons name={icon} size={small ? 14 : 16} color={fg} /> : null}
      <Text style={{ color: fg, fontWeight: "600", fontSize: small ? 13 : 14.5 }}>{label}</Text>
    </Pressable>
  );
}

export function Badge({ text, tone = "muted" }: { text: string; tone?: Tone }) {
  const { c } = useTheme();
  const t = toneColors(c, tone);
  return (
    <View style={{ backgroundColor: t.bg, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2, alignSelf: "flex-start" }}>
      <Text style={{ color: t.fg, fontSize: 11.5, fontWeight: "600" }}>{badgeText(text)}</Text>
    </View>
  );
}
/** Badges read the same as the website's (D287): sentence case, no underscores ("in_progress" → "In progress"). */
export const badgeText = (s: string): string => s.replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase());

/** A row action as an icon-only button (D287), 40 px with a 44 px touch area: edit, remove, cancel, download… Its words are the
 *  accessible name, so a screen reader still says what it does. Text buttons stay for a screen's main action. */
export function IconButton({ icon, label, tip, onPress, danger, disabled, busy, primary }: { icon: keyof typeof Ionicons.glyphMap; label: string; tip?: string; onPress: () => void; danger?: boolean; disabled?: boolean; busy?: boolean; primary?: boolean }) {
  const { c } = useTheme();
  const off = disabled || busy;
  const fg = primary ? c.accentText : danger ? c.danger : c.muted;
  // a tip (D294): phones have no hover, so it shows while the icon is held down (and on hover in the web build)
  const [showTip, setShowTip] = useState(false);
  return (
    <View style={{ position: "relative" }}>
      <Pressable
        onPress={off ? undefined : onPress}
        onLongPress={tip ? () => setShowTip(true) : undefined}
        onPressOut={tip ? () => setShowTip(false) : undefined}
        onHoverIn={tip ? () => setShowTip(true) : undefined}
        onHoverOut={tip ? () => setShowTip(false) : undefined}
        delayLongPress={300}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: !!off, busy: !!busy }}
        hitSlop={4}
        style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: primary ? c.accent : pressed ? (danger ? c.dangerSoft : c.surface2) : "transparent", opacity: off ? 0.45 : pressed && primary ? 0.85 : 1 })}
      >
        {busy ? <ActivityIndicator size="small" color={fg} /> : <Ionicons name={icon} size={primary ? 22 : 19} color={fg} />}
      </Pressable>
      {tip && showTip ? (
        <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ position: "absolute", bottom: 44, ...(primary ? { right: 0 } : { left: 0 }), paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: c.text, zIndex: 50 }}>
          <Text style={{ color: c.surface, fontSize: 12, fontWeight: "500" }} numberOfLines={1}>
            {tip}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
/** The one "add something" button (D302): a blue "+" whose name ("Add holiday") is its screen-reader label, shown while held. It sits at the
 *  top right of the card it adds to. Buttons that submit a form stay as text. */
export function AddButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return <IconButton primary icon="add" label={label} tip={label} onPress={onPress} {...(disabled !== undefined ? { disabled } : {})} />;
}
export const statusTone = (s: string): Tone =>
  ["approved", "active", "completed", "posted", "paid", "verified", "present", "delivered", "published", "intact", "on", "fulfilled", "given"].includes(s) ? "ok"
  : ["pending", "received", "in_progress", "computed", "reviewed", "draft", "assessing", "invited", "late", "incomplete", "open"].includes(s) ? "warn"
  : ["rejected", "error", "failed", "absent", "voided", "refused", "overdue", "disabled", "withdrawn"].includes(s) ? "danger"
  : ["leave", "on_leave", "locked", "contained", "approved_pending"].includes(s) ? "info"
  : "muted";

export function Link({ label, onPress }: { label: string; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Text onPress={onPress} accessibilityRole="link" style={{ color: c.accent, fontSize: 13, fontWeight: "600" }}>
      {label}
    </Text>
  );
}

export function Avatar({ name, size = 34 }: { name: string; size?: number }) {
  const { c } = useTheme();
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: c.infoSoft, alignItems: "center", justifyContent: "center" }} accessibilityElementsHidden importantForAccessibility="no">
      <Text style={{ color: c.info, fontSize: size * 0.36, fontWeight: "700" }}>{initials(name) || "?"}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------------------------------

export function ErrorNote({ error }: { error: string | null | undefined }) {
  const { c } = useTheme();
  if (!error) return null;
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ backgroundColor: c.dangerSoft, borderRadius: 8, paddingVertical: 10, paddingHorizontal: 12, flexDirection: "row", gap: 8 }}>
      <Ionicons name="alert-circle" size={16} color={c.danger} />
      <Text style={{ color: c.danger, flex: 1, fontSize: 13.5 }}>{error}</Text>
    </View>
  );
}
export function Note({ message, tone = "ok" }: { message: string | null | undefined; tone?: Tone }) {
  const { c } = useTheme();
  if (!message) return null;
  const t = toneColors(c, tone);
  return (
    <View accessibilityLiveRegion="polite" style={{ backgroundColor: t.bg, borderRadius: 8, paddingVertical: 10, paddingHorizontal: 12, flexDirection: "row", gap: 8 }}>
      <Ionicons name={tone === "warn" ? "warning" : tone === "info" ? "information-circle" : tone === "danger" ? "alert-circle" : "checkmark-circle"} size={16} color={t.fg} />
      <Text style={{ color: t.fg, flex: 1, fontSize: 13.5 }}>{message}</Text>
    </View>
  );
}
export const Banner = ({ children, tone = "warn" }: { children: string; tone?: Tone }) => <Note message={children} tone={tone} />;

export function Loading({ what }: { what: string }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center", paddingVertical: 6 }} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={c.accent} />
      <T v="muted">Loading {what}…</T>
    </View>
  );
}
export const Empty = ({ text }: { text: string }) => (
  <View style={{ paddingVertical: 10 }}>
    <T v="muted">{text}</T>
  </View>
);
/** Loading, failure or empty for a list, in one line. */
export function LoadState<T>({ l, what, empty, isEmpty }: { l: Loaded<T>; what: string; empty?: string; isEmpty?: (d: T) => boolean }) {
  if (l.loading && !l.data) return <Loading what={what} />;
  if (l.error) return <ErrorNote error={l.error} />;
  if (l.data && empty && isEmpty?.(l.data)) return <Empty text={empty} />;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Lists and facts
// ---------------------------------------------------------------------------------------------------------------------

export function Item({ title, sub, lines, right, onPress, badge, left, accent, a11y, extra }: { title: string; sub?: string | null; lines?: Array<string | null | false | undefined>; right?: ReactNode; onPress?: () => void; badge?: ReactNode; left?: ReactNode; accent?: Tone; a11y?: string; /** shown under the lines, e.g. who approves (D264) */ extra?: ReactNode }) {
  const { c } = useTheme();
  const body = (
    <View style={[{ flexDirection: "row", gap: 10, paddingVertical: 10, alignItems: "center" }, accent ? { borderLeftWidth: 3, borderLeftColor: toneColors(c, accent).fg, paddingLeft: 8 } : null]}>
      {left}
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          {badge}
          <Text style={{ color: c.text, fontWeight: "600", fontSize: 14.5 }}>{title}</Text>
        </View>
        {sub ? <T v="muted">{sub}</T> : null}
        {(lines ?? []).filter(Boolean).map((l, i) => (
          <T key={i} v="small">
            {l as string}
          </T>
        ))}
        {extra}
      </View>
      {right}
      {onPress ? <Ionicons name="chevron-forward" size={16} color={c.faint} /> : null}
    </View>
  );
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={a11y ?? title} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
      {body}
    </Pressable>
  ) : (
    body
  );
}
/** Items with hairline separators. */
export function List({ children }: { children: ReactNode }) {
  const { c } = useTheme();
  const kids = (Array.isArray(children) ? children.flat() : [children]).filter(Boolean);
  return (
    <View>
      {kids.map((k, i) => (
        <View key={i} style={i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border } : null}>
          {k as ReactNode}
        </View>
      ))}
    </View>
  );
}

export function Facts({ rows }: { rows: Array<[string, ReactNode | string | null | undefined]> }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 8 }}>
      {rows.map(([k, v]) => (
        <View key={k} style={{ flexDirection: "row", gap: 12, justifyContent: "space-between" }}>
          <Text style={{ color: c.muted, fontSize: 13, flexShrink: 0, maxWidth: "45%" }}>{k}</Text>
          {typeof v === "string" || v === null || v === undefined || typeof v === "number" ? (
            <Text style={{ color: v ? c.text : c.faint, fontSize: 13.5, flex: 1, textAlign: "right" }} selectable>
              {v || "Not set"}
            </Text>
          ) : (
            <View style={{ flex: 1, alignItems: "flex-end" }}>{v}</View>
          )}
        </View>
      ))}
    </View>
  );
}

export function Pager({ total, limit, offset, onOffset }: { total: number; limit: number; offset: number; onOffset: (n: number) => void }) {
  if (total <= limit && offset === 0) return <T v="small">{total === 1 ? "1 result" : `${total} results`}</T>;
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(total, offset + limit);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Button small label="Previous" icon="chevron-back" onPress={() => onOffset(Math.max(0, offset - limit))} disabled={offset === 0} />
      <T v="mono">
        {from}–{to} of {total}
      </T>
      <Button small label="Next" icon="chevron-forward" onPress={() => onOffset(offset + limit)} disabled={offset + limit >= total} />
    </View>
  );
}

/** Tabs across the top of one thing (an employee's sections, a run's views). */
export function Segments<K extends string>({ items, value, onChange }: { items: Array<{ key: K; label: string }>; value: K; onChange: (k: K) => void }) {
  const { c } = useTheme();
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: c.border }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" contentContainerStyle={{ gap: 4 }}>
        {items.map((i) => {
          const on = i.key === value;
          return (
            <Pressable key={i.key} onPress={() => onChange(i.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} style={({ pressed }) => ({ paddingVertical: 10, paddingHorizontal: 10, minHeight: 42, justifyContent: "center", borderBottomWidth: 2, marginBottom: -1, borderBottomColor: on ? c.accent : "transparent", opacity: pressed ? 0.7 : 1 })}>
              <Text style={{ color: on ? c.accent : c.muted, fontWeight: "600", fontSize: 13.5 }}>{i.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Form fields
// ---------------------------------------------------------------------------------------------------------------------

export function Field({ label, hint, error, children }: { label: string; hint?: string | undefined; error?: string | null | undefined; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 5 }}>
      <Text style={{ color: c.text, fontSize: 13, fontWeight: "600" }}>{label}</Text>
      {children}
      {hint ? <Text style={{ color: c.faint, fontSize: 12 }}>{hint}</Text> : null}
      {error ? <Text style={{ color: c.danger, fontSize: 12.5 }}>{error}</Text> : null}
    </View>
  );
}

export function TextField({ label, value, onChange, hint, error, secure, keyboard, multiline, rows = 3, placeholder, autoCapitalize = "sentences", maxLength, autoComplete, editable = true, mono }: { label: string; value: string; onChange: (v: string) => void; hint?: string; error?: string | null; secure?: boolean; keyboard?: KeyboardTypeOptions; multiline?: boolean; rows?: number; placeholder?: string; autoCapitalize?: "none" | "sentences" | "words" | "characters"; maxLength?: number; autoComplete?: "email" | "password" | "username" | "one-time-code" | "off" | "new-password" | "current-password"; editable?: boolean; mono?: boolean }) {
  const { c } = useTheme();
  return (
    <Field label={label} hint={hint} error={error}>
      <TextInput
        value={value}
        onChangeText={onChange}
        accessibilityLabel={label}
        accessibilityHint={hint}
        secureTextEntry={secure}
        keyboardType={keyboard}
        multiline={multiline}
        numberOfLines={multiline ? rows : 1}
        placeholder={placeholder}
        placeholderTextColor={c.faint}
        autoCapitalize={autoCapitalize}
        autoCorrect={!secure && autoCapitalize !== "none"}
        maxLength={maxLength}
        autoComplete={autoComplete}
        editable={editable}
        style={{
          backgroundColor: c.surface,
          borderColor: error ? c.danger : c.mode === "dark" ? c.border : "#CBD5E1",
          borderWidth: 1,
          borderRadius: 8,
          paddingHorizontal: 12,
          paddingVertical: Platform.OS === "ios" ? 11 : 8,
          color: c.text,
          fontSize: 15,
          fontFamily: mono ? MONO : undefined,
          minHeight: multiline ? 22 * rows + 16 : 44,
          textAlignVertical: multiline ? "top" : "center",
        }}
      />
    </Field>
  );
}

/** A date (YYYY-MM-DD), month (YYYY-MM), time (HH:MM) or date and time (YYYY-MM-DD HH:MM) typed as text, with quick steps for dates. */
export function DateField({ label, value, onChange, hint, mode = "date", optional }: { label: string; value: string; onChange: (v: string) => void; hint?: string; mode?: "date" | "month" | "time" | "datetime"; optional?: boolean }) {
  const fmt = mode === "date" ? "YYYY-MM-DD" : mode === "month" ? "YYYY-MM" : mode === "time" ? "HH:MM" : "YYYY-MM-DD HH:MM";
  const ok =
    value === "" ? !!optional || true
    : mode === "date" ? isIsoDate(value)
    : mode === "month" ? /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
    : mode === "time" ? /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
    : /^\d{4}-\d{2}-\d{2}[ T]([01]\d|2[0-3]):[0-5]\d$/.test(value) && isIsoDate(value.slice(0, 10));
  return (
    <View style={{ gap: 6 }}>
      {/* the format is the placeholder, and a wrong value says it again as an error: no format line under every date (D296) */}
      <TextField label={label} value={value} onChange={onChange} {...(hint ? { hint } : {})} placeholder={fmt} keyboard="numbers-and-punctuation" autoCapitalize="none" mono error={ok ? null : `Write it as ${fmt}.`} />
      {mode === "date" ? (
        <RowWrap gap={6}>
          <Button small label="Today" onPress={() => onChange(todayIso())} />
          <Button small label="−1 day" a11y={`${label}: one day earlier`} onPress={() => onChange(addDays(isIsoDate(value) ? value : todayIso(), -1))} />
          <Button small label="+1 day" a11y={`${label}: one day later`} onPress={() => onChange(addDays(isIsoDate(value) ? value : todayIso(), 1))} />
          {optional && value ? <Button small kind="ghost" label="Clear" onPress={() => onChange("")} /> : null}
        </RowWrap>
      ) : null}
    </View>
  );
}

export interface Option {
  value: string;
  label: string;
}
/** A select: shows the choice, opens a sheet with the options (with a search box when the list is long). */
export function SelectField({ label, value, onChange, options, empty, hint, error }: { label: string; value: string; onChange: (v: string) => void; options: Option[]; empty?: string; hint?: string; error?: string | null }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const all = empty !== undefined ? [{ value: "", label: empty }, ...options] : options;
  const shown = q.trim() ? all.filter((o) => o.label.toLowerCase().includes(q.trim().toLowerCase())) : all;
  const current = all.find((o) => o.value === value)?.label ?? (empty ?? "Choose…");
  return (
    <Field label={label} hint={hint} error={error}>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${current}`}
        style={{ backgroundColor: c.surface, borderColor: c.mode === "dark" ? c.border : "#CBD5E1", borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <Text style={{ color: value || empty === undefined ? c.text : c.faint, fontSize: 15, flex: 1 }} numberOfLines={1}>
          {current}
        </Text>
        <Ionicons name="chevron-down" size={16} color={c.muted} />
      </Pressable>
      {open ? (
        <Sheet title={label} onClose={() => { setOpen(false); setQ(""); }}>
          {all.length > 8 ? <TextField label="Search" value={q} onChange={setQ} autoCapitalize="none" /> : null}
          <List>
            {shown.map((o) => (
              <Pressable key={o.value || "_"} onPress={() => { onChange(o.value); setOpen(false); setQ(""); }} accessibilityRole="radio" accessibilityState={{ checked: o.value === value }} style={{ paddingVertical: 12, flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                <Text style={{ color: c.text, fontSize: 15, flex: 1 }}>{o.label}</Text>
                {o.value === value ? <Ionicons name="checkmark" size={18} color={c.accent} /> : null}
              </Pressable>
            ))}
          </List>
          {shown.length === 0 ? <Empty text="Nothing matches." /> : null}
        </Sheet>
      ) : null}
    </Field>
  );
}

export function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  const { c } = useTheme();
  return (
    <Pressable onPress={() => onChange(!value)} accessibilityRole="checkbox" accessibilityState={{ checked: value }} accessibilityLabel={label} style={{ flexDirection: "row", gap: 10, alignItems: "center", paddingVertical: 6 }}>
      <Ionicons name={value ? "checkbox" : "square-outline"} size={22} color={value ? c.accent : c.muted} />
      <Text style={{ color: c.text, fontSize: 14.5, flex: 1 }}>{label}</Text>
    </Pressable>
  );
}
export function Toggle({ label, value, onChange, hint }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <View style={{ flex: 1 }}>
        <T v="h3">{label}</T>
        {hint ? <T v="small">{hint}</T> : null}
      </View>
      <Switch value={value} onValueChange={onChange} accessibilityLabel={label} trackColor={{ true: c.accent, false: c.border }} thumbColor="#fff" />
    </View>
  );
}
export function MultiCheck({ legend, options, values, onChange }: { legend: string; options: Option[]; values: string[]; onChange: (v: string[]) => void }) {
  return (
    <View style={{ gap: 2 }} accessibilityRole="none">
      <T v="h3">{legend}</T>
      {options.map((o) => (
        <Check key={o.value} label={o.label} value={values.includes(o.value)} onChange={(on) => onChange(on ? [...values, o.value] : values.filter((x) => x !== o.value))} />
      ))}
    </View>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Sheets (the phone's dialogs)
// ---------------------------------------------------------------------------------------------------------------------

/** The phone's dialog: a sheet from the bottom. On a tablet or in the browser the same content opens as a centred dialog. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { c } = useTheme();
  const { wide } = useLayout();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible animationType={wide ? "fade" : "slide"} transparent onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, justifyContent: wide ? "center" : "flex-end", alignItems: wide ? "center" : "stretch", backgroundColor: "rgba(15,23,42,0.45)", padding: wide ? 24 : 0 }}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" accessibilityRole="button" />
        <View accessibilityViewIsModal style={wide ? { backgroundColor: c.surface, borderRadius: 16, width: "100%", maxWidth: 560, maxHeight: "88%", borderWidth: 1, borderColor: c.border, shadowColor: "#0F172A", shadowOpacity: 0.25, shadowRadius: 30, shadowOffset: { width: 0, height: 16 } } : { backgroundColor: c.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: "90%", borderTopWidth: 1, borderColor: c.border }}>
          {wide ? null : <View style={{ width: 40, height: 5, borderRadius: 3, backgroundColor: c.border, alignSelf: "center", marginTop: 8 }} />}
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: wide ? 18 : 14, paddingBottom: 8 }}>
            <T v="h2" style={{ flex: 1 }}>
              {title}
            </T>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={12} style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: c.surface2, alignItems: "center", justifyContent: "center" }}>
              <Ionicons name="close" size={18} color={c.muted} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={{ padding: wide ? 18 : 14, paddingTop: 4, gap: 12, paddingBottom: 20 + (wide ? 0 : insets.bottom) }} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** A yes/no question before something hard to undo. */
export function Confirm({ title, children, confirmLabel, busy, error, onConfirm, onCancel, danger }: { title: string; children?: ReactNode; confirmLabel: string; busy?: boolean; error?: string | null; onConfirm: () => void; onCancel: () => void; danger?: boolean }) {
  return (
    <Sheet title={title} onClose={onCancel}>
      {typeof children === "string" ? <T>{children}</T> : children}
      <ErrorNote error={error} />
      <Button kind={danger ? "danger" : "primary"} label={busy ? "Working…" : confirmLabel} onPress={onConfirm} busy={busy} />
      <Button label="Cancel" onPress={onCancel} />
    </Sheet>
  );
}

/** A form inside a sheet with one primary action: the common "dialog" of the web app. */
export function FormSheet({ title, submit, onSubmit, onClose, disabled, busy, error, children, danger }: { title: string; submit: string; onSubmit: () => void; onClose: () => void; disabled?: boolean; busy?: boolean; error?: string | null; children: ReactNode; danger?: boolean }) {
  return (
    <Sheet title={title} onClose={onClose}>
      {children}
      <ErrorNote error={error} />
      <Button kind={danger ? "danger" : "primary"} label={busy ? "Working…" : submit} onPress={onSubmit} disabled={disabled} busy={busy} />
      <Button label="Cancel" onPress={onClose} />
    </Sheet>
  );
}

/** A secret shown once (an API key, a webhook secret, recovery codes). */
export function SecretBox({ value }: { value: string }) {
  const { c } = useTheme();
  return (
    <View style={{ backgroundColor: c.surface2, borderRadius: 8, padding: 12, borderWidth: 1, borderColor: c.border }}>
      <Text selectable style={{ color: c.text, fontFamily: MONO, fontSize: 14 }}>
        {value}
      </Text>
    </View>
  );
}
