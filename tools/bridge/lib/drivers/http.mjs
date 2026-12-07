// Driver "http": asks a device or its software for the punches in a time window, over HTTP or HTTPS (JSON or CSV back).
// Everything vendor-specific is in the config: the URL, method, sign-in, the request body with {{from}} and {{to}} placeholders, paging,
// where the list of records is in the reply, and the field mapping. So a REST API or a device with a web API (for example Hikvision
// ISAPI) is a config entry. Each poll asks from the newest punch seen (less a short overlap) to now; Northgate ignores punches it has.
import { request } from "../http.mjs";
import { instantInOffset } from "../time.mjs";
import { getPath } from "../util.mjs";
import { mapRecord, mappingProblems } from "../mapping.mjs";

const DEFAULT_OVERLAP_SECONDS = 120;
const DEFAULT_LOOKBACK_MINUTES = 1440;
const MAX_PAGES = 200;

function fill(text, vars) {
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] === undefined ? `{{${k}}}` : vars[k]));
}
function fillDeep(v, vars) {
  if (typeof v === "string") return fill(v, vars);
  if (Array.isArray(v)) return v.map((x) => fillDeep(x, vars));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillDeep(x, vars)]));
  return v;
}
function setPath(obj, path, value) {
  const keys = path.split(".");
  let cur = obj;
  for (const k of keys.slice(0, -1)) cur = cur[k] ??= {};
  cur[keys.at(-1)] = value;
}
function parseCsv(text, delimiter) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const head = lines.shift()?.split(delimiter).map((s) => s.trim().replace(/^"|"$/g, "")) ?? [];
  return lines.map((l) => {
    const cells = l.split(delimiter).map((s) => s.trim().replace(/^"|"$/g, ""));
    const raw = Object.fromEntries(head.map((h, i) => [h, cells[i]]));
    cells.forEach((c, i) => (raw[i] = c));
    return raw;
  });
}

export default {
  name: "http",
  describe: "A device or software with a web API (JSON or CSV), asked for the punches in a time window",
  validate(o) {
    const out = [];
    try {
      const u = new URL(o.url);
      if (!["http:", "https:"].includes(u.protocol)) out.push("options.url must be http or https");
    } catch {
      out.push("options.url must be a full URL");
    }
    if (o.auth !== undefined && !["none", "basic", "bearer", "digest"].includes(o.auth?.type)) out.push('options.auth.type must be "none", "basic", "bearer" or "digest"');
    if (["basic", "digest"].includes(o.auth?.type) && (!o.auth.username || o.auth.password === undefined)) out.push("options.auth needs username and password");
    if (o.auth?.type === "bearer" && !o.auth.token) out.push("options.auth needs token");
    if (o.responseType !== undefined && !["json", "csv"].includes(o.responseType)) out.push('options.responseType must be "json" or "csv"');
    if (o.paging !== undefined && (!["body", "query"].includes(o.paging.in) || !o.paging.offsetKey || !o.paging.limitKey || !(o.paging.limit > 0))) out.push('options.paging needs in ("body" or "query"), offsetKey, limitKey and limit');
    return [...out, ...mappingProblems(o.fields, "options.fields")];
  },
  async poll({ options: o, cursor, now, offset }) {
    const to = now;
    const last = cursor?.lastTime ? new Date(cursor.lastTime) : null;
    const from = last ? new Date(last.getTime() - (o.overlapSeconds ?? DEFAULT_OVERLAP_SECONDS) * 1000) : new Date(to.getTime() - (o.initialLookbackMinutes ?? DEFAULT_LOOKBACK_MINUTES) * 60_000);
    const vars = {
      from: from.toISOString().replace(/\.\d{3}Z$/, "Z"),
      to: to.toISOString().replace(/\.\d{3}Z$/, "Z"),
      fromOffset: instantInOffset(from, offset),
      toOffset: instantInOffset(to, offset),
      fromEpoch: String(Math.floor(from.getTime() / 1000)),
      toEpoch: String(Math.floor(to.getTime() / 1000)),
    };
    const method = (o.method ?? "GET").toUpperCase();
    const punches = [];
    let rejected = 0;
    let position = 0;
    let total = NaN;
    for (let page = 0; page < MAX_PAGES; page++) {
      let url = fill(o.url, vars);
      let body = o.body === undefined ? undefined : fillDeep(structuredClone(o.body), vars);
      if (o.paging) {
        if (o.paging.in === "query") {
          const u = new URL(url);
          u.searchParams.set(o.paging.offsetKey, String(position));
          u.searchParams.set(o.paging.limitKey, String(o.paging.limit));
          url = u.toString();
        } else {
          body = typeof body === "object" && body !== null ? body : {};
          setPath(body, o.paging.offsetKey, position);
          setPath(body, o.paging.limitKey, o.paging.limit);
        }
      }
      const res = await request({
        url,
        method,
        headers: fillDeep(o.headers ?? {}, vars),
        ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
        auth: o.auth ?? { type: "none" },
        insecureTls: o.insecureTls === true,
        timeoutMs: (o.timeoutSeconds ?? 30) * 1000,
      });
      if (res.status < 200 || res.status >= 300) throw new Error(`the device or software answered HTTP ${res.status}`);
      let rows;
      if ((o.responseType ?? "json") === "csv") rows = parseCsv(res.text, o.delimiter ?? ",");
      else {
        let json;
        try {
          json = JSON.parse(res.text);
        } catch {
          throw new Error("the reply is not JSON");
        }
        rows = getPath(json, o.recordsPath ?? "");
        if (rows === undefined || rows === null) rows = [];
        if (!Array.isArray(rows)) throw new Error(`options.recordsPath "${o.recordsPath ?? ""}" does not point at a list`);
        if (o.paging?.totalPath !== undefined) total = Number(getPath(json, o.paging.totalPath));
      }
      for (const raw of rows) {
        const r = mapRecord(raw, o.fields, offset);
        if (r.punch) punches.push(r.punch);
        else rejected++;
      }
      if (!o.paging) break;
      position += rows.length;
      if (rows.length < o.paging.limit || (Number.isFinite(total) && position >= total)) break;
    }
    const newest = punches.reduce((m, p) => Math.max(m, new Date(p.time).getTime()), 0);
    const lastTime = newest > 0 ? new Date(Math.max(newest, last?.getTime() ?? 0)).toISOString() : (cursor?.lastTime ?? from.toISOString());
    return { punches, rejected, cursor: { lastTime } };
  },
};
