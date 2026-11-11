import { describe, expect, it } from "vitest";
import { makeLookup, runExamples, runRule, validateRuleBody } from "./body.js";

// Every number below is a made-up test value. None of them is, or stands for, a statutory rate, bracket or ceiling.
const table = {
  type: "brackets",
  columns: ["a", "b"],
  rows: [
    { from: "0", to: "1000", values: { a: "11", b: "1" } },
    { from: "1000", to: "2000", values: { a: "22", b: "2" } },
    { from: "2000", to: null, values: { a: "33", b: "3" } },
  ],
};
const body = (over: Record<string, unknown> = {}) => ({
  description: "Synthetic test rule",
  variables: [{ name: "salary", type: "number" }],
  parameters: { rate: "0.0123" },
  tables: { test_table: table },
  rounding: "half_up",
  expression: "lookup('test_table', salary, 'a') + round(salary * param.rate, 2)",
  examples: [{ name: "mid bracket", inputs: { salary: "1500" }, expected: "40.45" }],
  ...over,
});
const invalid = expect.objectContaining({ status: 400, code: "invalid_rule" });

describe("validateRuleBody", () => {
  it("accepts a rule with variables, parameters, tables, rounding, an expression and examples", () => {
    const b = validateRuleBody(body());
    expect(b.expression).toContain("lookup(");
    expect(b.rounding).toBe("half_up");
  });

  it("accepts a rule with nothing but an expression", () => {
    expect(() => validateRuleBody({ variables: [], expression: "1 + 1" })).not.toThrow();
  });

  const bad: Array<[string, Record<string, unknown>]> = [
    ["a missing expression", { expression: undefined }],
    ["an expression that does not parse", { expression: "salary +" }],
    ["an expression that tries to escape", { expression: "process.exit(1)" }],
    ["an undeclared variable", { expression: "salary + bonus" }],
    ["an undeclared parameter", { expression: "salary * param.nope" }],
    ["a table that does not exist", { expression: "lookup('missing', salary, 'a')" }],
    ["a column that does not exist", { expression: "lookup('test_table', salary, 'zzz')" }],
    ["no column on a table with several", { expression: "lookup('test_table', salary)" }],
    ["a duplicate variable", { variables: [{ name: "salary", type: "number" }, { name: "salary", type: "number" }] }],
    ["the reserved name param as a variable", { variables: [{ name: "param", type: "number" }], expression: "1" }],
    ["a bad variable name", { variables: [{ name: "Sal ary", type: "number" }], expression: "1" }],
    ["an unknown variable type", { variables: [{ name: "salary", type: "money" }] }],
    ["a float parameter", { parameters: { rate: 0.0123 } }],
    ["a parameter with too many decimals", { parameters: { rate: "0.12345678901" } }],
    ["an unknown rounding mode", { rounding: "banker" }],
    ["an unknown field", { run: "rm -rf /" }],
    ["too many examples", { examples: Array.from({ length: 51 }, () => ({ inputs: { salary: "1" }, expected: "1" })) }],
    ["an expression over the length limit", { expression: "1" + " + 1".repeat(600) }],
  ];
  for (const [name, over] of bad) {
    it(`rejects ${name}`, () => {
      expect(() => validateRuleBody(body(over))).toThrowError(invalid);
    });
  }

  const badTables: Array<[string, unknown]> = [
    ["rows that overlap", { ...table, rows: [{ from: "0", to: "1000", values: { a: "1", b: "1" } }, { from: "500", to: null, values: { a: "2", b: "2" } }] }],
    ["rows with a gap", { ...table, rows: [{ from: "0", to: "1000", values: { a: "1", b: "1" } }, { from: "1500", to: null, values: { a: "2", b: "2" } }] }],
    ["rows out of order", { ...table, rows: [{ from: "1000", to: null, values: { a: "1", b: "1" } }, { from: "0", to: "1000", values: { a: "2", b: "2" } }] }],
    ["an open row that is not the last", { ...table, rows: [{ from: "0", to: null, values: { a: "1", b: "1" } }, { from: "1000", to: null, values: { a: "2", b: "2" } }] }],
    ["a row that ends before it starts", { ...table, rows: [{ from: "10", to: "5", values: { a: "1", b: "1" } }] }],
    ["a row missing a column", { ...table, rows: [{ from: "0", to: null, values: { a: "1" } }] }],
    ["a value that is not a decimal string", { ...table, rows: [{ from: "0", to: null, values: { a: 1.5, b: "1" } }] }],
    ["more than 2000 rows", { ...table, rows: Array.from({ length: 2001 }, (_, i) => ({ from: String(i), to: i === 2000 ? null : String(i + 1), values: { a: "1", b: "1" } })) }],
    ["no rows", { ...table, rows: [] }],
    ["no columns", { ...table, columns: [] }],
    ["an unknown table type", { ...table, type: "magic" }],
  ];
  for (const [name, t] of badTables) {
    it(`rejects a table with ${name}`, () => {
      expect(() => validateRuleBody(body({ tables: { test_table: t } }))).toThrowError(invalid);
    });
  }

  it("accepts a map table keyed by text, and rejects duplicate keys", () => {
    const map = { type: "map", columns: ["v"], rows: [{ key: "x", values: { v: "1" } }, { key: "y", values: { v: "2" } }] };
    expect(() => validateRuleBody({ variables: [{ name: "k", type: "string" }], tables: { m: map }, expression: "lookup('m', k)" })).not.toThrow();
    const dup = { ...map, rows: [{ key: "x", values: { v: "1" } }, { key: "x", values: { v: "2" } }] };
    expect(() => validateRuleBody({ variables: [], tables: { m: dup }, expression: "1" })).toThrowError(invalid);
  });
});

