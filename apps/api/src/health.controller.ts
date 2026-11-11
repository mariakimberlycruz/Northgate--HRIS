import { Controller, Get } from "@nestjs/common";
import { Public } from "./http.js";

@Controller("health")
export class HealthController {
  /** Liveness only. Readiness (DB, Redis) is added when those dependencies are used by the api. */
  @Public()
  @Get()
  check(): { status: "ok"; role: "api" } {
    return { status: "ok", role: "api" };
  }
}
