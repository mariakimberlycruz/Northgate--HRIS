// RB-06: a request with a forged Host header is refused; our own host names and the health probe are answered.
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./harness";

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext({ http: { allowedHosts: ["hris.example.com"] } });
});
afterAll(() => ctx.close());

const get = (path: string, host: string) =>
  new Promise<number>((resolve, reject) => {
    const u = new URL(ctx.baseUrl);
    const r = request({ host: u.hostname, port: u.port, path, method: "GET", headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    r.on("error", reject);
    r.end();
  });

describe("trusted hosts (RB-06)", () => {
  it("a forged Host header gets 421 and never reaches a route", async () => {
    expect(await get("/v1/me", "evil.example.net")).toBe(421);
    expect(await get("/v1/auth/sso/microsoft/start", "evil.example.net")).toBe(421);
  });
  it("our own host name is served (401 here: not signed in), and /health answers any host", async () => {
    expect(await get("/v1/me", "hris.example.com")).toBe(401);
    expect(await get("/v1/me", "HRIS.EXAMPLE.COM")).toBe(401);
    expect(await get("/health", "10.0.0.7:3000")).toBe(200);
  });
});
