import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EmailAdapter, EmailMessage } from "@northgate/platform-adapters";
import { InvitationMailer } from "@northgate/platform-identity";
import { OutboxService } from "@northgate/platform-jobs";
import { MailSettingsService, NotificationService } from "@northgate/platform-notifications";
import { attWorld, type AttWorld } from "./attendance-helpers";
import { createTestContext, type TestContext } from "./harness";
import { drain, FakeEmail } from "./notification-helpers";

// D188: approval e-mails go to the work e-mail HR set (else the sign-in e-mail), through the company's own mail server when it has one
// switched on (else the system's), while invitations and password resets always go to the sign-in e-mail. Made-up people and servers
// only: the company's "server" here is a recorder, nothing is sent anywhere.
let ctx: TestContext;
let W: AttWorld;
const T = () => W.T.tenantId;
const PASSWORD = "not-a-real-password-123";

/** What the company's mail server would have received, and how it was reached. */
const company: { opened: Array<Record<string, unknown>>; sent: EmailMessage[]; failing: boolean } = { opened: [], sent: [], failing: false };
const recorder = (o: Record<string, unknown>): EmailAdapter => {
  company.opened.push(o);
  return {
    async send(m) {
      if (company.failing) throw new Error(`535 authentication failed for user mailer, password=${String(o["pass"])}`);
      company.sent.push(m);
    },
  };
};

let settings: MailSettingsService;
let system: FakeEmail;
let outbox: OutboxService;
let notifier: NotificationService;

const approved = (userId: string) =>
  notifier.routeEvent({ id: randomUUID(), tenantId: T(), topic: "workflow.approved", attempts: 1, payload: { instanceId: randomUUID(), entityType: "leave_request", entityId: randomUUID(), requesterUserId: userId } });
const signInOf = async (userId: string) => (await ctx.admin.query(`SELECT email FROM app_user WHERE id = $1`, [userId])).rows[0].email as string;
const save = (over: Record<string, unknown> = {}) =>
  settings.update(T(), W.S.owner.principal, { enabled: true, host: "smtp.example.com", port: 587, security: "starttls", username: "mailer@example.com", password: PASSWORD, fromAddress: "hr@example.com", fromName: "Example HR", ...over });

beforeAll(async () => {
  ctx = await createTestContext();
  W = await attWorld(ctx, "mail");
  settings = new MailSettingsService({ db: ctx.services.db, clock: ctx.clock, cipher: ctx.services.cipher, makeAdapter: (o) => recorder(o) });
  system = new FakeEmail();
  outbox = new OutboxService(ctx.services.db, ctx.clock, { tenantId: T() });
  notifier = new NotificationService(ctx.services.db, ctx.clock, outbox, system, { mailFor: (t) => settings.mailFor(t) });
  notifier.register(outbox);
});
afterAll(() => ctx.close());

describe("where approval e-mails go (D188)", () => {
  it("without a company server: through the system's, to the work e-mail HR set", async () => {
    await ctx.admin.query(`UPDATE employee SET email_work = 'ana.work@example.com' WHERE id = $1`, [W.emp.empId]);
    await approved(W.emp.userId);
    await drain(outbox);
    expect(system.to("ana.work@example.com")).toHaveLength(1);
    expect(system.to(await signInOf(W.emp.userId))).toHaveLength(0);
    expect(company.sent).toHaveLength(0);
  });

  it("an account with no employee record (an owner, say): to the sign-in e-mail", async () => {
    const noEmployee = await ctx.addUser(W.T, "employee");
    await approved(noEmployee.userId);
    await drain(outbox);
    expect(system.to(await signInOf(noEmployee.userId))).toHaveLength(1);
  });

  it("changing the work e-mail changes where the next one goes", async () => {
    await ctx.admin.query(`UPDATE employee SET email_work = 'ana.new@example.com' WHERE id = $1`, [W.emp.empId]);
    await approved(W.emp.userId);
    await drain(outbox);
    expect(system.to("ana.new@example.com")).toHaveLength(1);
  });

  it("with the company's server switched on: through it, from the company's address and name, with its stored password", async () => {
    await save();
    const before = system.sent.length;
    await approved(W.emp.userId);
    await drain(outbox);
    expect(system.sent.length).toBe(before);
    expect(company.sent.at(-1)).toMatchObject({ to: "ana.new@example.com", fromName: "Example HR" });
    expect(company.opened.at(-1)).toMatchObject({ host: "smtp.example.com", port: 587, security: "starttls", user: "mailer@example.com", pass: PASSWORD, from: "hr@example.com" });
  });

  it("switched off again: back to the system's server", async () => {
    await save({ enabled: false, password: undefined });
    const before = company.sent.length;
    await approved(W.emp.userId);
    await drain(outbox);
    expect(company.sent.length).toBe(before);
    expect(system.to("ana.new@example.com").length).toBeGreaterThan(1);
  });
});

