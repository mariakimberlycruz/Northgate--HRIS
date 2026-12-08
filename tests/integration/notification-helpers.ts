import { OutboxService } from "@northgate/platform-jobs";
import { NotificationService } from "@northgate/platform-notifications";
import type { EmailAdapter, EmailMessage } from "@northgate/platform-adapters";
import type { TestContext, TestTenant } from "./harness";

/** Records what would have been sent; can be switched to fail like a provider outage. */
export class FakeEmail implements EmailAdapter {
  readonly sent: EmailMessage[] = [];
  failing = false;
  async send(m: EmailMessage): Promise<void> {
    if (this.failing) throw new Error("smtp connection refused");
    this.sent.push(m);
  }
  to(address: string): EmailMessage[] {
    return this.sent.filter((m) => m.to.toLowerCase() === address.toLowerCase());
  }
}

/** A notification service and outbox dispatcher confined to one tenant, so parallel test files never see each other's mail. */
export function newNotifier(ctx: TestContext, t: TestTenant, email: EmailAdapter | null = new FakeEmail(), opts: ConstructorParameters<typeof NotificationService>[4] = {}) {
  const outbox = new OutboxService(ctx.services.db, ctx.clock, { tenantId: t.tenantId });
  const svc = new NotificationService(ctx.services.db, ctx.clock, outbox, email, opts);
  svc.register(outbox);
  return { outbox, svc, email };
}

/** Dispatches until nothing is due. */
export async function drain(outbox: OutboxService, rounds = 10): Promise<number> {
  let total = 0;
  for (let i = 0; i < rounds; i++) {
    const r = await outbox.dispatchBatch();
    total += r.claimed;
    if (r.claimed === 0) break;
  }
  return total;
}

export function setTime(ctx: TestContext, iso: string): void {
  ctx.clock.advance(new Date(iso).getTime() - ctx.clock.now().getTime());
}

export const MINUTE = 60_000;
