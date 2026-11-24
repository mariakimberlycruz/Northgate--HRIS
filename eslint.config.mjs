import tseslint from "typescript-eslint";

// BRS 7.1: provider SDKs may only be imported inside platform/adapters.
const providerSdks = [
  "@azure/*",
  "@aws-sdk/*",
  "@smithy/*",
  "aws-sdk",
  "aws-sdk/*",
  "@google-cloud/*",
  "minio",
  "nodemailer",
  "twilio",
];
const message = "Provider SDKs may only be imported inside platform/adapters (BRS 7.1). Use the adapter interface.";

// esquery regexes cannot contain "/" or parentheses, so each SDK prefix gets its own selector ("." matches "/").
const sdkPatterns = ["^@azure.", "^@aws-sdk.", "^@smithy.", "^aws-sdk", "^@google-cloud.", "^minio$", "^nodemailer$", "^twilio$"];
const requireSelectors = sdkPatterns.map(
  (p) => `CallExpression[callee.name='require'][arguments.0.value=/${p}/]`,
);

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**", "infra/terraform/**/.terraform/**", "apps/mobile/**", "outputs/**"] },
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,mjs,js}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{ group: providerSdks, message }] }],
      "no-restricted-syntax": ["error", ...requireSelectors.map((selector) => ({ selector, message }))],
    },
  },
  {
    files: ["platform/adapters/**"],
    rules: { "no-restricted-imports": "off", "no-restricted-syntax": "off" },
  },
  {
    // D307: KPI ratings have no path into pay. The performance module may not import payroll (the provider-SDK rule is repeated,
    // since this entry replaces the option list for these files).
    files: ["platform/performance/**"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [{ name: "@northgate/platform-payroll", message: "KPI scorecards must not reach payroll (D307)." }],
        patterns: [{ group: providerSdks, message }, { group: ["**/payroll/**", "**/platform-payroll/**"], message: "KPI scorecards must not reach payroll (D307)." }],
      }],
    },
  },
  {
    // Database rows and JSON response bodies are untyped at these boundaries until a typed data layer exists.
    files: ["platform/db/**", "platform/identity/**", "platform/tenant/**", "platform/workflow/**", "platform/notifications/**", "platform/hr/**", "platform/documents/**", "platform/rules/**", "platform/leave/**", "platform/attendance/**", "platform/payroll/**", "platform/reporting/**", "platform/portal/**", "platform/integration/**", "platform/performance/**", "tests/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
);
