import { JSDOM } from "jsdom";

// A browser for the end-to-end tests of the web app, installed on the Node globals (not as vitest's jsdom environment, so the real API
// and its database, which run in this same process, keep Node's own Uint8Array, TextEncoder and crypto: the token library refuses
// the jsdom ones). Import this file FIRST: React reads `window` when it loads.
//
// Not a real browser: no layout (so no contrast or overflow), no real Tab key, no real screen reader. Those are checked separately and
// reported as not covered by these tests.

const dom = new JSDOM('<!doctype html><html lang="en-PH"><head><title></title></head><body></body></html>', { url: "http://localhost/", pretendToBeVisual: true });
const w = dom.window as unknown as Record<string, unknown> & Window;

const names = [
  "window", "document", "location", "history", "sessionStorage", "localStorage", "HTMLElement", "HTMLInputElement", "HTMLButtonElement", "HTMLSelectElement", "HTMLTextAreaElement",
  "HTMLFormElement", "HTMLAnchorElement", "HTMLDivElement", "Element", "Node", "NodeList", "Event", "KeyboardEvent", "MouseEvent", "FocusEvent", "InputEvent", "CustomEvent", "HashChangeEvent",
  "MutationObserver", "getComputedStyle", "DOMParser", "Text", "Comment", "DocumentFragment", "SVGElement", "File", "FileReader", "CSS", "requestAnimationFrame", "cancelAnimationFrame",
];
for (const n of names) {
  if (!(n in w)) continue;
  Object.defineProperty(globalThis, n, { value: w[n], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: w.navigator, configurable: true });
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

// the app talks to its own origin; here "its own origin" is the API the test started
const nodeFetch = globalThis.fetch.bind(globalThis);
export const apiBase = { url: "" };
/** Requests the app has sent and not yet had answered: the tests wait for this to be zero instead of guessing how long a screen takes to load. */
export const net = { inflight: 0 };
globalThis.fetch = ((input: unknown, init?: RequestInit) => {
  net.inflight++;
  return nodeFetch(typeof input === "string" && input.startsWith("/") ? `${apiBase.url}${input}` : (input as string), init).finally(() => {
    net.inflight--;
  });
}) as typeof fetch;

export const jsdomWindow = w;
