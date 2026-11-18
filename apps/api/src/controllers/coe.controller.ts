import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

interface FileResponse {
  status(code: number): unknown;
  setHeader(name: string, value: string | number): unknown;
  end(body: Buffer): unknown;
}
const sendPdf = (res: FileResponse, bytes: Uint8Array, fileName: string, inline = false) => {
  const body = Buffer.from(bytes);
  res.status(200);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Length", body.length);
  res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${fileName.replace(/[^A-Za-z0-9._-]+/g, "_")}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
};

/**
 * Document settings (D180): the company's letterhead and the layout of its payslips, certificates and report PDFs. Reading needs one of
 * the permissions that make documents; changing needs document.manage. The preview draws a sample with made-up data.
 */
@Controller("v1/document-settings")
export class DocumentSettingsController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async get(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documentSettings.get(principal.tenantId, principal);
  }

  @Put()
  async update(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documentSettings.update(principal.tenantId, principal, body);
  }

  @Put("logo")
  async setLogo(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documentSettings.setLogo(principal.tenantId, principal, body);
  }

  @Delete("logo")
  async removeLogo(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documentSettings.removeLogo(principal.tenantId, principal);
  }

  @Post("preview")
  @HttpCode(200)
  async preview(@Body() body: unknown, @Req() req: HttpRequest, @Res() res: FileResponse) {
    const { principal } = authOf(req);
    const bytes = await this.s.documentSettings.preview(principal.tenantId, principal, body);
    sendPdf(res, bytes, "preview.pdf", true);
  }
}

/**
 * Certificates of employment (D182). An employee asks for their own (coe.request); HR issues or declines (coe.manage); the certified person
 * and HR download the PDF, drawn from what was frozen when it was issued.
 */
@Controller("v1")
export class CoeController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Post("me/coe")
  @HttpCode(201)
  async request(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.coe.request(principal.tenantId, principal, body);
  }

  @Get("me/coe")
  async mine(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.coe.listMine(principal.tenantId, principal);
  }

  @Post("me/coe/:id/cancel")
  @HttpCode(200)
  async cancel(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.coe.cancel(principal.tenantId, principal, id);
  }

  @Get("coe")
  async list(@Query("status") status: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.coe.list(principal.tenantId, principal, { status });
  }

  @Post("coe/:id/issue")
  @HttpCode(200)
  async issue(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.coe.issue(principal.tenantId, principal, id, body);
  }

  @Post("coe/:id/reject")
  @HttpCode(200)
  async reject(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.coe.reject(principal.tenantId, principal, id, body);
  }

  @Get("coe/:id/pdf")
  async pdf(@Param("id") id: string, @Req() req: HttpRequest, @Res() res: FileResponse) {
    const { principal } = authOf(req);
    const file = await this.s.coe.download(principal.tenantId, principal, id);
    sendPdf(res, file.bytes, file.fileName);
  }
}
