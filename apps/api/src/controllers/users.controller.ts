import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Req } from "@nestjs/common";
import { forbidden, parse, schemas } from "@northgate/validation";
import { authorize } from "@northgate/platform-identity";
import type { Services } from "../compose.js";
import { authOf, hasGrant, requirePermission, SERVICES, type HttpRequest } from "../http.js";

@Controller("v1/users")
export class UsersController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  /** The tenant always comes from the verified token. A tenantId in the query or body is never read. */
  @Get()
  async list(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    if (!hasGrant(principal, "user.read")) throw forbidden();
    const all = await this.s.users.list(principal.tenantId);
    const users = all.filter((u) => authorize(principal, "user.read", { tenantId: principal.tenantId, ownerUserId: u.id }).allowed);
    return { users };
  }

  @Get(":id")
  async get(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    if (!hasGrant(principal, "user.read")) throw forbidden();
    const user = await this.s.users.get(principal.tenantId, id);
    requirePermission(principal, "user.read", { tenantId: principal.tenantId, ownerUserId: id });
    return user;
  }

  @Post()
  @HttpCode(201)
  async invite(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "user.manage", { tenantId: principal.tenantId });
    const input = parse(schemas.inviteUser, body);
    // Interim: the activation token is returned to the inviter. Block 5 (notifications) emails it instead.
    return this.s.users.invite(principal.tenantId, input, { userId: principal.userId, roles: principal.roles });
  }

  @Put(":id/roles")
  async setRoles(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "user.manage", { tenantId: principal.tenantId, ownerUserId: id });
    const { roleKeys } = parse(schemas.setRoles, body);
    return this.s.users.setRoles(principal.tenantId, id, roleKeys, { userId: principal.userId, roles: principal.roles });
  }
}
