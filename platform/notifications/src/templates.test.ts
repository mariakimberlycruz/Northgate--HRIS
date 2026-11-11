import { describe, expect, it } from "vitest";
import { buildEmailHtml, escapeHtml, renderTemplate, stripLineBreaks, TEMPLATES, validateOverride } from "./templates.js";

describe("templates", () => {
  it("has a template for every workflow event, and only escalation is urgent", () => {
    const keys = ["task_assigned", "reminder", "escalated", "approved", "rejected", "cancelled", "expired"].map((k) => `workflow.${k}`);
    for (const k of keys) expect(TEMPLATES[k], k).toBeDefined();
    expect(Object.values(TEMPLATES).filter((t) => t.urgent).map((t) => t.key)).toEqual(["workflow.escalated"]);
    for (const t of Object.values(TEMPLATES)) expect(["workflow", "hr"], t.key).toContain(t.category);
    expect(TEMPLATES["document.expiring"]!.category).toBe("hr");
  });

  it("substitutes variables", () => {
    expect(renderTemplate("Hello {{name}}, you have {{n}} items", { name: "Ana", n: "3" })).toBe("Hello Ana, you have 3 items");
  });

  it("refuses a variable that was not supplied, instead of printing a blank or the literal braces", () => {
    expect(() => renderTemplate("Hi {{name}}", {})).toThrow(/name/);
  });

  it("does not interpret substituted values as template text", () => {
    expect(renderTemplate("A {{x}} B", { x: "{{y}}" })).toBe("A {{y}} B");
  });

  it("escapes HTML", () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'q'`)).toBe("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;q&#39;");
  });

  it("strips line breaks from anything that becomes a header", () => {
    expect(stripLineBreaks("Hello\r\nBcc: attacker@example.test")).toBe("Hello Bcc: attacker@example.test");
  });

  it("builds a branded HTML email that cannot be hijacked by names or text", () => {
    const html = buildEmailHtml({
      brand: { displayName: `Evil <img src=x onerror=alert(1)>`, primaryColor: "#112233", footerText: "<b>footer</b>" },
      title: "Title <script>",
      body: "Line one\nLine <two>",
    });
    expect(html).toContain("#112233");
    expect(html).not.toMatch(/<script|<img src=x|<b>footer/);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("Line one<br>");
    expect(html).toContain("Line &lt;two&gt;");
  });

  describe("tenant overrides", () => {
    it("accept known variables", () => {
      expect(() => validateOverride("workflow.approved", { subject: "Good news {{requesterName}}", body: "Your {{entityType}} is approved." })).not.toThrow();
    });
    it("refuse a variable the template does not provide", () => {
      expect(() => validateOverride("workflow.approved", { subject: "Hi {{password}}", body: "x" })).toThrowError(expect.objectContaining({ status: 400, code: "invalid_template" }));
    });
    it("refuse an unknown template, an empty subject or body, and oversized text", () => {
      expect(() => validateOverride("nope", { subject: "s", body: "b" })).toThrowError(expect.objectContaining({ status: 404 }));
      expect(() => validateOverride("workflow.approved", { subject: " ", body: "b" })).toThrowError(expect.objectContaining({ status: 400 }));
      expect(() => validateOverride("workflow.approved", { subject: "s", body: "" })).toThrowError(expect.objectContaining({ status: 400 }));
      expect(() => validateOverride("workflow.approved", { subject: "s".repeat(201), body: "b" })).toThrowError(expect.objectContaining({ status: 400 }));
      expect(() => validateOverride("workflow.approved", { subject: "s", body: "b".repeat(5001) })).toThrowError(expect.objectContaining({ status: 400 }));
    });
    it("refuse malformed placeholders", () => {
      expect(() => validateOverride("workflow.approved", { subject: "s {{ }}", body: "b" })).toThrowError(expect.objectContaining({ status: 400 }));
      expect(() => validateOverride("workflow.approved", { subject: "s {{a.b}}", body: "b" })).toThrowError(expect.objectContaining({ status: 400 }));
    });
  });
});
