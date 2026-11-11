import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import type { OrgKind } from "@northgate/platform-hr";
import type { Services } from "../compose.js";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

/** Companies, branches, departments, cost centres, job grades, positions, and the org chart. */
@Controller("v1/org")
export class OrgController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  private list(req: HttpRequest, kind: OrgKind) {
    const { principal } = authOf(req);
    return this.s.org.list(principal.tenantId, principal, kind).then((items) => ({ items }));
  }
  private create(req: HttpRequest, kind: OrgKind, body: unknown) {
    const { principal } = authOf(req);
    return this.s.org.create(principal.tenantId, principal, kind, body);
  }

  @Get("chart")
  async chart(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.employees.orgChart(principal.tenantId, principal);
  }

  @Get("companies") companies(@Req() req: HttpRequest) { return this.list(req, "company"); }
  @Post("companies") @HttpCode(201) addCompany(@Body() b: unknown, @Req() req: HttpRequest) { return this.create(req, "company", b); }

  @Get("branches") branches(@Req() req: HttpRequest) { return this.list(req, "branch"); }
  @Post("branches") @HttpCode(201) addBranch(@Body() b: unknown, @Req() req: HttpRequest) { return this.create(req, "branch", b); }

  @Get("departments") departments(@Req() req: HttpRequest) { return this.list(req, "department"); }
  @Post("departments") @HttpCode(201) addDepartment(@Body() b: unknown, @Req() req: HttpRequest) { return this.create(req, "department", b); }
  @Patch("departments/:id")
  updateDepartment(@Param("id") id: string, @Body() b: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.org.update(principal.tenantId, principal, "department", id, b);
  }

  @Get("cost-centers") costCenters(@Req() req: HttpRequest) { return this.list(req, "cost_center"); }
  @Post("cost-centers") @HttpCode(201) addCostCenter(@Body() b: unknown, @Req() req: HttpRequest) { return this.create(req, "cost_center", b); }

  @Get("job-grades") jobGrades(@Req() req: HttpRequest) { return this.list(req, "job_grade"); }
  @Post("job-grades") @HttpCode(201) addJobGrade(@Body() b: unknown, @Req() req: HttpRequest) { return this.create(req, "job_grade", b); }

  @Get("positions") positions(@Req() req: HttpRequest) { return this.list(req, "position"); }
  @Post("positions") @HttpCode(201) addPosition(@Body() b: unknown, @Req() req: HttpRequest) { return this.create(req, "position", b); }
  @Patch("positions/:id")
  updatePosition(@Param("id") id: string, @Body() b: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.org.update(principal.tenantId, principal, "position", id, b);
  }
}
