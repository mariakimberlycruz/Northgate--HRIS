import "./dom-install";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "../../../tests/integration/harness";
import { BANK, SALARY, SSS, TIN } from "../../../tests/integration/hr-helpers";
import { privacyWorld, SENSITIVE_VALUES, type PrivacyWorld } from "../../../tests/integration/privacy-helpers";
import { expectAccessible, openApp, type Page } from "./driver";

// Privacy tooling end to end (BRS 7.5): requests (open, verify, note, export, decide, the retention check and erasure), retention and purge
// with a second person's approval, consent and legal basis, the breach register with its 72-hour clock, and a person's own "My data".
// Real app, real API, real Postgres. Synthetic data only.
let ctx: TestContext;
let W: PrivacyWorld;
const pages: Page[] = [];
const open = async (who: string, route: string) => {
  const p = await openApp(ctx, W.T, W.users[who]!, route);
  pages.push(p);
  return p;
};
const heading = (p: Page, text: string) => p.waitFor(() => p.host.querySelector("h1")?.textContent === text, `the ${text} page`);
const capture = () => {
  const box: { blob: Blob | null; name: string } = { blob: null, name: "" };
  URL.createObjectURL = ((b: Blob) => {
    box.blob = b;
    return "blob:test";
  }) as typeof URL.createObjectURL;
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    box.name = this.download;
  };
  return { box, restore: () => (HTMLAnchorElement.prototype.click = click) };
};

beforeAll(async () => {
  ctx = await createTestContext();
  W = await privacyWorld(ctx, "e2e-priv");
});
afterAll(async () => {
  for (const p of pages) await p.unmount().catch(() => undefined);
  await ctx.close();
});

