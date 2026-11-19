import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Req } from "@nestjs/common";
import { authorize } from "@northgate/platform-identity";
import { forbidden, parse, schemas } from "@northgate/validation";
import type { Services } from "../compose.js";
import { authOf, requirePermission, SERVICES, type HttpRequest } from "../http.js";

/**
 * Workflow HTTP surface. There is deliberately no "create request" endpoint: requests are started by domain modules
 * (leave, overtime, corrections) in their own transaction, so a client can never post its own routing data.
 * Every handler looks the object up first (404 across tenants, by row-level security), then validates the body.
 */
@Controller("v1/workflows")
export class WorkflowController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  private canManage(req: HttpRequest): boolean {
    const { principal } = authOf(req);
    return authorize(principal, "workflow.manage", { tenantId: principal.tenantId }).allowed;
  }
  private actor(req: HttpRequest) {
    return { userId: authOf(req).principal.userId, canManage: this.canManage(req) };
  }

  // --- definitions (workflow.manage) -----------------------------------------------------------------------------

  @Get("definitions")
  async listDefinitions(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "workflow.manage", { tenantId: principal.tenantId });
    return { definitions: await this.s.workflow.listDefinitions(principal.tenantId) };
  }

  @Post("definitions")
  @HttpCode(201)
  async createDefinition(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "workflow.manage", { tenantId: principal.tenantId });
    return this.s.workflow.createDefinition(principal.tenantId, principal.userId, body);
  }

  @Get("definitions/:id")
  async getDefinition(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "workflow.manage", { tenantId: principal.tenantId });
    return this.s.workflow.getDefinition(principal.tenantId, id);
  }

  @Put("definitions/:id")
  async updateDefinition(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "workflow.manage", { tenantId: principal.tenantId });
    return this.s.workflow.updateDraft(principal.tenantId, principal.userId, id, body);
  }

  @Post("definitions/:id/publish")
  @HttpCode(200)
  async publish(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "workflow.manage", { tenantId: principal.tenantId });
    return this.s.workflow.publish(principal.tenantId, principal.userId, id);
  }

  // --- named approvers per employee, and who approves whom (D199, workflow.manage) --------------------------------

  @Get("approvers")
  async approvers(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "workflow.manage", { tenantId: principal.tenantId });
    return this.s.workflow.listOverrides(principal.tenantId);
  }

  @Post("approvers")
  @HttpCode(201)
  async setApprover(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "workflow.manage", { tenantId: principal.tenantId });
    return this.s.workflow.setOverride(principal.tenantId, principal.userId, body);
  }

  /** An employee's approvers in order (D242): { employeeId, approverUserIds: [first, second, ...], workflowKey? }; [] removes the chain. */
  @Put("approvers/chain")
  async setApproverChain(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "workflow.manage", { tenantId: principal.tenantId });
    return this.s.workflow.setChain(principal.tenantId, principal.userId, body);
  }

  @Delete("approvers/:id")
  @HttpCode(204)
  async removeApprover(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "workflow.manage", { tenantId: principal.tenantId });
    await this.s.workflow.removeOverride(principal.tenantId, principal.userId, id);
  }

  @Get("approval-map/:key")
  async approvalMap(@Param("key") key: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    requirePermission(principal, "workflow.manage", { tenantId: principal.tenantId });
    return this.s.workflow.approvalMap(principal.tenantId, key);
  }

  // --- my work -----------------------------------------------------------------------------------------------------

  @Get("tasks")
  async tasks(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return { tasks: await this.s.workflow.myTasks(principal.tenantId, principal.userId) };
  }

  /** The requests this person approved or declined, newest first (D223): the "Decided by me" list on Approvals. */
  @Get("decided")
  async decided(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return { items: await this.s.workflow.myDecisions(principal.tenantId, principal.userId) };
  }

  /** The requester, anyone who has been asked to decide it, and workflow managers may see a request and its history. */
  @Get("instances/:id")
  async instance(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    const view = await this.s.workflow.view(principal.tenantId, id);
    const involved =
      view.requesterUserId === principal.userId || view.tasks.some((t) => t.assigneeUserId === principal.userId) || this.canManage(req);
    if (!involved) throw forbidden();
    return view;
  }

  @Post("instances/:id/approve")
  @HttpCode(200)
  async approve(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    // the body is validated by the service after the request has been looked up
    const comment = typeof (body as { comment?: unknown } | undefined)?.comment === "string" ? (body as { comment: string }).comment : undefined;
    return this.s.workflow.approve(principal.tenantId, principal.userId, id, comment === undefined ? undefined : parse(schemas.workflowNote, { note: comment }).note);
  }

  @Post("instances/:id/reject")
  @HttpCode(200)
  async reject(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    const reason = typeof (body as { reason?: unknown } | undefined)?.reason === "string" ? (body as { reason: string }).reason : undefined;
    return this.s.workflow.reject(principal.tenantId, principal.userId, id, reason === undefined ? undefined : parse(schemas.workflowNote, { note: reason }).note);
  }

  @Post("instances/:id/cancel")
  @HttpCode(200)
  async cancel(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    const reason = typeof (body as { reason?: unknown } | undefined)?.reason === "string" ? (body as { reason: string }).reason : undefined;
    return this.s.workflow.cancel(principal.tenantId, this.actor(req), id, reason === undefined ? undefined : parse(schemas.workflowNote, { note: reason }).note);
  }

  // --- delegations ---------------------------------------------------------------------------------------------------

  @Get("delegations")
  async listDelegations(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return { delegations: await this.s.workflow.listDelegations(principal.tenantId, this.actor(req)) };
  }

  @Post("delegations")
  @HttpCode(201)
  async createDelegation(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    const input = parse(schemas.createDelegation, body);
    return this.s.workflow.createDelegation(principal.tenantId, this.actor(req), input);
  }

  @Delete("delegations/:id")
  @HttpCode(204)
  async revokeDelegation(@Param("id") id: string, @Req() req: HttpRequest): Promise<void> {
    const { principal } = authOf(req);
    await this.s.workflow.revokeDelegation(principal.tenantId, this.actor(req), id);
  }
}

