import { useEffect, useState } from "react";
import { beginEnrollment, confirmEnrollment, saveText, startSession } from "../api";
import { Form, TextField, useAction } from "../kit";
import { ErrorNote, Loading, PageHeading } from "../ui";
import { QrCode } from "./qr-code";

// Two-step verification set-up, for the staff roles that must have it (owner, HR, payroll, approver). The key is shown as text to type
// into an authenticator app, or scanned from the QR code drawn here in the browser; the recovery codes are shown once, and the session starts only after the
// person says they have kept them. Nothing here is written to browser storage.

export function Enrollment() {
  const [key, setKey] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const start = useAction();
  const confirm = useAction();

  useEffect(() => {
    void start.run(async () => setKey(await beginEnrollment()));
  }, []);

  if (recovery) {
    return (
      <main id="main" className="login">
        <PageHeading>Keep your recovery codes</PageHeading>
        <p>If you lose your phone, each of these codes lets you sign in once. They are shown only now. Keep them somewhere safe, away from this computer's browser.</p>
        <ul className="plain codes" aria-label="Recovery codes">
          {recovery.map((c) => (
            <li key={c}>
              <code>{c}</code>
            </li>
          ))}
        </ul>
        <div className="row">
          <button type="button" onClick={() => saveText("northgate-recovery-codes.txt", `${recovery.join("\n")}\n`, "text/plain")}>
            Download as a text file
          </button>
          <button type="button" className="primary" onClick={() => startSession()}>
            I have saved them: continue
          </button>
        </div>
      </main>
    );
  }

  return (
    <main id="main" className="login">
      <PageHeading>Set up two-step verification</PageHeading>
      <p>Your role needs a second step when you sign in. Add this account to an authenticator app on your phone, then enter the 6-digit code it shows.</p>
      {start.busy && !key ? <Loading what="your setup key" /> : null}
      <ErrorNote error={start.error} />
      {key ? (
        <>
          <p>In your authenticator app choose "scan a QR code" and point your phone at this code:</p>
          <QrCode value={key.otpauthUri} label="QR code for your authenticator app" />
          <p>
            Cannot scan it? Choose "enter a setup key" instead, then type this key (spaces do not matter):
          </p>
          <p className="big setup-key" aria-label="Setup key">
            <code>{key.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
          </p>
          <details>
            <summary>Setup address (for apps that can open it)</summary>
            <p>
              <code className="wrap">{key.otpauthUri}</code>
            </p>
          </details>
          <Form
            label="Confirm two-step verification"
            onSubmit={async () => {
              const codes = await confirm.run(() => confirmEnrollment(code));
              if (codes) setRecovery(codes);
            }}
          >
            <TextField label="Code from the app" value={code} onChange={setCode} inputMode="numeric" autoComplete="one-time-code" maxLength={8} required hint="Six digits" />
            <ErrorNote error={confirm.error} />
            <button type="submit" className="primary" disabled={confirm.busy || code.trim().length < 6}>
              {confirm.busy ? "Checking…" : "Confirm"}
            </button>
          </Form>
        </>
      ) : null}
    </main>
  );
}
