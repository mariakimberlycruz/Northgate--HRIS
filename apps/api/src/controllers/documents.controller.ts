import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { UploadInput } from "@northgate/platform-documents";
import { DomainError } from "@northgate/validation";
import type { Services } from "../compose.js";
import { authOf, Public, SERVICES, type HttpRequest } from "../http.js";

interface FileResponse {
  status(code: number): unknown;
  setHeader(name: string, value: string | number): unknown;
  end(body: Buffer): unknown;
}

/**
 * Employee documents. Uploads are scanned, encrypted and versioned; reading one is a two-step act: ask for a link (with
 * a reason), then open it within five minutes. The link itself is the credential, and every use of it is logged.
 */
@Controller("v1")
export class DocumentsController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("employees/:id/documents")
  async list(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return { documents: await this.s.documents.list(principal.tenantId, principal, id) };
  }

  @Post("employees/:id/documents")
  @HttpCode(201)
  async upload(@Param("id") id: string, @Body() body: UploadInput | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documents.upload(principal.tenantId, principal, id, body ?? {});
  }

  /** Declared before ":id" so that "download" is not read as a document id. */
  @Get("documents/download")
  @Public()
  async download(@Res() res: FileResponse, @Query("token") token?: string): Promise<void> {
    if (!token) throw new DomainError(400, "validation_error", "token is required.");
    const file = await this.s.documents.openDownload(token);
    res.status(200);
    res.setHeader("Content-Type", file.contentType);
    res.setHeader("Content-Length", file.bytes.length);
    res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.end(file.bytes);
  }

  @Get("documents/:id")
  async get(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documents.get(principal.tenantId, principal, id);
  }

  @Post("documents/:id/versions")
  @HttpCode(201)
  async addVersion(@Param("id") id: string, @Body() body: UploadInput | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documents.addVersion(principal.tenantId, principal, id, body ?? {});
  }

  @Post("documents/:id/download-link")
  @HttpCode(200)
  async link(@Param("id") id: string, @Body() body: { reason?: unknown; version?: unknown } | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documents.createDownloadLink(principal.tenantId, principal, id, body ?? {});
  }
}
