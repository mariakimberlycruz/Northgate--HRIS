import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

type Obj = Record<string, unknown> | undefined;
interface FileResponse {
  status(code: number): unknown;
  setHeader(name: string, value: string | number): unknown;
  end(body: Buffer): unknown;
}

/**
 * Reports and the dashboard. Row scope and field scope are applied in the service, from who is asking: a manager's report covers their
 * team, and a column holding a salary is empty for anyone without the salary right. Objects are looked up before bodies are judged.
 * The ":id" of a report is its key (headcount, employee_roster ...).
 */
@Controller("v1")
export class ReportingController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("reports")
  async list(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.listReports(principal.tenantId, principal);
  }

  // declared before the ":id" routes so that "saved", "schedules" and "exports" are not read as report keys
  @Get("reports/saved")
  async saved(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.listSaved(principal.tenantId, principal);
  }

  @Post("reports/saved")
  @HttpCode(201)
  async save(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.saveReport(principal.tenantId, principal, body);
  }

  @Post("reports/saved/:id/run")
  @HttpCode(200)
  async runSaved(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.runSaved(principal.tenantId, principal, id);
  }

  @Delete("reports/saved/:id")
  async deleteSaved(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.deleteSaved(principal.tenantId, principal, id);
  }

  @Get("reports/schedules")
  async schedules(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.listSchedules(principal.tenantId, principal);
  }

  @Post("reports/schedules")
  @HttpCode(201)
  async schedule(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.schedule(principal.tenantId, principal, body);
  }

  @Patch("reports/schedules/:id")
  async setSchedule(@Param("id") id: string, @Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.setScheduleActive(principal.tenantId, principal, id, body?.["active"]);
  }

  @Get("reports/exports")
  async exports(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.listExports(principal.tenantId, principal);
  }

  @Get("reports/exports/:id/download")
  async download(@Param("id") id: string, @Res() res: FileResponse, @Req() req: HttpRequest): Promise<void> {
    const { principal } = authOf(req);
    const f = await this.s.reporting.downloadExport(principal.tenantId, principal, id);
    res.status(200);
    res.setHeader("Content-Type", f.export.format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8");
    res.setHeader("Content-Length", f.bytes.length);
    res.setHeader("Content-Disposition", `attachment; filename="${f.export.reportKey}.${f.export.format}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.end(f.bytes);
  }

  @Post("reports/:id/run")
  @HttpCode(200)
  async run(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.run(principal.tenantId, principal, id, body);
  }

  @Post("reports/:id/export")
  @HttpCode(201)
  async exportReport(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.reporting.exportReport(principal.tenantId, principal, id, body);
  }

  @Get("dashboard")
  async dashboard(
    @Query("metrics") metrics: string | undefined,
    @Query("company") company: string | undefined,
    @Query("branch") branch: string | undefined,
    @Query("department") department: string | undefined,
    @Query("from") from: string | undefined,
    @Query("to") to: string | undefined,
    @Req() req: HttpRequest,
  ) {
    const { principal } = authOf(req);
    return this.s.reporting.dashboard(principal.tenantId, principal, {
      ...(metrics ? { metrics: metrics.split(",").filter(Boolean) } : {}), ...(company ? { company } : {}), ...(branch ? { branch } : {}), ...(department ? { department } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}),
    });
  }
}
