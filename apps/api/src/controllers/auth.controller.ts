import { Body, Controller, HttpCode, Inject, Post, Req } from "@nestjs/common";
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
