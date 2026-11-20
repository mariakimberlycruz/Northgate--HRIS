import { describe, expect, it } from "vitest";
import { liveSteps, stepLine, waitingText, type InstanceView, type StepView } from "./approvers";

// D264: the words an employee and an approver see about who approves. Made-up names.
const step = (key: string, status: string, people: string[] = [], extra: Partial<StepView> = {}): StepView => ({
  key, position: 0, status, skipReason: null, dueAt: null, escalationLevel: 0, people: people.map((name, i) => ({ userId: `u${key}${i}`, name })), ...extra,
});
const inst = (steps: StepView[]): InstanceView => ({ id: "i", status: "in_progress", definitionKey: "leave_request", definitionVersion: 1, entityType: "leave_request", steps, tasks: [], actions: [] });

describe("who approves (D264)", () => {
  it("names who it waits for, which approval it is, and how many come after", () => {
    const v = inst([step("a", "approved", ["Ben Aquino"]), step("b", "active", ["Liza Ramos"]), step("c", "waiting", ["Olivia Santos"], { expected: true })]);
    expect(waitingText(v)).toBe("Waiting for Liza Ramos (approval 2 of 3), then 1 more");
  });

  it("leaves out skipped steps, and does not count 1 of 1", () => {
    const v = inst([step("mgr", "active", ["Ben Aquino"]), step("hr", "skipped", [], { skipReason: "condition_false" })]);
    expect(liveSteps(v).map((s) => s.key)).toEqual(["mgr"]);
    expect(waitingText(v)).toBe("Waiting for Ben Aquino");
  });

  it("says nothing when no step is waiting, and 'an approver' when the name is not known", () => {
    expect(waitingText(inst([step("a", "approved", ["Ben Aquino"])]))).toBeNull();
    expect(waitingText(inst([step("a", "active")]))).toBe("Waiting for an approver");
  });

  it("describes each step for the list", () => {
    expect(stepLine(step("a", "active", ["Ben Aquino"]), true)).toMatchObject({ who: "You", state: "Waiting for your decision" });
    expect(stepLine(step("a", "waiting"))).toMatchObject({ who: "Decided when it starts (up the line or HR)", state: "Next" });
    expect(stepLine(step("a", "rejected", ["Ben Aquino"]))).toMatchObject({ who: "Ben Aquino", state: "Declined" });
  });
});
