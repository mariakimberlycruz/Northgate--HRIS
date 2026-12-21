import { createKms, type EmailAdapter, type KmsAdapter, type KmsOptions, type KmsProvider, type ScanAdapter, type StorageAdapter } from "@northgate/platform-adapters";
import { AuditChainVerifier, AuditViewer, SensitiveReader } from "@northgate/platform-audit";
import { Db, systemClock, type Clock } from "@northgate/platform-db";
import { CoeService, DocumentService, DocumentSettingsService, RuleSourceService } from "@northgate/platform-documents";
import { AttendanceService, BiometricDeviceService, pullConfigFromEnv } from "@northgate/platform-attendance";
import { LeaveService } from "@northgate/platform-leave";
import { IntegrationService, type WebhookTransport } from "@northgate/platform-integration";
import { PayrollOutputsService, PayrollService } from "@northgate/platform-payroll";
import { PerformanceService } from "@northgate/platform-performance";
import { HelpService, PortalService } from "@northgate/platform-portal";
import { ReportingService } from "@northgate/platform-reporting";
import { CountryPackService, RuleService } from "@northgate/platform-rules";
import { EmployeeImportService, EmployeeService, ErasureLedger, HrPolicyService, OrgImportService, OrgService, PgOrgResolver, PrivacyServices, PrivacySweeper, pgActiveSeatCounter } from "@northgate/platform-hr";
import { AccessService, AuthService, EmployeeAccountService, InvitationMailer, ProvisioningService, RoleService, SessionService, SsoService, SupportAccessService, TokenService, UserService, type SsoConfig } from "@northgate/platform-identity";
import { OutboxService } from "@northgate/platform-jobs";
import { MailSettingsService, NotificationService } from "@northgate/platform-notifications";
import { WorkflowService, type OrgResolver } from "@northgate/platform-workflow";
import {
  FieldCipher,
  PgDataKeyStore,
  SeatService,
  TenantService,
  type ActiveSeatCounter,
} from "@northgate/platform-tenant";
import { buildOpenApi } from "./openapi.js";

export { createApp } from "./app.js";
export { DEFAULT_AUTH_LIMITS, type HttpOptions } from "./security.js";

export interface ServicesOptions {
  appUrl: string;
  platformUrl?: string;
  /** Worker-role connection; only the worker process (and tests of it) need it. */
  workerUrl?: string;
  jwtSecret: string;
  kmsMasterKey: Uint8Array;
  kmsProvider?: KmsProvider;
  /** Settings for the cloud KMS providers (key id, region, vault address). The local provider uses kmsMasterKey. */
  kmsOptions?: KmsOptions;
  clock?: Clock;
  seatCounter?: ActiveSeatCounter;
  /** Reporting lines. Defaults to the real organisation (employment records). */
  orgResolver?: OrgResolver;
  /** Object storage and virus scanner for documents. Without storage, uploads and downloads are refused. */
  storage?: StorageAdapter | null;
  scanner?: ScanAdapter | null;
  /** Only the worker sends mail; the api uses the service for the notification centre and settings. */
  email?: EmailAdapter;
  /** The mail server for invitations and password resets (the api sends those itself, so the link is never returned). Null or missing: nobody can be invited. */
  invitationMail?: EmailAdapter | null;
  /** Where the web app is, for the link in an invitation (APP_BASE_URL). */
  webBaseUrl?: string;
  accessTtlSeconds?: number;
  /** Webhook delivery: a fake in tests; real HTTP otherwise. Local and plain-http targets are for development only. */
  webhookTransport?: WebhookTransport;
  allowLocalWebhookTargets?: boolean;
  /** D336: a company's payroll head may sign off statutory rules (deployment in the client's own cloud). Default: CLIENT_RULE_SIGNOFF=true. */
  clientRuleSignoff?: boolean;
  /** Development only (D188): let a company point its mail server at localhost or a private host (Mailpit). */
  allowLocalMailHosts?: boolean;
  /** Tests: how a company's own mail server is reached. */
  makeMailAdapter?: ConstructorParameters<typeof MailSettingsService>[0]["makeAdapter"];
  webhookLagMs?: number;
  /** Sign in with Microsoft / Google (D324): client credentials per provider. Without them the buttons never appear. */
  sso?: SsoConfig | null;
}

