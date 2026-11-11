import { Decimal } from "decimal.js";
import { z } from "zod";
import { DomainError } from "@northgate/validation";
import { analyze, evaluateExpression, ExpressionError, parseExpression, type EvalContext, type Expr, type Value } from "./expression.js";

/** Rules are allowed longer expressions than a workflow condition, but still bounded. */
export const RULE_LIMITS = { maxLength: 2000, maxNodes: 400, maxDepth: 30 } as const;

const DEC = /^-?\d{1,18}(\.\d{1,10})?$/;
const dec = z.string().regex(DEC, "a decimal number such as 12.5, with at most 10 decimals");
const ident = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/, "lowercase letters, digits and underscore, starting with a letter");

const columns = z.array(ident).min(1).max(10);
const tableSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("brackets"),
      columns,
      rows: z.array(z.object({ from: dec, to: dec.nullable().optional(), values: z.record(z.string(), dec) }).strict()).min(1).max(2000),
    })
    .strict(),
  z
    .object({
      type: z.literal("map"),
      columns,
      rows: z.array(z.object({ key: z.string().min(1).max(100), values: z.record(z.string(), dec) }).strict()).min(1).max(2000),
    })
    .strict(),
]);

const parameterValue = z
  .union([dec, z.string().max(200), z.boolean()])
  .refine((v) => typeof v !== "string" || !/^-?\d+(\.\d*)?$/.test(v) || DEC.test(v), "a number-like parameter must be a decimal string with at most 10 decimals");

const bodySchema = z
  .object({
    description: z.string().max(500).optional(),
    variables: z.array(z.object({ name: ident, type: z.enum(["number", "string", "boolean"]) }).strict()).max(30),
    parameters: z.record(ident, parameterValue).optional(),
    tables: z.record(ident, tableSchema).optional(),
    rounding: z.enum(["half_up", "half_even", "down", "up"]).optional(),
    expression: z.string().min(1).max(RULE_LIMITS.maxLength),
    examples: z
      .array(
        z
          .object({
            name: z.string().max(100).optional(),
            inputs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
            expected: z.union([z.string(), z.boolean()]),
          })
          .strict(),
      )
      .max(50)
      .optional(),
  })
  .strict();

export type RuleTable = z.infer<typeof tableSchema>;
export type RuleBody = z.infer<typeof bodySchema>;

const invalid = (message: string) => new DomainError(400, "invalid_rule", `Invalid rule: ${message}`);

/**
 * Validates a rule body: the shape, the tables, and that the expression parses, stays inside the sandbox and uses only
 * variables, parameters, tables and columns the rule declares. It does not run the examples (a draft may be saved
 * unfinished); publishing does.
 */
