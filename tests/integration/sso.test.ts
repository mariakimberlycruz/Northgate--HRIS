import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPair, SignJWT } from "jose";
import { createTestContext, type TestContext, type TestTenant, type TestUser } from "./harness";

// Sign in with Microsoft or Google next to the password (D324), against a made-up provider: a key we hold signs the tokens and the token
// endpoint is answered by a stub. Made-up people and directory ids.
const MS_CLIENT = "ms-client-id";
const GOOGLE_CLIENT = "google-client-id";
const DIRECTORY = "11111111-2222-3333-4444-555555555555";
const OTHER_DIRECTORY = "99999999-2222-3333-4444-555555555555";

let ctx: TestContext;
let T: TestTenant;
let person: TestUser;
let privateKey: CryptoKey;
let nextToken: () => Promise<string> = async () => "";

beforeAll(async () => {
  const kp = await generateKeyPair("RS256");
  privateKey = kp.privateKey;
  ctx = await createTestContext({
    sso: {
      redirectUri: "http://web.test/",
      appRedirectUri: "http://api.test/v1/auth/sso/app-return",
      microsoft: { clientId: MS_CLIENT, clientSecret: "ms-secret" },
      google: { clientId: GOOGLE_CLIENT, clientSecret: "g-secret" },
      keyResolver: kp.publicKey,
      fetchImpl: (async () => ({ ok: true, json: async () => ({ id_token: await nextToken() }) })) as unknown as typeof fetch,
    },
  });
  T = await ctx.newTenant("sso", { seatLimit: 20 });
  person = await ctx.addUser(T, "employee");
});
afterAll(() => ctx.close());

// one owner sign-in for the file: each sign-in of this MFA role moves the fake clock on (a fresh authenticator code), and the
// made-up provider's tokens are stamped with real time, so too many sign-ins would make them look expired
let ownerToken: string | undefined;
const owner = async () => (ownerToken ??= (await ctx.signIn(T, T.owner)).accessToken);
const setSignIn = async (body: Record<string, unknown>) => ctx.http("PATCH", "/v1/tenant/sign-in", { token: await owner(), body });

function token(provider: "microsoft" | "google", nonce: string, over: Record<string, unknown> = {}, aud?: string) {
  const common = provider === "microsoft"
    ? { iss: `https://login.microsoftonline.com/${DIRECTORY}/v2.0`, tid: DIRECTORY, email: person.email, sub: "ms-sub-1" }
    : { iss: "https://accounts.google.com", email: person.email, email_verified: true, sub: "g-sub-1" };
  const { iss, sub, ...rest } = { ...common, ...over, nonce } as Record<string, unknown>;
  return new SignJWT(rest).setProtectedHeader({ alg: "RS256" }).setIssuer(String(iss)).setSubject(String(sub)).setAudience(aud ?? (provider === "microsoft" ? MS_CLIENT : GOOGLE_CLIENT)).setIssuedAt().setExpirationTime("5m").sign(privateKey);
}

/** The whole trip: start, "the provider answers", complete. */
async function trip(provider: "microsoft" | "google", over: Record<string, unknown> = {}, aud?: string, slug = T.slug) {
  const start = await ctx.http("POST", `/v1/auth/sso/${provider}/start`, { body: { tenantSlug: slug } });
  if (start.status !== 200) return { start, done: start };
  const url = new URL(start.body.url);
  const nonce = url.searchParams.get("nonce")!;
  nextToken = () => token(provider, nonce, over, aud);
  const done = await ctx.http("POST", "/v1/auth/sso/complete", { body: { code: "abc", state: start.body.state } });
  return { start, done };
}

describe("what the sign-in page is told", () => {
  it("shows only the password form until the company switches a provider on", async () => {
    const o = await ctx.http("GET", `/v1/auth/options?tenant=${T.slug}`);
    expect(o.body).toEqual({ password: true, microsoft: false, google: false });
    expect((await ctx.http("GET", "/v1/auth/options?tenant=no-such-company")).body).toEqual({ password: true, microsoft: false, google: false });
  });

  it("refuses to start for a provider the company has not switched on", async () => {
    expect((await trip("google")).start.status).toBe(403);
  });
});