export interface Services {
  db: Db;
  clock: Clock;
  cipher: FieldCipher;
  kms: KmsAdapter;
  auditViewer: AuditViewer;
  sensitive: SensitiveReader;
  chain: AuditChainVerifier;
  outbox: OutboxService;
  workflow: WorkflowService;
  mailSettings: MailSettingsService;
  notifications: NotificationService;
  org: OrgService;
  employees: EmployeeService;
  /** D338: HR policy settings, probation, rest warnings, OJT. */
  hrPolicy: HrPolicyService;
  privacy: PrivacyServices;
  invitations: InvitationMailer;
  privacySweeper: PrivacySweeper;
  privacyLedger: ErasureLedger;
  imports: EmployeeImportService;
  /** The organization upload and download (D208). */
  orgImport: OrgImportService;
  documents: DocumentService;
  /** D337: official documents behind statutory rules, uploaded for sign-off. */
  ruleSources: RuleSourceService;
  documentSettings: DocumentSettingsService;
  coe: CoeService;
  rules: RuleService;
  leave: LeaveService;
  attendance: AttendanceService;
  /** Biometric devices pushing punches over ADMS (D317). */
  biometric: BiometricDeviceService;
  payroll: PayrollService;
  payrollOutputs: PayrollOutputsService;
  reporting: ReportingService;
  /** KPI scorecards (D304-D311). */
  performance: PerformanceService;
  portal: PortalService;
  /** The Help hub: the manual kept in the database, search and the quick-answer chat (D346). */
  help: HelpService;
  integration: IntegrationService;
  countryPacks: CountryPackService;
  tenants: TenantService;
  seats: SeatService;
  tokens: TokenService;
  auth: AuthService;
  sso: SsoService;
  access: AccessService;
  /** Break-glass support access (D345). */
  support: SupportAccessService;
  users: UserService;
  accounts: EmployeeAccountService;
  roles: RoleService;
  sessions: SessionService;
  provisioning: ProvisioningService;
  openApi(app: Parameters<typeof buildOpenApi>[0]): ReturnType<typeof buildOpenApi>;
  close(): Promise<void>;
}

