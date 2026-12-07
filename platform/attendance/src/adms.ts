// The ZKTeco "ADMS" push protocol (also called the iclock or PUSH protocol), as most biometric time clocks sold in the Philippines speak it,
// including many unbranded ones (D317). Pure functions only: reading an attendance log upload, the reply to a device's hello, and the device's
// local time. No database, no network, no vendor SDK.
//
// The device: GET  /iclock/cdata?SN=...&options=all        says hello; the reply sets what it sends and how often
//             POST /iclock/cdata?SN=...&table=ATTLOG&Stamp= uploads attendance lines; the reply is "OK: <lines>"
//             GET  /iclock/getrequest?SN=...                polls for commands; Northgate never sends any, so the reply is "OK"
//             POST /iclock/devicecmd?SN=...                 reports on a command; "OK"
// Northgate asks only for attendance logs. A device can also upload users, fingerprint and face templates and photos; it is told not to,
// and anything other than an attendance log is thrown away unread (biometric templates never leave the device).

export interface AttlogRecord {
  /** Line number in the upload, from 1. */
  line: number;
  /** The person's ID on the device (its "PIN" or user number), matched to an employee's biometric ID. */
  pin: string;
  /** The device's own local date and time, "YYYY-MM-DD HH:MM:SS". It carries no zone. */
  local: string;
  /** The in/out key pressed: 0 check-in, 1 check-out, 2 break-out, 3 break-in, 4 overtime-in, 5 overtime-out. Null when absent. */
  status: number | null;
  /** How the person was verified (fingerprint, face, card, password). Kept only for the record. */
  verify: number | null;
}

export const DEVICE_SERIAL = /^[A-Za-z0-9_-]{4,40}$/;
export const DEVICE_PIN = /^[0-9A-Za-z]{1,24}$/;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const MAX_LINES = 5000;

const int = (s: string | undefined): number | null => (s !== undefined && /^\d{1,3}$/.test(s.trim()) ? Number(s.trim()) : null);

/** Reads an ATTLOG upload. Each bad line is reported by number and the rest are still read. */
export function parseAttlog(body: string): { records: AttlogRecord[]; bad: number[] } {
  const records: AttlogRecord[] = [];
  const bad: number[] = [];
  const lines = body.split(/\r?\n/).slice(0, MAX_LINES);
  lines.forEach((raw, i) => {
    const line = i + 1;
    if (raw.trim() === "") return;
    let pin: string | undefined;
    let local: string | undefined;
    let rest: string[];
    const tabs = raw.split("\t");
    if (tabs.length >= 2) {
      pin = tabs[0]!.trim();
      local = tabs[1]!.trim();
      rest = tabs.slice(2);
    } else {
      // some firmware separates with spaces: PIN DATE TIME STATUS VERIFY ...
      const words = raw.trim().split(/\s+/);
      pin = words[0];
      local = words.length >= 3 ? `${words[1]} ${words[2]}` : undefined;
      rest = words.slice(3);
    }
    if (!pin || !DEVICE_PIN.test(pin) || !local || !LOCAL.test(local) || deviceLocalToInstant(local, 0) === null) {
      bad.push(line);
      return;
    }
    records.push({ line, pin, local, status: int(rest[0]), verify: int(rest[1]) });
  });
  return { records, bad };
}

/** The device's local time as an instant, given the device's offset from UTC in minutes (Manila is +480). Null if it is not a real time. */
export function deviceLocalToInstant(local: string, utcOffsetMinutes: number): Date | null {
  const m = LOCAL.exec(local);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return null;
  const utc = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(utc);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null; // 30 February and the like
  return new Date(utc - utcOffsetMinutes * 60_000);
}

/** In or out from the key the person pressed. Null when the device does not say (then the scans of the day alternate). */
export function directionFromStatus(status: number | null): "in" | "out" | null {
  if (status === 0 || status === 3 || status === 4) return "in";
  if (status === 1 || status === 2 || status === 5) return "out";
  return null;
}

/** The reply to a device's hello: send attendance logs only, in real time, from where the last upload stopped. */
export function admsHandshake(serial: string, o: { utcOffsetMinutes: number; attlogStamp: string | null }): string {
  return [
    `GET OPTION FROM: ${serial}`,
    `ATTLOGStamp=${o.attlogStamp ?? "None"}`,
    // 9999: "already have everything", so the device does not upload its operation log (which can carry fingerprint templates) or photos
    "OPERLOGStamp=9999",
    "ATTPHOTOStamp=9999",
    "ErrorDelay=60",
    "Delay=30",
    "TransTimes=00:00;14:05",
    "TransInterval=1",
    "TransFlag=TransData AttLog",
    `TimeZone=${Math.round(o.utcOffsetMinutes / 60)}`,
    "Realtime=1",
    "Encrypt=None",
  ].join("\n");
}
