import { Ionicons } from "@expo/vector-icons";
import Constants from "expo-constants";
import * as LocalAuthentication from "expo-local-authentication";
import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import type { Me } from "../lib/access";
import { getServer, logout, prefs } from "../lib/api";
import { go } from "../lib/nav";
import { SECTION_LABEL, table, type Section } from "../lib/routeTable";
import { useSession } from "../lib/session";
import { Body, Button, Card, ErrorNote, Facts, Item, List, Note, Segments, T, Toggle } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { MyNotificationSettings } from "./admin";
import { biometricAvailable } from "./auth";

// Everything else: every screen the person may use, by section (the web app's menu), and the phone's own settings: biometric unlock,
// theme, notifications, the server, and signing out.

const ORDER: Section[] = ["ess", "people", "time", "payroll", "admin"];

export function MoreScreen({ me }: { me: Me }) {
  const { c, choice, setChoice } = useTheme();
  const { company } = useSession();
  const [bio, setBio] = useState(false);
  const [bioOk, setBioOk] = useState(false);
  const [bioError, setBioError] = useState<string | null>(null);
  const [bioNote, setBioNote] = useState<string | null>(null);
  useEffect(() => {
    void prefs.get("biometric").then((v) => setBio(v === "on"));
    void biometricAvailable().then(setBioOk);
  }, []);
  async function toggleBio(on: boolean) {
    setBioError(null);
    setBioNote(null);
    if (on) {
      const r = await LocalAuthentication.authenticateAsync({ promptMessage: "Turn on biometric unlock" });
      if (!r.success) return setBioError("Biometric unlock was not turned on.");
    }
    await prefs.set("biometric", on ? "on" : null);
    setBio(on);
    setBioNote(on ? "The app now asks for Face ID or your fingerprint when it opens, and after a minute in the background." : "Biometric unlock is off.");
  }
  const sections = ORDER.map((s) => ({ s, routes: table.routes.filter((r) => r.section === s && r.menu && r.gate(me)) })).filter((x) => x.routes.length > 0);
  return (
    <Body>
      <Card>
        <Item title={me.displayName ?? me.email ?? "Signed in"} sub={[me.employee?.position, me.employee?.department].filter(Boolean).join(" · ") || me.email} lines={[`Roles: ${me.roles.join(", ")}`]} />
      </Card>
      {sections.map(({ s, routes }) => (
        <Card key={s} title={SECTION_LABEL[s]}>
          <List>
            {routes.map((r) => (
              <Item key={r.pattern} left={<Ionicons name={(r.icon ?? "ellipse-outline") as keyof typeof Ionicons.glyphMap} size={20} color={c.accent} />} title={r.label} onPress={() => go(r.pattern)} />
            ))}
          </List>
        </Card>
      ))}
      {Platform.OS === "web" ? null : <Card title="Security on this phone">
        {bioOk ? <Toggle label="Unlock with Face ID or fingerprint" hint="Your session stays in the phone's secure keychain and is only used after the check." value={bio} onChange={(v) => void toggleBio(v)} /> : <T v="muted">This phone has no Face ID or fingerprint set up, so biometric unlock is not available.</T>}
        <ErrorNote error={bioError} />
        <Note message={bioNote} />
      </Card>}
      <Card title="Appearance">
        <Segments items={[{ key: "system", label: Platform.OS === "web" ? "Same as this computer" : "Same as this device" }, { key: "light", label: "Light" }, { key: "dark", label: "Dark" }]} value={choice} onChange={setChoice} />
      </Card>
      <MyNotificationSettings />
      <Card title="About">
        <Facts rows={[["Company", company], ["Server", getServer()], ["App version", Constants.expoConfig?.version ?? ""]]} />
      </Card>
      <View>
        <Button kind="danger" icon="log-out-outline" label="Sign out" onPress={() => void logout()} />
      </View>
    </Body>
  );
}