describe("requests", () => {
  it("opens a request by finding the person, then verifies identity, adds a note and records a decision, each on the timeline", async () => {
    const p = await open("dpo", "#/privacy");
    await heading(p, "Privacy requests");
    await expectAccessible(p, "Privacy requests");
    expect(p.text()).toContain("Retention and purge");
    await p.waitFor(() => p.text().includes("Needs attention"), "the officer's overview");
    expect(p.text()).toMatch(/weekly retention check has not run yet|weekly retention check,/i);
    expect(p.text()).toMatch(/Stored files to remove\s*\d+/); // a count tile (D291)
    await p.click(p.button("New privacy request"));
    expect(await p.axe()).toEqual([]);
    expect(p.keyboardChecks()).toEqual([]);
    await p.type(p.field("Find a person"), W.emp2.employeeNo);
    await p.click(p.button("Search"));
    await p.waitFor(() => p.host.querySelector("[role='dialog'] select"), "the person to pick");
    await p.choose(p.field("Person"), W.emp2.empId);
    await p.choose(p.field("What is asked"), "correction");
    await p.type(p.field("What the person asked"), "My mobile number is out of date, please correct it");
    await p.click(p.button("Open request"));
    await p.waitFor(() => p.host.querySelector("h1")?.textContent?.startsWith("Correction"), "the request page");
    await p.waitFor(() => p.text().includes("Status: Received"), "the request");
    await expectAccessible(p, /^Correction/);

    await p.click(p.button("Verify identity…"));
    await p.type(p.field("How was identity checked?"), "Checked through their own signed-in session");
    await p.click(p.button("Record verification"));
    await p.waitFor(() => p.text().includes("Status: In progress") && /Identity verified|Identity Verified/i.test(p.text()), "the verification");
    await p.click(p.button("Add a note…"));
    await p.type(p.field("Note"), "Asked which field is wrong");
    await p.click(p.button("Add note"));
    await p.waitFor(() => p.text().includes("Asked which field is wrong"), "the note");
    await p.click(p.button("Record the correction…"));
    await p.type(p.field("What was corrected"), "Mobile number, changed on the profile");
    await p.click(p.button("Record correction"));
    await p.waitFor(() => p.text().includes("Correction recorded"), "the correction on the timeline");
    await p.click(p.button("Record the decision…"));
    await p.type(p.field("Reason"), "Corrected on the person's own word and their signed-in confirmation");
    await p.click(p.button("Record decision"));
    await p.waitFor(() => p.text().includes("Status: Completed"), "the decision");
    expect(p.text()).toMatch(/Fulfilled: Corrected on the person/);
    expect(p.host.textContent).not.toContain("Record the decision…"); // a closed request offers nothing more
    await expectAccessible(p, /^Correction/);
  });

  it("an access request: the data export is produced masked and downloaded, and only then can it be marked fulfilled", async () => {
    const id = (await W.as("hr", "POST", "/v1/privacy/requests", { employeeId: W.emp.empId, requestType: "access", channel: "in_person", details: "Asked in person for a copy of the data" })).body.id;
    const p = await open("hr", `#/privacy/requests/${id}`);
    await p.waitFor(() => p.text().includes("Status: Received"), "the request");
    const cap = capture();
    try {
      await p.click(p.button("Record the decision…"));
      await p.type(p.field("Reason"), "Sent the copy");
      await p.click(p.button("Record decision"));
      await p.waitFor(() => p.host.querySelector("[role='dialog'] [role='alert']"), "the refusal");
      expect(p.host.querySelector("[role='dialog'] [role='alert']")!.textContent).toMatch(/export/i);
      await p.click(p.button("Cancel"));
      await p.click(p.button("Produce the data export…"));
      expect(await p.axe()).toEqual([]);
      await p.click(p.button("Produce and download"));
      await p.waitFor(() => cap.box.blob !== null, "the downloaded file");
      const text = await cap.box.blob!.text();
      expect(text).toMatch(/Personal data held about employee/);
      for (const v of SENSITIVE_VALUES) expect(text, v).not.toContain(v);
      await p.waitFor(() => p.text().includes("Export produced"), "the export on the timeline");
      await p.click(p.button("Record the decision…"));
      await p.type(p.field("Reason"), "Copy given to the person");
      await p.click(p.button("Record decision"));
      await p.waitFor(() => p.text().includes("Status: Completed"), "the decision");
    } finally {
      cap.restore();
    }
  });

  it("an erasure for someone the law says is kept is refused with the holds shown; for someone long gone, it is carried out", async () => {
    // kept: an active employee
    const keep = (await W.as("dpo", "POST", "/v1/privacy/requests", { employeeId: W.emp.empId, requestType: "erasure", channel: "email", details: "Please delete everything you hold about me" })).body.id;
    const p = await open("dpo", `#/privacy/requests/${keep}`);
    await p.waitFor(() => p.text().includes("Status: Received"), "the request");
    await p.click(p.button("Check retention holds"));
    await p.waitFor(() => p.text().includes("What legal retention requires to be kept"), "the holds");
    expect(p.text()).toMatch(/Employee record/);
    expect(p.text()).toMatch(/Audit log/);
    await expectAccessible(p, /^Erasure/);
    await p.click(p.button("Erase…"));
    await p.type(p.field(new RegExp(`Type the employee number`)), W.emp.employeeNo);
    await p.click(p.button("Erase permanently"));
    await p.waitFor(() => p.host.querySelector("[role='dialog'] [role='alert']"), "the refusal");
    expect(p.host.querySelector("[role='dialog'] [role='alert']")!.textContent).toMatch(/legal retention/i);
    expect((await ctx.admin.query(`SELECT erased_at FROM employee WHERE id = $1`, [W.emp.empId])).rows[0].erased_at).toBeNull();
    await p.click(p.button("Cancel"));
    await p.click(p.button("Record the decision…"));
    expect(p.host.querySelector("[role='dialog'] select")!.textContent).not.toContain("Fulfilled,"); // an erasure cannot be "fulfilled" here
    await p.type(p.field("Reason"), "Employment and payroll records must be kept by law; blocked from other use");
    await p.click(p.button("Record decision"));
    await p.waitFor(() => p.text().includes("Status: Refused"), "the refusal recorded");

    // erased: someone separated long ago, with nothing inside any retention period
    const gone = await W.person({ lastName: "Gone-Long-Ago" }, true);
    await W.separateLongAgo(gone.empId);
    const id = (await W.as("dpo", "POST", "/v1/privacy/requests", { employeeId: gone.empId, requestType: "erasure", channel: "email", details: "Please erase my data" })).body.id;
    const q = await open("dpo", `#/privacy/requests/${id}`);
    await q.waitFor(() => q.text().includes("Status: Received"), "the request");
    await q.click(q.button("Verify identity…"));
    await q.type(q.field("How was identity checked?"), "Verified in person with the signed copy of the ID");
    await q.click(q.button("Record verification"));
    await q.waitFor(() => q.text().includes("Status: In progress"), "the verification");
    await q.click(q.button("Check retention holds"));
    await q.waitFor(() => q.text().includes("Nothing is kept by law.") || /Audit log/.test(q.text()), "the holds");
    await q.click(q.button("Erase…"));
    expect(await q.axe()).toEqual([]);
    await q.type(q.field(/Type the employee number/), gone.employeeNo);
    await q.click(q.button("Erase permanently"));
    await q.waitFor(() => q.text().includes("Status: Completed"), "the erasure");
    expect((await ctx.admin.query(`SELECT erased_at FROM employee WHERE id = $1`, [gone.empId])).rows[0].erased_at).toBeTruthy();
    expect(q.text()).not.toContain("Gone-Long-Ago");
    expect(q.text()).toMatch(/Erasure executed/);
  });
});

