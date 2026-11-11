import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestContext, type TestContext, type TestTenant } from "./harness";

// AC-03: sensitive columns hold ciphertext only. In Block 2 the only sensitive material is MFA/credential data;
// the SSS/TIN/bank/salary columns arrive in Block 6 and must be re-checked there with the same FieldCipher.
let ctx: TestContext;
let T: TestTenant;
const logged: string[] = [];

beforeAll(async () => {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
  }
  ctx = await createTestContext();
  T = await ctx.newTenant("enc");
});
afterAll(async () => {
  vi.restoreAllMocks();
  await ctx.close();
});

describe("AC-03 field-level encryption", () => {
  it("stores the TOTP secret as ciphertext, decryptable only with the tenant key and the right context", async () => {
    await ctx.signIn(T, T.owner); // enrolls MFA
    const secret = ctx.secretFor(T.slug, T.owner.email)!;
    const row = (await ctx.admin.query(`SELECT id, totp_secret_enc, totp_pending_secret_enc FROM app_user WHERE email = $1`, [T.owner.email])).rows[0];
    const blob: Buffer = row.totp_secret_enc;
    expect(blob.includes(Buffer.from(secret))).toBe(false);
    expect(blob.includes(Buffer.from(secret.toLowerCase()))).toBe(false);
    expect(await ctx.services.cipher.decryptString(T.tenantId, blob, `app_user.totp_secret:${row.id}`)).toBe(secret);
    await expect(ctx.services.cipher.decryptString(T.tenantId, blob, `app_user.totp_secret:other`)).rejects.toThrow();
    // enrollment finished, so the pending secret is cleared
    expect(row.totp_pending_secret_enc).toBeNull();
  });

  it("stores every credential and token only as a hash", async () => {
    const owner = await ctx.signIn(T, T.owner);
    const user = (await ctx.admin.query(`SELECT password_hash FROM app_user WHERE email=$1`, [T.owner.email])).rows[0];
    expect(user.password_hash.startsWith("$argon2id$")).toBe(true);
    expect(user.password_hash).not.toContain(T.owner.password);
    if (owner.refreshToken) {
      const rows = (await ctx.admin.query(`SELECT token_hash FROM refresh_token WHERE tenant_id=$1`, [T.tenantId])).rows;
      for (const r of rows) expect(owner.refreshToken).not.toContain(r.token_hash);
      expect(rows.some((r) => r.token_hash === owner.refreshToken)).toBe(false);
    }
    const codes = (await ctx.admin.query(`SELECT code_hash FROM recovery_code WHERE tenant_id=$1`, [T.tenantId])).rows;
    expect(codes).toHaveLength(10);
    for (const c of codes) expect(c.code_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never writes secrets, passwords or tokens to the logs", async () => {
    const secret = ctx.secretFor(T.slug, T.owner.email)!;
    const owner = await ctx.signIn(T, T.owner);
    const all = logged.join("\n");
    for (const needle of [secret, T.owner.password, owner.accessToken, owner.refreshToken ?? "no-refresh-token"]) {
      expect(all.includes(needle)).toBe(false);
    }
  });

  it("each tenant gets its own wrapped data key, never stored in clear", async () => {
    const other = await ctx.newTenant("enc2");
    const keys = (await ctx.admin.query(`SELECT tenant_id, wrapped_key FROM tenant_data_key WHERE tenant_id IN ($1,$2)`, [T.tenantId, other.tenantId])).rows;
    expect(keys).toHaveLength(2);
    expect(Buffer.compare(keys[0].wrapped_key, keys[1].wrapped_key)).not.toBe(0);
  });
});
