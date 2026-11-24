import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  // Workspace packages resolve to their TypeScript source, so tests never run against a stale build.
  resolve: {
    alias: {
      "@northgate/platform-adapters": src("./platform/adapters/src/index.ts"),
      "@northgate/platform-db": src("./platform/db/src/index.ts"),
      "@northgate/platform-tenant": src("./platform/tenant/src/index.ts"),
      "@northgate/platform-identity": src("./platform/identity/src/index.ts"),
      "@northgate/platform-audit": src("./platform/audit/src/index.ts"),
      "@northgate/platform-jobs": src("./platform/jobs/src/index.ts"),
      "@northgate/platform-rules": src("./platform/rules/src/index.ts"),
      "@northgate/platform-leave": src("./platform/leave/src/index.ts"),
      "@northgate/platform-attendance": src("./platform/attendance/src/index.ts"),
      "@northgate/platform-payroll": src("./platform/payroll/src/index.ts"),
      "@northgate/platform-reporting": src("./platform/reporting/src/index.ts"),
      "@northgate/platform-portal": src("./platform/portal/src/index.ts"),
      "@northgate/platform-integration": src("./platform/integration/src/index.ts"),
      "@northgate/platform-notifications": src("./platform/notifications/src/index.ts"),
      "@northgate/platform-hr": src("./platform/hr/src/index.ts"),
      "@northgate/platform-documents": src("./platform/documents/src/index.ts"),
      "@northgate/platform-pdf": src("./platform/pdf/src/index.ts"),
      "@northgate/platform-workflow": src("./platform/workflow/src/index.ts"),
      "@northgate/platform-performance": src("./platform/performance/src/index.ts"),
      "@northgate/validation": src("./packages/validation/src/index.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "apps/**/*.test.ts", "apps/**/*.test.tsx", "packages/**/*.test.ts", "platform/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "apps/mobile/**"],
    globalSetup: ["./tests/integration/global-setup.ts"],
    // each test file starts its own API and database pools; many at once exceed Postgres's 100 connections (activation then fails with a 500)
    maxWorkers: 6,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
