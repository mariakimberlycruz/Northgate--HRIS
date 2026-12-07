// One HTTP(S) request with the ways devices and their software ask for sign-in: none, Basic, Bearer, or Digest (Hikvision and many others).
// Uses node:http and node:https rather than fetch so a device's self-signed certificate can be accepted when the config says so.
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";

function once({ url, method, headers, body, insecureTls, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, { method, headers, timeout: timeoutMs, ...(u.protocol === "https:" && insecureTls ? { rejectUnauthorized: false } : {}) }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (c) => {
        size += c.length;
        if (size > 50_000_000) req.destroy(new Error("response larger than 50 MB"));
        else chunks.push(c);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const hash = (s, alg) => createHash(alg).update(s).digest("hex");

function digestHeader(challenge, { method, uri, user, pass }) {
  const p = {};
  for (const m of challenge.replace(/^Digest\s+/i, "").matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) p[m[1].toLowerCase()] = m[2] ?? m[3];
  const alg = /sha-256/i.test(p.algorithm ?? "") ? "sha256" : "md5";
  const cnonce = randomBytes(8).toString("hex");
  const nc = "00000001";
  const qop = (p.qop ?? "").split(",").map((s) => s.trim()).includes("auth") ? "auth" : undefined;
  const ha1 = hash(`${user}:${p.realm}:${pass}`, alg);
  const ha2 = hash(`${method}:${uri}`, alg);
  const response = qop ? hash(`${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`, alg) : hash(`${ha1}:${p.nonce}:${ha2}`, alg);
  const parts = [`username="${user}"`, `realm="${p.realm}"`, `nonce="${p.nonce}"`, `uri="${uri}"`, `response="${response}"`];
  if (p.opaque) parts.push(`opaque="${p.opaque}"`);
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  if (p.algorithm) parts.push(`algorithm=${p.algorithm}`);
  return `Digest ${parts.join(", ")}`;
}

/** @param auth {type: "none"|"basic"|"bearer"|"digest", username?, password?, token?} */
export async function request({ url, method = "GET", headers = {}, body, auth = { type: "none" }, insecureTls = false, timeoutMs = 30_000 }) {
  const h = { ...headers };
  if (body !== undefined && !Object.keys(h).some((k) => k.toLowerCase() === "content-type")) h["content-type"] = "application/json";
  if (body !== undefined) h["content-length"] = String(Buffer.byteLength(body));
  if (auth.type === "basic") h.authorization = `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString("base64")}`;
  if (auth.type === "bearer") h.authorization = `Bearer ${auth.token}`;
  const args = { url, method, headers: h, body, insecureTls, timeoutMs };
  let res = await once(args);
  if (auth.type === "digest" && res.status === 401 && /^Digest/i.test(String(res.headers["www-authenticate"] ?? ""))) {
    const u = new URL(url);
    h.authorization = digestHeader(String(res.headers["www-authenticate"]), { method, uri: u.pathname + u.search, user: auth.username, pass: auth.password });
    res = await once({ ...args, headers: h });
  }
  return res;
}
