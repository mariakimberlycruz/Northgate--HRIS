import nodemailer from "nodemailer";

export type EmailProvider = "smtp" | "none";

export interface EmailMessage {
  /** Exactly one plain address. */
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Display name shown as the sender (the tenant's brand). The address itself is fixed by configuration. */
  fromName?: string;
  /** Inline images (the company logo, shown with src="cid:<cid>") when `cid` is given; an ordinary attachment (a payslip PDF) when it is not. */
  attachments?: Array<{ filename: string; content: Uint8Array; contentType: string; cid?: string }>;
}

export interface EmailAdapter {
  send(message: EmailMessage): Promise<void>;
}

/** The slice of a mail transport the adapter needs; lets tests supply a fake. */
export interface MailTransport {
  sendMail(message: Record<string, unknown>): Promise<unknown>;
}

export interface EmailOptions {
  /** e.g. smtp://mailpit:1025 for development, smtps://user:pass@host:465 for a real relay. Never logged. */
  smtpUrl?: string;
  /** Sender address (EMAIL_FROM). */
  from?: string;
  transport?: MailTransport;
  /**
   * A company's own mail server as separate fields (D188), instead of smtpUrl: no secret is ever put in a URL, and connections time out.
   * security: "ssl" = TLS from the start (usually port 465); "starttls" = plain then TLS, required (usually 587); "none" = no TLS (local only).
   */
  smtp?: { host: string; port: number; security: "ssl" | "starttls" | "none"; user?: string; pass?: string };
}

const ADDRESS = /^[^\s@<>,;"'()[\]\\]+@[^\s@<>,;"'()[\]\\]+\.[^\s@<>,;"'()[\]\\]+$/;
const CONTROL = /[\u0000-\u001f\u007f]+/g;

const oneLine = (s: string, max: number): string => s.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * SMTP email. Everything that ends up in a header is cleaned here, whatever the caller passed: line breaks are
 * removed from the subject and sender name, and the recipient must be exactly one plain address. Transport errors are
 * not caught, so the outbox sees them and retries.
 */
export function createEmail(provider: EmailProvider, options: EmailOptions = {}): EmailAdapter {
  if (provider === "none") {
    return {
      async send() {
        throw new Error("Email is not configured (EMAIL_PROVIDER=none).");
      },
    };
  }
  if (!options.smtpUrl && !options.transport && !options.smtp) throw new Error("SMTP_URL is required for the smtp email provider");
  if (!options.from) throw new Error("EMAIL_FROM is required for the smtp email provider");
  const address = options.from;
  const s = options.smtp;
  const transport: MailTransport =
    options.transport ??
    (s
      ? (nodemailer.createTransport({
          host: s.host, port: s.port, secure: s.security === "ssl", requireTLS: s.security === "starttls", ignoreTLS: s.security === "none",
          ...(s.user ? { auth: { user: s.user, pass: s.pass ?? "" } } : {}),
          connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 20_000,
        }) as unknown as MailTransport)
      : (nodemailer.createTransport(options.smtpUrl!) as unknown as MailTransport));

  return {
    async send(m) {
      if (m.to.length > 254 || !ADDRESS.test(m.to)) throw new Error("Invalid recipient: exactly one plain email address is required.");
      const name = m.fromName ? oneLine(m.fromName, 100) : "";
      await transport.sendMail({
        from: name ? { name, address } : address,
        to: m.to,
        subject: oneLine(m.subject, 300),
        text: m.text,
        ...(m.html ? { html: m.html } : {}),
        ...(m.attachments?.length ? { attachments: m.attachments.map((x) => ({ filename: x.filename, content: Buffer.from(x.content), contentType: x.contentType, ...(x.cid ? { cid: x.cid } : { contentDisposition: "attachment" }) })) } : {}),
      });
    },
  };
}
