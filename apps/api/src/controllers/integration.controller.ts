import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { Services } from "../compose.js";
import { authOf, Public, SERVICES, type HttpRequest } from "../http.js";

type Obj = Record<string, unknown> | undefined;

/**
 * The integration layer. Managing clients and webhooks needs integration.manage (an Owner). The token endpoint is public: it takes a
 * client's own credentials (OAuth2 client credentials) and gives back a short-lived bearer token. A client's key or token is then used
 * as the bearer on the ordinary /v1 endpoints, limited to its scopes.
 */
@Controller("v1")
export class IntegrationController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Post("oauth/token")
  @Public()
  @HttpCode(200)
  async token(@Body() body: unknown) {
    return this.s.integration.issueToken(body);
  }

  @Get("integration/scopes")
  scopes(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.integration.scopes(principal.tenantId, principal);
  }

  @Get("integration/clients")
  async clients(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.integration.listClients(principal.tenantId, principal);
  }

  @Post("integration/clients")
  @HttpCode(201)
  async createClient(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.integration.createClient(principal.tenantId, principal, body);
  }

  @Post("integration/clients/:id/revoke")
  @HttpCode(200)
  async revoke(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.integration.revokeClient(principal.tenantId, principal, id);
  }

  @Get("integration/webhooks")
  async webhooks(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.integration.listEndpoints(principal.tenantId, principal);
  }

  @Post("integration/webhooks")
  @HttpCode(201)
  async createWebhook(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.integration.createEndpoint(principal.tenantId, principal, body);
  }

  @Patch("integration/webhooks/:id")
  async setWebhook(@Param("id") id: string, @Body() body: Obj, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.integration.setEndpointActive(principal.tenantId, principal, id, body?.["active"]);
  }

  @Delete("integration/webhooks/:id")
  async deleteWebhook(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.integration.deleteEndpoint(principal.tenantId, principal, id);
  }

  @Get("integration/deliveries")
  async deliveries(@Query("endpointId") endpointId: string | undefined, @Query("status") status: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.integration.listDeliveries(principal.tenantId, principal, { endpointId, status });
  }

  @Post("integration/deliveries/:id/redeliver")
  @HttpCode(200)
  async redeliver(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.integration.redeliver(principal.tenantId, principal, id);
  }
}
