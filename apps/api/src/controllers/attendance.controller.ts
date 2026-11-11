import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

type Obj = Record<string, unknown> | undefined;

/**
 * Time and attendance. A person clocks in and out, files overtime and corrections for themselves; managers and HR see what their
 * grants allow. Objects are looked up before bodies are judged, so a stranger learns nothing from the answer.
 */
@Controller("v1/attendance")
export class AttendanceController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Post("setup")
  @HttpCode(200)
  async setup(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.setupWorkflows(principal.tenantId, principal);
  }

  @Get("settings")
  async settings(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.getSettings(principal.tenantId, principal);
  }

  @Put("settings")
  async setSettings(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.setSettings(principal.tenantId, principal, body);
  }

  @Get("shifts")
  async shifts(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.listShifts(principal.tenantId, principal);
  }

  @Post("shifts")
  @HttpCode(201)
  async createShift(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.createShift(principal.tenantId, principal, body);
  }

  @Get("employees/:id/assignments")
  async assignments(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.listAssignments(principal.tenantId, principal, id);
  }

  @Post("employees/:id/assignments")
  @HttpCode(201)
  async assign(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.assignShift(principal.tenantId, principal, id, body);
  }

  @Put("employees/:id/roster")
  async roster(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.setRoster(principal.tenantId, principal, id, body);
  }

  @Post("punches")
  @HttpCode(201)
  async punch(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.punch(principal.tenantId, principal, body);
  }

  /** Declared before the ":id" routes of other resources; "import" is a path of its own. */
  @Post("punches/import")
  @HttpCode(200)
  async importPunches(@Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.importPunches(principal.tenantId, principal, body ?? {});
  }

  @Get("employees/:id/punches")
  async punches(@Param("id") id: string, @Query("from") from: string | undefined, @Query("to") to: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.listPunches(principal.tenantId, principal, id, { from, to });
  }

  @Get("employees/:id/days")
  async days(@Param("id") id: string, @Query("from") from: string | undefined, @Query("to") to: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.listDays(principal.tenantId, principal, id, { from, to });
  }

  @Post("employees/:id/recompute")
  @HttpCode(200)
  async recompute(@Param("id") id: string, @Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.recompute(principal.tenantId, principal, id, { from: body?.["from"], to: body?.["to"] });
  }

  @Get("days")
  async daysOn(@Query("date") date: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.daysOn(principal.tenantId, principal, date);
  }

  @Get("overtime")
  async overtime(@Query("status") status: string | undefined, @Query("employeeId") employeeId: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.listOvertime(principal.tenantId, principal, { status, employeeId });
  }

  @Post("overtime")
  @HttpCode(201)
  async requestOvertime(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.requestOvertime(principal.tenantId, principal, body);
  }

  @Post("overtime/:id/cancel")
  @HttpCode(200)
  async cancelOvertime(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.cancelOvertime(principal.tenantId, principal, id);
  }

  @Get("corrections")
  async corrections(@Query("status") status: string | undefined, @Query("employeeId") employeeId: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.listCorrections(principal.tenantId, principal, { status, employeeId });
  }

  @Post("corrections")
  @HttpCode(201)
  async requestCorrection(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.requestCorrection(principal.tenantId, principal, body);
  }

  @Post("corrections/:id/cancel")
  @HttpCode(200)
  async cancelCorrection(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.cancelCorrection(principal.tenantId, principal, id);
  }
}
