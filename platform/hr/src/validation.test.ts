import { describe, expect, it } from "vitest";
import { normalizeGovId, parseMoney, validateEmployee } from "./validation.js";

const TODAY = "2026-11-11";
const ok = {
  firstName: "Juan", lastName: "Dela Cruz", birthDate: "1990-05-14", sex: "M", emailWork: "Juan.DelaCruz@Example.test",
  dateHired: "2024-02-01", employmentType: "regular",
};
const bad = (over: Record<string, unknown>) => () => validateEmployee({ ...ok, ...over }, TODAY);
const invalid = expect.objectContaining({ status: 400, code: "validation_error" });

describe("validateEmployee", () => {
  it("accepts a minimal employee and normalises it", () => {
    const e = validateEmployee(ok, TODAY);
    expect(e).toMatchObject({ firstName: "Juan", lastName: "Dela Cruz", emailWork: "juan.delacruz@example.test", status: "active", employmentType: "regular" });
  });

  it("a hire date in the future makes the employee pre-hire", () => {
    expect(validateEmployee({ ...ok, dateHired: "2026-12-01" }, TODAY).status).toBe("pre_hire");
  });

  it("requires the required fields", () => {
    for (const f of ["firstName", "lastName", "birthDate", "sex", "emailWork", "dateHired"]) {
      expect(bad({ [f]: undefined }), f).toThrowError(invalid);
      expect(bad({ [f]: "  " }), f).toThrowError(invalid);
    }
  });

  it("rejects a birth date in the future, and one less than 15 years before the hire date", () => {
    expect(bad({ birthDate: "2027-01-01" })).toThrowError(invalid);
    expect(bad({ birthDate: "2010-01-01", dateHired: "2024-02-01" })).toThrowError(invalid); // 14 years old
    expect(() => validateEmployee({ ...ok, birthDate: "2009-02-01", dateHired: "2024-02-01" }, TODAY)).not.toThrow(); // exactly 15
    expect(() => validateEmployee({ ...ok, birthDate: "2010-01-01", dateHired: "2024-02-01" }, TODAY, { minAge: 14 })).not.toThrow(); // configurable
  });

  it("rejects impossible dates and malformed values", () => {
    expect(bad({ birthDate: "1990-02-30" })).toThrowError(invalid);
    expect(bad({ dateHired: "01/02/2024" })).toThrowError(invalid);
    expect(bad({ sex: "X" })).toThrowError(invalid);
    expect(bad({ emailWork: "not-an-email" })).toThrowError(invalid);
    expect(bad({ mobile: "call me" })).toThrowError(invalid);
    expect(bad({ employmentType: "volunteer" })).toThrowError(invalid);
    expect(bad({ employeeNo: "has space" })).toThrowError(invalid);
    expect(bad({ firstName: "x".repeat(101) })).toThrowError(invalid);
    expect(bad({ civilStatus: "complicated" })).toThrowError(invalid);
  });

  it("rejects unknown fields instead of ignoring them", () => {
    expect(bad({ salary: "30000" })).toThrowError(invalid);
    expect(bad({ tenantId: "abc" })).toThrowError(invalid);
  });

  it("collects every problem, not just the first", () => {
    try {
      validateEmployee({ ...ok, firstName: "", sex: "Z", emailWork: "nope" }, TODAY);
      throw new Error("expected a failure");
    } catch (e) {
      const m = (e as Error).message;
      expect(m).toMatch(/firstName/);
      expect(m).toMatch(/sex/);
      expect(m).toMatch(/emailWork/);
    }
  });
});

describe("government IDs (format only; agency rules are Country Pack data, Block 11)", () => {
  it("normalises separators and checks the digit counts", () => {
    expect(normalizeGovId("sssNo", "33-1234567-8")).toBe("3312345678");
    expect(normalizeGovId("philhealthNo", "12-345678901-2")).toBe("123456789012");
    expect(normalizeGovId("pagibigNo", "1234 5678 9012")).toBe("123456789012");
    expect(normalizeGovId("tin", "123-456-789")).toBe("123456789");
    expect(normalizeGovId("tin", "123-456-789-000")).toBe("123456789000");
  });
  it("rejects the wrong length, letters and empty values", () => {
    expect(() => normalizeGovId("sssNo", "123")).toThrow();
    expect(() => normalizeGovId("sssNo", "33-123456A-8")).toThrow();
    expect(() => normalizeGovId("tin", "1234567890")).toThrow(); // 10 digits is neither 9 nor 12
    expect(() => normalizeGovId("pagibigNo", "")).toThrow();
  });
  it("accepts them on an employee and normalises them", () => {
    const e = validateEmployee({ ...ok, sssNo: "33-1234567-8", tin: "123-456-789" }, TODAY);
    expect(e.govIds).toEqual({ sssNo: "3312345678", tin: "123456789" });
  });
  it("rejects a bad one with the field named", () => {
    expect(bad({ sssNo: "12" })).toThrowError(expect.objectContaining({ message: expect.stringMatching(/sssNo/) }));
  });
});

describe("parseMoney (NUMERIC(18,4): never a float)", () => {
  it("accepts decimal strings and whole or short numbers, returning a normalised string", () => {
    expect(parseMoney("30000")).toBe("30000");
    expect(parseMoney("30000.50")).toBe("30000.50");
    expect(parseMoney(1500)).toBe("1500");
    expect(parseMoney("0.0001")).toBe("0.0001");
    expect(parseMoney(" 12.5 ")).toBe("12.5");
  });
  it("rejects more than 4 decimals, negatives, zero where a rate is needed, exponents, junk and huge values", () => {
    for (const v of ["1.00001", "-5", "1e3", "abc", "", "NaN", "Infinity", "12,000", "1_000", "99999999999999.9999999"]) {
      expect(() => parseMoney(v), String(v)).toThrow();
    }
    expect(() => parseMoney(0.1 + 0.2)).toThrow(); // 0.30000000000000004: a float that is not a clean 4-decimal amount
    expect(() => parseMoney("0", { positive: true })).toThrow();
    expect(parseMoney("0")).toBe("0");
    expect(() => parseMoney("99999999999999.9999")).not.toThrow(); // 14 integer digits, the NUMERIC(18,4) maximum
    expect(() => parseMoney("100000000000000")).toThrow();
  });
});
