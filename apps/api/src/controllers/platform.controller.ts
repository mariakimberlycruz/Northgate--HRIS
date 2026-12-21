import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import { DomainError, parse, schemas } from "@northgate/validation";
import { isUuid } from "@northgate/platform-db";
import type { Services } from "../compose.js";
import { authorize, INVITE_TTL_DAYS } from "@northgate/platform-identity";
import { authOf, requirePermission, SERVICES, type HttpRequest } from "../http.js";

/**
 * Vendor operations. They run on the platform database role, which can see tenant rows and nothing else,
 * so a Super Admin cannot read tenant HR data even through a bug here.
 */
@Controller("v1/platform/tenants")
export class PlatformTenantsController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  private guard(req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "platform.tenant.manage", { tenantId: principal.tenantId });
    return principal;
  }

  @Post()
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: HttpRequest) {
    const principal = this.guard(req);
    const input = parse(schemas.createTenant, body);
    await this.s.invitations.assertAvailable(); // before a company is created that nobody could be invited to
    const { tenantId, inviteToken } = await this.s.provisioning.provisionTenant(input, principal.userId);
    // the owner's link is e-mailed to the owner and never returned to the platform administrator (D162)
    const emailed = await this.s.invitations.send({ kind: "invitation", to: input.ownerEmail, displayName: input.ownerName, companyName: input.name, slug: input.slug, token: inviteToken, ttlDays: INVITE_TTL_DAYS });
    return { tenantId, slug: input.slug, emailed };
  }

  @Get()
  async list(@Req() req: HttpRequest) {
    this.guard(req);
    return { tenants: await this.s.tenants.list() };
  }

  @Get(":id")
  async get(@Param("id") id: string, @Req() req: HttpRequest) {
    this.guard(req);
    return this.s.tenants.get(this.uuid(id));
  }

  @Patch(":id")
  async patch(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    this.guard(req);
    return this.s.tenants.setStatus(this.uuid(id), parse(schemas.patchTenant, body).status);
  }

  private uuid(id: string): string {
    if (!isUuid(id)) throw new DomainError(404, "not_found", "Tenant not found.");
    return id;
  }
}

/**
 * The read-only company list for the payroll specialist (who verifies statutory rules but may not manage companies), support engineers (to
 * pick the company to ask access for, D345) and platform administrators: id and name only, customer companies only, each read logged. Every other role is refused before anything is read.
 */
@Controller("v1/platform/companies")
export class PlatformCompaniesController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async list(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    const resource = { tenantId: principal.tenantId };
    if (!authorize(principal, "rules.verify", resource).allowed && !authorize(principal, "platform.tenant.manage", resource).allowed && !authorize(principal, "support.request", resource).allowed) requirePermission(principal, "rules.verify", resource);
    return { companies: await this.s.tenants.listCompanies({ userId: principal.userId, tenantId: principal.tenantId }) };
  }
}
