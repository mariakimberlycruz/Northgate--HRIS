// RB-09 / RB-10 / RB-11 (Manual v1.8): the phone app talks to its API over HTTPS only. Plain http:// is accepted only in a development
// bundle (__DEV__, Expo Go / `expo start`) and only for this machine or a private LAN address, so the demo on 192.168.x.x keeps working
// while a release build can never be pointed (by a typo, a pasted link or a stored old value) at an unencrypted server.

const PRIVATE_HOST = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[::1\])$/;

export type ServerCheck = { ok: true; url: string } | { ok: false; reason: string };

/** Normalises a server address and says whether this build may use it. Empty means "use the default". */
export function checkServerUrl(input: string, dev: boolean): ServerCheck {
  const text = input.trim().replace(/\/+$/, "");
  if (!text) return { ok: false, reason: "Enter the server address." };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, reason: "The server address is not a web address. It should look like https://hris.example.com" };
  }
  if (u.username || u.password) return { ok: false, reason: "The server address must not contain a user name or password." };
  if (u.search || u.hash) return { ok: false, reason: "The server address must not contain ? or #." };
  if (u.protocol === "https:") return { ok: true, url: text };
  if (u.protocol === "http:" && dev && PRIVATE_HOST.test(u.hostname)) return { ok: true, url: text };
  return { ok: false, reason: "The server address must start with https:// (plain http is allowed only for a local demo in a development build)." };
}

/** The address a build starts with: EXPO_PUBLIC_API_URL at build time, else app.json extra.apiUrl, else (development only) this machine. */
export function defaultServer(fromEnv: string | undefined, fromConfig: string | undefined, dev: boolean): string {
  for (const c of [fromEnv, fromConfig]) {
    if (c && checkServerUrl(c, dev).ok) return c.trim().replace(/\/+$/, "");
  }
  return dev ? "http://localhost:3000" : "";
}
