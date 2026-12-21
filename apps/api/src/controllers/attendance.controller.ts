import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from "@nestjs/common";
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

  /** Edit a shift (D277): name, kind, start, end, breakMinutes, graceMinutes, requiredMinutes, restDays, active. The code stays. */
  @Patch("shifts/:id")
  async updateShift(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.updateShift(principal.tenantId, principal, id, body);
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

  /** Shifts for people already on file, in bulk (D225): { csv, dryRun? }. */
  @Post("assignments/import")
  @HttpCode(200)
  async importAssignments(@Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.importAssignments(principal.tenantId, principal, body ?? {});
  }

  /**
   * A whole team's schedule at once (D276): { team: { by: department|branch|manager, id }, mode: "from", shiftId, effectiveFrom } or
   * { team, mode: "days", days: [{ date, shiftId|null }], replaceExisting? }; exclude? and dryRun? on both.
   */
  @Post("team-schedule")
  @HttpCode(200)
  async teamSchedule(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.teamSchedule(principal.tenantId, principal, body);
  }

  /** A person's schedule day by day (D225): the shift with its time in and out, or a rest day. */
  @Get("employees/:id/schedule")
  async schedule(@Param("id") id: string, @Query("from") from: string | undefined, @Query("to") to: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.schedule(principal.tenantId, principal, id, { from, to });
  }

  @Get("schedule-changes")
  async scheduleChanges(@Query("status") status: string | undefined, @Query("employeeId") employeeId: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.listScheduleChanges(principal.tenantId, principal, { status, employeeId });
  }

  /** The employee asks for a schedule change (D225): { kind: "regular", shiftId, effectiveFrom, reason } or { kind: "days", days: [{ date, shiftId | null }], reason }. */
  @Post("schedule-changes")
  @HttpCode(201)
  async requestScheduleChange(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.requestScheduleChange(principal.tenantId, principal, body);
  }

  @Post("schedule-changes/:id/cancel")
  @HttpCode(200)
  async cancelScheduleChange(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.cancelScheduleChange(principal.tenantId, principal, id);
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

  /** Every in and out of one person over a period (at most 62 days), with the time in and time out the hours come from and what became of each punch (D333). */
  @Get("employees/:id/time-entries")
  async timeEntries(@Param("id") id: string, @Query("from") from: string | undefined, @Query("to") to: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.timeEntries(principal.tenantId, principal, id, { from, to });
  }

  @Get("employees/:id/days")
  async days(@Param("id") id: string, @Query("from") from: string | undefined, @Query("to") to: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.listDays(principal.tenantId, principal, id, { from, to });
  }

  /** HR adds or removes punches on someone's time card with a reason (D343). The punches themselves are never edited or deleted. */
  @Post("employees/:id/punch-fix")
  @HttpCode(200)
  async fixPunches(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.fixPunches(principal.tenantId, principal, id, body);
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

  /** The approver changes their own decision while the overtime day is still ahead (D223): { to: "approved" | "rejected", reason }. */
  @Post("overtime/:id/change-decision")
  @HttpCode(200)
  async changeOvertimeDecision(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.attendance.changeOvertimeDecision(principal.tenantId, principal, id, body);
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
