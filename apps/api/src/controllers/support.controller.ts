import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req } from "@nestjs/common";
import { DomainError } from "@northgate/validation";
import { isUuid } from "@northgate/platform-db";
import { INVITE_TTL_DAYS } from "@northgate/platform-identity";
import type { Services } from "../compose.js";
import { authOf, requirePermission, SERVICES, type HttpRequest } from "../http.js";

/**
 * Break-glass support access (D345). Three audiences, three permissions:
 *  - the company's Owner (`support.grant`) sees requests and approves, declines or ends them;
 *  - a vendor support engineer (`support.request`) asks, opens a session once approved, and ends it;
 *  - the vendor's Super Admin (`platform.tenant.manage`) says who the support engineers are.
 * A support session itself holds none of these, so it cannot approve its own access.
 */
@Controller("v1/support")
export class SupportOwnerController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  private owner(req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "support.grant", { tenantId: principal.tenantId });
    return principal;
  }

  @Get("requests")
  async list(@Req() req: HttpRequest) {
    const p = this.owner(req);
    return { requests: await this.s.support.listForCompany(p.tenantId) };
  }

  @Post("requests/:id/approve")
  @HttpCode(200)
  async approve(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const p = this.owner(req);
    return this.s.support.approve(p, p.tenantId, id, body, req.ip ?? null);
  }

  @Post("requests/:id/deny")
  @HttpCode(200)
  async deny(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const p = this.owner(req);
    return this.s.support.deny(p, p.tenantId, id, body, req.ip ?? null);
  }

  @Post("requests/:id/revoke")
  @HttpCode(200)
  async revoke(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const p = this.owner(req);
    return this.s.support.end(p, p.tenantId, id, "owner", body, req.ip ?? null);
  }
}

/** Who is looking, for which ticket, and until when: what the screen shows at the top of a support session. Only a support session has one. */
@Controller("v1/support/session")
export class SupportSessionController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async info(@Req() req: HttpRequest) {
    return this.s.support.sessionInfo(authOf(req).claims);
  }
}

@Controller("v1/platform/support")
export class SupportEngineerController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  private engineer(req: HttpRequest) {
    const { principal, sessionId } = authOf(req);
    requirePermission(principal, "support.request", { tenantId: principal.tenantId });
    return { principal, sessionId };
  }

  @Get("companies/:id/requests")
  async mine(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = this.engineer(req);
    return { requests: await this.s.support.listMine(principal, id) };
  }

  @Post("companies/:id/requests")
  @HttpCode(201)
  async request(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = this.engineer(req);
    return this.s.support.request(principal, id, body, req.ip ?? null);
  }

  /** The read-only token for one approved request. Short: ask again when it runs out, for as long as the grant lasts. Body: { companyId }. */
  @Post("requests/:id/session")
  @HttpCode(200)
  async session(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, sessionId } = this.engineer(req);
    return this.s.support.startSession(principal, sessionId, companyOf(body), id, this.s.tokens, req.ip ?? null);
  }

  /** Withdraws a request that is waiting, or ends access that is open, when the work is done. Body: { companyId, note? }. */
  @Post("requests/:id/end")
  @HttpCode(200)
  async end(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = this.engineer(req);
    return this.s.support.end(principal, companyOf(body), id, "support", body, req.ip ?? null);
  }
}

const companyOf = (body: unknown): string => {
  const v = (body as Record<string, unknown> | null)?.["companyId"];
  if (typeof v !== "string" || !isUuid(v)) throw new DomainError(400, "validation_error", "Invalid request: companyId must be the company's id");
  return v;
};

/** The Super Admin names the support engineers. They are platform users with the one role that holds no access to any company. */
@Controller("v1/platform/support-engineers")
export class SupportEngineersController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  private admin(req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "platform.tenant.manage", { tenantId: principal.tenantId });
    return principal;
  }

  @Get()
  async list(@Req() req: HttpRequest) {
    const p = this.admin(req);
    return { engineers: await this.s.support.listEngineers(p.tenantId) };
  }

  @Post()
  @HttpCode(201)
  async invite(@Body() body: unknown, @Req() req: HttpRequest) {
    const p = this.admin(req);
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const email = typeof b["email"] === "string" ? b["email"].trim().toLowerCase() : "";
    const displayName = typeof b["displayName"] === "string" ? b["displayName"].trim() : "";
    if (!/^[^\s@]{1,64}@[^\s@]{1,255}$/.test(email) || email.length > 320) throw new DomainError(400, "validation_error", "Invalid request: email must be a valid address");
    if (displayName.length < 1 || displayName.length > 120) throw new DomainError(400, "validation_error", "Invalid request: displayName is required (up to 120 characters)");
    await this.s.invitations.assertAvailable(); // so nobody is invited with a link no one can receive
    const platform = await this.s.tenants.get(p.tenantId);
    const { userId, inviteToken } = await this.s.users.inviteDirect(p.tenantId, { email, displayName, roleKeys: ["platform_support"] });
    // the link goes to the engineer by e-mail and is never returned here (D162)
    const emailed = await this.s.invitations.send({ kind: "invitation", to: email, displayName, companyName: platform.name, slug: platform.slug, token: inviteToken, ttlDays: INVITE_TTL_DAYS });
    return { userId, emailed };
  }
}
