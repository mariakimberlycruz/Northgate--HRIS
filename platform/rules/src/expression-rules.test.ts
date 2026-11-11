import { describe, expect, it } from "vitest";
import { analyze, evaluateCondition, evaluateExpression, ExpressionError, parseExpression, type EvalContext } from "./expression.js";

const str = (v: unknown) => String(v);
const BIG = { maxLength: 2000, maxNodes: 400, maxDepth: 30 };

describe("round()", () => {
  it("rounds half up by default, to the number of places given", () => {
    expect(str(evaluateExpression("round(2.345, 2)", {}))).toBe("2.35");
    expect(str(evaluateExpression("round(2.5, 0)", {}))).toBe("3");
    expect(str(evaluateExpression("round(1234.5678, 2)", {}))).toBe("1234.57");
    expect(str(evaluateExpression("round(0.1 + 0.2, 1)", {}))).toBe("0.3");
  });

  it("uses the rounding mode of the rule it runs in", () => {
    const run = (src: string, rounding: EvalContext["rounding"]) => str(evaluateExpression(src, {}, { rounding }));
    expect(run("round(2.5, 0)", "half_even")).toBe("2");
    expect(run("round(3.5, 0)", "half_even")).toBe("4");
    expect(run("round(2.99, 1)", "down")).toBe("2.9");
    expect(run("round(2.01, 1)", "up")).toBe("2.1");
    expect(run("round(2.5, 0)", "half_up")).toBe("3");
  });

  it("needs a whole number of places from 0 to 10, and exactly two arguments", () => {
    for (const bad of ["round(1.5, 1.5)", "round(1.5, 11)", "round(1.5, 0 - 1)", "round(1.5)", "round(1.5, 2, 3)", "round('a', 2)"]) {
      expect(() => evaluateExpression(bad, {}), bad).toThrow(ExpressionError);
    }
  });
});

describe("lookup()", () => {
  const table: EvalContext = {
    lookup: (t, key, column) => {
      if (t !== "brackets") throw new ExpressionError("lookup", `Unknown table "${t}".`);
      const n = Number(String(key));
      return column === "b" ? (n < 100 ? "5" : "9") : n < 100 ? "1" : "2";
    },
  };

  it("hands the table name, key and column to the provider, and returns what it gives back", () => {
    expect(str(evaluateExpression("lookup('brackets', 50, 'a')", {}, table))).toBe("1");
    expect(str(evaluateExpression("lookup('brackets', salary, 'b') + 1", { salary: 150 }, table))).toBe("10");
    expect(str(evaluateExpression("lookup('brackets', 50)", {}, table))).toBe("1"); // the column is optional
  });

  it("is an error without a table provider, and an error from the provider is an expression error", () => {
    expect(() => evaluateExpression("lookup('brackets', 1)", {})).toThrowError(expect.objectContaining({ code: "lookup" }));
    expect(() => evaluateExpression("lookup('nope', 1)", {}, table)).toThrowError(expect.objectContaining({ code: "lookup" }));
  });

  it("only takes a literal table and column name, so the tables a rule uses can be known without running it", () => {
    for (const bad of ["lookup(salary, 1)", "lookup('brackets')", "lookup('brackets', 1, 'a', 'b')", "lookup('brackets', 1, salary)", "lookup(1, 2)"]) {
      expect(() => parseExpression(bad), bad).toThrowError(expect.objectContaining({ code: "syntax" }));
    }
  });
});

describe("analyze()", () => {
  it("lists the variables, tables and functions an expression uses, without running it", () => {
    const a = analyze("round(lookup('t1', salary, 'ee') + min(param.cap, hours * param.rate), 2)");
    expect(a.variables.sort()).toEqual(["hours", "param.cap", "param.rate", "salary"]);
    expect(a.tables).toEqual([{ table: "t1", column: "ee" }]);
    expect(a.functions.sort()).toEqual(["lookup", "min", "round"]);
  });

  it("reports a table with no column, and a bare expression with nothing in it", () => {
    expect(analyze("lookup('t1', 1)").tables).toEqual([{ table: "t1" }]);
    expect(analyze("1 + 2")).toEqual({ variables: [], tables: [], functions: [] });
  });

  it("is limited like parsing is, and can be given larger limits for rules", () => {
    const long = Array.from({ length: 150 }, (_, i) => `a${i}`).join(" + ");
    expect(() => analyze(long)).toThrowError(expect.objectContaining({ code: "limit" }));
    expect(analyze(long, BIG).variables).toHaveLength(150);
  });
});

describe("the sandbox still holds", () => {
  it("round and lookup do not open any new door", () => {
    for (const bad of ["round.constructor", "lookup.call", "round('x'.constructor, 1)", "lookup('t', constructor)"]) {
      expect(() => evaluateExpression(bad, { x: 1 }, { lookup: () => "1" }), bad).toThrow(ExpressionError);
    }
  });

  it("conditions can use them too", () => {
    expect(evaluateCondition("round(salary / 3, 2) == 33.33", { salary: 100 })).toBe(true);
  });
});
