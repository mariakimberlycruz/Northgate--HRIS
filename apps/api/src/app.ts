import { Module, type DynamicModule, type INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import type { Services } from "./compose.js";
import { AuthController } from "./controllers/auth.controller.js";
import { PlatformCompaniesController, PlatformTenantsController } from "./controllers/platform.controller.js";
import { RolesController } from "./controllers/roles.controller.js";
import { SessionsController } from "./controllers/sessions.controller.js";
import { AuditController } from "./controllers/audit.controller.js";
import { TenantController } from "./controllers/tenant.controller.js";
import { UsersController } from "./controllers/users.controller.js";
import { EmployeeAccountsController } from "./controllers/employee-accounts.controller.js";
import { WorkflowController } from "./controllers/workflow.controller.js";
import { DocumentsController } from "./controllers/documents.controller.js";
import { AttendanceController } from "./controllers/attendance.controller.js";
import { BiometricDevicesController, DeviceIngestController, IclockController, TimeClockController } from "./controllers/biometric.controller.js";
import { LeaveController } from "./controllers/leave.controller.js";
import { PayrollController } from "./controllers/payroll.controller.js";
import { authRateLimiter, bodyLimits, hostAllowList, rejectNulBytes, securityHeaders, type HttpOptions } from "./security.js";
import { IdempotencyInterceptor, MemoryIdempotencyStore } from "./idempotency.js";
import { PayrollOutputsController } from "./controllers/payroll-outputs.controller.js";
import { ReportingController } from "./controllers/reporting.controller.js";
import { HelpController } from "./controllers/help.controller.js";
import { PortalController } from "./controllers/portal.controller.js";
import { IntegrationController } from "./controllers/integration.controller.js";
import { PlatformRulesController, RulesController } from "./controllers/rules.controller.js";
import { HrPolicyController } from "./controllers/hr-policy.controller.js";
import { SupportEngineerController, SupportEngineersController, SupportOwnerController, SupportSessionController } from "./controllers/support.controller.js";
import { EmployeesController } from "./controllers/employees.controller.js";
import { NotificationsController } from "./controllers/notifications.controller.js";
import { OrgController } from "./controllers/org.controller.js";
import { PrivacyController, PrivacySelfController } from "./controllers/privacy.controller.js";
import { CoeController, DocumentSettingsController } from "./controllers/coe.controller.js";
import { MailSettingsController } from "./controllers/mail-settings.controller.js";
import { PerformanceController } from "./controllers/performance.controller.js";
import { HealthController } from "./health.controller.js";
import { AuthGuard, ErrorFilter, SERVICES } from "./http.js";

@Module({})
export class AppModule {
  static register(services: Services): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        AuthController,
        UsersController,
        EmployeeAccountsController,
        RolesController,
        SessionsController,
        TenantController,
        AuditController,
        PlatformTenantsController,
        PlatformCompaniesController,
        SupportOwnerController,
        SupportSessionController,
        SupportEngineerController,
        SupportEngineersController,
        WorkflowController,
        NotificationsController,
        EmployeesController,
        OrgController,
        PrivacyController,
        PrivacySelfController,
        DocumentSettingsController,
        MailSettingsController,
        CoeController,
        PerformanceController,
        DocumentsController,
        RulesController,
        HrPolicyController,
        LeaveController,
        BiometricDevicesController,
        TimeClockController,
        AttendanceController,
        IclockController,
        DeviceIngestController,
        PayrollController,
        PayrollOutputsController,
        ReportingController,
        PortalController,
        HelpController,
        IntegrationController,
        PlatformRulesController,
      ],
      providers: [
        { provide: SERVICES, useValue: services },
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    };
  }
}

export async function createApp(services: Services, http: HttpOptions = {}): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(services), { logger: ["error", "warn"], bodyParser: false });
  // the edge's defences come first, in this order: headers on everything, then the size of the body (before it is read), then the
  // rate limit on the unauthenticated endpoints
  app.disable("x-powered-by");
  app.set("trust proxy", http.trustProxyHops ?? 0);
  app.use(securityHeaders);
  app.use(hostAllowList(http.allowedHosts ?? []));
  app.use(bodyLimits);
  if (http.authRateLimit) app.use(authRateLimiter(http.authRateLimit, services.clock, http.rateCounter));
  // JSON bodies carry CSV imports and base64 documents (10 MB of file is about 14 MB of text); bodyLimits keeps the big ones to a few routes
  // biometric devices (ADMS, D317) post plain text attendance logs to /iclock, whatever content type they send; a small limit (bodyLimits)
  app.useBodyParser("text", { type: (req: { url?: string }) => (req.url ?? "").startsWith("/iclock/"), limit: "1mb" });
  app.useBodyParser("json", { limit: "16mb" });
  app.use(rejectNulBytes);
  app.useGlobalFilters(new ErrorFilter());
  // RB-19: a write sent again with the same Idempotency-Key gets the first answer and changes nothing
  app.useGlobalInterceptors(new IdempotencyInterceptor(http.idempotencyStore ?? new MemoryIdempotencyStore()));
  app.enableShutdownHooks();
  await app.init();
  return app;
}
