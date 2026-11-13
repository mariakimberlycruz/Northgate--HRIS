import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

type Q = Record<string, unknown>;

/**
 * Privacy tooling for staff (BRS 7.5): data subject requests, retention and purge, consent, the breach register. The services refuse by
 * permission first (privacy.read, privacy.manage, privacy.purge) and only then look at the body.
 */
@Controller("v1/privacy")
export class PrivacyController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  private who(req: HttpRequest) {
    const { principal } = authOf(req);
    return { principal, tenantId: principal.tenantId };
  }

  // --- data subject requests -------------------------------------------------------------------------------------

  @Get("people")
  async people(@Query() q: Q, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.findPeople(tenantId, principal, q);
  }

  @Get("requests")
  async listRequests(@Query() q: Q, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.list(tenantId, principal, q);
  }

  @Post("requests")
  @HttpCode(201)
  async openRequest(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.create(tenantId, principal, body);
  }

  @Get("requests/:id")
  async getRequest(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.get(tenantId, principal, id);
  }

  @Post("requests/:id/assign")
  @HttpCode(200)
  async assign(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.assign(tenantId, principal, id, body);
  }

  @Post("requests/:id/verify-identity")
  @HttpCode(200)
  async verifyIdentity(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.verifyIdentity(tenantId, principal, id, body);
  }

  @Post("requests/:id/notes")
  @HttpCode(200)
  async note(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.addNote(tenantId, principal, id, body);
  }

  @Post("requests/:id/corrections")
  @HttpCode(200)
  async correction(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.recordCorrection(tenantId, principal, id, body);
  }

  @Post("requests/:id/holds")
  @HttpCode(200)
  async holds(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.holds(tenantId, principal, id);
  }

  @Post("requests/:id/export")
  @HttpCode(200)
  async exportFor(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.exports.forRequest(tenantId, principal, id, body);
  }

  @Post("requests/:id/erase")
  @HttpCode(200)
  async erase(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.erase(tenantId, principal, id, body);
  }

  @Post("requests/:id/decision")
  @HttpCode(200)
  async decide(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.decide(tenantId, principal, id, body);
  }

  @Post("requests/:id/withdraw")
  @HttpCode(200)
  async withdraw(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.requests.withdraw(tenantId, principal, id, body);
  }

  // --- retention and purge ---------------------------------------------------------------------------------------

  @Get("retention")
  async retention(@Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.retention.list(tenantId, principal);
  }

  @Put("retention/:dataClass")
  async setPeriod(@Param("dataClass") dataClass: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.retention.setPeriod(tenantId, principal, dataClass, body);
  }

  @Post("retention/:dataClass/confirm")
  @HttpCode(200)
  async confirmPeriod(@Param("dataClass") dataClass: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.retention.confirm(tenantId, principal, dataClass, body);
  }

  @Post("purge/dry-run")
  @HttpCode(200)
  async dryRun(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.retention.dryRun(tenantId, principal, body);
  }

  @Post("purge/execute")
  @HttpCode(200)
  async execute(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.retention.execute(tenantId, principal, body);
  }

  @Get("purge-runs")
  async runs(@Query() q: Q, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.retention.runs(tenantId, principal, q);
  }

  // --- consent and legal basis -----------------------------------------------------------------------------------

  @Get("overview")
  async overview(@Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.overview.overview(tenantId, principal);
  }

  @Get("file-removals")
  async fileRemovals(@Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.files.summary(tenantId, principal);
  }

  @Post("purge-runs/:id/review")
  @HttpCode(200)
  async reviewRun(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.retention.review(tenantId, principal, id, body);
  }

  @Get("consent/rules")
  async consentRules(@Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.consent.rules(tenantId, principal);
  }

  @Get("consent-actions")
  async consentActions(@Query() q: Q, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.consent.actions(tenantId, principal, q);
  }

  @Post("consent-actions/:id/resolve")
  @HttpCode(200)
  async resolveAction(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.consent.resolve(tenantId, principal, id, body);
  }

  @Get("consent/purposes")
  async purposes(@Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.consent.purposes(tenantId, principal);
  }

  @Get("consent/history")
  async consentHistory(@Query() q: Q, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.consent.historyFor(tenantId, principal, q);
  }

  @Get("consent")
  async consent(@Query() q: Q, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.consent.forEmployee(tenantId, principal, q);
  }

  @Post("consent")
  @HttpCode(201)
  async recordConsent(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.consent.record(tenantId, principal, body);
  }

  // --- the breach register ---------------------------------------------------------------------------------------

  @Get("breaches")
  async breaches(@Query() q: Q, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.breaches.list(tenantId, principal, q);
  }

  @Post("breaches")
  @HttpCode(201)
  async reportBreach(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.breaches.create(tenantId, principal, body);
  }

  @Get("breaches/:id")
  async breach(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.breaches.get(tenantId, principal, id);
  }

  @Patch("breaches/:id")
  async assess(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.breaches.patch(tenantId, principal, id, body);
  }

  @Post("breaches/:id/events")
  @HttpCode(200)
  async breachEvent(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.breaches.addEvent(tenantId, principal, id, body);
  }

  @Post("breaches/:id/notify-npc")
  @HttpCode(200)
  async notifyNpc(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.breaches.notifyNpc(tenantId, principal, id, body);
  }

  @Post("breaches/:id/notify-subjects")
  @HttpCode(200)
  async notifySubjects(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.breaches.notifySubjects(tenantId, principal, id, body);
  }

  @Post("breaches/:id/file-report")
  @HttpCode(200)
  async fileReport(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.breaches.fileReport(tenantId, principal, id, body);
  }

  @Post("breaches/:id/close")
  @HttpCode(200)
  async closeBreach(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal, tenantId } = this.who(req);
    return this.s.privacy.breaches.close(tenantId, principal, id, body);
  }
}

/** A person's own side: ask for something about their own data, see their consent statements, download their own data. No staff right is needed, and nobody can name someone else. */
@Controller("v1/me")
export class PrivacySelfController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("privacy-requests")
  async list(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.privacy.requests.listOwn(principal.tenantId, principal);
  }

  @Post("privacy-requests")
  @HttpCode(201)
  async open(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.privacy.requests.createOwn(principal.tenantId, principal, body);
  }

  @Get("consent")
  async consent(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.privacy.consent.own(principal.tenantId, principal);
  }

  @Get("data-export")
  async dataExport(@Query() q: Q, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.privacy.exports.own(principal.tenantId, principal, q);
  }
}