export function validateRuleBody(input: unknown): RuleBody {
  const r = bodySchema.safeParse(input);
  if (!r.success) throw invalid(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  const b = r.data;
  const problems: string[] = [];

  const names = new Set<string>();
  for (const v of b.variables) {
    if (v.name === "param") problems.push('variables: "param" is reserved for parameters');
    if (names.has(v.name)) problems.push(`variables: "${v.name}" is declared twice`);
    names.add(v.name);
  }

  for (const [tname, t] of Object.entries(b.tables ?? {})) {
    for (const row of t.rows) {
      const keys = Object.keys(row.values).sort().join(",");
      if (keys !== [...t.columns].sort().join(",")) problems.push(`tables.${tname}: every row needs exactly the columns ${t.columns.join(", ")}`);
    }
    if (new Set(t.columns).size !== t.columns.length) problems.push(`tables.${tname}: repeated column name`);
    if (t.type === "map") {
      if (new Set(t.rows.map((x) => x.key)).size !== t.rows.length) problems.push(`tables.${tname}: duplicate key`);
    } else {
      t.rows.forEach((row, i) => {
        const from = new Decimal(row.from);
        const to = row.to === null || row.to === undefined ? null : new Decimal(row.to);
        if (to && !from.lt(to)) problems.push(`tables.${tname}: row ${i + 1} ends before it starts`);
        if (to === null && i !== t.rows.length - 1) problems.push(`tables.${tname}: only the last row may be open-ended`);
        const prev = t.rows[i - 1];
        if (prev) {
          if (prev.to === null || prev.to === undefined) return;
          if (!new Decimal(prev.to).eq(from)) problems.push(`tables.${tname}: row ${i + 1} must start where row ${i} ends (no gaps, no overlaps)`);
        }
      });
      const last = t.rows[t.rows.length - 1]!;
      if (last.to !== null && last.to !== undefined) problems.push(`tables.${tname}: the last row must be open-ended`);
    }
  }

  let expr: Expr | null = null;
  try {
    expr = parseExpression(b.expression, RULE_LIMITS);
  } catch (e) {
    if (e instanceof ExpressionError) problems.push(`expression: ${e.message}`);
    else throw e;
  }
  if (expr) {
    const a = analyze(expr);
    for (const path of a.variables) {
      const parts = path.split(".");
      if (parts[0] === "param") {
        if (parts.length !== 2 || !(b.parameters && Object.prototype.hasOwnProperty.call(b.parameters, parts[1]!))) problems.push(`expression: unknown parameter "${path}"`);
      } else if (parts.length !== 1 || !names.has(parts[0]!)) problems.push(`expression: "${path}" is not a declared variable`);
    }
    for (const u of a.tables) {
      const t = b.tables?.[u.table];
      if (!t) problems.push(`expression: unknown table "${u.table}"`);
      else if (u.column === undefined && t.columns.length > 1) problems.push(`expression: table "${u.table}" has several columns, so lookup needs the column name`);
      else if (u.column !== undefined && !t.columns.includes(u.column)) problems.push(`expression: table "${u.table}" has no column "${u.column}"`);
    }
  }
  if (problems.length > 0) throw invalid(problems.join("; "));
  return b;
}

/** lookup() over a rule's tables: brackets (start inclusive, end exclusive) or exact keys. A miss is an error, never a zero. */
export function makeLookup(tables: Record<string, RuleTable>): NonNullable<EvalContext["lookup"]> {
  return (table, key, column) => {
    const t = tables[table];
    if (!t) throw new ExpressionError("lookup", `Unknown table "${table}".`);
    const col = column ?? (t.columns.length === 1 ? t.columns[0] : undefined);
    if (!col || !t.columns.includes(col)) throw new ExpressionError("lookup", `Table "${table}" has no column "${column ?? ""}".`);
    if (t.type === "map") {
      const row = t.rows.find((r) => r.key === String(key));
      if (!row) throw new ExpressionError("lookup", `Table "${table}" has no entry for "${String(key)}".`);
      return row.values[col];
    }
    let k: Decimal;
    try {
      k = new Decimal(String(key));
    } catch {
      throw new ExpressionError("lookup", `The key for table "${table}" is not a number.`);
    }
    const row = t.rows.find((r) => k.gte(r.from) && (r.to === null || r.to === undefined || k.lt(r.to)));
    if (!row) throw new ExpressionError("lookup", `No bracket in table "${table}" covers ${k.toFixed()}.`);
    return row.values[col];
  };
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

export interface RuleResult {
  value: string | boolean;
  tablesUsed: string[];
}

const show = (v: Value): string | boolean => (typeof v === "boolean" ? v : typeof v === "string" ? v : v.toFixed());

/**
 * Runs a rule. Inputs must be exactly the declared variables, of the declared types. Parameters are available as
 * `param.name`. Numbers are decimals throughout, and the result is an exact decimal string (or true/false, or text).
 */
export function runRule(body: RuleBody, inputs: Record<string, unknown>, opts: { expr?: Expr } = {}): RuleResult {
  const bad = (m: string) => new DomainError(400, "bad_inputs", m);
  const declared = new Map(body.variables.map((v) => [v.name, v.type]));
  for (const [name, type] of declared) {
    if (!Object.prototype.hasOwnProperty.call(inputs, name)) throw bad(`Missing input "${name}".`);
    const v = inputs[name];
    const ok =
      type === "number" ? (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && NUMERIC.test(v)) : type === "string" ? typeof v === "string" : typeof v === "boolean";
    if (!ok) throw bad(`Input "${name}" must be ${type === "number" ? "a number" : type === "string" ? "text" : "true or false"}.`);
  }
  for (const k of Object.keys(inputs)) if (!declared.has(k)) throw bad(`Unexpected input "${k}".`);

  const expr = opts.expr ?? parseExpression(body.expression, RULE_LIMITS);
  const vars = { ...inputs, param: { ...(body.parameters ?? {}) } };
  const value = evaluateExpression(expr, vars, { rounding: body.rounding ?? "half_up", lookup: makeLookup((body.tables ?? {}) as Record<string, RuleTable>) });
  return { value: show(value), tablesUsed: [...new Set(analyze(expr).tables.map((t) => t.table))].sort() };
}

export interface ExampleFailure {
  name: string;
  inputs: Record<string, unknown>;
  expected: string | boolean;
  actual?: string | boolean;
  error?: string;
}

const same = (expected: string | boolean, actual: string | boolean): boolean => {
  if (typeof expected === "boolean" || typeof actual === "boolean") return expected === actual;
  if (NUMERIC.test(expected) && NUMERIC.test(actual)) return new Decimal(expected).eq(actual);
  return expected === actual;
};

/** Runs the examples a rule ships with (the SME's cases): the ones that disagree or cannot run are returned. */
export function runExamples(body: RuleBody): ExampleFailure[] {
  const failures: ExampleFailure[] = [];
  const expr = parseExpression(body.expression, RULE_LIMITS);
  for (const [i, ex] of (body.examples ?? []).entries()) {
    const name = ex.name ?? `example ${i + 1}`;
    try {
      const { value } = runRule(body, ex.inputs, { expr });
      if (!same(ex.expected, value)) failures.push({ name, inputs: ex.inputs, expected: ex.expected, actual: value });
    } catch (e) {
      failures.push({ name, inputs: ex.inputs, expected: ex.expected, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return failures;
}
