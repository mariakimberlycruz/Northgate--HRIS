import type { Clock, Db } from "@northgate/platform-db";
import type { EmployeeService } from "../employees.js";
import { BreachService } from "./breach.js";
import { ConsentService } from "./consent.js";
import { ExportService } from "./export.js";
import { FileRemovalService, type StoredFiles } from "./files.js";
import { OverviewService } from "./overview.js";
import { RequestService } from "./requests.js";
import { RetentionService } from "./retention.js";
import { PrivacySweeper } from "./sweeper.js";

export * from "./holds.js";
export { PURPOSES } from "./consent.js";
export type { ExportFile } from "./export.js";
export type { PurgeRunView } from "./retention.js";
export { BreachService, ConsentService, ExportService, FileRemovalService, OverviewService, PrivacySweeper, RequestService, RetentionService };
export type { StoredFiles };

/** Privacy tooling (BRS 7.5): data subject requests, retention and purge, consent, the breach register, and the export of a person's own data. */
export class PrivacyServices {
  readonly requests: RequestService;
  readonly retention: RetentionService;
  readonly consent: ConsentService;
  readonly breaches: BreachService;
  readonly exports: ExportService;
  readonly files: FileRemovalService;
  readonly overview: OverviewService;

  constructor(d: { db: Db; clock: Clock; employees: EmployeeService; storage: StoredFiles | null }) {
    this.files = new FileRemovalService(d);
    this.overview = new OverviewService(d);
    this.requests = new RequestService({ ...d, files: this.files });
    this.retention = new RetentionService({ ...d, files: this.files });
    this.consent = new ConsentService(d);
    this.breaches = new BreachService(d);
    this.exports = new ExportService(d);
  }
}
