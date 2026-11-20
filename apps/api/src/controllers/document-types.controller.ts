import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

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
}
