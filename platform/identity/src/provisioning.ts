import { recordSecurityEvent, type Clock, type Db } from "@northgate/platform-db";
import type { KmsAdapter } from "@northgate/platform-adapters";
import { createTenantDataKey, type TenantKind, type TenantService } from "@northgate/platform-tenant";
import { seedRoles } from "./roles.js";
import type { UserService } from "./users.js";

export interface ProvisionInput {
  name: string;
  slug: string;
  seatLimit: number;
  ownerEmail: string;
  ownerName: string;
  kind?: TenantKind;
  /** Only the demo seed sets this (D166): the company is marked as the demo company for good. */
  demo?: boolean;
}

/**
 * Creates a tenant end to end: tenant row (platform role), then, inside the new tenant's own context, its data key,
 * system roles and first owner invitation, then activates it. A failure part-way abandons the tenant to free the slug.
 */
export class ProvisioningService {
  constructor(
    private readonly db: Db,
    private readonly tenants: TenantService,
    private readonly users: UserService,
    private readonly kms: KmsAdapter,
    private readonly clock: Clock,
  ) {}

  async provisionTenant(input: ProvisionInput, actorUserId?: string): Promise<{ tenantId: string; inviteToken: string }> {
    const kind = input.kind ?? "customer";
    const tenantId = await this.tenants.create({ name: input.name, slug: input.slug, seatLimit: input.seatLimit, kind, ...(input.demo ? { demo: true } : {}) });
    try {
      const { inviteToken } = await this.db.withTenant(tenantId, async (tx) => {
        await createTenantDataKey(tx, this.kms, tenantId);
        await seedRoles(tx, tenantId, kind);
        // the 201 file's starting catalogue of document types (D269), unconfirmed by counsel; the company edits it from there
        await tx.query(`SELECT seed_document_types_201($1)`, [tenantId]);
        // and which roles may open which category of 201 document (D269, Slice 3)
        await tx.query(`SELECT seed_document_category_access_201($1)`, [tenantId]);
        const invite = await this.users.inviteInTx(tx, tenantId, {
          email: input.ownerEmail,
          displayName: input.ownerName,
          roleKeys: [kind === "platform" ? "platform_super_admin" : "owner"],
        });
        await recordSecurityEvent(tx, {
          tenantId, eventType: "tenant.provisioned", occurredAt: this.clock.now(), actorUserId: actorUserId ?? null,
          entity: "tenant", entityId: tenantId, details: { kind, seatLimit: input.seatLimit },
        });
        return invite;
      });
      await this.tenants.setStatus(tenantId, "active");
      return { tenantId, inviteToken };
    } catch (err) {
      await this.tenants.abandon(tenantId).catch(() => undefined);
      throw err;
    }
  }

  /** Creates the vendor's own platform tenant and its first Super Admin. Idempotency is the caller's concern. */
  async bootstrapPlatform(input: { slug: string; adminEmail: string; adminName: string; demo?: boolean }): Promise<{ tenantId: string; inviteToken: string }> {
    return this.provisionTenant({
      name: "Platform",
      slug: input.slug,
      seatLimit: 0,
      ownerEmail: input.adminEmail,
      ownerName: input.adminName,
      kind: "platform",
      ...(input.demo ? { demo: true } : {}),
    });
  }
}
