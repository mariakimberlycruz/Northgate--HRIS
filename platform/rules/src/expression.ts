import { Decimal as DecimalBase } from "decimal.js";

/**
 * Sandboxed, side-effect-free expression language (BRS C6). Block 4 ships the subset the workflow engine needs:
 * decimal arithmetic, comparison, boolean logic, string equality, variable references and min/max/abs.
 * Block 7 extends it (round, lookup(table, key), declared variable sets) for the Rules engine.
 *
 * Safety properties:
 *  - a hand-written parser, no eval, no Function, no regular-expression tricks;
 *  - no loops, no assignment, no statements, no property writes, no calls other than the allow-listed functions;
 *  - variables are read from the supplied object by own property only, so `constructor`, `__proto__` and
 *    inherited members are unreachable;
 *  - hard limits on length, depth and node count, so cost is bounded by the source text.
 * Arithmetic is decimal (never binary floating point), because these expressions will touch money.
 */
const Decimal = DecimalBase.clone({ precision: 40 });
type Dec = InstanceType<typeof Decimal>;

export type Value = Dec | boolean | string;

export type ExpressionErrorCode = "syntax" | "unknown_variable" | "unknown_function" | "type" | "limit" | "division_by_zero" | "lookup";

export class ExpressionError extends Error {
  constructor(
    readonly code: ExpressionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ExpressionError";
  }
}

export interface Limits {
  maxLength: number;
  maxNodes: number;
  maxDepth: number;
}
const DEFAULT_LIMITS: Limits = { maxLength: 500, maxNodes: 100, maxDepth: 20 };

type Node =
  | { t: "num"; v: Dec }
  | { t: "str"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "var"; path: string[] }
  | { t: "call"; name: string; args: Node[] }
  | { t: "un"; op: "!" | "-"; x: Node }
  | { t: "bin"; op: string; l: Node; r: Node };

export interface Expr {
  readonly source: string;
  readonly root: Node;
}

type Tok = { k: "num" | "str" | "id" | "op"; v: string };

const OPS = ["&&", "||", "==", "!=", "<=", ">=", "<", ">", "+", "-", "*", "/", "(", ")", ",", ".", "!"];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
    } else if (/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9]/.test(src[j]!)) j++;
      if (src[j] === "." && /[0-9]/.test(src[j + 1] ?? "")) {
        j++;
        while (j < src.length && /[0-9]/.test(src[j]!)) j++;
      }
      out.push({ k: "num", v: src.slice(i, j) });
      i = j;
    } else if (c === "'" || c === '"') {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new ExpressionError("syntax", "Unterminated string.");
      out.push({ k: "str", v: src.slice(i + 1, end) });
      i = end + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j]!)) j++;
      out.push({ k: "id", v: src.slice(i, j) });
      i = j;
    } else {
      const op = OPS.find((o) => src.startsWith(o, i));
      if (!op) throw new ExpressionError("syntax", `Unexpected character "${c}".`);
      out.push({ k: "op", v: op });
      i += op.length;
    }
  }
  return out;
}

const FUNCTIONS = new Set(["min", "max", "abs", "round", "lookup"]);
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

class Parser {
  private pos = 0;
  private nodes = 0;
  private depth = 0;
  constructor(
    private readonly toks: Tok[],
    private readonly limits: Limits,
  ) {}

  parse(): Node {
    if (this.toks.length === 0) throw new ExpressionError("syntax", "Empty expression.");
    const n = this.or();
    if (this.pos < this.toks.length) throw new ExpressionError("syntax", `Unexpected "${this.toks[this.pos]!.v}".`);
    return n;
  }

  private node<T extends Node>(n: T): T {
    if (++this.nodes > this.limits.maxNodes) throw new ExpressionError("limit", "Expression exceeds the node limit.");
    return n;
  }
  private enter(): void {
    if (++this.depth > this.limits.maxDepth) throw new ExpressionError("limit", "Expression exceeds the depth limit.");
  }
  private leave(): void {
    this.depth--;
  }
  private peek(): Tok | undefined {
    return this.toks[this.pos];
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return t?.k === "op" && t.v === v;
  }
  private eat(v: string): void {
    if (!this.isOp(v)) throw new ExpressionError("syntax", `Expected "${v}".`);
    this.pos++;
  }

