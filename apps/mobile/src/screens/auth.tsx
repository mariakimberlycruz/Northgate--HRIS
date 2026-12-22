import * as Clipboard from "expo-clipboard";
import * as LocalAuthentication from "expo-local-authentication";
import * as Linking from "expo-linking";
import { useEffect, useState } from "react";
import { Image, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { activate, ApiError, beginEnrollment, changeStartingPassword, confirmEnrollment, finishSso, getServer, login, logout, messageOf, prefs, saveText, setServer, signInOptions, startSession, startSso, type SignInOptions, type SsoProvider } from "../lib/api";
import { Body, Button, Card, ErrorNote, Loading, Note, SecretBox, T, TextField, useAction } from "../ui/kit";
import { useTheme } from "../ui/theme";

// Signing in, two-step set-up, activating an invited account, and the biometric lock. Same flow and wording as the web app.

const LOGO = require("../../assets/brand-icon.png");
// Development builds only: a release build has __DEV__ false, Metro folds this to null and never bundles ./devsignin.
const DevSignIn: typeof import("./devsignin").DevSignIn | null = __DEV__ ? require("./devsignin").DevSignIn : null;

function Frame({ title, intro, children }: { title: string; intro?: string; children: React.ReactNode }) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top }}>
      <Body>
        <View style={{ width: "100%", maxWidth: 460, alignSelf: "center", gap: 12 }}>
        <View style={{ alignItems: "center", gap: 10, marginTop: 32, marginBottom: 8 }}>
          <Image source={LOGO} style={{ width: 64, height: 64, borderRadius: 8 }} accessibilityLabel="Northgate HRIS" />
          <T v="h1">{title}</T>
          {intro ? (
            <T v="muted" style={{ textAlign: "center" }}>
              {intro}
            </T>
          ) : null}
        </View>
        {children}
        </View>
      </Body>
    </View>
  );
}

