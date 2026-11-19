import { PDFDocument as Reader } from "@cantoo/pdf-lib";
import { describe, expect, it } from "vitest";
import { protectPdf, payslipPassword, unlockPdf } from "./protect.js";
import { renderPdf } from "./render.js";

// Password on a downloaded payslip (D201). Made-up company and person only.
const sample = () =>
  renderPdf({
    branding: { legalName: "Acme Demo Corporation", address: "1 Demo Street", registrationLine: "", primaryColor: "#0F7B6C", footerText: "", logo: null },
    title: "Payslip",
    date: new Date("2026-10-20T00:00:00Z"),
    blocks: [{ type: "title", text: "Payslip", subtitle: "1 to 15 October 2026" }, { type: "amount", label: "Net pay", value: "PHP 14,000.00" }],
  });

describe("payslipPassword", () => {
  it("is the employee number, a dash and the birth month and day", () => {
    expect(payslipPassword("EMP-000123", "1988-07-14")).toBe("EMP-000123-0714");
    expect(payslipPassword(" E-0006 ", "1995-03-04")).toBe("E-0006-0304");
  });
  it("refuses a missing number or birth date rather than making a weak password", () => {
    expect(() => payslipPassword("", "1988-07-14")).toThrow();
    expect(() => payslipPassword("E-1", "")).toThrow();
  });
});

describe("protectPdf", () => {
  it("encrypts with AES-256: the content is unreadable without the password and opens with it", async () => {
    const plain = await sample();
    const locked = Buffer.from(await protectPdf(plain, "E-0006-0304"));
    const text = locked.toString("latin1");
    expect(text.startsWith("%PDF-")).toBe(true);
    expect(text).toMatch(/\/Encrypt/);
    expect(text).toMatch(/\/V 5/);
    expect(text).toMatch(/\/R 6/);
    expect(text).toMatch(/\/AESV3/);
    await expect(Reader.load(locked)).rejects.toThrow(); // no password
    await expect(Reader.load(locked, { password: "wrong" })).rejects.toThrow();
    const opened = await Reader.load(locked, { password: "E-0006-0304" });
    expect(opened.getPageCount()).toBe(1);
    const plainAgain = Buffer.from(await unlockPdf(locked, "E-0006-0304")).toString("latin1");
    expect(plainAgain).not.toMatch(/\/Encrypt/);
    await expect(unlockPdf(locked, "nope")).rejects.toThrow();
  });

  it("does not change the bytes it was given (the stored payslip keeps its hash)", async () => {
    const plain = await sample();
    const before = Buffer.from(plain);
    await protectPdf(plain, "x-0101");
    expect(Buffer.compare(before, Buffer.from(plain))).toBe(0);
  });
});
