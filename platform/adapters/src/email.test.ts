import { describe, expect, it } from "vitest";
import { createEmail } from "./email/index.js";

function fakeTransport() {
  const sent: Array<Record<string, unknown>> = [];
  return { sent, transport: { sendMail: async (m: Record<string, unknown>) => void sent.push(m) } };
}

describe("email adapter", () => {
  it("sends through the SMTP transport with the configured sender, text and html", async () => {
    const { sent, transport } = fakeTransport();
    const email = createEmail("smtp", { smtpUrl: "smtp://localhost:1025", from: "no-reply@northgate.test", transport });
    await email.send({ to: "ana@example.test", subject: "Hello", text: "plain", html: "<p>rich</p>", fromName: "Acme HR" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "ana@example.test", subject: "Hello", text: "plain", html: "<p>rich</p>" });
    expect(sent[0]!["from"]).toEqual({ name: "Acme HR", address: "no-reply@northgate.test" });
  });

  it("cannot be used for header injection: line breaks in the subject or sender name are removed", async () => {
    const { sent, transport } = fakeTransport();
    const email = createEmail("smtp", { smtpUrl: "smtp://localhost:1025", from: "no-reply@northgate.test", transport });
    await email.send({ to: "ana@example.test", subject: "Hi\r\nBcc: evil@example.test", text: "x", fromName: "Acme\r\nBcc: evil@example.test" });
    expect(sent[0]!["subject"]).not.toMatch(/[\r\n]/);
    expect((sent[0]!["from"] as { name: string }).name).not.toMatch(/[\r\n]/);
  });

  it("refuses a recipient that is not exactly one plain address", async () => {
    const { sent, transport } = fakeTransport();
    const email = createEmail("smtp", { smtpUrl: "smtp://localhost:1025", from: "no-reply@northgate.test", transport });
    for (const bad of ["a@example.test, b@example.test", "a@example.test\r\nBcc: b@example.test", "not-an-address", "", "Ana <a@example.test>"]) {
      await expect(email.send({ to: bad, subject: "s", text: "t" }), bad).rejects.toThrow(/recipient/i);
    }
    expect(sent).toHaveLength(0);
  });

  it("lets transport errors through so the outbox can retry", async () => {
    const email = createEmail("smtp", {
      smtpUrl: "smtp://localhost:1025",
      from: "no-reply@northgate.test",
      transport: { sendMail: async () => { throw new Error("connect ECONNREFUSED"); } },
    });
    await expect(email.send({ to: "a@example.test", subject: "s", text: "t" })).rejects.toThrow(/ECONNREFUSED/);
  });

  it("the none provider is explicit: it never pretends to send", async () => {
    const email = createEmail("none");
    await expect(email.send({ to: "a@example.test", subject: "s", text: "t" })).rejects.toThrow(/not configured|disabled/i);
  });

  it("smtp needs a url and a sender", () => {
    expect(() => createEmail("smtp", { from: "a@b.test" })).toThrow(/SMTP_URL/);
    expect(() => createEmail("smtp", { smtpUrl: "smtp://localhost:1025" })).toThrow(/EMAIL_FROM/);
  });
});
