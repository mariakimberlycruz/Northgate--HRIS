import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from "@nestjs/common";
import { DomainError, parse, schemas } from "@northgate/validation";
import type { Services } from "../compose.js";
import { authOf, requirePermission, SERVICES, type HttpRequest } from "../http.js";

/**
 * The notification centre and its settings are always the caller's own: a person can only read, mark or configure
 * their own notices (another person's id is a 404). Branding and template wording are tenant settings and need
 * tenant.manage.
 */
@Controller("v1/notifications")
export class NotificationsController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async list(@Req() req: HttpRequest, @Query("unread") unread?: string, @Query("limit") limit?: string) {
    const { principal } = authOf(req);
    let n: number | undefined;
    if (limit !== undefined) {
      n = Number(limit);
      if (!Number.isInteger(n)) throw new DomainError(400, "validation_error", "limit must be a whole number.");
    }
    return this.s.notifications.list(principal.tenantId, principal.userId, { unreadOnly: unread === "true", limit: n });
  }

  @Post("read-all")
  @HttpCode(200)
  async readAll(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.notifications.markAllRead(principal.tenantId, principal.userId);
  }

  @Post(":id/read")
  @HttpCode(200)
  async read(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.notifications.markRead(principal.tenantId, principal.userId, id);
  }

  @Get("settings")
  async settings(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.notifications.getSettings(principal.tenantId, principal.userId);
  }

  @Put("settings")
  async updateSettings(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.notifications.updateSettings(principal.tenantId, principal.userId, parse(schemas.notificationSettings, body));
  }

  @Put("preferences")
  async setPreference(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    await this.s.notifications.setPreference(principal.tenantId, principal.userId, parse(schemas.notificationPreference, body));
    return this.s.notifications.getSettings(principal.tenantId, principal.userId);
  }

  @Get("branding")
  async branding(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "tenant.manage", { tenantId: principal.tenantId });
    return this.s.notifications.getBranding(principal.tenantId);
  }

  @Put("branding")
  async setBranding(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "tenant.manage", { tenantId: principal.tenantId });
    return this.s.notifications.setBranding(principal.tenantId, principal.userId, parse(schemas.notificationBranding, body));
  }

  @Get("templates")
  async templates(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "tenant.manage", { tenantId: principal.tenantId });
    return { templates: await this.s.notifications.listTemplates(principal.tenantId) };
  }

  @Put("templates")
  async setTemplate(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "tenant.manage", { tenantId: principal.tenantId });
    const { key, subject, body: text } = parse(schemas.notificationTemplate, body);
    return this.s.notifications.setTemplate(principal.tenantId, principal.userId, key, { subject, body: text });
  }

  /** Back to the built-in wording. */
  @Delete("templates")
  @HttpCode(204)
  async resetTemplate(@Req() req: HttpRequest, @Query("key") key?: string): Promise<void> {
    const { principal } = authOf(req);
    requirePermission(principal, "tenant.manage", { tenantId: principal.tenantId });
    if (!key) throw new DomainError(400, "validation_error", "key is required.");
    await this.s.notifications.resetTemplate(principal.tenantId, principal.userId, key);
  }
}