describe("the owner's settings", () => {
  it("Microsoft needs the company's directory id", async () => {
    expect((await setSignIn({ microsoft: true })).body.code).toBe("directory_required");
    expect((await setSignIn({ microsoft: true, microsoftDirectory: "not-a-guid" })).status).toBe(400);
  });

  it("Google needs the company's Workspace domain (RB-03)", async () => {
    expect((await setSignIn({ google: true })).body.code).toBe("domain_required");
  });

  it("switches both on, keeps the password, and the page shows three choices", async () => {
    const r = await setSignIn({ microsoft: true, microsoftDirectory: DIRECTORY, google: true, googleDomain: `${T.slug}.test` });
    expect(r.status).toBe(200);
    expect(r.body.signIn).toMatchObject({ password: true, microsoft: true, google: true, microsoftDirectory: DIRECTORY });
    expect((await ctx.http("GET", `/v1/auth/options?tenant=${T.slug}`)).body).toEqual({ password: true, microsoft: true, google: true });
  });

  it("never lets every way be switched off", async () => {
    expect((await setSignIn({ password: false, microsoft: false, google: false })).body.code).toBe("no_sign_in_way");
  });

  it("only the owner may change it", async () => {
    const t = (await ctx.signIn(T, person)).accessToken;
    expect((await ctx.http("PATCH", "/v1/tenant/sign-in", { token: t, body: { password: false } })).status).toBe(403);
  });
});

describe("signing in with Microsoft", () => {
  it("links the account by e-mail the first time and gives a normal session", async () => {
    const { done } = await trip("microsoft");
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ scope: "full" });
    expect(done.body.refreshToken).toBeTruthy();
    const me = await ctx.http("GET", "/v1/me", { token: done.body.accessToken });
    expect(me.status).toBe(200);
    const links = (await ctx.admin.query(`SELECT provider, subject FROM user_identity WHERE tenant_id = $1`, [T.tenantId])).rows;
    expect(links).toEqual([{ provider: "microsoft", subject: "ms-sub-1" }]);
  });

  it("the session can be refreshed (our authenticator test does not apply to it)", async () => {
    const { done } = await trip("microsoft");
    const r = await ctx.http("POST", "/v1/auth/refresh", { body: { refreshToken: done.body.refreshToken } });
    expect(r.status).toBe(200);
  });

  it("after linking, the provider's account id counts, not the e-mail address", async () => {
    const { done } = await trip("microsoft", { email: "someone.else@example.test" });
    expect(done.status).toBe(200);
  });

  it("refuses an account of another Microsoft directory", async () => {
    const { done } = await trip("microsoft", { tid: OTHER_DIRECTORY, iss: `https://login.microsoftonline.com/${OTHER_DIRECTORY}/v2.0`, sub: "other" });
    expect(done.status).toBe(401);
    expect(done.body.code).toBe("invalid_credentials");
  });

  it("refuses an e-mail address nobody in the company has, with the same answer", async () => {
    const { done } = await trip("microsoft", { email: "stranger@example.test", sub: "stranger" });
    expect(done.status).toBe(401);
    expect(done.body.code).toBe("invalid_credentials");
  });

  it("refuses a token made for another app", async () => {
    expect((await trip("microsoft", {}, "someone-elses-client")).done.status).toBe(401);
  });

  it("refuses a token whose nonce is not ours", async () => {
    const start = await ctx.http("POST", "/v1/auth/sso/microsoft/start", { body: { tenantSlug: T.slug } });
    nextToken = () => token("microsoft", "not-the-nonce");
    expect((await ctx.http("POST", "/v1/auth/sso/complete", { body: { code: "abc", state: start.body.state } })).status).toBe(401);
  });

  it("refuses a state that was not issued here", async () => {
    const r = await ctx.http("POST", "/v1/auth/sso/complete", { body: { code: "abc", state: "garbage" } });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("sso_state_invalid");
  });

  it("a disabled person cannot enter", async () => {
    const p2 = await ctx.addUser(T, "employee");
    await ctx.admin.query(`UPDATE app_user SET status = 'disabled' WHERE id = $1`, [p2.userId]);
    const { done } = await trip("microsoft", { email: p2.email, sub: "p2" });
    expect(done.status).toBe(401);
  });
});

