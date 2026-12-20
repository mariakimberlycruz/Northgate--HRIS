import { Body, Controller, Get, Inject, Put, Query, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

/**
 * D338: company HR policy settings (probation, rest between shifts, late-filed leave), the probation list, rest-between-shifts warnings, and
 * OJT trainees with their rendered hours. Each has a working default, so nothing waits for the client's answers.
 */
@Controller("v1/hr")
export class HrPolicyController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("policy")
  async policy(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.hrPolicy.getPolicy(principal.tenantId, principal);
  }

  @Put("policy")
  async updatePolicy(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.hrPolicy.updatePolicy(principal.tenantId, principal, body);
  }

  @Get("probation")
  async probation(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.hrPolicy.probationList(principal.tenantId, principal);
  }

  @Get("rest-warnings")
  async restWarnings(@Query("from") from: string | undefined, @Query("to") to: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.hrPolicy.restWarnings(principal.tenantId, principal, { from, to });
  }

  @Get("ojt")
  async ojt(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.hrPolicy.listOjt(principal.tenantId, principal);
  }

  @Put("ojt")
  async saveOjt(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.hrPolicy.saveOjt(principal.tenantId, principal, body);
  }
}