describe("retention and purge", () => {
  it("shows the schedule, runs a dry run, and a second person approves the purge from the log", async () => {
    for (const age of [200, 150]) {
      await ctx.admin.query(`INSERT INTO outbox (id, tenant_id, topic, payload, status, next_attempt_at, delivered_at) VALUES ($1, $2, 'e2e.retention', '{}', 'delivered', now(), $3)`, [randomUUID(), W.T.tenantId, new Date(ctx.clock.now().getTime() - age * 86400_000).toISOString()]);
    }
    const p = await open("dpo", "#/privacy/retention");
    await heading(p, "Retention and purge");
    await p.waitFor(() => p.text().includes("Retention schedule") && p.text().includes("Delivered system messages"), "the schedule");
    await expectAccessible(p, "Retention and purge");
    expect(p.text()).toMatch(/not a legal finding/i);
    expect(p.text()).toMatch(/Never purges/);
    await p.click(p.button("Set period… for In-app notices and e-mail deliveries"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Length"), "180");
    await p.choose(p.field("Unit"), "days");
    await p.click(p.button("Save period"));
    await p.waitFor(() => p.text().includes("180 days"), "the new period");
    await p.click(p.button("Run a dry run"));
    await p.waitFor(() => p.text().includes("What a purge would remove"), "the dry run");
    expect(p.text()).toMatch(/Nothing was deleted/);
    await expectAccessible(p, "Retention and purge");
    // the person who ran the dry run is not offered the approval
    expect(p.host.textContent).not.toContain("Approve and purge… Delivered system messages, dry run");

    const q = await open("dpo2", "#/privacy/retention");
    await q.waitFor(() => q.text().includes("Purge log"), "the log");
    await q.waitFor(() => [...q.host.querySelectorAll("button")].some((b) => /Approve and purge/.test(b.textContent ?? "")), "the approval offered");
    const outboxRow = [...q.host.querySelectorAll("table tr")].find((r) => /Delivered system messages/.test(r.textContent ?? "") && /Approve and purge/.test(r.textContent ?? ""))!;
    await q.click(outboxRow.querySelector("button")!);
    expect(await q.axe()).toEqual([]);
    await q.type(q.field("Reason"), "Scheduled retention run, outbox over 90 days");
    await q.click(q.button("Purge permanently"));
    await q.waitFor(() => /Purge/.test([...q.host.querySelectorAll("tbody tr")].map((r) => r.querySelector("td:nth-child(3)")?.textContent ?? "").join(" ")) && q.text().includes("Scheduled retention run, outbox over 90 days"), "the purge in the log");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM outbox WHERE tenant_id = $1 AND topic = 'e2e.retention'`, [W.T.tenantId])).rows[0].n).toBe(0);
    await expectAccessible(q, "Retention and purge");
  });

  it("shows the weekly check, which a person reviews and a different person approves; the reviewer is not offered the approval", async () => {
    for (const age of [220, 180]) {
      await ctx.admin.query(`INSERT INTO outbox (id, tenant_id, topic, payload, status, next_attempt_at, delivered_at) VALUES ($1, $2, 'e2e.weekly', '{}', 'delivered', now(), $3)`, [randomUUID(), W.T.tenantId, new Date(ctx.clock.now().getTime() - age * 86400_000).toISOString()]);
    }
    ctx.clock.advance(8 * 86400_000);
    await ctx.services.privacySweeper.weeklyDryRun(W.T.tenantId); // what the worker does on Mondays
    const p = await open("hr", "#/privacy/retention");
    await heading(p, "Retention and purge");
    await p.waitFor(() => p.text().includes("Weekly check") && /Nobody has reviewed it yet/.test(p.text()), "the weekly check card");
    expect(p.text()).toMatch(/nothing was purged/i);
    expect(p.text()).toMatch(/Dry run \(weekly check\)/);
    await expectAccessible(p, "Retention and purge");
    // HR may review, but is offered no purge
    const row = () => [...p.host.querySelectorAll("table tr")].find((r) => /Delivered system messages/.test(r.textContent ?? "") && /weekly check/.test(r.textContent ?? "") && /Review…/.test(r.textContent ?? ""))!;
    await p.click(row().querySelector("button")!);
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Note"), "Looked at the ids; old delivered messages");
    await p.click(p.button("Record my review"));
    await p.waitFor(() => /Reviewed by/.test(p.text()), "the review");
    expect([...p.host.querySelectorAll("button")].some((b) => /Approve and purge/.test(b.textContent ?? ""))).toBe(false);

    const q = await open("dpo", "#/privacy/retention");
    await q.waitFor(() => /Reviewed by/.test(q.text()), "the reviewed weekly check");
    const approve = [...q.host.querySelectorAll("table tr")].find((r) => /Delivered system messages/.test(r.textContent ?? "") && /Reviewed by/.test(r.textContent ?? "") && /Approve and purge/.test(r.textContent ?? ""))!;
    await q.click(approve.querySelector("button")!);
    await q.type(q.field("Reason"), "Weekly check reviewed by HR, approved by the officer");
    await q.click(q.button("Purge permanently"));
    await q.waitFor(() => q.text().includes("Weekly check reviewed by HR, approved by the officer"), "the purge in the log");
    expect((await ctx.admin.query(`SELECT count(*)::int AS n FROM outbox WHERE tenant_id = $1 AND topic = 'e2e.weekly'`, [W.T.tenantId])).rows[0].n).toBe(0);
    await expectAccessible(q, "Retention and purge");
  });

  it("an HR administrator sees the schedule and the log but is offered no purge", async () => {
    const p = await open("hr", "#/privacy/retention");
    await heading(p, "Retention and purge");
    await p.waitFor(() => p.text().includes("Retention schedule"), "the schedule");
    expect([...p.host.querySelectorAll("button")].some((b) => /Approve and purge/.test(b.textContent ?? ""))).toBe(false);
  });
});

describe("consent and legal basis", () => {
  it("records a statement for a person and keeps the history", async () => {
    const p = await open("hr", "#/privacy/consent");
    await heading(p, "Consent and legal basis");
    await expectAccessible(p, "Consent and legal basis");
    await p.type(p.field("Find a person"), W.emp.employeeNo);
    await p.click(p.button("Search"));
    await p.waitFor(() => p.text().includes("Nothing is recorded yet.") || p.text().includes("Current basis, by purpose"), "the person's statements");
    await p.click(p.button("Record a statement…"));
    expect(await p.axe()).toEqual([]);
    await p.choose(p.field("Purpose"), "emergency_contact");
    await p.type(p.field("Where the evidence is kept"), "Signed form EC-1 (fake)");
    await p.click(p.button("Record statement"));
    await p.waitFor(() => p.text().includes("Signed form EC-1 (fake)"), "the statement");
    expect(p.text()).toMatch(/Holding an emergency contact/);
    await p.click(p.button("Record a statement…"));
    await p.choose(p.field("Purpose"), "emergency_contact");
    await p.choose(p.field("Consent"), "withdrawn");
    await p.click(p.button("Record statement"));
    await p.waitFor(() => /Withdrawn/.test(p.text()), "the withdrawal");
    await expectAccessible(p, "Consent and legal basis");
    const historyTable = [...p.host.querySelectorAll("table")].find((t) => t.querySelector("caption")?.textContent?.includes("History of statements"))!;
    const history = historyTable.querySelectorAll("tbody tr");
    expect(history.length).toBe(2);
  });
});

describe("what follows a consent withdrawal", () => {
  it("shows the follow-up raised for staff, and a person records that it was done", async () => {
    const p = await open("hr", "#/privacy/consent");
    await heading(p, "Consent and legal basis");
    await p.waitFor(() => p.text().includes("Withdrawals waiting for a person"), "the follow-ups");
    expect(p.text()).toMatch(/Stop using this person's emergency contact/);
    expect(p.text()).toMatch(/A withdrawal never deletes anything/);
    await expectAccessible(p, "Consent and legal basis");
    await p.click(p.button(/Record that it was done/));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("What was done"), "Taken off the call list; the form is locked away");
    await p.click(p.button("Record"));
    await p.waitFor(() => !p.text().includes("Withdrawals waiting for a person"), "the follow-up to close");
  });

  it("withdrawing consent for the staff directory says the product has applied it, and the person is no longer in the directory", async () => {
    const hidden = await W.person({ lastName: "Dirhide-Person" }, false);
    const p = await open("hr", "#/privacy/consent");
    await heading(p, "Consent and legal basis");
    await p.type(p.field("Find a person"), hidden.employeeNo);
    await p.click(p.button("Search"));
    await p.waitFor(() => p.text().includes("Nothing is recorded yet.") || p.text().includes("Current basis, by purpose"), "the person's statements");
    for (const status of ["given", "withdrawn"]) {
      await p.click(p.button("Record a statement…"));
      await p.choose(p.field("Purpose"), "directory_listing");
      await p.choose(p.field("Legal basis"), "consent");
      await p.choose(p.field("Consent"), status);
      await p.click(p.button("Record statement"));
      await p.waitFor(() => p.text().includes(status === "given" ? "Statement recorded." : "Withdrawal recorded."), `the ${status} notice`);
    }
    expect(p.text()).toMatch(/hidden from the staff directory automatically/i);
    const dir = (await W.as("employee", "GET", `/v1/directory?q=${encodeURIComponent("Dirhide-Person")}`)).body;
    expect(dir.items).toEqual([]);
    expect(JSON.stringify(dir)).not.toContain(W.emp2.empId);
    await expectAccessible(p, "Consent and legal basis");
  });
});

describe("the breach register", () => {
  it("reports a breach, assesses it, records the Commission told within the 72 hours, and closes it", async () => {
    const p = await open("dpo", "#/privacy/breaches");
    await heading(p, "Personal data breach register");
    expect(p.text()).toMatch(/72 hours/);
    expect(p.text()).toMatch(/Circular 16-03/);
    await expectAccessible(p, "Personal data breach register");
    await p.click(p.button("Report a breach…"));
    expect(await p.axe()).toEqual([]);
    await p.type(p.field("Title"), "Pay file sent to the wrong mailbox (test)");
    await p.type(p.field("What happened"), "A test file went to the wrong mailbox. No real data.");
    await p.type(p.field("People affected (estimate)"), "12");
    await p.click(p.button("Report breach"));
    await p.waitFor(() => p.host.querySelector("h1")?.textContent?.startsWith("Pay file sent"), "the breach page");
    await p.waitFor(() => /72-hour clock:\s+7\d(\.\d)? hours left|72-hour clock:\s+72 hours left/.test(p.text()), "the clock");
    await expectAccessible(p, /^Pay file sent/);

    await p.choose(p.field("Sensitive personal information, or data that could enable identity fraud, involved"), "yes");
    await p.choose(p.field("Reasonably believed acquired by an unauthorised person"), "yes");
    await p.choose(p.field("Likely to give rise to a real risk of serious harm"), "yes");
    await p.click(p.button("Save assessment"));
    await p.waitFor(() => p.text().includes("Assessment saved."), "the assessment");
    await p.waitFor(() => /Likely notifiable\s*Yes/.test(p.text()), "likely notifiable");
    await p.click(p.button("Close the breach…"));
    await p.type(p.field("Reason"), "Trying to close before the Commission is told");
    await p.click(p.button("Close breach"));
    await p.waitFor(() => p.host.querySelector("[role='dialog'] [role='alert']"), "the refusal");
    expect(p.host.querySelector("[role='dialog'] [role='alert']")!.textContent).toMatch(/Commission/);
    await p.click(p.button("Cancel"));

    await p.click(p.button("Add to the timeline…"));
    await p.choose(p.field("Kind of entry"), "contained");
    await p.type(p.field("What happened"), "Mailbox rule removed and the message recalled");
    await p.click(p.button("Add entry"));
    await p.waitFor(() => p.text().includes("Mailbox rule removed and the message recalled"), "the timeline entry");
    await p.click(p.button("Record that the Commission was notified…"));
    expect(await p.axe()).toEqual([]);
    await p.click(p.button("Record"));
    await p.waitFor(() => /Commission notified/.test(p.text()) && !/Record that the Commission was notified/.test(p.text()), "the notification");
    await p.click(p.button("Close the breach…"));
    await p.type(p.field("Reason"), "Contained, the Commission was told, no further action");
    await p.click(p.button("Close breach"));
    await p.waitFor(() => p.text().includes("Status: Closed"), "closed");
    await expectAccessible(p, /^Pay file sent/);
  });

  it("an overdue breach is marked in the list", async () => {
    const discovered = new Date(ctx.clock.now().getTime() - 80 * 3600_000).toISOString();
    await W.as("dpo", "POST", "/v1/privacy/breaches", { title: "Old unreported breach (test)", description: "Nothing real", breachKind: "availability", discoveredAt: discovered });
    const p = await open("dpo", "#/privacy/breaches");
    await heading(p, "Personal data breach register");
    await p.waitFor(() => p.text().includes("Old unreported breach (test)"), "the breach");
    expect(p.text()).toMatch(/Overdue by \d+(\.\d)? hours/);
    await p.click(p.field("Status") ? p.host.querySelector("input[type='checkbox']")! : p.host);
    await p.waitFor(() => !p.text().includes("Pay file sent to the wrong mailbox"), "the overdue filter");
    expect(p.text()).toContain("Old unreported breach (test)");
  });
});

describe("my data", () => {
  it("lets a person download their own data (their numbers included, read as them) and ask about it", async () => {
    const p = await open("employee", "#/my-data");
    await heading(p, "My data");
    await p.waitFor(() => p.text().includes("My requests") || p.text().includes("You have not asked anything yet."), "the page");
    await expectAccessible(p, "My data");
    const cap = capture();
    try {
      await p.choose(p.field("Format"), "json");
      await p.click(p.button("Download my data"));
      await p.waitFor(() => cap.box.blob !== null, "the downloaded file");
      const data = JSON.parse(await cap.box.blob!.text());
      expect(data.sections.governmentIds).toMatchObject({ sss_no: SSS.replace(/-/g, ""), tin: TIN.replace(/-/g, "") });
      expect(data.sections.compensation).toMatchObject({ salary: SALARY, bank_account: BANK });
      expect(cap.box.name).toMatch(/^my-data-.*\.json$/);
    } finally {
      cap.restore();
    }
    const reads = (await ctx.admin.query(`SELECT fields, reason FROM access_log WHERE tenant_id = $1 AND entity_id = $2 AND actor_user_id = $3`, [W.T.tenantId, W.emp.empId, W.emp.userId])).rows;
    expect(reads.some((r) => /Data subject export/.test(r.reason))).toBe(true);

    await p.choose(p.field("What do you want"), "correction");
    await p.type(p.field("Tell us what you need"), "My mobile number changed last month");
    await p.click(p.button("Send request"));
    await p.waitFor(() => p.text().includes("Your request was sent") && p.text().includes("Correction"), "the request in the list");
    await expectAccessible(p, "My data");
    const mine = (await W.as("hr", "GET", "/v1/privacy/requests?limit=100")).body.items.filter((x: { employeeId: string; channel: string }) => x.employeeId === W.emp.empId && x.channel === "self_service");
    expect(mine.length).toBeGreaterThan(0);
  });

  it("shows the person's own consent statements and nothing of anyone else's", async () => {
    const p = await open("employee", "#/my-data");
    await heading(p, "My data");
    await p.waitFor(() => p.text().includes("Why the company holds my data, and my consent"), "the statements");
    expect(p.text()).toMatch(/Holding an emergency contact/);
    const other = await open("employee2", "#/my-data");
    await heading(other, "My data");
    await other.waitFor(() => other.text().includes("Nothing is recorded yet. Ask HR or the data protection officer."), "the other person's statements");
    expect(other.text()).not.toMatch(/Holding an emergency contact/);
  });
});

describe("who sees what", () => {
  it("an auditor reads the register but is offered nothing to change; payroll, managers and employees have no Privacy screen", async () => {
    const a = await open("auditor", "#/privacy");
    await heading(a, "Privacy requests");
    await a.waitFor(() => a.host.querySelector("table"), "the register");
    expect([...a.host.querySelectorAll("button")].some((b) => /New (privacy )?request/.test(b.getAttribute("aria-label") ?? b.textContent ?? ""))).toBe(false);
    for (const who of ["payroll", "manager", "employee"]) {
      const p = await open(who, "#/privacy");
      await p.waitFor(() => p.text().includes("You do not have access to this screen."), `the ${who} refusal`);
      expect(p.host.querySelector("nav[aria-label='Main']")?.textContent).not.toContain("Privacy");
    }
    const dpo = await open("dpo", "#/");
    await dpo.waitFor(() => dpo.host.querySelector("nav[aria-label='Main']"), "the shell");
    expect(dpo.text()).toContain("Administration");
    const emp = await open("employee", "#/");
    await emp.waitFor(() => emp.host.querySelector("nav[aria-label='Main']"), "the shell");
    expect(emp.host.querySelector("nav[aria-label='Main']")!.textContent).toContain("My data");
  });
});
