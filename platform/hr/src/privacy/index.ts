import type { Clock, Db } from "@northgate/platform-db";
import type { EmployeeService } from "../employees.js";
import { BreachService } from "./breach.js";
import { ConsentService } from "./consent.js";
import { ExportService } from "./export.js";
import { RequestService } from "./requests.js";
import { RetentionService } from "./retention.js";

export * from "./holds.js";
export { PURPOSES } from "./consent.js";
export type { ExportFile } from "./export.js";
export type { PurgeRunView } from "./retention.js";
export { BreachService, ConsentService, ExportService, RequestService, RetentionService };

/** Privacy tooling (BRS 7.5): data subject requests, retention and purge, consent, the breach register, and the export of a person's own data. */
export class PrivacyServices {
  readonly requests: RequestService;
  readonly retention: RetentionService;
  readonly consent: ConsentService;
  readonly breaches: BreachService;
  readonly exports: ExportService;

  constructor(d: { db: Db; clock: Clock; employees: EmployeeService }) {
    this.requests = new RequestService(d);
    this.retention = new RetentionService(d);
    this.consent = new ConsentService(d);
    this.breaches = new BreachService(d);
    this.exports = new ExportService(d);
  }
}