  private binary(next: () => Node, ops: string[]): Node {
    let l = next();
    for (;;) {
      const t = this.peek();
      if (t?.k === "op" && ops.includes(t.v)) {
        this.pos++;
        const r = next();
        l = this.node({ t: "bin", op: t.v, l, r });
      } else return l;
    }
  }
  private or = (): Node => this.binary(this.and, ["||"]);
  private and = (): Node => this.binary(this.eq, ["&&"]);
  private eq = (): Node => this.binary(this.rel, ["==", "!="]);
  private rel = (): Node => this.binary(this.add, ["<", "<=", ">", ">="]);
  private add = (): Node => this.binary(this.mul, ["+", "-"]);
  private mul = (): Node => this.binary(this.unary, ["*", "/"]);

  private unary = (): Node => {
    this.enter();
    try {
      if (this.isOp("!") || this.isOp("-")) {
        const op = this.peek()!.v as "!" | "-";
        this.pos++;
        return this.node({ t: "un", op, x: this.unary() });
      }
      return this.primary();
    } finally {
      this.leave();
    }
  };

  private primary(): Node {
    const t = this.peek();
    if (!t) throw new ExpressionError("syntax", "Unexpected end of expression.");
    if (t.k === "num") {
      this.pos++;
      return this.node({ t: "num", v: new Decimal(t.v) });
    }
    if (t.k === "str") {
      this.pos++;
      return this.node({ t: "str", v: t.v });
    }
    if (t.k === "op" && t.v === "(") {
      this.pos++;
      this.enter();
      const inner = this.or();
      this.leave();
      this.eat(")");
      return inner;
    }
    if (t.k === "id") {
      this.pos++;
      if (t.v === "true" || t.v === "false") return this.node({ t: "bool", v: t.v === "true" });
      if (this.isOp("(")) {
        this.pos++;
        const args: Node[] = [];
        if (!this.isOp(")")) {
          for (;;) {
            args.push(this.or());
            if (this.isOp(",")) this.pos++;
            else break;
          }
        }
        this.eat(")");
        if (!FUNCTIONS.has(t.v)) throw new ExpressionError("unknown_function", `Unknown function "${t.v}".`);
        // lookup() takes literal table and column names, so which tables a rule reads is known without running it
        if (t.v === "lookup") {
          const literal = args[0]?.t === "str" && (args.length === 2 || (args.length === 3 && args[2]?.t === "str"));
          if (!literal) throw new ExpressionError("syntax", "lookup needs a literal table name, a key, and optionally a literal column name.");
        }
        if (t.v === "round" && args.length !== 2) throw new ExpressionError("syntax", "round needs a value and a number of places.");
        return this.node({ t: "call", name: t.v, args });
      }
      const path = [t.v];
      while (this.isOp(".")) {
        this.pos++;
        const seg = this.peek();
        if (seg?.k !== "id") throw new ExpressionError("syntax", "Expected a name after '.'.");
        this.pos++;
        path.push(seg.v);
      }
      return this.node({ t: "var", path });
    }
    throw new ExpressionError("syntax", `Unexpected "${t.v}".`);
  }
}

export function parseExpression(source: string, limits: Partial<Limits> = {}): Expr {
  const l = { ...DEFAULT_LIMITS, ...limits };
  if (source.length > l.maxLength) throw new ExpressionError("limit", `Expression exceeds the length limit of ${l.maxLength}.`);
  return { source, root: new Parser(tokenize(source), l).parse() };
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

function fromVariable(raw: unknown, path: string): Value {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) throw new ExpressionError("type", `Type error: variable "${path}" is not a finite number.`);
    return new Decimal(String(raw));
  }
  if (typeof raw === "bigint") return new Decimal(raw.toString());
  if (typeof raw === "string") return NUMERIC.test(raw) ? new Decimal(raw) : raw; // NUMERIC columns arrive as strings
  if (raw instanceof Decimal || (raw !== null && typeof raw === "object" && DecimalBase.isDecimal(raw))) return new Decimal(String(raw));
  throw new ExpressionError("type", `Type error: variable "${path}" holds a value this language cannot use.`);
}

