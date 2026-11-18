// Serves the web build of the app (`npm run build:web` → dist/) and forwards /v1 and /health to the API, so the browser talks to one
// origin and the API needs no CORS — the same arrangement as apps/web (vite proxy in development, a reverse proxy in a deployment).
// No dependencies: Node's own http module.
//
//   npm run build:web && npm run serve:web            # http://localhost:8090, API at http://localhost:3000
//   API_URL=http://192.168.1.10:3000 PORT=8090 npm run serve:web
//
// For a real deployment put dist/ behind the same reverse proxy as apps/web and copy the security headers below (docs/web-hosting.md).
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../dist", import.meta.url)));
const API = new URL(process.env.API_URL ?? "http://localhost:3000");
const PORT = Number(process.env.PORT ?? 8090);

// react-native-web writes its styles at run time, so styles need 'unsafe-inline'; scripts stay 'self' only (the build has no inline script).
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
const SECURITY = { "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" };
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".svg": "image/svg+xml", ".ttf": "font/ttf", ".woff": "font/woff", ".woff2": "font/woff2" };

if (!existsSync(join(ROOT, "index.html"))) {
  console.error("No web build found. Run `npm run build:web` first.");
  process.exit(1);
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://local");
  if (url.pathname.startsWith("/v1/") || url.pathname === "/health") {
    const send = API.protocol === "https:" ? httpsRequest : httpRequest;
    const up = send(
      { protocol: API.protocol, hostname: API.hostname, port: API.port, method: req.method, path: url.pathname + url.search, headers: { ...req.headers, host: API.host } },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () => {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "bad_gateway", message: `The API at ${API.origin} is not answering.` }));
    });
    req.pipe(up);
    return;
  }
  // static files; anything else is the app (client-side routes such as /s/people/123)
  const safe = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
  let file = join(ROOT, safe);
  if (!file.startsWith(ROOT) || !existsSync(file) || statSync(file).isDirectory()) file = join(ROOT, "index.html");
  const immutable = file.includes(`${join("_expo", "static")}`);
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache", ...SECURITY });
  createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`Northgate web app on http://localhost:${PORT} (API ${API.origin})`));
