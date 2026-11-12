import { Controller, Get, Inject, Query, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

/** Reading the audit log, the access log and the chain check: the company's owner and auditor only (decided by the service). */
@Controller("v1")
export class AuditController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("audit-log/verification")
  async verification(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.auditViewer.verification(principal.tenantId, principal);
  }

  @Get("audit-log")
  async auditLog(@Query() query: Record<string, unknown>, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.auditViewer.list(principal.tenantId, principal, query);
  }

  @Get("access-log")
  async accessLog(@Query() query: Record<string, unknown>, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.auditViewer.accessLog(principal.tenantId, principal, query);
  }
}