export function LoginScreen() {
  const [tenantSlug, setTenant] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [enrolling, setEnrolling] = useState(false);
  const [activating, setActivating] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [showServer, setShowServer] = useState(false);
  const [server, setServerText] = useState(getServer());

  const [ways, setWays] = useState<SignInOptions>({ password: true, microsoft: false, google: false });

  useEffect(() => {
    void prefs.get("company").then((v) => v && setTenant(v));
  }, []);

  // which ways this company allows (Microsoft, Google, password); asked a moment after the company ID stops changing. Not on the web build of the app:
  // there the website's own sign-in page does this.
  useEffect(() => {
    const slug = tenantSlug.trim();
    if (Platform.OS === "web" || slug.length < 2) {
      setWays({ password: true, microsoft: false, google: false });
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      void setServer(server).then(() => signInOptions(slug)).then((o) => live && setWays(o), () => live && setWays({ password: true, microsoft: false, google: false }));
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantSlug]);

  // the provider sent the person back: the browser opened this app with northgate://sso?code=...&state=...
  useEffect(() => {
    async function back(url: string | null) {
      if (!url) return;
      setBusy(true);
      setError(null);
      try {
        const r = await finishSso(url);
        if (!r) return;
        if (r.needsPasswordChange) setChoosing(true);
        else if (r.needsEnrollment) setEnrolling(true);
      } catch (err) {
        setError(err instanceof ApiError && err.status === 401 && err.code !== "sso_cancelled" ? "We could not sign you in with that account. It may not be set up for this company. Ask your HR administrator." : messageOf(err));
      } finally {
        setBusy(false);
      }
    }
    const sub = Linking.addEventListener("url", (e) => void back(e.url));
    void Linking.getInitialURL().then(back);
    return () => sub.remove();
  }, []);

  async function withProvider(p: SsoProvider) {
    setBusy(true);
    setError(null);
    try {
      await setServer(server);
      await prefs.set("company", tenantSlug.trim());
      await Linking.openURL(await startSso(p, tenantSlug));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function submit(o?: { tenant: string; mail: string; pw: string; srv: string }) {
    const t = o?.tenant ?? tenantSlug;
    setBusy(true);
    setError(null);
    try {
      await setServer(o?.srv ?? server);
      const r = await login({ tenantSlug: t.trim(), email: (o?.mail ?? email).trim(), password: o?.pw ?? password, ...(needCode ? { totpCode: totpCode.trim() } : {}) });
      await prefs.set("company", t.trim());
      setPassword("");
      if (r.needsPasswordChange) setChoosing(true);
      else if (r.needsEnrollment) setEnrolling(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_required") {
        setNeedCode(true);
        setError("Enter the 6-digit code from your authenticator app.");
      } else setError(err instanceof ApiError && err.status === 401 ? "The company, email or password is not right. Please check and try again." : messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (enrolling) return <EnrollmentScreen />;
  if (choosing) return <ChooseOwnPasswordScreen onEnroll={() => { setChoosing(false); setEnrolling(true); }} onCancel={() => { void logout(); setChoosing(false); }} />;
  if (activating) return <ActivateScreen onDone={() => setActivating(false)} />;
  return (
    <Frame title="Sign in to Northgate HRIS">
      <Card>
        <TextField label="Company ID" hint="The short name your company uses, for example acme" value={tenantSlug} onChange={setTenant} autoCapitalize="none" />
        {/* always visible; if the company has not switched a way on, the server answers with a clear message when it is tried */}
        <View style={{ gap: 8 }}>
          <Button label="Continue with Microsoft" onPress={() => void withProvider("microsoft")} busy={busy} disabled={!tenantSlug.trim()} />
          <Button label="Continue with Google" onPress={() => void withProvider("google")} busy={busy} disabled={!tenantSlug.trim()} />
          {ways.password ? <T v="muted" style={{ textAlign: "center" }}>or sign in with your password</T> : null}
        </View>
        {ways.password ? <>
        <TextField label="Work email" value={email} onChange={setEmail} keyboard="email-address" autoCapitalize="none" autoComplete="email" />
        <TextField label="Password" value={password} onChange={setPassword} secure autoCapitalize="none" autoComplete="current-password" />
        {needCode ? <TextField label="Verification code" hint="Six digits from your authenticator app" value={totpCode} onChange={setCode} keyboard="number-pad" autoComplete="one-time-code" maxLength={8} mono /> : null}
        </> : null}
        <ErrorNote error={error} />
        {ways.password ? <Button kind="primary" label={busy ? "Signing in…" : "Sign in"} onPress={() => void submit()} busy={busy} disabled={!tenantSlug.trim() || !email.trim() || !password} /> : null}
      </Card>
      {Platform.OS === "web" ? null : <Card title="Server">
        {showServer ? (
          <TextField label="Server address" hint="Where your company's Northgate API runs, for example https://hris.example.com or http://192.168.1.10:3000 for the demo" value={server} onChange={setServerText} autoCapitalize="none" keyboard="url" mono />
        ) : (
          <T v="mono">{server}</T>
        )}
        <Button small kind="ghost" label={showServer ? "Done" : "Change server"} onPress={() => setShowServer(!showServer)} />
      </Card>}
      {DevSignIn && process.env.EXPO_PUBLIC_DEMO_PASSWORD ? (
        <DevSignIn
          busy={busy}
          onPick={(mail) => {
            const tenant = process.env.EXPO_PUBLIC_DEMO_COMPANY || "acme-demo";
            const pw = process.env.EXPO_PUBLIC_DEMO_PASSWORD ?? "";
            const srv = process.env.EXPO_PUBLIC_DEMO_SERVER || server;
            setTenant(tenant);
            setEmail(mail);
            setPassword(pw);
            setServerText(srv);
            void submit({ tenant, mail, pw, srv });
          }}
        />
      ) : null}
      <Button kind="ghost" label="I have an invitation or a reset link" onPress={() => setActivating(true)} />
    </Frame>
  );
}

/** Two-step verification set-up for the staff roles that must have it. */
export function EnrollmentScreen() {
  const [key, setKey] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const start = useAction();
  const confirm = useAction();
  useEffect(() => {
    void start.run(async () => setKey(await beginEnrollment()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (recovery)
    return (
      <Frame title="Keep your recovery codes" intro="If you lose your phone, each of these codes lets you sign in once. They are shown only now. Keep them somewhere safe.">
        <Card>
          <SecretBox value={recovery.join("\n")} />
          <Button label="Share or save as a text file" icon="share-outline" onPress={() => void saveText("northgate-recovery-codes.txt", `${recovery.join("\n")}\n`, "text/plain")} />
          <Button kind="primary" label="I have saved them: continue" onPress={() => void startSession()} />
        </Card>
      </Frame>
    );
  return (
    <Frame title="Set up two-step verification" intro="Your role needs a second step when you sign in. Add this account to an authenticator app, then enter the 6-digit code it shows.">
      <Card>
        {start.busy && !key ? <Loading what="your setup key" /> : null}
        <ErrorNote error={start.error} />
        {key ? (
          <>
            <T>In your authenticator app choose "enter a setup key", then type or paste this key:</T>
            <SecretBox value={key.secret.replace(/(.{4})/g, "$1 ").trim()} />
            <Button small icon="copy-outline" label="Copy the key" onPress={() => void Clipboard.setStringAsync(key.secret).then(() => setCopied("Key copied. It is cleared from the clipboard in 60 seconds."))} />
            <Note message={copied} />
            <TextField label="Code from the app" hint="Six digits" value={code} onChange={setCode} keyboard="number-pad" autoComplete="one-time-code" maxLength={8} mono />
            <ErrorNote error={confirm.error} />
            <Button
              kind="primary"
              label={confirm.busy ? "Checking…" : "Confirm"}
              busy={confirm.busy}
              disabled={code.trim().length < 6}
              onPress={async () => {
                const codes = await confirm.run(() => confirmEnrollment(code));
                if (codes) setRecovery(codes);
                setTimeout(() => void Clipboard.setStringAsync(""), 60_000);
              }}
            />
          </>
        ) : null}
        <Button kind="ghost" label="Cancel and sign out" onPress={() => void logout()} />
      </Card>
    </Frame>
  );
}

/** Choose a password from an invitation or reset link (paste the whole link, or type the company and the token). */
/** After signing in with the company's starting password (D239): the person chooses their own before anything else. Same as the web app. */
export function ChooseOwnPasswordScreen({ onEnroll, onCancel }: { onEnroll: () => void; onCancel: () => void }) {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const act = useAction();
  return (
    <Frame title="Choose your own password" intro="You signed in with your company's starting password. Choose a password only you know; you will use it from now on.">
      <Card>
        <TextField label="New password" hint="Your company sets the minimum length. A long phrase is best." value={pw} onChange={setPw} secure autoCapitalize="none" autoComplete="new-password" />
        <TextField label="Repeat the new password" value={again} onChange={setAgain} secure autoCapitalize="none" autoComplete="new-password" error={again && pw !== again ? "The passwords do not match." : null} />
        <ErrorNote error={act.error} />
        <Button
          kind="primary"
          label="Save and continue"
          busy={act.busy}
          disabled={!pw || pw !== again}
          onPress={async () => {
            let enroll = false;
            const ok = await act.run(async () => { enroll = (await changeStartingPassword(pw)).needsEnrollment; });
            if (ok && enroll) onEnroll();
          }}
        />
        <Button kind="ghost" label="Back to sign in" onPress={onCancel} />
      </Card>
    </Frame>
  );
}

export function ActivateScreen({ onDone }: { onDone: () => void }) {
  const [link, setLink] = useState("");
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [done, setDone] = useState(false);
  const act = useAction();
  const parsed = (() => {
    const q = link.split("?")[1] ?? "";
    const p = Object.fromEntries(q.split("&").map((x) => x.split("=").map((s) => decodeURIComponent(s ?? ""))));
    return { company: (p["company"] as string | undefined) ?? "", token: (p["token"] as string | undefined) ?? "" };
  })();
  return (
    <Frame title="Activate your account" intro="Paste the link from your invitation or password-reset e-mail, then choose a password you do not use anywhere else.">
      <Card>
        {done ? (
          <>
            <Note message="Your account is ready. You can sign in now." />
            <Button kind="primary" label="Go to sign in" onPress={onDone} />
          </>
        ) : (
          <>
            <TextField label="Link from the e-mail" value={link} onChange={setLink} autoCapitalize="none" multiline rows={3} mono error={link && (!parsed.company || !parsed.token) ? "This link is incomplete. Ask your administrator for a new one." : null} />
            {parsed.company ? <T v="muted">Company: {parsed.company}</T> : null}
            <TextField label="New password" hint="Your company sets the minimum length. A long phrase is best." value={pw} onChange={setPw} secure autoCapitalize="none" autoComplete="new-password" />
            <TextField label="Repeat the password" value={again} onChange={setAgain} secure autoCapitalize="none" autoComplete="new-password" error={again && pw !== again ? "The passwords do not match." : null} />
            <ErrorNote error={act.error} />
            <Button
              kind="primary"
              label="Activate account"
              busy={act.busy}
              disabled={!parsed.company || !parsed.token || !pw || pw !== again}
              onPress={async () => {
                const ok = await act.run(() => activate({ tenantSlug: parsed.company, token: parsed.token, password: pw }));
                setPw("");
                setAgain("");
                if (ok) setDone(true);
              }}
            />
            <Button kind="ghost" label="Back to sign in" onPress={onDone} />
          </>
        )}
      </Card>
    </Frame>
  );
}

/** Shown when biometric unlock is on: the stored session is used only after Face ID / fingerprint (or the device passcode). */
export function LockScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const [error, setError] = useState<string | null>(null);
  async function unlock() {
    setError(null);
    const r = await LocalAuthentication.authenticateAsync({ promptMessage: "Unlock Northgate HRIS", cancelLabel: "Cancel", disableDeviceFallback: false });
    if (r.success) onUnlocked();
    else if (r.error !== "user_cancel" && r.error !== "app_cancel" && r.error !== "system_cancel") setError("Could not confirm it is you. Try again, or sign out and sign in with your password.");
  }
  useEffect(() => {
    void unlock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Frame title="Northgate HRIS is locked" intro="Unlock with Face ID, your fingerprint or your device passcode.">
      <Card>
        <ErrorNote error={error} />
        <Button kind="primary" icon="finger-print" label="Unlock" onPress={() => void unlock()} />
        <Button kind="ghost" label="Sign out" onPress={() => void logout()} />
      </Card>
    </Frame>
  );
}

export async function biometricAvailable(): Promise<boolean> {
  try {
    return (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
  } catch {
    return false;
  }
}