function lookup(vars: unknown, path: string[]): Value {
  let cur: unknown = vars;
  for (const seg of path) {
    if (
      FORBIDDEN_SEGMENTS.has(seg) ||
      cur === null ||
      typeof cur !== "object" ||
      !Object.prototype.hasOwnProperty.call(cur, seg)
    ) {
      throw new ExpressionError("unknown_variable", `Unknown variable "${path.join(".")}".`);
    }
    cur = (cur as Record<string, unknown>)[seg];
  }
  return fromVariable(cur, path.join("."));
}

const isDec = (v: Value): v is Dec => typeof v !== "boolean" && typeof v !== "string";

function dec(v: Value, op: string): Dec {
  if (!isDec(v)) throw new ExpressionError("type", `Type error: "${op}" needs numbers.`);
  return v;
}
function bool(v: Value, op: string): boolean {
  if (typeof v !== "boolean") throw new ExpressionError("type", `Type error: "${op}" needs true or false.`);
  return v;
}

export type RoundingMode = "half_up" | "half_even" | "down" | "up";
const ROUNDING = { half_up: 4, half_even: 6, down: 1, up: 0 } as const; // decimal.js rounding modes

/** What a rule brings to an evaluation beyond its variables: its rounding mode and its tables. */
export interface EvalContext {
  /** Used by round(). Defaults to half up (BRS 8.4). */
  rounding?: RoundingMode | undefined;
  /** Used by lookup(table, key, column). Throw (or throw an ExpressionError) when nothing matches. */
  lookup?: ((table: string, key: Value, column: string | undefined) => unknown) | undefined;
}

/** Reads a value the way variables are read: numbers and numeric strings become decimals. Exported for table providers. */
export const valueFrom = (raw: unknown): Value => fromVariable(raw, "lookup result");

