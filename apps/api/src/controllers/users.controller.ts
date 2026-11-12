import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Req } from "@nestjs/common";
import { DomainError, forbidden, parse, schemas } from "@northgate/validation";
import { isUuid } from "@northgate/platform-db";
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

  // Administrator controls for a compromised or departing user (security review O6). All need user.manage, and all are audited.
  private actor(req: HttpRequest, id: string) {
    const { principal } = authOf(req);
    if (!isUuid(id)) throw new DomainError(404, "not_found", "User not found.");
    requirePermission(principal, "user.manage", { tenantId: principal.tenantId, ownerUserId: id });
    return { principal, actor: { userId: principal.userId, roles: principal.roles } };
  }

  @Post(":id/disable")
  @HttpCode(200)
  async disable(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal, actor } = this.actor(req, id);
    return this.s.users.disable(principal.tenantId, id, actor);
  }

  @Post(":id/revoke-sessions")
  @HttpCode(200)
  async revokeSessions(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal, actor } = this.actor(req, id);
    return this.s.users.revokeSessions(principal.tenantId, id, actor);
  }

  @Post(":id/reset-mfa")
  @HttpCode(200)
  async resetMfa(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal, actor } = this.actor(req, id);
    return this.s.users.resetMfa(principal.tenantId, id, actor);
  }

  @Post(":id/reset-password")
  @HttpCode(200)
  async resetPassword(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal, actor } = this.actor(req, id);
    return this.s.users.resetPassword(principal.tenantId, id, actor);
  }
}
