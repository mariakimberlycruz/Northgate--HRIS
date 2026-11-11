import { describe, expect, it } from "vitest";
import { evaluateCondition, evaluateExpression, ExpressionError, parseExpression } from "./expression.js";

const vars = { request: { days: 6, hours: "7.5", type: "vacation", urgent: true }, n: 0.1 };

describe("expression language (workflow subset)", () => {
  it("evaluates the BRS example condition", () => {
    expect(evaluateCondition("request.days > 5", vars)).toBe(true);
    expect(evaluateCondition("request.days > 5", { request: { days: 5 } })).toBe(false);
  });

  it("supports comparison, boolean logic, parentheses and strings", () => {
    expect(evaluateCondition("request.days >= 6 && request.type == 'vacation'", vars)).toBe(true);
    expect(evaluateCondition("request.days < 3 || request.urgent", vars)).toBe(true);
    expect(evaluateCondition("!(request.days > 10)", vars)).toBe(true);
    expect(evaluateCondition("request.type != \"sick\"", vars)).toBe(true);
    expect(evaluateCondition("(request.days > 5 && request.days < 7) && true", vars)).toBe(true);
  });

  it("does money-safe decimal arithmetic, never binary floating point", () => {
    expect(evaluateCondition("0.1 + 0.2 == 0.3", {})).toBe(true); // false in IEEE doubles
    expect(evaluateCondition("n * 3 == 0.3", vars)).toBe(true);
    expect(String(evaluateExpression("request.hours * 2", vars))).toBe("15");
    expect(evaluateCondition("10 / 4 == 2.5", {})).toBe(true);
  });

  it("has min, max and abs", () => {
    expect(String(evaluateExpression("min(3, 1, 2)", {}))).toBe("1");
    expect(String(evaluateExpression("max(request.days, 10)", vars))).toBe("10");
    expect(String(evaluateExpression("abs(0 - 4)", {}))).toBe("4");
  });

  it("respects operator precedence", () => {
    expect(String(evaluateExpression("2 + 3 * 4", {}))).toBe("14");
    expect(String(evaluateExpression("(2 + 3) * 4", {}))).toBe("20");
    expect(evaluateCondition("1 + 1 == 2 && 2 * 2 == 4 || false", {})).toBe(true);
  });

  it("rejects an unknown variable instead of guessing", () => {
    expect(() => evaluateCondition("request.missing > 1", vars)).toThrow(ExpressionError);
    try {
      evaluateCondition("request.missing > 1", vars);
    } catch (e) {
      expect((e as ExpressionError).code).toBe("unknown_variable");
    }
    expect(() => evaluateCondition("other.x > 1", vars)).toThrow(/unknown variable/i);
  });

  it("rejects type errors and non-boolean conditions", () => {
    expect(() => evaluateCondition("request.type > 1", vars)).toThrow(/type/i);
    expect(() => evaluateCondition("request.days + 1", vars)).toThrow(/boolean/i);
    expect(() => evaluateCondition("'a' + 1 == 2", {})).toThrow(/type/i);
  });

  it("rejects division by zero", () => {
    expect(() => evaluateExpression("1 / 0", {})).toThrow(/division by zero/i);
  });

  it("is sandboxed: no calls to anything but the allow-listed functions, no property tricks, no statements", () => {
    for (const bad of [
      "process.exit(1)",
      "constructor.constructor('return 1')()",
      "request.__proto__.x == 1",
      "request.constructor == 1",
      "require('fs')",
      "this",
      "a = 1",
      "1; 2",
      "`x`",
      "request.days > 5 ? 1 : 2",
      "while(true){}",
      "[1,2]",
      "{}",
      "toString()",
    ]) {
      expect(() => evaluateExpression(bad, { ...vars, request: Object.create(null, { days: { value: 1 } }) }), bad).toThrow(ExpressionError);
    }
  });

  it("does not read inherited properties", () => {
    expect(() => evaluateExpression("x.toString", { x: { a: 1 } })).toThrow(/unknown variable/i);
    expect(() => evaluateExpression("x.hasOwnProperty", { x: { a: 1 } })).toThrow(/unknown variable/i);
  });

  it("enforces size limits", () => {
    expect(() => parseExpression("1 + ".repeat(300) + "1")).toThrow(/limit/i);
    expect(() => parseExpression("(".repeat(40) + "1" + ")".repeat(40))).toThrow(/limit/i);
    expect(() => parseExpression("x".repeat(600))).toThrow(/limit/i);
  });

  it("reports syntax errors with a stable code", () => {
    for (const bad of ["", "1 +", "(1", "1 )", "== 1", "1 == == 2", "'unterminated", "1 @ 2"]) {
      try {
        parseExpression(bad);
        throw new Error(`expected a syntax error for: ${bad}`);
      } catch (e) {
        expect(e, bad).toBeInstanceOf(ExpressionError);
        expect((e as ExpressionError).code, bad).toBe("syntax");
      }
    }
  });

  it("parses once and evaluates many times", () => {
    const ast = parseExpression("request.days > 5");
    expect(evaluateCondition(ast, { request: { days: 6 } })).toBe(true);
    expect(evaluateCondition(ast, { request: { days: 2 } })).toBe(false);
  });
});
