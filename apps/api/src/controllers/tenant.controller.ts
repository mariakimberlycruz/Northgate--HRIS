import { Body, Controller, Get, Inject, Patch, Req } from "@nestjs/common";
import { forbidden, parse, schemas } from "@northgate/validation";
import type { Services } from "../compose.js";
import { authOf, requirePermission, SERVICES, type HttpRequest } from "../http.js";

@Controller("v1/tenant")
export class TenantController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async get(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "tenant.read", { tenantId: principal.tenantId });
    return this.s.tenants.getOwn(principal.tenantId);
  }

  /** The owner changes the company's name and minimum password length. Nothing else about a company is theirs to change. */
  @Patch()
  async update(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    if (!principal.grants.some((g) => g.permission === "tenant.manage" && g.scope === "tenant")) throw forbidden();
    const v = parse(schemas.patchTenantSettings, body);
    return this.s.tenants.updateSettings(principal.tenantId, principal.userId, v);
  }

  @Get("seats")
  async seats(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "tenant.read", { tenantId: principal.tenantId });
    return this.s.seats.status(principal.tenantId);
  }
}
