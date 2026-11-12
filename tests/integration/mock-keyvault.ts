import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import http from "node:http";

// A stand-in for the Azure Key Vault REST API (wrapkey / unwrapkey), for tests only. There is no free emulator for Key Vault, so this
// speaks the documented request and response shapes with a made-up AES key behind them. It proves the adapter's side of the exchange
// (paths, bearer token, versions, what it refuses); it does NOT prove anything about the real service.
export interface MockKeyVault {
  url: string;
  token: string;
  requests: Array<{ method: string; path: string; auth: string | undefined }>;
  /** Makes a new key version current, as a vault does when a key is rotated. Older versions keep working for unwrap. */
  rotate(name: string): void;
  close(): Promise<void>;
}

export async function startMockKeyVault(names: string[]): Promise<MockKeyVault> {
  const token = `mock-token-${randomBytes(6).toString("hex")}`;
  const keys = new Map<string, Array<{ version: string; secret: Buffer }>>();
  const add = (name: string) => keys.set(name, [...(keys.get(name) ?? []), { version: randomBytes(16).toString("hex"), secret: randomBytes(32) }]);
  for (const n of names) add(n);
  const requests: MockKeyVault["requests"] = [];
  const b64u = (b: Buffer) => b.toString("base64url");

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      requests.push({ method: req.method ?? "", path: url.pathname, auth: req.headers["authorization"] });
      const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
      if (req.headers["authorization"] !== `Bearer ${token}`) return send(401, { error: { code: "Unauthorized", message: "bad token" } });
      if (url.searchParams.get("api-version") !== "7.4") return send(400, { error: { code: "BadParameter", message: "api-version" } });
      const m = /^\/keys\/([^/]+)(?:\/([0-9a-f]+))?\/(wrapkey|unwrapkey)$/.exec(url.pathname);
      if (!m || req.method !== "POST") return send(404, { error: { code: "NotFound", message: "no such route" } });
      const list = keys.get(m[1]!);
      if (!list) return send(404, { error: { code: "KeyNotFound", message: "no such key" } });
      const ver = m[2] ? list.find((v) => v.version === m[2]) : list[list.length - 1];
      if (!ver) return send(404, { error: { code: "KeyNotFound", message: "no such version" } });
      let body: { alg?: string; value?: string };
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return send(400, { error: { code: "BadParameter", message: "json" } }); }
      if (body.alg !== "RSA-OAEP-256" || typeof body.value !== "string") return send(400, { error: { code: "BadParameter", message: "alg or value" } });
      const kid = `http://127.0.0.1:${(server.address() as { port: number }).port}/keys/${m[1]}/${ver.version}`;
      const input = Buffer.from(body.value, "base64url");
      if (m[3] === "wrapkey") {
        const iv = randomBytes(12);
        const c = createCipheriv("aes-256-gcm", ver.secret, iv);
        const ct = Buffer.concat([c.update(input), c.final()]);
        return send(200, { kid, value: b64u(Buffer.concat([iv, c.getAuthTag(), ct])) });
      }
      try {
        const d = createDecipheriv("aes-256-gcm", ver.secret, input.subarray(0, 12));
        d.setAuthTag(input.subarray(12, 28));
        return send(200, { kid, value: b64u(Buffer.concat([d.update(input.subarray(28)), d.final()])) });
      } catch {
        return send(400, { error: { code: "BadParameter", message: "could not unwrap" } });
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    token,
    requests,
    rotate: add,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
