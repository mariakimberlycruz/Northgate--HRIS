import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { clearExports, dropAccess, hasStoredSession, loadServer, onSession, prefs, request, resume } from "../lib/api";
import type { Me } from "../lib/access";
import { SessionProvider } from "../lib/session";
import { LockScreen, LoginScreen } from "../screens/auth";
import "../screens/registry";
import { Body, Button, ErrorNote, Loading } from "../ui/kit";
import { ThemeProvider, useTheme } from "../ui/theme";

// The root: restores the session (behind the biometric lock when it is on), loads who is signed in, and only then shows the screens.

const LOCK_AFTER_MS = 60_000;

function Root() {
  const { c } = useTheme();
  const [phase, setPhase] = useState<"boot" | "locked" | "out" | "in">("boot");
  const [me, setMe] = useState<Me | null>(null);
  const [company, setCompany] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // RB-22: while the app is not in front, a plain cover hides the screen, so the app switcher's snapshot never shows pay or personal data
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setCovered(s !== "active"));
    return () => sub.remove();
  }, []);
  const away = useRef<number | null>(null);

  useEffect(() => onSession((v) => setPhase(v ? "in" : "out")), []);
  useEffect(() => {
    void (async () => {
      clearExports(); // RB-22: no payslip copy survives a restart
      await loadServer();
      if ((await hasStoredSession()) && (await prefs.get("biometric")) === "on") setPhase("locked");
      else setPhase((await resume()) ? "in" : "out");
    })();
  }, []);
  // lock again when the app comes back after a minute in the background
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "background") away.current = Date.now();
      if (s === "active" && away.current && Date.now() - away.current > LOCK_AFTER_MS) {
        away.current = null;
        void prefs.get("biometric").then((b) => {
          if (b === "on" && phase === "in") {
            dropAccess();
            setPhase("locked");
          }
        });
      }
    });
    return () => sub.remove();
  }, [phase]);
  useEffect(() => {
    if (phase !== "in") {
      setMe(null);
      return;
    }
    setError(null);
    void prefs.get("company").then((v) => setCompany(v ?? ""));
    request<Me>("GET", "/v1/me").then(setMe, (e: unknown) => setError(e instanceof Error ? e.message : "Could not load your details."));
  }, [phase, tick]);

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <StatusBar style={c.mode === "dark" ? "light" : "dark"} />
      {phase === "boot" ? (
        <Body>
          <Loading what="your session" />
        </Body>
      ) : phase === "locked" ? (
        <LockScreen onUnlocked={() => void resume().then((ok) => setPhase(ok ? "in" : "out"))} />
      ) : phase === "out" ? (
        <LoginScreen />
      ) : !me ? (
        <Body>
          {error ? (
            <>
              <ErrorNote error={error} />
              <Button label="Try again" onPress={() => setTick((t) => t + 1)} />
            </>
          ) : (
            <Loading what="your details" />
          )}
        </Body>
      ) : (
        <SessionProvider value={{ me, company, reloadMe: () => setTick((t) => t + 1) }}>
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg } }} />
        </SessionProvider>
      )}
      {covered && phase === "in" ? <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: c.bg }} /> : null}
    </View>
  );
}

export default function Layout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <Root />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
