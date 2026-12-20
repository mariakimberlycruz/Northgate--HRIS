import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from "@nestjs/common";
import { DomainError } from "@northgate/validation";
import type { Services } from "../compose.js";
import { authOf, Public, SERVICES, type HttpRequest } from "../http.js";

/** HR: the company's biometric devices and who has which ID on them (D317). Needs device.manage (HR admin, owner, IT / Device Admin). */
@Controller("v1/attendance/devices")
export class BiometricDevicesController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async list(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.list(principal.tenantId, principal);
  }

  @Post()
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.create(principal.tenantId, principal, body);
  }

  @Get("pins")
  async pins(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.pins(principal.tenantId, principal);
  }

  /** HR: try an address and port before saving a device (or a saved device when no address is sent). Reads no scans, saves nothing. Body: { deviceId?, host?, port? }. */
  @Post("test-connection")
  @HttpCode(200)
  async testConnection(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.testConnection(principal.tenantId, principal, body);
  }

  @Put("pins")
  async assignPin(@Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.assignPin(principal.tenantId, principal, body);
  }

  /** Biometric IDs for people already on file, in bulk: { csv: "employee_no,biometric_id\n...", dryRun?: true } (D332). */
  @Post("pins/import")
  @HttpCode(200)
  async importPins(@Body() body: { csv?: unknown; dryRun?: unknown } | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.importPins(principal.tenantId, principal, body);
  }

  /** A new secret token for a generic device (the old one stops working at once). Shown once. */
  @Post(":id/token")
  @HttpCode(200)
  async rotateToken(@Param("id") id: string, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.rotateToken(principal.tenantId, principal, id);
  }

  /** HR reads a network device now by its IP address (D326). Body: { dryRun? }. */
  @Post(":id/pull")
  @HttpCode(200)
  async pull(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.pullNow(principal.tenantId, principal, id, body);
  }

  /** HR uploads the attendance file exported to a USB stick (D325). Body: { text, dryRun?, options? }. Answers what was found, what still needs choosing, and the counts. */
  @Post(":id/import")
  @HttpCode(200)
  async importFile(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.importFile(principal.tenantId, principal, id, body);
  }

  @Patch(":id")
  async update(@Param("id") id: string, @Body() body: unknown, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.update(principal.tenantId, principal, id, body);
  }
}

/** Payroll: read the time clocks and see what is waiting before a run (D329). Needs timeclock.collect or device.manage; never shows an address. */
@Controller("v1/attendance/timeclock")
export class TimeClockController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get()
  async status(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.clockStatus(principal.tenantId, principal);
  }

  @Post("collect")
  @HttpCode(200)
  async collect(@Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.biometric.collect(principal.tenantId, principal);
  }
}

type TextRes = { status(n: number): TextRes; type(t: string): TextRes; send(b: string): unknown };
const serialOf = (q: Record<string, unknown>): string => String(q["SN"] ?? q["sn"] ?? "").slice(0, 64);
const reply = (res: TextRes, text: string | null) =>
  text === null ? res.status(403).type("text/plain").send("Unknown device") : res.status(200).type("text/plain").send(text);

/**
 * The address biometric devices call, in the ZKTeco ADMS protocol (D317). No sign-in: a device names itself by serial number, and only a
 * serial a company registered (and has not switched off) is answered. Replies are plain text, as the devices expect.
 */
@Controller("iclock")
@Public()
export class IclockController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("cdata")
  async hello(@Query() q: Record<string, unknown>, @Req() req: HttpRequest, @Res() res: TextRes) {
    reply(res, await this.s.biometric.handshake(serialOf(q), req.ip ?? ""));
  }

  @Post("cdata")
  async upload(@Query() q: Record<string, unknown>, @Req() req: HttpRequest & { body?: unknown }, @Res() res: TextRes) {
    const body = typeof req.body === "string" ? req.body : "";
    const table = typeof q["table"] === "string" ? q["table"] : undefined;
    const stamp = typeof q["Stamp"] === "string" ? q["Stamp"] : typeof q["stamp"] === "string" ? q["stamp"] : undefined;
    reply(res, await this.s.biometric.upload(serialOf(q), req.ip ?? "", { table, stamp }, body));
  }

  @Get("getrequest")
  async poll(@Query() q: Record<string, unknown>, @Req() req: HttpRequest, @Res() res: TextRes) {
    reply(res, await this.s.biometric.poll(serialOf(q), req.ip ?? ""));
  }

  @Post("devicecmd")
  async commandResult(@Query() q: Record<string, unknown>, @Req() req: HttpRequest, @Res() res: TextRes) {
    reply(res, await this.s.biometric.poll(serialOf(q), req.ip ?? ""));
  }
}

type JsonRes = { status(n: number): JsonRes; json(b: unknown): unknown };

/**
 * The vendor-neutral way in (D319): anything that can make an HTTPS request (a device with an HTTP push, a vendor's webhook, middleware, or
 * an on-site bridge that reads devices Northgate cannot reach) posts normalized punches here with the device's secret token:
 *   POST /v1/devices/ingest   Authorization: Bearer ngd_...   {"punches":[{"pin":"101","time":"2026-11-27T08:01:12+08:00","direction":"in"}]}
 * `direction` is optional (without it the day's scans alternate in, out). Replies with counts. A wrong or switched-off token gets 401.
 */
@Controller("v1/devices")
@Public()
export class DeviceIngestController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Post("ingest")
  @HttpCode(200)
  async ingest(@Body() body: unknown, @Req() req: HttpRequest & { headers: Record<string, string | string[] | undefined> }, @Res() res: JsonRes) {
    const h = req.headers["authorization"];
    const token = typeof h === "string" && /^Bearer /i.test(h) ? h.slice(7).trim() : "";
    const counts = await this.s.biometric.ingestGeneric(token, req.ip ?? "", body);
    if (!counts) throw new DomainError(401, "invalid_device_token", "Unknown or switched-off device token.");
    res.status(200).json(counts);
  }
}
