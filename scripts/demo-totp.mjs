// An authenticator app in a script, for trying the DEMO on a machine where you do not want to use a phone.
//
//   node scripts/demo-totp.mjs "ABCD EFGH IJKL MNOP QRST UVWX"      (the setup key shown on the sign-in page)
//   node scripts/demo-totp.mjs --watch "ABCD EFGH ..."              (keeps printing the current code until you press Ctrl+C)
//
// It does NOT switch off, skip or weaken two-step verification: the page still asks for the code and the server still checks it. It only does
// what an authenticator app does with the key the page showed you (six digits, new every 30 seconds). Treat the key like a password: anyone who has
// it can make the codes. Use it only for the fake demo accounts. Needs the project's packages installed (pnpm install).
import { pathToFileURL } from "node:url";
import { Secret, TOTP } from "otpauth";

const PERIOD = 30;

export function totpNow(key, at = new Date()) {
  const clean = String(key ?? "").replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z2-7]{16,}$/.test(clean)) throw new Error("That is not a setup key. Copy the key shown on the sign-in page (letters and the digits 2 to 7, in groups of four).");
  return new TOTP({ secret: Secret.fromBase32(clean), digits: 6, period: PERIOD }).generate({ timestamp: at.getTime() });
}

/** The number of the current 30-second step (the same number the server uses). */
export function currentStep(at = new Date()) {
  return Math.floor(at.getTime() / 1000 / PERIOD);
}

/** Seconds until the current code stops being the current code (1 to 30). */
export function secondsLeft(at = new Date()) {
  return PERIOD - (Math.floor(at.getTime() / 1000) % PERIOD);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const watch = args[0] === "--watch";
  const key = (watch ? args.slice(1) : args).join(" ");
  try {
    if (!watch) {
      const left = secondsLeft();
      console.log(`${totpNow(key)}   (valid for about ${left} more second${left === 1 ? "" : "s"}; if it is nearly up, run this again for the next one)`);
    } else {
      totpNow(key); // stop at once, with a clear message, if the key is not a key
      let shown = -1;
      const tick = () => {
        const step = currentStep();
        if (step === shown) return; // once per 30 seconds, not once per check
        shown = step;
        console.log(`${new Date().toLocaleTimeString()}  ${totpNow(key)}   (${secondsLeft()} s left in this code)`);
      };
      tick();
      setInterval(tick, 500);
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
