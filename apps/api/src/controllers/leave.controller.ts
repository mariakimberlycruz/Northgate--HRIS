import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

type Obj = Record<string, unknown> | undefined;

interface FileResponse {
  status(code: number): unknown;
  setHeader(name: string, value: string | number): unknown;
  end(body: Buffer): unknown;
}

/**
 * Leave. A person files and cancels their own requests; managers and HR see what their grants allow. Objects are looked up
 * before bodies are judged, so a stranger learns nothing from the answer.
 */
@Controller("v1/leave")
export class LeaveController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Post("setup")
  @HttpCode(200)
  async setup(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.setupWorkflow(principal.tenantId, principal);
  }

  @Get("types")
  async types(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.listTypes(principal.tenantId, principal);
  }

  @Post("types")
  @HttpCode(201)
  async createType(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.createType(principal.tenantId, principal, body);
  }

  /** Name, half days, document, in use, and whether it is the offset type overtime is credited to (D270). */
  @Patch("types/:id")
  async updateType(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.updateType(principal.tenantId, principal, id, body);
  }

  /** Switches a type between days and hours, converting every balance: { unit, hoursPerDay, reason } (D270). */
  @Post("types/:id/change-unit")
  async changeUnit(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.changeUnit(principal.tenantId, principal, id, body);
  }

  @Get("policies")
  async policies(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.listPolicies(principal.tenantId, principal);
  }

  @Post("policies")
  @HttpCode(201)
  async createPolicy(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.createPolicy(principal.tenantId, principal, body);
  }

  /** Edits a policy: any setting but the leave type; null clears an optional one (D342). */
  @Patch("policies/:id")
  async updatePolicy(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.updatePolicy(principal.tenantId, principal, id, body);
  }

  /** Retires a policy; the ledger and past accruals stay (D342). */
  @Delete("policies/:id")
  async removePolicy(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.removePolicy(principal.tenantId, principal, id);
  }

  /** Who still has leave to use before the year ends, per the policies that require some (D340). HR. */
  @Get("min-use")
  async minUse(@Query("year") year: string | undefined, @Query("onlyShort") onlyShort: string | undefined, @Query("asOf") asOf: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.minUseStatus(principal.tenantId, principal, { year, onlyShort, asOf });
  }

  /** Requests to be paid unused days in cash at year end (convert on request): HR sees all, a person only their own (D340). */
  @Get("conversion-elections")
  async elections(@Query("year") year: string | undefined, @Query("employeeId") employeeId: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.listConversionElections(principal.tenantId, principal, { year, employeeId });
  }

  /** { employeeId, leaveTypeId, year, days }: saving again replaces, 0 withdraws. */
  @Put("conversion-elections")
  async saveElection(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.saveConversionElection(principal.tenantId, principal, body);
  }

  @Get("holidays")
  async holidays(@Query("year") year: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.listHolidays(principal.tenantId, principal, year === undefined ? undefined : Number(year));
  }

  @Post("holidays")
  @HttpCode(201)
  async addHoliday(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.addHoliday(principal.tenantId, principal, body);
  }

  /** "Get latest holidays": adds the national holidays of a year from the Country Pack calendar, without overwriting anything. */
  @Post("holidays/sync")
  @HttpCode(200)
  async syncHolidays(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.syncNationalHolidays(principal.tenantId, principal, body);
  }

  /** Changes a holiday's date, name, kind or source (D344). */
  @Patch("holidays/:id")
  async updateHoliday(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.updateHoliday(principal.tenantId, principal, id, body);
  }

  @Delete("holidays/:id")
  @HttpCode(204)
  async removeHoliday(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    await this.s.leave.removeHoliday(principal.tenantId, principal, id);
  }

  @Get("rest-days")
  async getRestDays(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.getRestDays(principal.tenantId, principal);
  }

  @Put("rest-days")
  async restDays(@Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.setRestDays(principal.tenantId, principal, body?.["restDays"]);
  }

  @Get("requests")
  async list(@Query("status") status: string | undefined, @Query("employeeId") employeeId: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.listRequests(principal.tenantId, principal, { status, employeeId });
  }

  @Post("requests")
  @HttpCode(201)
  async request(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.request(principal.tenantId, principal, body);
  }

  /** A file attached to a request (D322): whoever may read the request may open it. */
  @Get("files/:id")
  async file(@Param("id") id: string, @Req() req: HttpRequest, @Res() res: FileResponse) {
    const { principal } = authOf(req);
    const f = await this.s.leave.downloadFile(principal.tenantId, principal, id);
    const body = Buffer.from(f.bytes);
    res.status(200);
    res.setHeader("Content-Type", f.contentType);
    res.setHeader("Content-Length", body.length);
    res.setHeader("Content-Disposition", `attachment; filename="${f.fileName.replace(/[^A-Za-z0-9._-]+/g, "_")}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.end(body);
  }

  @Get("requests/:id")
  async get(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.getRequest(principal.tenantId, principal, id);
  }

  @Post("requests/:id/cancel")
  @HttpCode(200)
  async cancel(@Param("id") id: string, @Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.cancel(principal.tenantId, principal, id, body?.["reason"] as string | undefined);
  }

  /** The approver changes their own decision while the leave is still ahead (D223): { to: "approved" | "rejected", reason }. */
  @Post("requests/:id/change-decision")
  @HttpCode(200)
  async changeDecision(@Param("id") id: string, @Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.changeDecision(principal.tenantId, principal, id, body);
  }

  @Get("employees/:id/balance")
  async balance(@Param("id") id: string, @Query("asOf") asOf: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.balance(principal.tenantId, principal, id, asOf);
  }

  @Get("employees/:id/ledger")
  async ledger(@Param("id") id: string, @Query("leaveTypeId") leaveTypeId: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.ledger(principal.tenantId, principal, id, { leaveTypeId });
  }

  @Post("employees/:id/adjustments")
  @HttpCode(201)
  async adjust(@Param("id") id: string, @Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.adjust(principal.tenantId, principal, id, body ?? {});
  }

  @Get("calendar")
  async calendar(@Query("from") from: string | undefined, @Query("to") to: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.leave.calendar(principal.tenantId, principal, { from, to });
  }
}
