import { Controller, Delete, Get, HttpCode, Inject, Param, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

/** Sessions are always the caller's own; no permission is needed to manage them. */
@Controller("v1/sessions")
export class SessionsController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async list(@Req() req: HttpRequest) {
    const { principal, sessionId } = authOf(req);
    return { sessions: await this.s.sessions.list(principal.tenantId, principal.userId, sessionId) };
  }

  @Delete(":id")
  @HttpCode(204)
  async revoke(@Param("id") id: string, @Req() req: HttpRequest): Promise<void> {
    const { principal } = authOf(req);
    await this.s.sessions.revoke(principal.tenantId, principal.userId, id);
  }
}
