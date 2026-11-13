import { DomainError } from "@northgate/validation";

/** What the mailer needs of the e-mail adapter (structural: the adapters package is not a dependency of this one). */
export interface MailSender {
  send(message: { to: string; subject: string; text: string; fromName?: string }): Promise<void>;
}

export type InvitationKind = "invitation" | "password_reset";

/**
 * Sends the one-time link that lets a person set their password: for a new user, for a new company's owner, and after an administrator
 * resets a password (decision D162, closing D41). The link is the secret: it goes to the person by e-mail and is NOT returned by any API
 * call, written to any log or stored anywhere (the system keeps only a hash of it). A send that fails does not throw: the caller says the
 * mail did not go, and an administrator sends the invitation again.
 */
export class InvitationMailer {
  constructor(
    private readonly sender: MailSender | null,
    private readonly webBaseUrl: string,
  ) {}

  get available(): boolean {
    return this.sender !== null;
  }

  /** Checked before anything is created, so that "nobody could be told" never leaves a person invited with a link nobody has. */
  assertAvailable(): void {
    if (!this.sender) throw new DomainError(503, "email_not_configured", "Invitations are sent by e-mail and the e-mail provider is not configured. Set it up first (EMAIL_PROVIDER and SMTP_URL).");
  }

  link(slug: string, token: string): string {
    return `${this.webBaseUrl.replace(/\/+$/, "")}/#/activate?company=${encodeURIComponent(slug)}&token=${encodeURIComponent(token)}`;
  }

  async send(o: { kind: InvitationKind; to: string; displayName: string; companyName: string; slug: string; token: string; ttlDays: number }): Promise<boolean> {
    if (!this.sender) return false;
    const link = this.link(o.slug, o.token);
    const text =
      o.kind === "invitation"
        ? `Hello ${o.displayName},\n\nYou have been invited to ${o.companyName} on Northgate HRIS.\n\nTo set your password and sign in, open this link. It works once and expires in ${o.ttlDays} days:\n\n${link}\n\nIf you were not expecting this invitation, ignore this message: nothing happens until the link is used.\n`
        : `Hello ${o.displayName},\n\nAn administrator of ${o.companyName} has reset your Northgate HRIS password. Your old password no longer works and you have been signed out everywhere.\n\nTo choose a new password, open this link. It works once and expires in ${o.ttlDays} days:\n\n${link}\n\nIf you did not expect this, tell your administrator.\n`;
    try {
      await this.sender.send({
        to: o.to,
        subject: o.kind === "invitation" ? `You are invited to ${o.companyName} on Northgate HRIS` : `Reset your Northgate HRIS password (${o.companyName})`,
        text,
        fromName: o.companyName,
      });
      return true;
    } catch {
      return false;
    }
  }
}
