import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { UploadInput } from "@northgate/platform-documents";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

interface FileResponse {
  status(code: number): unknown;
  setHeader(name: string, value: string | number): unknown;
  end(body: Buffer): unknown;
}

/**
 * The 201 file's document types and requirement rules (D269). Types are the company's own catalogue (seeded from Part A,
 * unconfirmed by counsel); rules make a type required for a company, an employment type or a position.
 */
@Controller("v1")
export class DocumentTypesController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("document-types")
  async list(@Req() req: HttpRequest, @Query("includeInactive") includeInactive?: string) {
    const { principal } = authOf(req);
    return { documentTypes: await this.s.documentTypes.list(principal.tenantId, principal, { includeInactive: includeInactive === "true" }) };
  }

  @Post("document-types")
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documentTypes.create(principal.tenantId, principal, body);
  }

  @Patch("document-types/:id")
  async update(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documentTypes.update(principal.tenantId, principal, id, body);
  }

  @Get("document-requirement-rules")
  async rules(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return { rules: await this.s.documentTypes.listRules(principal.tenantId, principal) };
  }

  @Post("document-requirement-rules")
  @HttpCode(201)
  async createRule(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documentTypes.createRule(principal.tenantId, principal, body);
  }

  @Delete("document-requirement-rules/:id")
  @HttpCode(204)
  async deleteRule(@Param("id") id: string, @Req() req: HttpRequest): Promise<void> {
    const { principal } = authOf(req);
    await this.s.documentTypes.deleteRule(principal.tenantId, principal, id);
  }

  @Get("employees/:id/document-requirements")
  async requirements(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documentTypes.requirementsFor(principal.tenantId, principal, id);
  }

  // --- the checklist, verification and requests (Slice 2) ----------------------------------------------------------------------

  @Get("employees/:id/file201")
  async checklist(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.file201.checklist(principal.tenantId, principal, id);
  }

  @Get("file201/employees")
  async employees(@Req() req: HttpRequest, @Query("incomplete") incomplete?: string) {
    const { principal } = authOf(req);
    return this.s.file201.employees(principal.tenantId, principal, { incomplete: incomplete === "true" });
  }

  @Post("documents/:id/verify")
  @HttpCode(200)
  async verify(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documents.verify(principal.tenantId, principal, id);
  }

  // --- access and deletion (Slice 3) ----------------------------------------------------------------------------------------------

  // --- the printable 201 file (Slice 5) ---------------------------------------------------------------------------------------------

  @Post("employees/:id/file201/export")
  async export(@Param("id") id: string, @Body() body: { reason?: unknown; excludeSensitive?: unknown } | undefined, @Req() req: HttpRequest, @Res() res: FileResponse): Promise<void> {
    const { principal } = authOf(req);
    const file = await this.s.documents.export201(principal.tenantId, principal, id, body ?? {});
    res.status(200);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", file.bytes.length);
    res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.end(Buffer.from(file.bytes));
  }

  // --- reports (Slice 6) ----------------------------------------------------------------------------------------------------------

  @Get("file201/reports/completeness")
  async completeness(@Req() req: HttpRequest, @Query("groupBy") groupBy?: string) {
    const { principal } = authOf(req);
    return this.s.file201.completenessReport(principal.tenantId, principal, groupBy);
  }

  @Get("file201/reports/gaps")
  async gaps(@Req() req: HttpRequest, @Query("status") status?: string) {
    const { principal } = authOf(req);
    return this.s.file201.gapsReport(principal.tenantId, principal, status);
  }

  @Get("file201/settings")
  async settings(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.file201.settings(principal.tenantId, principal);
  }

  @Put("file201/settings")
  async setSettings(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.file201.setSettings(principal.tenantId, principal, body);
  }

  @Get("file201/category-access")
  async categoryAccess(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.file201.categoryAccess(principal.tenantId, principal);
  }

  @Put("file201/category-access")
  async setCategoryAccess(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.file201.setCategoryAccess(principal.tenantId, principal, body);
  }

  @Delete("documents/:id")
  @HttpCode(204)
  async remove(@Param("id") id: string, @Body() body: { reason?: unknown } | undefined, @Req() req: HttpRequest): Promise<void> {
    const { principal } = authOf(req);
    await this.s.documents.remove(principal.tenantId, principal, id, body ?? {});
  }

  @Get("employees/:id/document-requests")
  async requests(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.file201.listRequests(principal.tenantId, principal, id);
  }

  @Post("employees/:id/document-requests")
  @HttpCode(201)
  async createRequest(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.file201.createRequest(principal.tenantId, principal, id, body);
  }

  @Post("document-requests/:id/cancel")
  @HttpCode(200)
  async cancelRequest(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.file201.cancelRequest(principal.tenantId, principal, id);
  }

  @Post("document-requests/:id/upload")
  @HttpCode(201)
  async uploadForRequest(@Param("id") id: string, @Body() body: UploadInput | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.documents.uploadForRequest(principal.tenantId, principal, id, body ?? {});
  }
}