describe("invitations and password resets (D188)", () => {
  it("use the company's server but always the address they are given (the sign-in e-mail), never the work e-mail", async () => {
    await save();
    const inviteSystem = new FakeEmail();
    const mailer = new InvitationMailer(inviteSystem, "http://web.test", (t) => settings.mailFor(t));
    const signIn = await signInOf(W.emp.userId);
    expect(await mailer.send({ kind: "password_reset", to: signIn, displayName: "Ana", companyName: "Mail Test", slug: "mail", token: "t0k3n", ttlDays: 7, tenantId: T() })).toBe(true);
    expect(company.sent.at(-1)!.to).toBe(signIn);
    expect(company.sent.at(-1)!.to).not.toBe("ana.new@example.com");
    expect(inviteSystem.sent).toHaveLength(0);
    // a company without its own server keeps using the system's
    expect(await mailer.send({ kind: "invitation", to: "new.person@example.com", displayName: "New", companyName: "Other", slug: "other", token: "x", ttlDays: 7, tenantId: randomUUID() })).toBe(true);
    expect(inviteSystem.to("new.person@example.com")).toHaveLength(1);
  });
});

describe("the settings themselves (D188)", () => {
  it("only the owner changes them; the password is never returned and never written to the audit log", async () => {
    await expect(settings.update(T(), W.hr, { enabled: true, host: "smtp.example.com", port: 587, security: "starttls", fromAddress: "x@example.com" })).rejects.toMatchObject({ status: 403 });
    await expect(settings.get(T(), W.emp.principal)).rejects.toMatchObject({ status: 403 });
    const v = await settings.get(T(), W.S.owner.principal);
    expect(v).toMatchObject({ configured: true, enabled: true, host: "smtp.example.com", hasPassword: true });
    expect(JSON.stringify(v)).not.toContain(PASSWORD);
    const audit = (await ctx.admin.query(`SELECT after::text AS a FROM audit_log WHERE tenant_id = $1 AND action = 'mail_settings.update'`, [T()])).rows;
    expect(audit.length).toBeGreaterThan(0);
    for (const r of audit) expect(r.a).not.toContain(PASSWORD);
    const [row] = (await ctx.admin.query(`SELECT password_enc FROM tenant_mail_settings WHERE tenant_id = $1`, [T()])).rows;
    expect(Buffer.from(row.password_enc).toString("latin1")).not.toContain(PASSWORD);
  });

  it("keeps the stored password when a save leaves it out, and needs one for a login", async () => {
    await save({ fromName: "Renamed", password: undefined });
    expect((await settings.get(T(), W.S.owner.principal)).hasPassword).toBe(true);
    await expect(save({ password: "" })).rejects.toMatchObject({ status: 400, code: "password_required" });
  });

  it("refuses local or private hosts, odd ports and no encryption, unless the deployment allows local hosts", async () => {
    await expect(save({ host: "localhost" })).rejects.toMatchObject({ status: 400, code: "invalid_mail_host" });
    await expect(save({ host: "10.0.0.5" })).rejects.toMatchObject({ status: 400, code: "invalid_mail_host" });
    await expect(save({ host: "postgres" })).rejects.toMatchObject({ status: 400, code: "invalid_mail_host" });
    await expect(save({ port: 5432 })).rejects.toMatchObject({ status: 400, code: "invalid_mail_port" });
    await expect(save({ security: "none" })).rejects.toMatchObject({ status: 400, code: "insecure_mail" });
    const dev = new MailSettingsService({ db: ctx.services.db, clock: ctx.clock, cipher: ctx.services.cipher, allowLocalHosts: true, makeAdapter: (o) => recorder(o) });
    expect((await dev.update(T(), W.S.owner.principal, { enabled: true, host: "mailpit", port: 1025, security: "none", fromAddress: "hr@example.com", username: null, password: "" })).host).toBe("mailpit");
    await save();
  });

  it("a test e-mail reports the server's answer without the password, and is recorded", async () => {
    expect(await settings.test(T(), W.S.owner.principal, { to: "owner@example.com" })).toEqual({ ok: true, error: null });
    company.failing = true;
    const r = await settings.test(T(), W.S.owner.principal, { to: "owner@example.com" });
    company.failing = false;
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/535 authentication failed/);
    expect(r.error).not.toContain(PASSWORD);
    expect((await settings.get(T(), W.S.owner.principal)).lastTest).toMatchObject({ ok: false });
    await expect(settings.test(T(), W.hr, { to: "x@example.com" })).rejects.toMatchObject({ status: 403 });
  });
});