/** Composition root: the only place concrete services are wired together. */
export function buildServices(o: ServicesOptions): Services {
  const clock = o.clock ?? systemClock;
  const db = new Db({
    appUrl: o.appUrl,
    ...(o.platformUrl ? { platformUrl: o.platformUrl } : {}),
    ...(o.workerUrl ? { workerUrl: o.workerUrl } : {}),
  });
  const kms = createKms(o.kmsProvider ?? "local", { ...(o.kmsOptions ?? {}), localMasterKey: o.kmsMasterKey });
  const cipher = new FieldCipher(kms, new PgDataKeyStore(db));
  const tenants = new TenantService(db, clock);
  const tokens = new TokenService(o.jwtSecret, clock, o.accessTtlSeconds);
  const outbox = new OutboxService(db, clock);
  const sensitive = new SensitiveReader(db, cipher, clock);
  const mailSettings = new MailSettingsService({ db, clock, cipher, allowLocalHosts: o.allowLocalMailHosts ?? false, ...(o.makeMailAdapter ? { makeAdapter: o.makeMailAdapter } : {}) });
  const seats = new SeatService(db, o.seatCounter ?? pgActiveSeatCounter, clock);
  const users = new UserService(db, clock, seats);
  // D336: client sign-off of statutory rules, for a deployment in the client's own cloud only
  const rules = new RuleService(db, clock, { clientSignoff: o.clientRuleSignoff ?? process.env["CLIENT_RULE_SIGNOFF"] === "true" });
  const workflow = new WorkflowService(db, clock, outbox, o.orgResolver ?? new PgOrgResolver(clock));
  const attendance = new AttendanceService({ db, clock, workflow });
  const accounts = new EmployeeAccountService(db, clock);
  const employees = new EmployeeService({ db, clock, cipher, outbox, seats, sensitive, accounts });
  // D345: the Owners hear of a request through the outbox, in the same transaction as the request
  const support = new SupportAccessService(db, clock, { requested: (tx, tenantId, g) => outbox.enqueue(tx, { tenantId, topic: "support.access_requested", dedupeKey: `support-request:${g.id}`, payload: { grantId: g.id, ticketRef: g.ticketRef, requesterName: g.requesterName, level: g.level, minutes: g.minutes } }) });
  const access = new AccessService(db, clock, support);
  const privacy = new PrivacyServices({ db, clock, employees, storage: o.storage ?? null });
  const payrollOutputs = new PayrollOutputsService({ db, clock, sensitive, cipher, storage: o.storage ?? null });
  // payroll asks leave what to pay in cash at year end (D340), so the one leave service is made first
  const leave = new LeaveService({ db, clock, workflow, rules, cipher, outbox, storage: o.storage ?? null, scanner: o.scanner ?? null });
  // the chat answers about birthdays by the portal's own rule (opt-in, day and month only), so it asks the portal
  const portal = new PortalService({ db, clock, outbox });
  return {
    db,
    clock,
    cipher,
    kms,
    auditViewer: new AuditViewer(db),
    sensitive,
    chain: new AuditChainVerifier(db, clock),
    outbox,
    workflow,
    mailSettings,
    notifications: new NotificationService(db, clock, outbox, o.email ?? null, { mailFor: (t) => mailSettings.mailFor(t), appBaseUrl: o.webBaseUrl ?? "http://localhost:5173", payslipFile: (t, r, e, u) => payrollOutputs.payslipForEmail(t, r, e, u) }),
    org: new OrgService(db, clock),
    employees,
    hrPolicy: new HrPolicyService({ db, clock, outbox }),
    privacy,
    invitations: new InvitationMailer(o.invitationMail ?? null, o.webBaseUrl ?? "http://localhost:5173", (t) => mailSettings.mailFor(t)),
    privacyLedger: privacy.ledger,
    privacySweeper: new PrivacySweeper({ db, clock, storage: o.storage ?? null }),
    imports: new EmployeeImportService(db, clock, employees, attendance, new OrgService(db, clock), workflow),
    orgImport: new OrgImportService(db, clock, new OrgService(db, clock), employees),
    documents: new DocumentService({ db, clock, cipher, outbox, storage: o.storage ?? null, scanner: o.scanner ?? null, secret: o.jwtSecret }),
    ruleSources: new RuleSourceService({ db, clock, cipher, storage: o.storage ?? null, scanner: o.scanner ?? null }),
    documentSettings: new DocumentSettingsService({ db, clock }),
    coe: new CoeService({ db, clock, cipher, sensitive, storage: o.storage ?? null, scanner: o.scanner ?? null }),
    rules,
    leave,
    attendance,
    biometric: new BiometricDeviceService({ db, clock, attendance, pull: { config: pullConfigFromEnv(process.env) } }),
    // locking a run makes its payslips (D318); without object storage there is nowhere to put them, so the button stays the only way
    payroll: new PayrollService({ db, clock, sensitive, rules, attendance, leave, ...(o.storage ? { afterLock: (t, p, r) => payrollOutputs.generatePayslips(t, p, r) } : {}) }),
    payrollOutputs,
    reporting: new ReportingService({ db, clock, sensitive, cipher, storage: o.storage ?? null, loadPrincipal: (t, u) => access.loadPrincipal(t, u), minUse: (tx, y, a) => leave.minUseRowsIn(tx, y, a) }),
    performance: new PerformanceService({ db, clock, workflow, outbox, cipher, storage: o.storage ?? null, scanner: o.scanner ?? null }),
    portal,
    help: new HelpService({ db, clock, birthdays: (t, p, o) => portal.birthdays(t, p, o) }),
    integration: new IntegrationService({ db, clock, cipher, ...(o.webhookTransport ? { transport: o.webhookTransport } : {}), allowLocalTargets: o.allowLocalWebhookTargets ?? false, ...(o.webhookLagMs !== undefined ? { lagMs: o.webhookLagMs } : {}) }),
    countryPacks: new CountryPackService(db, clock),
    tenants,
    seats,
    tokens,
    auth: new AuthService(db, tenants, tokens, cipher, clock),
    sso: new SsoService(o.jwtSecret, clock, o.sso ?? null),
    access,
    support,
    users,
    accounts,
    roles: new RoleService(db, clock),
    sessions: new SessionService(db, clock),
    provisioning: new ProvisioningService(db, tenants, users, kms, clock),
    openApi: buildOpenApi,
    close: () => db.close(),
  };
}
