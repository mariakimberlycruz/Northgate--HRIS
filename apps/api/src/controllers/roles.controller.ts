import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req } from "@nestjs/common";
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

  /** The access areas an owner can tick to build a role, with the tabs each opens (D327). */
  @Get("areas")
  async areas(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "role.read", { tenantId: principal.tenantId });
    return { areas: this.s.roles.areas().map((a) => ({ id: a.id, label: a.label, description: a.description, tabs: a.tabs, sensitive: a.sensitive, requires: a.requires ?? null })) };
  }

  /** Makes the company's own role from access areas. Body: { name, areas: [ids] }. Needs role.manage (the owner). */
  @Post()
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "role.manage", { tenantId: principal.tenantId });
    return this.s.roles.create(principal.tenantId, principal.userId, body);
  }

  @Get(":id")
  async get(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "role.read", { tenantId: principal.tenantId });
    return this.s.roles.get(principal.tenantId, id);
  }

  @Patch(":id")
  async update(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "role.manage", { tenantId: principal.tenantId });
    return this.s.roles.update(principal.tenantId, principal.userId, id, body);
  }

  @Delete(":id")
  async remove(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "role.manage", { tenantId: principal.tenantId });
    return this.s.roles.remove(principal.tenantId, principal.userId, id);
  }
}
