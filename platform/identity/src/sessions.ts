import { notFound } from "@northgate/validation";
import { type Clock, type Db, type Tx } from "@northgate/platform-db";

export interface SessionView {
  id: string;
  createdAt: Date;
  lastSeenAt: Date | null;
  expiresAt: Date;
  scope: string;
  current: boolean;
}

/** Revokes sessions and every refresh token that belongs to them. Runs in the caller's transaction. */
export async function revokeSessionsInTx(
  tx: Tx,
  where: { sessionId?: string; userId?: string },
  reason: string,
  now: Date,
): Promise<string[]> {
  const rows = await tx.query(
    `UPDATE auth_session SET revoked_at = $3, revoked_reason = $4
      WHERE revoked_at IS NULL AND ($1::uuid IS NULL OR id = $1) AND ($2::uuid IS NULL OR user_id = $2)
      RETURNING id`,
    [where.sessionId ?? null, where.userId ?? null, now, reason],
  );
  const ids = rows.map((r) => r["id"] as string);
  if (ids.length) {
    await tx.query(`UPDATE refresh_token SET revoked_at = $2 WHERE revoked_at IS NULL AND session_id = ANY($1::uuid[])`, [ids, now]);
  }
  return ids;
}

export class SessionService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async list(tenantId: string, userId: string, currentSessionId: string): Promise<SessionView[]> {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT id, created_at, last_seen_at, expires_at, scope FROM auth_session
          WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > $2 ORDER BY created_at`,
        [userId, this.clock.now()],
      ),
    );
    return rows.map((r) => ({
      id: r["id"],
      createdAt: r["created_at"],
      lastSeenAt: r["last_seen_at"],
      expiresAt: r["expires_at"],
      scope: r["scope"],
      current: r["id"] === currentSessionId,
    }));
  }

  /** A user can revoke only their own sessions. Anything else is reported as not found. */
  async revoke(tenantId: string, userId: string, sessionId: string): Promise<void> {
    await this.db.withTenant(tenantId, async (tx) => {
      const own = await tx.query(`SELECT id FROM auth_session WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, [sessionId, userId]);
      if (!own[0]) throw notFound("Session");
      await revokeSessionsInTx(tx, { sessionId }, "user_revoked", this.clock.now());
    });
  }

  async revokeAll(tenantId: string, userId: string): Promise<void> {
    await this.db.withTenant(tenantId, (tx) => revokeSessionsInTx(tx, { userId }, "revoke_all", this.clock.now()));
  }
}
