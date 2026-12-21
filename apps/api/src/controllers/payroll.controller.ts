import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { authorize } from "@northgate/platform-identity";
import { OPENING_YTD_COLUMNS, OPENING_YTD_TEMPLATE } from "@northgate/platform-payroll";
import { forbidden } from "@northgate/validation";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

type Obj = Record<string, unknown> | undefined;

/**
 * Payroll. Preparing (create, compute, review, adjust, loans) and approving (approve, lock, pay, post) are separate permissions,
 * and the person who prepared a run cannot approve it. Objects are looked up before bodies are judged.
 */
@Controller("v1/payroll")
export class PayrollController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("groups")
  async groups(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.listGroups(principal.tenantId, principal);
  }

  @Post("groups")
  @HttpCode(201)
  async createGroup(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.createGroup(principal.tenantId, principal, body);
  }

  @Patch("groups/:id")
  async updateGroup(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.updateGroup(principal.tenantId, principal, id, body);
  }

  /** The pay periods of a group from a month on (the pay calendar, D339): cut-offs moved off non-working days, pay dates, and any run already made. */
  @Get("groups/:id/periods")
  async groupPeriods(@Param("id") id: string, @Query("from") from: string | undefined, @Query("count") count: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.groupPeriods(principal.tenantId, principal, id, { from, count: count === undefined ? undefined : Number(count) });
  }

  @Get("groups/:id/members")
  async members(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.listMembers(principal.tenantId, principal, id);
  }

  @Post("groups/:id/members")
  @HttpCode(201)
  async addMember(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.addMember(principal.tenantId, principal, id, body);
  }

  @Get("components")
  async components(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.listComponents(principal.tenantId, principal);
  }

  @Post("components")
  @HttpCode(201)
  async createComponent(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.createComponent(principal.tenantId, principal, body);
  }

  @Patch("components/:id")
  async setActive(@Param("id") id: string, @Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.setComponentActive(principal.tenantId, principal, id, body?.["active"]);
  }

  @Get("runs")
  async runs(@Query("status") status: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.listRuns(principal.tenantId, principal, { status });
  }

  @Post("runs")
  @HttpCode(201)
  async createRun(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.createRun(principal.tenantId, principal, body);
  }

  @Get("runs/:id")
  async run(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.getRun(principal.tenantId, principal, id);
  }

  @Post("runs/:id/compute")
  @HttpCode(200)
  async compute(@Param("id") id: string, @Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.compute(principal.tenantId, principal, id, { ...(typeof body?.["batchSize"] === "number" ? { batchSize: body["batchSize"] } : {}) });
  }

  @Post("runs/:id/review")
  @HttpCode(200)
  async review(@Param("id") id: string, @Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.review(principal.tenantId, principal, id, { comment: body?.["comment"] });
  }

  @Post("runs/:id/approve")
  @HttpCode(200)
  async approve(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.approve(principal.tenantId, principal, id);
  }

  @Post("runs/:id/lock")
  @HttpCode(200)
  async lock(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.lock(principal.tenantId, principal, id);
  }

  @Post("runs/:id/pay")
  @HttpCode(200)
  async pay(@Param("id") id: string, @Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.markPaid(principal.tenantId, principal, id, { paymentReference: body?.["paymentReference"] });
  }

  @Post("runs/:id/post")
  @HttpCode(200)
  async post(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.post(principal.tenantId, principal, id);
  }

  @Post("runs/:id/void")
  @HttpCode(200)
  async voidRun(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.voidRun(principal.tenantId, principal, id, body);
  }

  @Post("runs/:id/exclude")
  @HttpCode(200)
  async exclude(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.excludeEmployee(principal.tenantId, principal, id, body);
  }

  @Post("runs/:id/include")
  @HttpCode(200)
  async include(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.includeEmployee(principal.tenantId, principal, id, body);
  }

  @Get("runs/:id/employees")
  async runEmployees(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.listRunEmployees(principal.tenantId, principal, id);
  }

  /** Works a locked run out again from its own data and compares it with what was stored (the recompute check). */
  @Post("runs/:id/verify")
  @HttpCode(200)
  async verify(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.verifyLocked(principal.tenantId, principal, id);
  }

  @Get("runs/:id/lines")
  async lines(@Param("id") id: string, @Query("employeeId") employeeId: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.listLines(principal.tenantId, principal, id, { employeeId });
  }

  // The previous payroll's year-to-date figures, for a company that starts part-way through a year (D119).
  @Get("opening-ytd")
  async openingYtd(@Query("taxYear") taxYear: string | undefined, @Query("employeeId") employeeId: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.listOpeningYtd(principal.tenantId, principal, { taxYear, employeeId });
  }

  @Post("opening-ytd/import")
  @HttpCode(200)
  async importOpeningYtd(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.importOpeningYtd(principal.tenantId, principal, body);
  }

  // The same figures from a CSV file, and its template (D336). The file travels as text in the JSON body.
  @Post("opening-ytd/import-csv")
  @HttpCode(200)
  async importOpeningYtdCsv(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.importOpeningYtdCsv(principal.tenantId, principal, body);
  }

  @Get("opening-ytd/template")
  async openingYtdTemplate(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    if (!["payroll.manage", "payroll.read"].some((x) => authorize(principal, x, { tenantId: principal.tenantId }).allowed)) throw forbidden();
    return { fileName: "opening-year-to-date.csv", columns: OPENING_YTD_COLUMNS, csv: OPENING_YTD_TEMPLATE };
  }

  @Get("rules-status")
  async rulesStatus(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.rulesStatus(principal.tenantId, principal);
  }

  // recurring pay items (D181): an amount every pay for one person, from a company-defined pay item
  @Get("pay-items")
  async payItems(@Query("employeeId") employeeId: string | undefined, @Query("includeStopped") includeStopped: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.listPayItems(principal.tenantId, principal, { employeeId, includeStopped });
  }

  @Post("pay-items")
  @HttpCode(201)
  async createPayItem(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.createPayItem(principal.tenantId, principal, body);
  }

  @Post("pay-items/:id/stop")
  @HttpCode(200)
  async stopPayItem(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.stopPayItem(principal.tenantId, principal, id, body);
  }

  @Get("adjustments")
  async adjustments(@Query("employeeId") employeeId: string | undefined, @Query("status") status: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.listAdjustments(principal.tenantId, principal, { employeeId, status });
  }

  @Post("adjustments")
  @HttpCode(201)
  async createAdjustment(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.createAdjustment(principal.tenantId, principal, body);
  }

  @Post("adjustments/:id/cancel")
  @HttpCode(200)
  async cancelAdjustment(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.cancelAdjustment(principal.tenantId, principal, id);
  }

  @Get("loans")
  async loans(@Query("employeeId") employeeId: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.listLoans(principal.tenantId, principal, { employeeId });
  }

  @Post("loans")
  @HttpCode(201)
  async createLoan(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.createLoan(principal.tenantId, principal, body);
  }

  @Get("loans/:id")
  async loan(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.getLoan(principal.tenantId, principal, id);
  }

  @Post("loans/:id/cancel")
  @HttpCode(200)
  async cancelLoan(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payroll.cancelLoan(principal.tenantId, principal, id);
  }
}
