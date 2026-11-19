import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, requirePermission, SERVICES, type HttpRequest } from "../http.js";

/**
 * Sign-in accounts for employees without e-mail (D239): the company's starting password, automatic accounts for new hires on or off, and
 * accounts for everyone already on file. Only people who manage users (user.manage) may see or change any of it.
 */
@Controller("v1/employee-accounts")
export class EmployeeAccountsController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("settings")
  async settings(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "user.manage", { tenantId: principal.tenantId });
    return this.s.accounts.settings(principal.tenantId);
  }

  /** { startingPassword?, autoCreate? }. The password is never returned or logged. */
  @Put("settings")
  async setSettings(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "user.manage", { tenantId: principal.tenantId });
    return this.s.accounts.setSettings(principal.tenantId, principal.userId, body);
  }

  /** Accounts for everyone on file with a work e-mail and none yet: { dryRun?: true } says what would happen first. */
  @Post("create-missing")
  @HttpCode(200)
  async createMissing(@Body() body: { dryRun?: unknown } | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "user.manage", { tenantId: principal.tenantId });
    return this.s.accounts.createMissing(principal.tenantId, principal.userId, { dryRun: body?.dryRun === true });
  }
}
