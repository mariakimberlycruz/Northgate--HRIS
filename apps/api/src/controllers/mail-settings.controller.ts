import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

/**
 * The company's own mail server (D188). Reading needs tenant.read or tenant.manage; changing and sending a test needs tenant.manage
 * (the owner). The password is write-only: no answer ever contains it.
 */
@Controller("v1/mail-settings")
export class MailSettingsController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async get(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.mailSettings.get(principal.tenantId, principal);
  }

  @Put()
  async update(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.mailSettings.update(principal.tenantId, principal, body);
  }

  @Post("test")
  @HttpCode(200)
  async test(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.mailSettings.test(principal.tenantId, principal, body);
  }
}