function run(n: Node, vars: unknown, ctx: EvalContext): Value {
  switch (n.t) {
    case "num":
      return n.v;
    case "str":
      return n.v;
    case "bool":
      return n.v;
    case "var":
      return lookup(vars, n.path);
    case "un": {
      const x = run(n.x, vars, ctx);
      return n.op === "!" ? !bool(x, "!") : dec(x, "-").neg();
    }
    case "call": {
      if (n.name === "lookup") {
        if (!ctx.lookup) throw new ExpressionError("lookup", "This rule has no tables to look anything up in.");
        const table = (n.args[0] as { t: "str"; v: string }).v;
        const column = n.args[2] ? (n.args[2] as { t: "str"; v: string }).v : undefined;
        const key = run(n.args[1]!, vars, ctx);
        let found: unknown;
        try {
          found = ctx.lookup(table, key, column);
        } catch (e) {
          if (e instanceof ExpressionError) throw e;
          throw new ExpressionError("lookup", e instanceof Error ? e.message : String(e));
        }
        return fromVariable(found, `lookup("${table}")`);
      }
      if (n.name === "round") {
        const x = dec(run(n.args[0]!, vars, ctx), "round");
        const places = dec(run(n.args[1]!, vars, ctx), "round");
        if (!places.isInteger() || places.lt(0) || places.gt(10)) throw new ExpressionError("type", "Type error: round needs a whole number of places from 0 to 10.");
        return x.toDecimalPlaces(places.toNumber(), ROUNDING[ctx.rounding ?? "half_up"]);
      }
      const args = n.args.map((a) => dec(run(a, vars, ctx), n.name));
      if (n.name === "abs") {
        if (args.length !== 1) throw new ExpressionError("type", "Type error: abs takes one argument.");
        return args[0]!.abs();
      }
      if (args.length === 0) throw new ExpressionError("type", `Type error: ${n.name} needs at least one argument.`);
      return n.name === "min" ? Decimal.min(...args) : Decimal.max(...args);
    }
    case "bin": {
      if (n.op === "&&") {
        return bool(run(n.l, vars, ctx), "&&") ? bool(run(n.r, vars, ctx), "&&") : false;
      }
      if (n.op === "||") {
        return bool(run(n.l, vars, ctx), "||") ? true : bool(run(n.r, vars, ctx), "||");
      }
      const l = run(n.l, vars, ctx);
      const r = run(n.r, vars, ctx);
      switch (n.op) {
        case "==":
        case "!=": {
          let eq: boolean;
          if (isDec(l) && isDec(r)) eq = l.eq(r);
          else if (typeof l === "string" && typeof r === "string") eq = l === r;
          else if (typeof l === "boolean" && typeof r === "boolean") eq = l === r;
          else throw new ExpressionError("type", "Type error: cannot compare values of different types.");
          return n.op === "==" ? eq : !eq;
        }
        case "<":
          return dec(l, "<").lt(dec(r, "<"));
        case "<=":
          return dec(l, "<=").lte(dec(r, "<="));
        case ">":
          return dec(l, ">").gt(dec(r, ">"));
        case ">=":
          return dec(l, ">=").gte(dec(r, ">="));
        case "+":
          return dec(l, "+").plus(dec(r, "+"));
        case "-":
          return dec(l, "-").minus(dec(r, "-"));
        case "*":
          return dec(l, "*").times(dec(r, "*"));
        case "/": {
          const d = dec(r, "/");
          if (d.isZero()) throw new ExpressionError("division_by_zero", "Division by zero.");
          return dec(l, "/").div(d);
        }
        default:
          throw new ExpressionError("syntax", `Unknown operator "${n.op}".`);
      }
    }
  }
}

/** Evaluates against a variable object. Strings that look like numbers (database NUMERIC values) read as decimals. */
export function evaluateExpression(expr: Expr | string, vars: unknown, ctx: EvalContext = {}): Value {
  const e = typeof expr === "string" ? parseExpression(expr) : expr;
  return run(e.root, vars, ctx);
}

/** A condition must be a boolean. Anything else is an error, never silently truthy. */
export function evaluateCondition(expr: Expr | string, vars: unknown, ctx: EvalContext = {}): boolean {
  const v = evaluateExpression(expr, vars, ctx);
  if (typeof v !== "boolean") throw new ExpressionError("type", "A condition must evaluate to a boolean (true or false).");
  return v;
}

export interface Analysis {
  /** Dotted variable paths, such as "salary" or "param.rate". */
  variables: string[];
  tables: Array<{ table: string; column?: string }>;
  functions: string[];
}

/** What an expression uses, found without running it. Subject to the same limits as parsing. */
export function analyze(expr: Expr | string, limits: Partial<Limits> = {}): Analysis {
  const e = typeof expr === "string" ? parseExpression(expr, limits) : expr;
  const variables = new Set<string>();
  const functions = new Set<string>();
  const tables: Analysis["tables"] = [];
  const walk = (n: Node): void => {
    switch (n.t) {
      case "var":
        variables.add(n.path.join("."));
        return;
      case "un":
        walk(n.x);
        return;
      case "bin":
        walk(n.l);
        walk(n.r);
        return;
      case "call":
        functions.add(n.name);
        if (n.name === "lookup") {
          const table = (n.args[0] as { v: string }).v;
          const column = n.args[2] ? (n.args[2] as { v: string }).v : undefined;
          if (!tables.some((t) => t.table === table && t.column === column)) tables.push({ table, ...(column !== undefined ? { column } : {}) });
          walk(n.args[1]!);
        } else n.args.forEach(walk);
        return;
      default:
        return;
    }
  };
  walk(e.root);
  return { variables: [...variables], tables, functions: [...functions] };
}
