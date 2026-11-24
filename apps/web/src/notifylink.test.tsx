// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noticeLink } from "./noticelook";
import { NotificationBell } from "./notifybell";

// A notification opens what it is about (D301): clicking it marks it read and goes to the screen in its link. All data is made up.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const inst = "01a1ed31-b59d-741e-94c9-605c79cdbe43";

describe("noticeLink", () => {
  it("uses the link the server stored with the notice", () => {
    expect(noticeLink({ data: { details: { action: { path: `/approvals?instance=${inst}`, label: "Review" } } } })).toBe(`/approvals?instance=${inst}`);
    expect(noticeLink({ data: { details: { action: { path: "/time", label: "View my time" } } } })).toBe("/time");
  });
  it("never follows a link that leaves the app", () => {
    for (const path of ["https://evil.test/", "//evil.test/x", "javascript:alert(1)", "/\\evil.test", ""]) {
      expect(noticeLink({ data: { details: { action: { path, label: "x" } } } })).toBeNull();
    }
  });
  it("works out a link for older notices without one", () => {
    expect(noticeLink({ templateKey: "workflow.task_assigned", data: { instanceId: inst, entityType: "leave_request" } })).toBe(`/approvals?instance=${inst}`);
    expect(noticeLink({ templateKey: "workflow.approved", data: { instanceId: inst, entityType: "leave_request" } })).toBe("/leave");
    expect(noticeLink({ templateKey: "workflow.rejected", data: { instanceId: inst, entityType: "overtime_request" } })).toBe("/time");
    expect(noticeLink({ templateKey: "workflow.approved", data: { entityType: "attendance_correction" } })).toBe("/time");
    expect(noticeLink({ templateKey: "something.else", data: {} })).toBeNull();
    expect(noticeLink({})).toBeNull();
  });
});

describe("NotificationBell", () => {
  let root: Root;
  let host: HTMLElement;
  let unread = true;
  const posts: string[] = [];
  const notice = () => ({
    id: "n1", templateKey: "workflow.task_assigned", title: "Approval needed: Ana Reyes's leave", body: "Please review it.",
    data: { instanceId: inst, details: { action: { path: `/approvals?instance=${inst}`, label: "Review and approve" } } },
    readAt: unread ? null : "2026-11-23T02:00:00Z", createdAt: "2026-11-23T01:00:00Z",
  });
  function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
    const path = String(url);
    const method = init?.method ?? "GET";
    const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } }));
    if (method === "POST") {
      posts.push(path);
      if (path === "/v1/notifications/n1/read") unread = false;
      return json({ id: "n1", readAt: "2026-11-23T02:00:00Z" });
    }
    return json({ notifications: [notice()], unread: unread ? 1 : 0 });
  }
  const settle = async () => {
    for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  };
  beforeEach(() => {
    unread = true;
    posts.length = 0;
    window.location.hash = "#/home";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    vi.stubGlobal("fetch", fakeFetch);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("marks the notice read and opens what it is about when clicked", async () => {
    await act(async () => { root.render(<NotificationBell routeKey="/home" />); });
    await settle();
    act(() => host.querySelector<HTMLButtonElement>("button.ib")!.click());
    await settle();
    const link = host.querySelector<HTMLAnchorElement>(".nb-list a.nb-open");
    expect(link).not.toBeNull();
    expect(link!.getAttribute("href")).toBe(`#/approvals?instance=${inst}`);
    await act(async () => { link!.click(); });
    await settle();
    expect(posts).toContain("/v1/notifications/n1/read");
    expect(window.location.hash).toBe(`#/approvals?instance=${inst}`);
    expect(host.querySelector(".nb-panel")).toBeNull();
  });

  it("keeps a separate Mark read button that does not navigate", async () => {
    await act(async () => { root.render(<NotificationBell routeKey="/home" />); });
    await settle();
    act(() => host.querySelector<HTMLButtonElement>("button.ib")!.click());
    await settle();
    await act(async () => { host.querySelector<HTMLButtonElement>(".nb-list button.nb-link")!.click(); });
    await settle();
    expect(posts).toEqual(["/v1/notifications/n1/read"]);
    expect(window.location.hash).toBe("#/home");
  });
});
