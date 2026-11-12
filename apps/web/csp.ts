// The Content-Security-Policy of the web app, in one place. The build puts it into the page as a <meta> tag (so it holds wherever the files
// are served from); the preview server and any reverse proxy should also send it as a response header, which can additionally say
// frame-ancestors (a <meta> tag cannot). Nothing in the app needs inline script, inline style attributes, eval, another origin, a frame or a
// plugin: the app, its styles and its service worker are files from its own origin, and it talks only to its own /v1 API.
export const CSP_DIRECTIVES: Record<string, string> = {
  "default-src": "'self'",
  "script-src": "'self'",
  "style-src": "'self'",
  "img-src": "'self' data: blob:",
  "font-src": "'self'",
  "connect-src": "'self'",
  "manifest-src": "'self'",
  "worker-src": "'self'",
  "object-src": "'none'",
  "base-uri": "'none'",
  "form-action": "'self'",
};
const toHeader = (d: Record<string, string>) => Object.entries(d).map(([k, v]) => `${k} ${v}`).join("; ");

/** For the <meta> tag: the directives a meta tag may carry (it ignores frame-ancestors, so that one is left out). */
export const CSP_META = toHeader(CSP_DIRECTIVES);
/** For a response header: the same, plus frame-ancestors so the app cannot be put in someone else's frame. */
export const CSP_HEADER = toHeader({ ...CSP_DIRECTIVES, "frame-ancestors": "'none'" });
