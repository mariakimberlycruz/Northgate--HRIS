// Unit tests for the 201 file helpers behind "My 201 file" and HR's "201 file" tab. Fake data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canRequest, canVerify, categoryLabel, completionLine, file201Warning, groupByCategory, openRequests, statusText, statusToneOf, type DocRequest, type File201Item } from "./file201.ts";

const item = (o: Partial<File201Item>): File201Item => ({
  documentTypeId: "t1", code: "contract", name: "Signed employment contract", category: "hiring", required: true, sensitive: false, hasExpiry: false,
  status: "missing", documentId: null, title: null, currentVersion: null, expiresOn: null, verifiedAt: null, verifiedByName: null, requestId: null, ...o,
});
const req = (o: Partial<DocRequest>): DocRequest => ({
  id: "r1", documentTypeId: "t1", documentTypeCode: "nbi", documentTypeName: "NBI clearance", note: null, dueOn: null, status: "open", documentId: null, createdAt: "2026-11-01T00:00:00Z", ...o,
});

test("the checklist is grouped by category in the API's order, unknown categories last", () => {
  const groups = groupByCategory([item({ code: "a", category: "other" }), item({ code: "b", category: "identity" }), item({ code: "c", category: "hiring" }), item({ code: "d", category: "zzz_custom" }), item({ code: "e", category: "identity" })]);
  assert.deepEqual(groups.map((g) => g.category), ["hiring", "identity", "other", "zzz_custom"]);
  assert.deepEqual(groups[1]!.items.map((i) => i.code), ["b", "e"], "items keep their order inside a category");
  assert.equal(groups[0]!.label, "Hiring");
  assert.equal(categoryLabel("government_tax"), "Government and tax");
  assert.equal(categoryLabel("zzz_custom"), "Zzz custom");
});

test("status labels and tones", () => {
  assert.equal(statusText("uploaded"), "Waiting for HR to verify");
  assert.equal(statusText("expiring"), "Expiring soon");
  assert.equal(statusToneOf("verified"), "ok");
  assert.equal(statusToneOf("missing"), "danger");
  assert.equal(statusToneOf("expired"), "danger");
  assert.equal(statusToneOf("expiring"), "warn");
  assert.equal(statusToneOf("something_new"), "muted");
});

test("completion line", () => {
  assert.equal(completionLine({ required: 5, complete: 3 }), "3 of 5 verified");
  assert.equal(completionLine({ required: 0, complete: 0 }), "Nothing is required yet");
});

test("HR verifies uploaded documents, never in their own file", () => {
  assert.equal(canVerify(item({ status: "uploaded", documentId: "d1" }), false), true);
  assert.equal(canVerify(item({ status: "uploaded", documentId: "d1" }), true), false, "own 201 file");
  assert.equal(canVerify(item({ status: "verified", documentId: "d1" }), false), false);
  assert.equal(canVerify(item({ status: "uploaded", documentId: null }), false), false);
});

test("HR requests missing or expired documents once", () => {
  assert.equal(canRequest(item({ status: "missing" })), true);
  assert.equal(canRequest(item({ status: "expired", documentId: "d1" })), true);
  assert.equal(canRequest(item({ status: "missing", requestId: "r1" })), false, "already asked");
  assert.equal(canRequest(item({ status: "uploaded", documentId: "d1" })), false);
});

test("open requests only, earliest due first, no due date last", () => {
  const list = openRequests([
    req({ id: "a", dueOn: null }),
    req({ id: "b", dueOn: "2026-12-15" }),
    req({ id: "c", status: "fulfilled", dueOn: "2026-11-25" }),
    req({ id: "d", dueOn: "2026-12-01" }),
    req({ id: "e", status: "cancelled" }),
  ]);
  assert.deepEqual(list.map((r) => r.id), ["d", "b", "a"]);
});

test("the regularization warning is read from the event response", () => {
  assert.equal(file201Warning({ backdated: false, warnings: [{ code: "file201_incomplete", message: "The 201 file is 40% complete." }] }), "The 201 file is 40% complete.");
  assert.equal(file201Warning({ backdated: false }), null);
  assert.equal(file201Warning({ warnings: [{ code: "other", message: "x" }] }), null);
  assert.equal(file201Warning(true), null);
});
