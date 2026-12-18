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
  async list(@Req() req: HttpRequest, @Query("q") q?: string, @Query("status") status?: string, @Query("limit") limit?: string, @Query("offset") offset?: string, @Query("team") team?: string) {
    const { principal } = authOf(req);
    // team=mine: only the viewer's reporting line (D248)
    return this.s.employees.list(principal.tenantId, principal, { q, status, limit: intParam("limit", limit), offset: intParam("offset", offset), team });
  }

  @Post()
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    // createLogin: false keeps this person without a sign-in account when the company gives new hires one automatically (D241)
    const { createLogin, ...input } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    if (createLogin !== undefined && typeof createLogin !== "boolean") throw new DomainError(400, "validation_error", "Invalid request: createLogin is true or false.");
    return this.s.employees.create(principal.tenantId, principal, body && typeof body === "object" ? input : body, { createLogin: createLogin !== false });
  }

  /** Bulk import: { csv: "<file text>", dryRun?: true, resolve?: { department?: { CODE: choice }, position?: { CODE: choice } } } (D233). */
  @Post("import")
  @HttpCode(200)
  async import(@Body() body: { csv?: unknown; dryRun?: unknown; resolve?: unknown } | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    const report = await this.s.imports.run(principal.tenantId, principal, body?.csv, { dryRun: body?.dryRun === true, resolve: body?.resolve });
    // new hires that came with a biometric ID take the scans the clock already holds for that ID (D332)
    if (body?.dryRun !== true && report.imported > 0 && typeof body?.csv === "string" && /^[^\r\n]*\bbiometric_id\b/.test(body.csv.replace(/^\uFEFF/, ""))) {
      await this.s.biometric.releaseHeld(principal.tenantId, principal).catch(() => undefined);
    }
    return report;
  }

  /** Bulk switch for people already on file: { csv: "employee_no,clocks_in_out
...", dryRun?: true } (D194). */
  @Post("clocking-import")
  @HttpCode(200)
  async clockingImport(@Body() body: { csv?: unknown; dryRun?: unknown } | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.imports.clocking(principal.tenantId, principal, body?.csv, { dryRun: body?.dryRun === true });
  }

  /** Approvers and position levels for people already on file (D254): { csv, dryRun?: true }. */
  @Post("approvers-import")
  @HttpCode(200)
  async approversImport(@Body() body: { csv?: unknown; dryRun?: unknown } | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.imports.approversAndLevels(principal.tenantId, principal, body?.csv, { dryRun: body?.dryRun === true });
  }

  /** Everyone's level and approvers in the upload's format (D254). Before ":id", so it is not read as an id. */
  @Get("approvers-export")
  async approversExport(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.imports.approversExport(principal.tenantId, principal);
  }

  /** Bulk salaries for people already on file: { csv, reason?, effectiveFrom?, dryRun?: true }. Payroll officer or owner (compensation.manage). */
  @Post("compensation-import")
  @HttpCode(200)
  async compensationImport(@Body() body: { csv?: unknown; dryRun?: unknown; reason?: unknown; effectiveFrom?: unknown } | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.imports.compensation(principal.tenantId, principal, body);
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

  /** A person and their manager change places (D247): { effectiveFrom?, reason, eventType?, swapPositions? }. */
  @Post(":id/swap-with-manager")
  @HttpCode(200)
  async swapWithManager(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.swapWithManager(principal.tenantId, principal, id, body);
  }

  @Post(":id/events")
  @HttpCode(200)
  async event(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.recordEvent(principal.tenantId, principal, id, body);
  }

  /** Changes the date and reason of a separation entered wrong: { effectiveFrom, reason }. */
  @Post(":id/separation/correct")
  @HttpCode(200)
  async correctSeparation(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.correctSeparation(principal.tenantId, principal, id, body);
  }

  /** Cancels a separation entered by mistake (reinstates the person): { reason }. */
  @Post(":id/separation/cancel")
  @HttpCode(200)
  async cancelSeparation(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.cancelSeparation(principal.tenantId, principal, id, body);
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
