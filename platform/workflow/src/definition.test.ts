import { describe, expect, it } from "vitest";
import { validateDefinition } from "./definition.js";

const brsExample = {
  key: "leave_request",
  steps: [
    { id: "mgr", approver: { type: "direct_manager" }, sla_hours: 48, on_timeout: "escalate" },
    { id: "hr", approver: { type: "role", role: "hr_admin" }, condition: "request.days > 5" },
  ],
  on_approve: "post_leave_ledger",
  on_reject: "notify_requester",
};

describe("workflow definition validation", () => {
  it("accepts the BRS example", () => {
    const d = validateDefinition(brsExample);
    expect(d.key).toBe("leave_request");
    expect(d.steps).toHaveLength(2);
    expect(d.steps[0]!.on_timeout).toBe("escalate");
    expect(d.steps[1]!.condition).toBe("request.days > 5");
  });

  it("accepts every approver type", () => {
    const d = validateDefinition({
      key: "kk",
      steps: [
        { id: "a", approver: { type: "direct_manager" } },
        { id: "b", approver: { type: "n_level_manager", level: 2 } },
        { id: "c", approver: { type: "role", role: "payroll_approver" } },
        { id: "d", approver: { type: "department_head" } },
        { id: "e", approver: { type: "user", user_id: "0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b" } },
      ],
    });
    expect(d.steps).toHaveLength(5);
  });

  const bad: Array<[string, unknown]> = [
    ["no steps", { key: "kk", steps: [] }],
    ["more than 20 steps", { key: "kk", steps: Array.from({ length: 21 }, (_, i) => ({ id: `s${i}`, approver: { type: "direct_manager" } })) }],
    ["duplicate step ids", { key: "kk", steps: [{ id: "a", approver: { type: "direct_manager" } }, { id: "a", approver: { type: "direct_manager" } }] }],
    ["unknown approver type", { key: "kk", steps: [{ id: "a", approver: { type: "anyone" } }] }],
    ["role approver without a role", { key: "kk", steps: [{ id: "a", approver: { type: "role" } }] }],
    ["user approver with a bad id", { key: "kk", steps: [{ id: "a", approver: { type: "user", user_id: "nope" } }] }],
    ["level out of range", { key: "kk", steps: [{ id: "a", approver: { type: "n_level_manager", level: 0 } }] }],
    ["bad key", { key: "Not A Key!", steps: [{ id: "a", approver: { type: "direct_manager" } }] }],
    ["unparseable condition", { key: "kk", steps: [{ id: "a", approver: { type: "direct_manager" }, condition: "request.days >" }] }],
    ["sandbox-escaping condition", { key: "kk", steps: [{ id: "a", approver: { type: "direct_manager" }, condition: "process.exit(1)" }] }],
    ["negative sla", { key: "kk", steps: [{ id: "a", approver: { type: "direct_manager" }, sla_hours: -1 }] }],
    ["sla over 30 days", { key: "kk", steps: [{ id: "a", approver: { type: "direct_manager" }, sla_hours: 721 }] }],
    ["unknown on_timeout", { key: "kk", steps: [{ id: "a", approver: { type: "direct_manager" }, sla_hours: 5, on_timeout: "ignore" }] }],
    ["unknown field", { key: "kk", steps: [{ id: "a", approver: { type: "direct_manager" }, run: "rm -rf" }] }],
    ["on_approve that is not an identifier", { key: "kk", steps: [{ id: "a", approver: { type: "direct_manager" } }], on_approve: "rm -rf /" }],
    ["a parallel group of one that is split by another step", {
      key: "kk",
      steps: [
        { id: "a", approver: { type: "direct_manager" }, parallel_group: "g" },
        { id: "b", approver: { type: "direct_manager" } },
        { id: "c", approver: { type: "direct_manager" }, parallel_group: "g" },
      ],
    }],
    ["not an object", "steps"],
  ];
  for (const [name, input] of bad) {
    it(`rejects: ${name}`, () => {
      expect(() => validateDefinition(input)).toThrowError(expect.objectContaining({ status: 400, code: "invalid_definition" }));
    });
  }

  it("defaults on_timeout to escalate when an sla is given, and to none otherwise", () => {
    const d = validateDefinition({ key: "kk", steps: [{ id: "a", approver: { type: "direct_manager" }, sla_hours: 8 }, { id: "b", approver: { type: "direct_manager" } }] });
    expect(d.steps[0]!.on_timeout).toBe("escalate");
    expect(d.steps[1]!.on_timeout).toBe("none");
  });
});
