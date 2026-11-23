import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

interface FileResponse {
  status(code: number): unknown;
  setHeader(name: string, value: string | number): unknown;
  end(body: Buffer): unknown;
}
const sendPdf = (res: FileResponse, bytes: Uint8Array, fileName: string, inline = false) => sendFile(res, bytes, fileName, "application/pdf", inline);
const sendFile = (res: FileResponse, bytes: Uint8Array, fileName: string, contentType: string, inline = false) => {
  const body = Buffer.from(bytes);
  res.status(200);
  res.setHeader("Content-Type", contentType);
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
 * Certificates (D182, D284). An employee asks for their own (coe.request), of a type the company offers, with the documents it asks for; HR
 * issues or declines (coe.manage); the certified person and HR download the certificate (a PDF drawn from what was frozen when it was
 * issued, or the file HR uploaded) and the attached documents. Types are defined with document.manage.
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
    sendFile(res, file.bytes, file.fileName, file.contentType);
  }

  @Get("coe/attachments/:id")
  async attachment(@Param("id") id: string, @Req() req: HttpRequest, @Res() res: FileResponse) {
    const { principal } = authOf(req);
    const file = await this.s.coe.downloadAttachment(principal.tenantId, principal, id);
    sendFile(res, file.bytes, file.fileName, file.contentType);
  }

  @Get("certificate-types")
  async types(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.coe.listTypes(principal.tenantId, principal);
  }

  @Post("certificate-types")
  @HttpCode(201)
  async createType(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.coe.createType(principal.tenantId, principal, body);
  }

  @Post("certificate-types/preview")
  @HttpCode(200)
  async previewType(@Body() body: unknown, @Req() req: HttpRequest, @Res() res: FileResponse) {
    const { principal } = authOf(req);
    const f = await this.s.coe.previewType(principal.tenantId, principal, body);
    sendFile(res, f.bytes, f.fileName, f.contentType, f.contentType === "application/pdf");
  }

  /** A plain Word certificate with the fill-in fields in place (D286); ?salary=true adds the salary line. */
  @Get("certificate-types/sample-template")
  async sampleTemplate(@Query("salary") salary: string | undefined, @Req() req: HttpRequest, @Res() res: FileResponse) {
    const { principal } = authOf(req);
    const f = this.s.coe.sampleTemplate(principal.tenantId, principal, { salary });
    sendFile(res, f.bytes, f.fileName, f.contentType);
  }

  @Get("certificate-types/:id/template")
  async template(@Param("id") id: string, @Req() req: HttpRequest, @Res() res: FileResponse) {
    const { principal } = authOf(req);
    const f = await this.s.coe.templateFile(principal.tenantId, principal, id);
    sendFile(res, f.bytes, f.fileName, f.contentType);
  }

  @Put("certificate-types/:id")
  async updateType(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.coe.updateType(principal.tenantId, principal, id, body);
  }
}
