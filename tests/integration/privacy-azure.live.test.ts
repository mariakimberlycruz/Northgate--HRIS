import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStorage } from "@northgate/platform-adapters";
import { createTestContext, type TestContext } from "./harness";
import { privacyWorld, type PrivacyWorld } from "./privacy-helpers";

// The whole privacy path on Azure Blob storage: documents stored there, an erasure removing the stored file, the ledger written to and read
// back from it. Runs against the Azurite emulator (free, in the compose "mockcloud" profile); skipped unless LIVE_AZURITE_ENDPOINT is set:
//   docker compose --profile mockcloud up -d azurite
//   LIVE_AZURITE_ENDPOINT=http://127.0.0.1:10000/devstoreaccount1 vitest run tests/integration/privacy-azure.live.test.ts
const endpoint = process.env["LIVE_AZURITE_ENDPOINT"];
const KEY = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";
describe.skipIf(!endpoint)("privacy tooling on Azure Blob storage (Azurite)", () => {
  let ctx: TestContext;
  let W: PrivacyWorld;
  const container = `northgate-azure-live-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    const storage = createStorage("azure", { bucket: container, endpoint: endpoint!, azureAccount: "devstoreaccount1", azureKey: KEY });
    await storage.ensureReady();
    ctx = await createTestContext({ storage });
    W = await privacyWorld(ctx, "azlive");
  }, 60_000);
  afterAll(() => ctx?.close());

  it("stores a document, erases the person, and the stored file and the ledger behave as they do on the fake", async () => {
    const p = await W.person({ lastName: "Azure-Leaver" }, true);
    const doc = await ctx.services.documents.upload(W.T.tenantId, W.hr, p.empId, { docType: "contract", title: "Azure contract", contentType: "application/pdf", filename: "c.pdf", content: Buffer.from("%PDF-1.4\n% FAKE-AZURE\n%%EOF\n") });
    await ctx.admin.query(`UPDATE employee SET status = 'separated', separated_on = DATE '2010-06-30' WHERE id = $1`, [p.empId]);
    const key = (await ctx.admin.query(`SELECT storage_key FROM document_version WHERE document_id = $1`, [doc.id])).rows[0].storage_key as string;
    expect(await ctx.storage.list(`tenants/${W.T.tenantId}/`)).toContain(key);

    const id = (await W.as("dpo", "POST", "/v1/privacy/requests", { employeeId: p.empId, requestType: "erasure", channel: "email", details: "Please erase my data" })).body.id as string;
    await W.as("dpo", "POST", `/v1/privacy/requests/${id}/verify-identity`, { note: "Verified in person" });
    const done = await W.as("dpo", "POST", `/v1/privacy/requests/${id}/erase`, { confirmEmployeeNo: p.employeeNo });
    expect(done.status, JSON.stringify(done.body)).toBe(200);

    await expect(ctx.storage.get(key)).rejects.toThrow(/not found/i); // removed from Azure for good
    expect(await ctx.storage.list(`tenants/${W.T.tenantId}/`)).not.toContain(key);
    const ledger = await ctx.services.privacyLedger.read(W.T.tenantId);
    expect(ledger.invalid).toEqual([]);
    expect(ledger.entries).toHaveLength(1);
    expect(ledger.entries[0]).toMatchObject({ kind: "anonymise", ids: [p.empId] });
    expect(await ctx.services.privacyLedger.replay(W.T.tenantId)).toMatchObject({ applied: 0, alreadyApplied: 1 });
  }, 60_000);
});
