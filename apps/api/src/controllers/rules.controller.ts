import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Req, Res } from "@nestjs/common";
import { isUuid } from "@northgate/platform-db";
import { DomainError } from "@northgate/validation";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

type Body_ = Record<string, unknown> | undefined;

/**
 * Rules as data. Tenants manage their own policy rules (policy.*); statutory rules arrive in a country pack and can be read
 * here but not changed. Objects are looked up before bodies are judged, so a stranger learns nothing from the answer.
 */
@Controller("v1/rules")
export class RulesController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  // D336: the statutory rules in force, for the company's own sign-off (deployments in the client's cloud)
  @Get("signoff")
  async signoff(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.signoffList(principal.tenantId, principal);
  }

  // D337: the official documents behind statutory rules, uploaded against the path a rule cites
  @Get("sources")
  async sources(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.ruleSources.list(principal.tenantId, principal);
  }

  @Post("sources")
  @HttpCode(201)
  async uploadSource(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.ruleSources.upload(principal.tenantId, principal, body);
  }

  @Get("sources/:id/file")
  async sourceFile(@Param("id") id: string, @Req() req: HttpRequest, @Res() res: { status(c: number): unknown; setHeader(n: string, v: string | number): unknown; end(b: Buffer): unknown }) {
    const { principal } = authOf(req);
    const f = await this.s.ruleSources.download(principal.tenantId, principal, id);
    const body = Buffer.from(f.bytes);
    res.status(200);
    res.setHeader("Content-Type", f.contentType);
    res.setHeader("Content-Length", body.length);
    res.setHeader("Content-Disposition", `attachment; filename="${f.fileName.replace(/[^A-Za-z0-9._-]+/g, "_")}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.end(body);
  }

  @Get("sets")
  async list(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return { sets: await this.s.rules.listSets(principal.tenantId, principal) };
  }

  @Post("sets")
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.createSet(principal.tenantId, principal, body);
  }

  @Get("sets/:id")
  async get(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.getSet(principal.tenantId, principal, id);
  }

  @Post("sets/:id/versions")
  @HttpCode(201)
  async createVersion(@Param("id") id: string, @Body() body: Body_, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.createVersion(principal.tenantId, principal, id, body ?? {});
  }

  @Get("versions/:id")
  async version(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.getVersion(principal.tenantId, principal, id);
  }

  @Put("versions/:id")
  async update(@Param("id") id: string, @Body() body: Body_, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.updateDraft(principal.tenantId, principal, id, body ?? {});
  }

  @Post("versions/:id/publish")
  @HttpCode(200)
  async publish(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.publish(principal.tenantId, principal, id);
  }

  @Post("versions/:id/retire")
  @HttpCode(200)
  async retire(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.retire(principal.tenantId, principal, id);
  }

  /** Verification is a platform act; a tenant caller is refused (or finds nothing) before the body is read. */
  @Post("versions/:id/verify")
  @HttpCode(200)
  async verify(@Param("id") id: string, @Body() body: Body_, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.verify(principal.tenantId, principal, id, body ?? {});
  }

  @Post("evaluate")
  @HttpCode(200)
  async evaluate(@Body() body: Body_, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.evaluateAs(principal.tenantId, principal, body ?? {});
  }
}

/** The platform's side: country packs, verification by the specialist, and the production gate. */
@Controller("v1/platform/tenants/:id")
export class PlatformRulesController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  private tenant(id: string): string {
    if (!isUuid(id)) throw new DomainError(404, "not_found", "Tenant not found.");
    return id;
  }

  /** Read only: a company's statutory rules and versions, for platform staff and the payroll specialist. */
  @Get("rules")
  async rules(@Param("id") tid: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.countryPacks.listForPlatform(this.tenant(tid), principal);
  }

  @Post("country-pack")
  @HttpCode(201)
  async install(@Param("id") tid: string, @Body() body: Body_, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.countryPacks.install(this.tenant(tid), principal, body?.["manifest"]);
  }

  @Post("country-pack/publish")
  @HttpCode(200)
  async publish(@Param("id") tid: string, @Body() body: Body_, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    const tenantId = this.tenant(tid);
    await this.s.countryPacks.assertPlatform(tenantId, principal);
    if (typeof body?.["packKey"] !== "string" || typeof body["packVersion"] !== "string") throw new DomainError(400, "validation_error", "Invalid request: packKey and packVersion are text.");
    return this.s.countryPacks.publish(tenantId, principal, body["packKey"], body["packVersion"]);
  }

  @Patch("production-mode")
  async productionMode(@Param("id") tid: string, @Body() body: Body_, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.setProductionMode(this.tenant(tid), principal, body?.["enabled"]);
  }

  @Post("rule-versions/:versionId/verify")
  @HttpCode(200)
  async verify(@Param("id") tid: string, @Param("versionId") vid: string, @Body() body: Body_, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.rules.verify(this.tenant(tid), principal, vid, body ?? {});
  }
}
