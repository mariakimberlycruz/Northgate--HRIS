import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

/** The self-service portal: who I am, announcements, and the directory (name, position, department, work email, manager). */
@Controller("v1")
export class PortalController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("me")
  async me(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.portal.me(principal.tenantId, principal);
  }

  @Get("announcements")
  async announcements(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.portal.announcements(principal.tenantId, principal);
  }

  @Get("announcements/manage")
  async manage(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.portal.manageAnnouncements(principal.tenantId, principal);
  }

  @Post("announcements")
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.portal.createAnnouncement(principal.tenantId, principal, body);
  }

  @Patch("announcements/:id")
  async update(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.portal.updateAnnouncement(principal.tenantId, principal, id, body);
  }

  @Delete("announcements/:id")
  async remove(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.portal.deleteAnnouncement(principal.tenantId, principal, id);
  }

  @Get("directory")
  async directory(@Query("q") q: string | undefined, @Query("limit") limit: string | undefined, @Query("offset") offset: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.portal.directory(principal.tenantId, principal, { q, ...(limit !== undefined ? { limit: Number(limit) } : {}), ...(offset !== undefined ? { offset: Number(offset) } : {}) });
  }
}
