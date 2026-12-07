// Small helpers shared by the bridge. No dependencies: the bridge needs only Node 22 or newer.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Reads "a.b.0.c" from an object. Returns undefined when any step is missing. */
export function getPath(obj, path) {
  if (path === "" || path === undefined || path === null) return obj;
  let cur = obj;
  for (const key of String(path).split(".")) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Replaces ${ENV:NAME} in every string of a parsed config, so tokens and passwords can live in the environment, not in the file. */
export function expandEnv(value, env = process.env) {
  if (typeof value === "string") {
    return value.replace(/\$\{ENV:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
      if (env[name] === undefined) throw new Error(`Environment variable ${name} is not set (used as \${ENV:${name}} in the config)`);
      return env[name];
    });
  }
  if (Array.isArray(value)) return value.map((v) => expandEnv(v, env));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v, env)]));
  return value;
}

/** A logger that writes one JSON line per event. Callers pass only what is safe to print: never tokens or passwords. */
export function makeLogger(write = (line) => process.stdout.write(line + "\n")) {
  const emit = (level, msg, extra) => write(JSON.stringify({ t: new Date().toISOString(), level, msg, ...extra }));
  return { info: (m, e) => emit("info", m, e), warn: (m, e) => emit("warn", m, e), error: (m, e) => emit("error", m, e) };
}

/** A URL with any user and password removed, for logs. */
export function safeUrl(u) {
  try {
    const url = new URL(u);
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return "(invalid url)";
  }
}
