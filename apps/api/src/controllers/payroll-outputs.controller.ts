import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

interface FileResponse {
  status(code: number): unknown;
  setHeader(name: string, value: string | number): unknown;
  end(body: Buffer): unknown;
}
const send = (res: FileResponse, file: { output: { contentType: string; label: string }; bytes: Buffer }) => {
  res.status(200);
  res.setHeader("Content-Type", file.output.contentType);
  res.setHeader("Content-Length", file.bytes.length);
  res.setHeader("Content-Disposition", `attachment; filename="${file.output.label.replace(/[^A-Za-z0-9._-]+/g, "_")}${file.output.contentType === "application/pdf" ? ".pdf" : file.output.contentType === "text/csv" ? ".csv" : ".txt"}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.end(file.bytes);
};

/**
 * Payroll outputs: payslips, register, bank file, journal, remittance and BIR data, variance, and the parallel-run comparison.
 * Generating needs payroll.prepare or payroll.approve and a locked run; reading stored outputs needs payroll.read; an employee reads
 * only their own payslip, after the pay date. Objects are looked up before bodies are judged.
 */
@Controller("v1")
export class PayrollOutputsController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  // setup
  @Get("payroll/bank-templates")
  async bankTemplates(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.listBankTemplates(principal.tenantId, principal);
  }

  @Post("payroll/bank-templates")
  @HttpCode(201)
  async createBankTemplate(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.createBankTemplate(principal.tenantId, principal, body);
  }

  // D338: agency remittance files described by the company
  @Get("payroll/remittance-layouts")
  async remitLayouts(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.listRemitLayouts(principal.tenantId, principal);
  }

  @Post("payroll/remittance-layouts")
  @HttpCode(201)
  async saveRemitLayout(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.saveRemitLayout(principal.tenantId, principal, body);
  }

  @Get("payroll/journal-mappings")
  async journalMappings(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.listJournalMappings(principal.tenantId, principal);
  }

  @Post("payroll/journal-mappings")
  @HttpCode(200)
  async setJournalMapping(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.setJournalMapping(principal.tenantId, principal, body);
  }

  // outputs of a run
  @Get("payroll/runs/:id/outputs")
  async outputs(@Param("id") id: string, @Query("kind") kind: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.listOutputs(principal.tenantId, principal, id, { kind });
  }

  @Post("payroll/runs/:id/payslips")
  @HttpCode(200)
  async payslips(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.generatePayslips(principal.tenantId, principal, id);
  }

  @Post("payroll/runs/:id/register")
  @HttpCode(200)
  async register(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.generateRegister(principal.tenantId, principal, id);
  }

  @Post("payroll/runs/:id/bank-file")
  @HttpCode(200)
  async bankFile(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.generateBankFile(principal.tenantId, principal, id, body);
  }

  @Post("payroll/runs/:id/journal")
  @HttpCode(200)
  async journal(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.generateJournal(principal.tenantId, principal, id);
  }

  @Get("payroll/runs/:id/variance")
  async variance(@Param("id") id: string, @Query("thresholdPercent") thresholdPercent: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.variance(principal.tenantId, principal, id, { thresholdPercent });
  }

  @Get("payroll/outputs/:id/download")
  async download(@Param("id") id: string, @Res() res: FileResponse, @Req() req: HttpRequest): Promise<void> {
    const { principal } = authOf(req);
    send(res, await this.s.payrollOutputs.download(principal.tenantId, principal, id));
  }

  // statutory data across runs
  @Post("payroll/remittance")
  @HttpCode(200)
  async remittance(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.generateRemittance(principal.tenantId, principal, body);
  }

  @Post("payroll/bir-data")
  @HttpCode(200)
  async birData(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.generateBirData(principal.tenantId, principal, body);
  }

  // parallel run
  @Get("payroll/parallel-imports")
  async parallelImports(@Query("payGroupId") payGroupId: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.listParallelImports(principal.tenantId, principal, payGroupId);
  }

  @Post("payroll/parallel-imports")
  @HttpCode(201)
  async importParallel(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.importParallel(principal.tenantId, principal, body);
  }

  @Post("payroll/parallel-imports/:id/compare")
  @HttpCode(200)
  async compare(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.compareParallel(principal.tenantId, principal, id, body);
  }

  @Get("payroll/groups/:id/convergence")
  async convergence(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.convergence(principal.tenantId, principal, id);
  }

  // an employee's own payslips
  @Get("me/payslips")
  async myPayslips(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.payrollOutputs.myPayslips(principal.tenantId, principal);
  }

  @Get("me/payslips/:id/download")
  async myPayslip(@Param("id") id: string, @Res() res: FileResponse, @Req() req: HttpRequest): Promise<void> {
    const { principal } = authOf(req);
    send(res, await this.s.payrollOutputs.downloadMyPayslip(principal.tenantId, principal, id));
  }
}
