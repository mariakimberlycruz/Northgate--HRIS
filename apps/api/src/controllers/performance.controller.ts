import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

interface FileResponse {
  status(code: number): unknown;
  setHeader(name: string, value: string | number): unknown;
  end(body: Buffer): unknown;
}
const sendFile = (res: FileResponse, bytes: Uint8Array | string, fileName: string, contentType: string) => {
  const body = Buffer.from(bytes);
  res.status(200);
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Length", body.length);
  res.setHeader("Content-Disposition", `attachment; filename="${fileName.replace(/[^A-Za-z0-9._-]+/g, "_")}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
};

/**
 * KPI scorecards (BRS addendum A1, D304-D311). Setup (scales, KPIs, templates, cycles) needs performance.manage; reading the library needs
 * any KPI permission; scorecards are read by the person, their reviewer or a manager above them, and HR. Every rule is in the service.
 */
@Controller("v1/performance")
export class PerformanceController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  // -- library ---------------------------------------------------------------------------------------------------------------------
  @Get("rating-scales")
  listScales(@Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.listScales(p.tenantId, p);
  }
  @Post("rating-scales")
  createScale(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.createScale(p.tenantId, p, body);
  }
  @Put("rating-scales/:id")
  updateScale(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.updateScale(p.tenantId, p, id, body);
  }
  @Get("kpis")
  listKpis(@Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.listKpis(p.tenantId, p);
  }
  @Post("kpis")
  createKpi(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.createKpi(p.tenantId, p, body);
  }
  @Put("kpis/:id")
  updateKpi(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.updateKpi(p.tenantId, p, id, body);
  }
  @Get("templates")
  listTemplates(@Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.listTemplates(p.tenantId, p);
  }
  @Post("templates")
  createTemplate(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.createTemplate(p.tenantId, p, body);
  }
  @Put("templates/:id")
  updateTemplate(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.updateTemplate(p.tenantId, p, id, body);
  }
  @Post("setup-workflows")
  @HttpCode(200)
  setupWorkflows(@Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.setupWorkflows(p.tenantId, p);
  }

  // -- cycles ------------------------------------------------------------------------------------------------------------------------
  @Get("cycles")
  listCycles(@Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.listCycles(p.tenantId, p);
  }
  @Post("cycles")
  createCycle(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.createCycle(p.tenantId, p, body);
  }
  @Get("cycles/:id")
  getCycle(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.getCycle(p.tenantId, p, id);
  }
  @Put("cycles/:id")
  updateCycle(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.updateCycle(p.tenantId, p, id, body);
  }
  @Post("cycles/:id/open-goal-setting")
  @HttpCode(200)
  openGoalSetting(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.openGoalSetting(p.tenantId, p, id);
  }
  @Post("cycles/:id/add-eligible")
  @HttpCode(200)
  addEligible(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.addNewlyEligible(p.tenantId, p, id);
  }
  @Post("cycles/:id/start")
  @HttpCode(200)
  start(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.startCycle(p.tenantId, p, id);
  }
  @Post("cycles/:id/open-assessment")
  @HttpCode(200)
  openAssessment(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.openAssessment(p.tenantId, p, id);
  }
  @Post("cycles/:id/close")
  @HttpCode(200)
  close(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.closeCycle(p.tenantId, p, id);
  }
  @Post("cycles/:id/cancel")
  @HttpCode(200)
  cancel(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.cancelCycle(p.tenantId, p, id, body);
  }
  @Get("cycles/:id/report")
  report(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.report(p.tenantId, p, id);
  }
  @Get("cycles/:id/export")
  async export(@Param("id") id: string, @Req() req: HttpRequest, @Res() res: FileResponse) {
    const { principal: p } = authOf(req);
    sendFile(res, await this.s.performance.exportCsv(p.tenantId, p, id), "kpi-results.csv", "text/csv; charset=utf-8");
  }

  // -- scorecards ----------------------------------------------------------------------------------------------------------------------
  @Get("scorecards")
  listScorecards(@Query() q: Record<string, unknown>, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.listScorecards(p.tenantId, p, { view: q["view"], cycleId: q["cycleId"], status: q["status"] });
  }
  @Get("scorecards/:id")
  getScorecard(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.getScorecard(p.tenantId, p, id);
  }
  @Post("scorecards/:id/items")
  addItem(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.addItem(p.tenantId, p, id, body);
  }
  @Put("items/:id")
  updateItem(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.updateItem(p.tenantId, p, id, body);
  }
  @Post("items/:id/remove")
  @HttpCode(200)
  removeItem(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.removeItem(p.tenantId, p, id);
  }
  @Post("items/:id/files")
  attachFile(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.attachFile(p.tenantId, p, id, body);
  }
  @Get("files/:id")
  async downloadFile(@Param("id") id: string, @Req() req: HttpRequest, @Res() res: FileResponse) {
    const { principal: p } = authOf(req);
    const f = await this.s.performance.downloadFile(p.tenantId, p, id);
    sendFile(res, f.bytes, f.fileName, f.contentType);
  }
  @Post("scorecards/:id/submit-goals")
  @HttpCode(200)
  submitGoals(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.submitGoals(p.tenantId, p, id);
  }
  @Post("scorecards/:id/revise-goals")
  @HttpCode(200)
  reviseGoals(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.reviseGoals(p.tenantId, p, id, body);
  }
  @Post("scorecards/:id/check-ins")
  addCheckIn(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.addCheckIn(p.tenantId, p, id, body);
  }
  @Put("scorecards/:id/self")
  saveSelf(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.saveSelf(p.tenantId, p, id, body);
  }
  @Post("scorecards/:id/self/submit")
  @HttpCode(200)
  submitSelf(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.submitSelf(p.tenantId, p, id);
  }
  @Put("scorecards/:id/self-eval-setting")
  setSelfEval(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.setSelfEvalRequired(p.tenantId, p, id, body);
  }
  @Post("scorecards/:id/waive-self")
  @HttpCode(200)
  waiveSelf(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.waiveSelf(p.tenantId, p, id, body);
  }
  @Post("scorecards/:id/return-to-employee")
  @HttpCode(200)
  returnToEmployee(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.returnToEmployee(p.tenantId, p, id, body);
  }
  @Post("send-to-manager")
  @HttpCode(200)
  sendToManager(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.sendToManager(p.tenantId, p, body);
  }
  @Put("scorecards/:id/reviewer")
  setReviewer(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.setReviewer(p.tenantId, p, id, body);
  }
  @Put("scorecards/:id/manager")
  saveManager(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.saveManager(p.tenantId, p, id, body);
  }
  @Post("scorecards/:id/manager/submit")
  @HttpCode(200)
  submitManager(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.submitManager(p.tenantId, p, id);
  }
  @Post("scorecards/:id/return-to-manager")
  @HttpCode(200)
  returnToManager(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.returnToManager(p.tenantId, p, id, body);
  }
  @Post("finalize")
  @HttpCode(200)
  finalize(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.finalize(p.tenantId, p, body);
  }
  @Post("scorecards/:id/acknowledge")
  @HttpCode(200)
  acknowledge(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.acknowledge(p.tenantId, p, id, body);
  }
  @Post("scorecards/:id/withdraw")
  @HttpCode(200)
  withdraw(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.withdraw(p.tenantId, p, id, body);
  }
  @Post("scorecards/:id/reopen")
  @HttpCode(200)
  reopen(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal: p } = authOf(req);
    return this.s.performance.requestReopen(p.tenantId, p, id, body);
  }
}
