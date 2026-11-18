// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MyDetailsCard } from "./mydetails";

// "My details" on My data (D184). All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const me = { userId: "u1", email: "ana@example.test", displayName: "Ana Reyes", roles: ["employee"], permissions: ["employee.read"], employee: { id: "e1", employeeNo: "E-1", name: "Ana Reyes", department: "Operations", position: "Operations Associate" }, isManager: false };
const employee = {
  id: "e1", employeeNo: "E-1", firstName: "Ana", middleName: null, lastName: "Reyes", emailWork: "ana@example.test", mobile: null, status: "active", dateHired: "2023-05-08", birthDate: "1995-03-04", sex: "F",
  civilStatus: "single", separatedOn: null, employment: { employmentType: "regular", managerEmployeeId: "e9", effectiveFrom: "2023-05-08" }, govIds: { sssNo: "********", philhealthNo: "********", pagibigNo: "********", tin: "********" },
};
const calls: Array<{ method: string; path: string; body: unknown }> = [];

function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = String(url);
  const method = init?.method ?? "GET";
  calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } }));
  if (path === "/v1/auth/refresh") return json({ accessToken: "a", refreshToken: "r2", scope: "full" });
  if (path === "/v1/me") return json(me);
  if (path === "/v1/employees/e1") return json(employee);
  if (path.startsWith("/v1/directory")) return json({ items: [{ id: "e9", name: "Ben Aquino" }] });
  if (path === "/v1/employees/e1/reveal" && method === "POST") return json({ values: { sss_no: "00-0000000-0", philhealth_no: "00-000000000-0", pagibig_no: "0000-0000-0000", tin: "000-000-000", bank_account: "0000000000000", salary: "28000" } });
  return Promise.resolve(new Response(JSON.stringify({ code: "not_found" }), { status: 404 }));
}

let root: Root;
let host: HTMLElement;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
beforeEach(async () => {
  calls.length = 0;
  host = document.createElement("main");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", fakeFetch);
  sessionStorage.setItem("ng.refresh", "r1");
  await act(async () => { root.render(<MyDetailsCard />); });
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("my details", () => {
  it("shows the person's own details straight away, with the hidden numbers masked and nothing revealed", () => {
    const text = host.textContent ?? "";
    for (const s of ["Ana Reyes", "E-1", "Operations Associate", "Operations", "Ben Aquino", "Regular", "Single", "ana@example.test"]) expect(text).toContain(s);
    expect(text).not.toContain("00-0000000-0");
    expect(calls.some((c) => c.path.endsWith("/reveal"))).toBe(false);
  });

  it("shows the numbers and pay on one press, through the logged reveal, and can hide them again", async () => {
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Show my numbers"))!;
    await act(async () => { button.click(); });
    await settle();
    const reveal = calls.find((c) => c.path === "/v1/employees/e1/reveal")!;
    expect(reveal.method).toBe("POST");
    expect(reveal.body).toMatchObject({ fields: ["sss_no", "philhealth_no", "pagibig_no", "tin", "bank_account", "salary"] });
    expect((reveal.body as { reason: string }).reason).toMatch(/own record/);
    expect(host.textContent).toContain("00-0000000-0");
    expect(host.textContent).toContain("PHP 28,000.00");
    const hide = [...host.querySelectorAll("button")].find((b) => b.textContent === "Hide now")!;
    await act(async () => { hide.click(); });
    expect(host.textContent).not.toContain("00-0000000-0");
  });

  it("passes the automated accessibility checks", async () => {
    const r = await axe.run(host, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } }, runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
});