describe("signing in with Google", () => {
  it("works for a known person with a verified address", async () => {
    const { done } = await trip("google");
    expect(done.status).toBe(200);
    expect(done.body.scope).toBe("full");
  });

  it("refuses an address Google has not verified", async () => {
    const p3 = await ctx.addUser(T, "employee");
    expect((await trip("google", { email: p3.email, email_verified: false, sub: "p3" })).done.status).toBe(401);
  });

  it("is limited to the company's own Google Workspace domain: a matching address from another domain is refused", async () => {
    expect((await setSignIn({ googleDomain: "acme.test" })).status).toBe(200);
    expect((await trip("google")).done.status).toBe(401);
    expect((await trip("google", { hd: "acme.test" })).done.status).toBe(200);
    expect((await setSignIn({ googleDomain: null })).body.code).toBe("domain_required");
    await setSignIn({ googleDomain: `${T.slug}.test` });
  });
});

describe("turning the password off", () => {
  it("the owner must have linked their own Microsoft or Google account first, so the company cannot lock itself out", async () => {
    const r = await setSignIn({ password: false });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("link_yourself_first");
    // the owner signs in with Google once (their own address), which links it
    expect((await trip("google", { email: T.owner.email, sub: "owner-google" })).done.status).toBe(200);
  });

  it("the password form is refused, the buttons still work, and it can come back", async () => {
    expect((await setSignIn({ password: false })).status).toBe(200);
    const pw = await ctx.rawLogin(T.slug, person);
    expect(pw.status).toBe(403);
    expect(pw.body.code).toBe("password_login_disabled");
    expect((await trip("google")).done.status).toBe(200);
    expect((await ctx.http("POST", "/v1/auth/refresh", { body: { refreshToken: (await trip("google")).done.body.refreshToken } })).status).toBe(200);
    expect((await ctx.rawLogin(T.slug, T.owner)).status).toBe(403);
  });

  it("is recorded: links and sign-ins are in the security log", async () => {
    const ev = (await ctx.admin.query(`SELECT DISTINCT action FROM audit_log WHERE tenant_id = $1`, [T.tenantId])).rows.map((r) => r.action);
    expect(ev).toEqual(expect.arrayContaining(["auth.sso_linked", "auth.login", "auth.login_failed", "tenant.sign_in_changed"]));
  });
});

describe("the phone app's way (D324)", () => {
  async function appTrip(over: { verifier?: string | null } = {}) {
    const start = await ctx.http("POST", "/v1/auth/sso/google/start", { body: { tenantSlug: T.slug, app: true } });
    const url = new URL(start.body.url);
    nextToken = () => token("google", url.searchParams.get("nonce")!);
    const verifier = over.verifier === undefined ? start.body.verifier : over.verifier;
    const done = await ctx.http("POST", "/v1/auth/sso/complete", { body: { code: "abc", state: start.body.state, ...(verifier ? { appVerifier: verifier } : {}) } });
    return { start, url, done };
  }

  it("asks the provider to come back to the API's own address, and gives the app a secret", async () => {
    const { start, url } = await appTrip();
    expect(url.searchParams.get("redirect_uri")).toBe("http://api.test/v1/auth/sso/app-return");
    expect(start.body.verifier).toBeTruthy();
    expect(JSON.stringify(start.body.state)).not.toContain(start.body.verifier);
  });

  it("finishes with the secret, and refuses without it or with a wrong one (another app that caught the link)", async () => {
    expect((await appTrip()).done.status).toBe(200);
    expect((await appTrip({ verifier: null })).done.status).toBe(401);
    expect((await appTrip({ verifier: "guess" })).done.status).toBe(401);
  });

  it("the return address hands the answer to the app's link, and nothing else", async () => {
    const r = await fetch(`${ctx.baseUrl}/v1/auth/sso/app-return?code=c1&state=s1`, { redirect: "manual" });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("northgate://sso?code=c1&state=s1");
    const bad = await fetch(`${ctx.baseUrl}/v1/auth/sso/app-return?error=access_denied`, { redirect: "manual" });
    expect(bad.headers.get("location")).toBe("northgate://sso?error=denied");
  });

  it("the app is offered the buttons only when the server has its return address", async () => {
    expect((await ctx.http("GET", `/v1/auth/options?tenant=${T.slug}&app=1`)).body).toMatchObject({ microsoft: true, google: true });
  });
});
