import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Redirect, Req } from "@nestjs/common";
import { SSO_PROVIDERS, type SsoProvider } from "@northgate/platform-identity";
import { DomainError, parse, schemas } from "@northgate/validation";
import type { Services } from "../compose.js";
import { AllowEnrollment, AllowPasswordChange, authOf, Public, SERVICES, type HttpRequest } from "../http.js";

@Controller("v1/auth")
export class AuthController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Public()
  @Post("login")
  @HttpCode(200)
  login(@Body() body: unknown, @Req() req: HttpRequest) {
    const input = parse(schemas.login, body);
    const ua = req.headers["user-agent"];
    return this.s.auth.login({ ...input, ip: req.ip, userAgent: Array.isArray(ua) ? ua[0] : ua });
  }

  /** The sign-in page asks, once the company is typed, which ways that company allows (only ways this server can do are offered). */
  @Public()
  @Get("options")
  async options(@Query("tenant") tenant: unknown, @Query("app") app: unknown) {
    const slug = typeof tenant === "string" ? tenant.slice(0, 64) : "";
    const o = await this.s.tenants.signInOptions(slug);
    // the phone app can only use a provider when the server has the app's return address
    const on = app === "1" && !this.s.sso.appReady() ? [] : this.s.sso.configured();
    return { password: o.password, microsoft: o.microsoft && on.includes("microsoft"), google: o.google && on.includes("google") };
  }

  /** Step 1 of Microsoft / Google sign-in: the address to send the person to. { url, state }; the page keeps the state to check on return. */
  @Public()
  @Post("sso/:provider/start")
  @HttpCode(200)
  async ssoStart(@Param("provider") provider: string, @Body() body: unknown) {
    if (!SSO_PROVIDERS.includes(provider as SsoProvider)) throw new DomainError(404, "not_found", "Unknown sign-in provider.");
    const { tenantSlug, app } = parse(schemas.ssoStart, body);
    const o = await this.s.tenants.signInOptions(tenantSlug);
    if (!o[provider as SsoProvider]) throw new DomainError(403, "sso_not_enabled", "Your company has not switched on that way of signing in.");
    return this.s.sso.start(provider as SsoProvider, tenantSlug, app === true);
  }

  /**
   * The phone app's way back from Microsoft / Google: the provider sends the person's browser here, and this hands the answer to the app by
   * its own link (northgate://sso). Nothing is signed in here; the app must still finish with the secret it was given at the start.
   */
  @Public()
  @Get("sso/app-return")
  @Redirect()
  appReturn(@Query("code") code: unknown, @Query("state") state: unknown, @Query("error") error: unknown) {
    const q = new URLSearchParams();
    if (typeof code === "string" && typeof state === "string" && code.length < 4096 && state.length < 4096) {
      q.set("code", code);
      q.set("state", state);
    } else q.set("error", typeof error === "string" ? "denied" : "failed");
    return { url: `northgate://sso?${q.toString()}`, statusCode: 302 };
  }

  /** Step 2: the provider sent the person back with a code. The answer is a normal session, like /login. */
  @Public()
  @Post("sso/complete")
  @HttpCode(200)
  async ssoComplete(@Body() body: unknown, @Req() req: HttpRequest) {
    const { code, state, appVerifier } = parse(schemas.ssoComplete, body);
    const st = await this.s.sso.readState(state);
    const identity = await this.s.sso.identify(st.provider, code, st.nonce, st.appChallenge ? { challenge: st.appChallenge, verifier: appVerifier } : null);
    const ua = req.headers["user-agent"];
    return this.s.auth.loginWithIdentity({ tenantSlug: st.tenantSlug, identity, ip: req.ip, userAgent: Array.isArray(ua) ? ua[0] : ua });
  }

  @Public()
  @Post("activate")
  @HttpCode(204)
  async activate(@Body() body: unknown): Promise<void> {
    await this.s.auth.activate(parse(schemas.activate, body));
  }

  @Public()
  @Post("refresh")
  @HttpCode(200)
  refresh(@Body() body: unknown) {
    return this.s.auth.refresh(parse(schemas.refresh, body).refreshToken);
  }

  @AllowEnrollment()
  @Post("mfa/enroll")
  @HttpCode(200)
  enroll(@Req() req: HttpRequest) {
    return this.s.auth.enrollMfa(authOf(req).claims);
  }

  @AllowEnrollment()
  @Post("mfa/verify")
  @HttpCode(200)
  verify(@Body() body: unknown, @Req() req: HttpRequest) {
    return this.s.auth.verifyMfa(authOf(req).claims, parse(schemas.mfaVerify, body).code);
  }

  /** The first sign-in with a starting password (D239): { password } becomes the person's own; the answer is a normal session. */
  @AllowPasswordChange()
  @Post("starting-password")
  @HttpCode(200)
  changeStartingPassword(@Body() body: unknown, @Req() req: HttpRequest) {
    const b = (body ?? {}) as { password?: unknown };
    if (typeof b.password !== "string" || b.password.length > 256) throw new DomainError(400, "validation_error", "Invalid request: password is text.");
    return this.s.auth.changeStartingPassword(authOf(req).claims, b.password);
  }

  @AllowEnrollment()
  @AllowPasswordChange()
  @Post("logout")
  @HttpCode(204)
  async logout(@Req() req: HttpRequest): Promise<void> {
    await this.s.auth.logout(authOf(req).claims);
  }

  @AllowEnrollment()
  @AllowPasswordChange()
  @Post("revoke-all")
  @HttpCode(204)
  async revokeAll(@Req() req: HttpRequest): Promise<void> {
    await this.s.auth.revokeAll(authOf(req).claims);
  }
}
