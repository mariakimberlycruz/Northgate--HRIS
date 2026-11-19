import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Req } from "@nestjs/common";
import { DomainError, forbidden, parse, schemas } from "@northgate/validation";
import { isUuid } from "@northgate/platform-db";
import { authorize, INVITE_TTL_DAYS } from "@northgate/platform-identity";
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
    await this.s.invitations.assertAvailable(principal.tenantId); // before anything is created
    // the link is e-mailed to the person and never returned here (D162): the answer says only whether the mail went
    const r = await this.s.users.invite(principal.tenantId, input, { userId: principal.userId, roles: principal.roles });
    const emailed = await this.mail("invitation", principal.tenantId, input.email, input.displayName, r.inviteToken);
    return { userId: r.userId, emailed };
  }

  private async mail(kind: "invitation" | "password_reset", tenantId: string, to: string, displayName: string, token: string): Promise<boolean> {
    const t = await this.s.tenants.get(tenantId);
    return this.s.invitations.send({ kind, to, displayName, companyName: t.name, slug: t.slug, token, ttlDays: INVITE_TTL_DAYS, tenantId });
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
    await this.s.invitations.assertAvailable(principal.tenantId);
    const r = await this.s.users.resetPassword(principal.tenantId, id, actor);
    const u = await this.s.users.get(principal.tenantId, id);
    const emailed = await this.mail("password_reset", principal.tenantId, u.email, u.displayName, r.inviteToken);
    return { expiresAt: r.expiresAt, revoked: r.revoked, emailed };
  }

  /** Sends a new link to someone who has not activated (the first one was lost, or the mail did not go). The old link stops working. */
  @Post(":id/resend-invitation")
  @HttpCode(200)
  async resendInvitation(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal, actor } = this.actor(req, id);
    await this.s.invitations.assertAvailable(principal.tenantId);
    const r = await this.s.users.reissueInvite(principal.tenantId, id, actor);
    return { emailed: await this.mail("invitation", principal.tenantId, r.email, r.displayName, r.inviteToken) };
  }

  /** Gives the person the company's starting password again (D239): no e-mail needed; they choose their own at the next sign-in. */
  @Post(":id/starting-password")
  @HttpCode(200)
  async giveStartingPassword(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal, actor } = this.actor(req, id);
    return this.s.users.giveStartingPassword(principal.tenantId, id, actor);
  }

  /** Brings a disabled account back. Owner only (the service decides), never yourself, never an erased person. */
  @Post(":id/enable")
  @HttpCode(200)
  async enable(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal, actor } = this.actor(req, id);
    return this.s.users.enable(principal.tenantId, id, actor);
  }
}
