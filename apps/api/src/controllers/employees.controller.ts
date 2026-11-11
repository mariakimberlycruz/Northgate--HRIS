import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { DomainError } from "@northgate/validation";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

const intParam = (name: string, v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new DomainError(400, "validation_error", `${name} must be a whole number.`);
  return n;
};

/**
 * Employees. Access is decided by the services from the caller's role grants and place in the organisation (own, team,
 * department, company, tenant). Every handler passes the raw body on: the service looks the employee up first, so another
 * tenant's id is a 404 before anything is validated.
 */
@Controller("v1/employees")
export class EmployeesController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async list(@Req() req: HttpRequest, @Query("q") q?: string, @Query("status") status?: string, @Query("limit") limit?: string, @Query("offset") offset?: string) {
    const { principal } = authOf(req);
    return this.s.employees.list(principal.tenantId, principal, { q, status, limit: intParam("limit", limit), offset: intParam("offset", offset) });
  }

  @Post()
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.create(principal.tenantId, principal, body);
  }

  /** Bulk import: { csv: "<file text>", dryRun?: true }. */
  @Post("import")
  @HttpCode(200)
  async import(@Body() body: { csv?: unknown; dryRun?: unknown } | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.imports.run(principal.tenantId, principal, body?.csv, { dryRun: body?.dryRun === true });
  }

  @Get(":id")
  async get(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.get(principal.tenantId, principal, id);
  }

  @Patch(":id")
  async update(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.update(principal.tenantId, principal, id, body);
  }

  @Get(":id/employment")
  async employment(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return { history: await this.s.employees.employmentHistory(principal.tenantId, principal, id) };
  }

  @Post(":id/events")
  @HttpCode(200)
  async event(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.recordEvent(principal.tenantId, principal, id, body);
  }

  @Get(":id/compensation")
  async compensation(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return { history: await this.s.employees.compensationHistory(principal.tenantId, principal, id) };
  }

  @Post(":id/compensation")
  @HttpCode(200)
  async setCompensation(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.setCompensation(principal.tenantId, principal, id, body);
  }

  /** The only way to read an ID, a bank account or a salary: needs a reason, and is logged. */
  @Post(":id/reveal")
  @HttpCode(200)
  async reveal(@Param("id") id: string, @Body() body: { fields?: unknown; reason?: unknown } | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.reveal(principal.tenantId, principal, id, {
      fields: body?.fields,
      reason: typeof body?.reason === "string" ? body.reason : "",
      ip: req.ip ?? null,
      requestId: typeof req.headers["x-request-id"] === "string" ? req.headers["x-request-id"] : null,
    });
  }
}
