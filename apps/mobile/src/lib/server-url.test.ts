// RB-09/10/11: a release build only ever talks to an https:// API. Run with `npm test` in apps/mobile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkServerUrl, defaultServer } from "./server-url.ts";

test("release build: https only", () => {
  assert.deepEqual(checkServerUrl("https://hris.example.com/", false), { ok: true, url: "https://hris.example.com" });
  assert.equal(checkServerUrl("http://192.168.1.8:3100", false).ok, false);
  assert.equal(checkServerUrl("http://hris.example.com", false).ok, false);
  assert.equal(checkServerUrl("ftp://hris.example.com", false).ok, false);
  assert.equal(checkServerUrl("javascript:alert(1)", false).ok, false);
});

test("development build: http only for this machine or a private LAN address", () => {
  assert.equal(checkServerUrl("http://192.168.1.8:3100", true).ok, true);
  assert.equal(checkServerUrl("http://localhost:3000", true).ok, true);
  assert.equal(checkServerUrl("http://10.0.0.5:3000", true).ok, true);
  assert.equal(checkServerUrl("http://evil.example.com", true).ok, false);
  assert.equal(checkServerUrl("http://172.32.0.1", true).ok, false);
});

test("no credentials, query or fragment in the address", () => {
  assert.equal(checkServerUrl("https://user:pw@hris.example.com", false).ok, false);
  assert.equal(checkServerUrl("https://hris.example.com/?x=1", false).ok, false);
  assert.equal(checkServerUrl("", false).ok, false);
});

test("the default server of a release build is never plain http", () => {
  assert.equal(defaultServer(undefined, "http://192.168.1.8:3100", false), "");
  assert.equal(defaultServer("https://api.example.com/", "http://192.168.1.8:3100", false), "https://api.example.com");
  assert.equal(defaultServer(undefined, "http://192.168.1.8:3100", true), "http://192.168.1.8:3100");
  assert.equal(defaultServer(undefined, undefined, true), "http://localhost:3000");
});
