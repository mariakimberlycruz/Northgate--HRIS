import { z } from "zod";
import { DomainError } from "@northgate/validation";
import { ExpressionError, parseExpression } from "@northgate/platform-rules";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const approver = z.discriminatedUnion("type", [
  z.object({ type: z.literal("direct_manager") }).strict(),
  z.object({ type: z.literal("n_level_manager"), level: z.number().int().min(1).max(5) }).strict(),
  z.object({ type: z.literal("role"), role: z.string().min(1).max(64) }).strict(),
  z.object({ type: z.literal("department_head") }).strict(),
  z.object({ type: z.literal("user"), user_id: z.string().regex(UUID, "not a UUID") }).strict(),
]);

const step = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, "1-32 chars: a-z, 0-9, underscore, starting with a letter"),
    approver,
    sla_hours: z.number().int().min(1).max(720).optional(),
    on_timeout: z.enum(["escalate", "expire", "none"]).optional(),
    condition: z.string().min(1).max(500).optional(),
    parallel_group: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/).optional(),
  })
  .strict();

const hook = z.string().regex(/^[a-z][a-z0-9_.]{1,63}$/, "a lowercase identifier");

const definition = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{1,62}$/, "2-63 chars: a-z, 0-9, underscore, starting with a letter"),
    steps: z.array(step).min(1).max(20),
    on_approve: hook.optional(),
    on_reject: hook.optional(),
  })
  .strict();

export type ApproverRule = z.infer<typeof approver>;

export interface StepDef {
  id: string;
  approver: ApproverRule;
  sla_hours?: number;
  on_timeout: "escalate" | "expire" | "none";
  condition?: string;
  parallel_group?: string;
}

export interface WorkflowDefinition {
  key: string;
  steps: StepDef[];
  on_approve?: string;
  on_reject?: string;
}

const invalid = (message: string) => new DomainError(400, "invalid_definition", `Invalid workflow definition: ${message}`);

/**
 * Validates untrusted definition JSON and normalises it (default on_timeout). Pure: checks that need the database
 * (does this role exist?) are done by the service. Conditions are parsed here so a broken or unsafe expression can
 * never be saved.
 */
export function validateDefinition(input: unknown): WorkflowDefinition {
  const r = definition.safeParse(input);
  if (!r.success) {
    throw invalid(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  }
  const d = r.data;

  const ids = new Set<string>();
  for (const s of d.steps) {
    if (ids.has(s.id)) throw invalid(`duplicate step id "${s.id}"`);
    ids.add(s.id);
    if (s.condition !== undefined) {
      try {
        parseExpression(s.condition);
      } catch (e) {
        if (e instanceof ExpressionError) throw invalid(`step "${s.id}" condition: ${e.message}`);
        throw e;
      }
    }
    if (s.on_timeout && s.on_timeout !== "none" && s.sla_hours === undefined) {
      throw invalid(`step "${s.id}" has on_timeout but no sla_hours`);
    }
  }

  // a parallel group must be one contiguous run of steps
  const seen = new Set<string>();
  let prev: string | undefined;
  for (const s of d.steps) {
    const g = s.parallel_group;
    if (g !== undefined && g !== prev && seen.has(g)) throw invalid(`parallel group "${g}" is split by another step`);
    if (g !== undefined) seen.add(g);
    prev = g;
  }

  return {
    key: d.key,
    steps: d.steps.map((s) => ({
      id: s.id,
      approver: s.approver,
      ...(s.sla_hours !== undefined ? { sla_hours: s.sla_hours } : {}),
      on_timeout: s.on_timeout ?? (s.sla_hours !== undefined ? "escalate" : "none"),
      ...(s.condition !== undefined ? { condition: s.condition } : {}),
      ...(s.parallel_group !== undefined ? { parallel_group: s.parallel_group } : {}),
    })),
    ...(d.on_approve !== undefined ? { on_approve: d.on_approve } : {}),
    ...(d.on_reject !== undefined ? { on_reject: d.on_reject } : {}),
  };
}
