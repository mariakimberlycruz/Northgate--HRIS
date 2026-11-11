import { Controller, Get, Inject, Param, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, requirePermission, SERVICES, type HttpRequest } from "../http.js";

@Controller("v1/roles")
export class RolesController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async list(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "role.read", { tenantId: principal.tenantId });
    return { roles: await this.s.roles.list(principal.tenantId) };
  }

  @Get(":id")
  async get(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "role.read", { tenantId: principal.tenantId });
    return this.s.roles.get(principal.tenantId, id);
  }
}
