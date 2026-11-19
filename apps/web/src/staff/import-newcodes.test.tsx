// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportPage, plainProblem } from "./org";

// The guided employee import (D233, D237): "Check my file" opens a window; new departments and positions are chosen in plain words,
// the review shows who is ready and who needs fixing (grouped, with names), and the ready people can be added while the rest wait.
// All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sent: Array<Record<string, unknown>> = [];
const dup = "email_work: another employee already has that work email (duplicate)";
function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  if (path === "/v1/employees/import") {
    const body = JSON.parse(String(init?.body)) as { dryRun: boolean; resolve: { department: Record<string, unknown>; position: Record<string, unknown> } };
    sent.push(body);
    const decided = Object.keys(body.resolve.department).length > 0 && Object.keys(body.resolve.position).length > 0;
    const rows = [
      { line: 4, employeeNo: "E-3", name: "Ana Reyes", errors: [dup] },
      { line: 5, employeeNo: "E-4", name: "Jun Cruz", errors: [dup] },
    ];
    if (!body.dryRun) return json({ dryRun: false, total: 5, imported: 3, rejected: 2, rows });
    return json(
      decided
        ? { dryRun: true, total: 5, imported: 0, rejected: 2, rows, newCodes: { department: [], position: [] } }
        : {
            dryRun: true, total: 5, imported: 0, rejected: 4,
            rows: [...rows, { line: 2, errors: ['department_code: "MKTG" is a new department; choose to add it or to use an existing one'] }, { line: 3, errors: ['position_code: "ANL" is a new position; choose to add it or to use an existing one'] }],
            newCodes: { department: [{ code: "MKTG", lines: [2] }], position: [{ code: "ANL", lines: [3] }] },
          },
    );
  }
  if (path.startsWith("/v1/org/positions")) return json({ items: [{ id: "p-analyst", code: "ANALYST", title: "Analyst" }] });
  if (path.startsWith("/v1/org/")) return json({ items: [] });
  return json({ code: "not_found", message: path }, 404);
}

let root: Root;
let host: HTMLElement;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const btn = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith(text))!;
function type(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", fakeFetch);
  sessionStorage.setItem("ng.access", "a");
  sent.length = 0;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("plain words for import problems (D237)", () => {
  it("names the column in everyday words and says what to do", () => {
    expect(plainProblem(dup)).toEqual({ topic: "Work email", text: "Someone already in the system uses this work email." });
    expect(plainProblem("possible duplicate: same name and birth date as line 2 in this file").text).toMatch(/appears twice in your file.*line 2/);
    expect(plainProblem("possible duplicate: looks like Ana Reyes (E-1), already on file (same name and birth date, or the same government ID)")).toMatchObject({ topic: "Possible duplicate", text: expect.stringMatching(/Ana Reyes \(E-1\)/) });
    expect(plainProblem("the row has 3 columns, the header has 7").text).toMatch(/extra comma/);
    expect(plainProblem("birth_date: must be a real date")).toEqual({ topic: "Birth date", text: "Must be a real date." });
    // column names with a digit (D253, D254): found in the browser walk-through as "Row: Approver_1: ..."
    expect(plainProblem("approver_1: a person cannot approve their own requests")).toEqual({ topic: "1st approver", text: "A person cannot approve their own requests." });
    expect(plainProblem("level: no job grade is Level 7; write its group too, like Supervisory 7, and it will be added").topic).toBe("Level");
  });
});

describe("guided employee import (D237)", () => {
  it("opens a window, asks about new departments and positions in plain words, reviews who is ready, and adds the ready people", async () => {
    act(() => root.render(<ImportPage />));
    await settle();
    expect(btn("Check my file").disabled).toBe(true);
    await act(async () => type(host.querySelector("textarea")!, "first_name,last_name\nA,B\n"));
    await act(async () => btn("Check my file").click());
    await settle();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toMatch(/Your file mentions 2 departments or positions that are not set up yet/);
    expect(dialog.textContent).toMatch(/The file says MKTG/);
    // the department: new, with a proper name
    const name = [...dialog.querySelectorAll<HTMLInputElement>("input")].find((i) => i.labels?.[0]?.textContent?.includes("Name of the new department MKTG"))!;
    await act(async () => type(name, "Marketing"));
    // the position: the same as Analyst
    const same = [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((r) => r.name === "nc-position-ANL" && r.parentElement?.textContent?.includes("one we have"))!;
    await act(async () => same.click());
    expect(btn("Next: review the people").disabled).toBe(true);
    const select = [...dialog.querySelectorAll<HTMLSelectElement>("select")].find((s) => s.labels?.[0]?.textContent?.includes("Use instead of ANL"))!;
    await act(async () => type(select, "p-analyst"));
    await act(async () => btn("Next: review the people").click());
    await settle();
    expect(sent.at(-1)).toMatchObject({ dryRun: true, resolve: { department: { MKTG: { action: "create", name: "Marketing" } }, position: { ANL: { action: "use", id: "p-analyst" } } } });
    // the review: plain counts, problems grouped with names, and the new department named
    const stats = [...dialog.querySelectorAll(".iw-stat")].map((s) => s.textContent);
    expect(stats).toEqual(["5in your file", "3ready to add", "2need fixing"]);
    expect(dialog.textContent).toMatch(/Adding them also sets up: Marketing \(new department\)/);
    const group = dialog.querySelector(".iw-group")!;
    expect(group.textContent).toMatch(/2.*Work email.*Someone already in the system uses this work email/);
    expect(group.textContent).toMatch(/Ana Reyes.*E-3 · row 4.*Jun Cruz/);
    expect(dialog.textContent).not.toMatch(/email_work|duplicate\)/);
    const result = await axe.run(dialog, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
    // add the 3 ready people; the 2 are skipped
    await act(async () => btn("Add the 3 ready people").click());
    await settle();
    expect(sent.at(-1)).toMatchObject({ dryRun: false, resolve: { department: { MKTG: { action: "create", name: "Marketing" } } } });
    expect(dialog.querySelector(".iw-hero")?.textContent).toMatch(/3people added/);
    expect(dialog.textContent).toMatch(/2 people were not added/);
  });
});
