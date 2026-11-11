import { describe, expect, it } from "vitest";
import { ESLint } from "eslint";

// BRS 7.1: a CI lint rule fails the build if a provider SDK is imported outside platform/adapters.
const eslint = new ESLint({ cwd: process.cwd() });

async function ruleIds(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map((m) => m.ruleId ?? "parse-error");
}

const sdkImports = [
  'import { BlobServiceClient } from "@azure/storage-blob";',
  'import { S3Client } from "@aws-sdk/client-s3";',
  'import AWS from "aws-sdk";',
  'import * as Minio from "minio";',
  'import nodemailer from "nodemailer";',
  'import twilio from "twilio";',
  'const x = require("@azure/identity");',
];

describe("provider SDK boundary lint rule", () => {
  it.each(sdkImports)("rejects %s in business code", async (code) => {
    const ids = await ruleIds("modules/payroll/bad.ts", code);
    expect(ids.some((id) => id === "no-restricted-imports" || id === "no-restricted-syntax")).toBe(true);
  });

  it.each(["apps/api/src/bad.ts", "platform/identity/bad.ts", "packages/sdk/bad.ts"])(
    "rejects provider SDK in %s",
    async (file) => {
      expect(await ruleIds(file, sdkImports[0]!)).toContain("no-restricted-imports");
    },
  );

  it.each(sdkImports.slice(0, 6))("allows %s inside platform/adapters", async (code) => {
    const ids = await ruleIds("platform/adapters/src/storage/azure/client.ts", code);
    expect(ids).not.toContain("no-restricted-imports");
  });

  it("allows ordinary imports in business code", async () => {
    expect(await ruleIds("modules/payroll/ok.ts", 'import { join } from "node:path";\nexport const p = join;')).toEqual([]);
  });
});