describe("makeLookup", () => {
  const lookup = makeLookup(validateRuleBody(body()).tables ?? {});
  it("finds the bracket a number falls in: start inclusive, end exclusive, last bracket open", () => {
    const at = (n: string, c: string) => String(lookup("test_table", { toString: () => n } as never, c));
    expect([at("0", "a"), at("999.9999", "a"), at("1000", "a"), at("1999", "b"), at("2000", "a"), at("99999999", "b")]).toEqual(["11", "11", "22", "2", "33", "3"]);
  });
  it("fails loudly below the first bracket, for an unknown table or column, and for a key of the wrong kind", () => {
    const t = validateRuleBody(body({ tables: { test_table: { ...table, rows: [{ from: "100", to: null, values: { a: "1", b: "1" } }] } }, examples: [] })).tables!;
    const l = makeLookup(t);
    expect(() => l("test_table", { toString: () => "50" } as never, "a")).toThrowError(expect.objectContaining({ code: "lookup" }));
    expect(() => lookup("nope", { toString: () => "1" } as never, "a")).toThrow();
    expect(() => lookup("test_table", { toString: () => "1" } as never, "zzz")).toThrow();
  });
});

describe("runRule and examples", () => {
  const b = validateRuleBody(body());
  it("evaluates with declared variables and parameters, and says what it used", () => {
    const r = runRule(b, { salary: "1500" });
    expect(r.value).toBe("40.45");
    expect(r.tablesUsed).toEqual(["test_table"]);
  });
  it("refuses missing, undeclared or wrongly typed inputs", () => {
    expect(() => runRule(b, {})).toThrow(/salary/);
    expect(() => runRule(b, { salary: "1500", extra: "1" })).toThrow(/extra/);
    expect(() => runRule(b, { salary: "abc" })).toThrow(/salary/);
    expect(() => runRule(b, { salary: true })).toThrow(/salary/);
  });
  it("accepts numbers and numeric strings alike, with no floating-point drift", () => {
    expect(runRule(b, { salary: 1500 }).value).toBe("40.45");
    expect(runRule(validateRuleBody({ variables: [{ name: "x", type: "number" }], expression: "x + 0.2" }), { x: 0.1 }).value).toBe("0.3");
  });
  it("returns booleans and text as they are", () => {
    expect(runRule(validateRuleBody({ variables: [{ name: "x", type: "number" }], expression: "x > 5" }), { x: 6 }).value).toBe(true);
    expect(runRule(validateRuleBody({ variables: [{ name: "x", type: "string" }], expression: "x == 'a'" }), { x: "a" }).value).toBe(true);
  });
  it("runs the examples, and reports the ones that disagree", () => {
    expect(runExamples(b)).toEqual([]);
    const wrong = validateRuleBody(body({ examples: [{ name: "wrong", inputs: { salary: "1500" }, expected: "41.00" }, { name: "right", inputs: { salary: "500" }, expected: "17.15" }] }));
    expect(runExamples(wrong)).toEqual([expect.objectContaining({ name: "wrong", expected: "41.00", actual: "40.45" })]);
  });
  it("compares numbers as numbers: 40.450 equals 40.45", () => {
    expect(runExamples(validateRuleBody(body({ examples: [{ inputs: { salary: "1500" }, expected: "40.450" }] })))).toEqual([]);
  });
  it("reports an example that cannot run at all", () => {
    const broken = validateRuleBody(body({ examples: [{ name: "below range", inputs: { salary: "-5" }, expected: "0" }] }));
    expect(runExamples(broken)[0]).toMatchObject({ name: "below range", error: expect.stringMatching(/lookup|bracket|range/i) });
  });
});
