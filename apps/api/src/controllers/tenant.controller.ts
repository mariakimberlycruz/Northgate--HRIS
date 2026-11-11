import { Controller, Get, Inject, Req } from "@nestjs/common";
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

  @Get("seats")
  async seats(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "tenant.read", { tenantId: principal.tenantId });
    return this.s.seats.status(principal.tenantId);
  }
}
