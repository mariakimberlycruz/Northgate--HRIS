import { createHash } from "node:crypto";
import { isUuid, newId, recordAudit, type Tx } from "@northgate/platform-db";
import { anonymiseEmployee, nameRun, type PrivacyDeps } from "./common.js";
import { queueExportRemovals, type FileRemovalService, type ObjectStore } from "./files.js";
import type { DataClass } from "./holds.js";

// THE ERASURE LEDGER (decision D159). A record of every completed erasure and purge that lives OUTSIDE the main tables, in object storage,
// so that it survives a restore of the database from an earlier backup and can be replayed. Identifiers and timestamps only: an entry never
// holds a name, a number or a value, and verifying an entry refuses any field that is not on the list below.
//
//  - the database holds only the INTENT to write an entry (erasure_ledger_pending), committed in the same transaction as the erasure, so an
//    entry exists to be written if and only if the erasure committed;
//  - the entry is written to object storage after the commit, and retried by the worker until storage accepts it;
//  - each entry names the one before it (prev) and carries a hash of itself, so an altered or missing entry shows;
//  - after a restore, `replay` applies every entry that the restored database does not yet reflect, through the same guarded purge path.

export const LEDGER_CLASSES = ["employee_anonymisation", "outbox", "notifications", "report_exports"] as const satisfies readonly DataClass[];
export type LedgerClass = (typeof LEDGER_CLASSES)[number];
const KINDS = ["anonymise", "purge"] as const;
const FIELDS = ["v", "id", "tenantId", "kind", "dataClass", "ids", "extraIds", "requestId", "purgeRunId", "at", "prev", "sha256"] as const;
const CHUNK = 5000;

export interface LedgerInput {
  kind: (typeof KINDS)[number];
  dataClass: LedgerClass;
  /** Employee ids (anonymise, or the leavers of a retention purge), outbox row ids, or notice ids. */
  ids: string[];
  /** For a notice purge: the ids of the e-mail delivery records removed with them. */
  extraIds: string[];
  requestId: string | null;
  purgeRunId: string;
}
export interface LedgerEntry extends LedgerInput {
  v: 1;
  id: string;
  tenantId: string;
  /** When the erasure or purge was completed (an ISO timestamp). */
  at: string;
  /** The hash of the entry before this one, or empty for the first. */
  prev: string;
  sha256: string;
}

const hashOf = (e: Omit<LedgerEntry, "sha256">): string =>
  createHash("sha256").update(JSON.stringify([e.v, e.id, e.tenantId, e.kind, e.dataClass, e.ids, e.extraIds, e.requestId, e.purgeRunId, e.at, e.prev])).digest("hex");

export function sealEntry(e: Omit<LedgerEntry, "sha256">): LedgerEntry {
  return { ...e, sha256: hashOf(e) };
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const HEX = /^[0-9a-f]{64}$/;

/** Accepts an entry only if it has exactly the permitted fields, each of the permitted shape, and its hash is its own. */
export function verifyEntry(x: unknown): { ok: true; entry: LedgerEntry } | { ok: false; problem: string } {
  if (x === null || typeof x !== "object" || Array.isArray(x)) return { ok: false, problem: "not an entry" };
  const o = x as Record<string, unknown>;
  const keys = Object.keys(o).sort();
  if (keys.join() !== [...FIELDS].sort().join()) return { ok: false, problem: `fields other than identifiers and timestamps (${keys.filter((k) => !(FIELDS as readonly string[]).includes(k)).join(", ") || "a field is missing"})` };
  const uuidList = (v: unknown) => Array.isArray(v) && v.length <= 100_000 && v.every((i) => typeof i === "string" && isUuid(i));
  if (o["v"] !== 1) return { ok: false, problem: "unknown version" };
  if (typeof o["id"] !== "string" || !isUuid(o["id"]) || typeof o["tenantId"] !== "string" || !isUuid(o["tenantId"]) || typeof o["purgeRunId"] !== "string" || !isUuid(o["purgeRunId"])) return { ok: false, problem: "an identifier is not an identifier" };
  if (o["requestId"] !== null && (typeof o["requestId"] !== "string" || !isUuid(o["requestId"]))) return { ok: false, problem: "an identifier is not an identifier" };
  if (!uuidList(o["ids"]) || !uuidList(o["extraIds"])) return { ok: false, problem: "ids are not identifiers" };
  if (!(KINDS as readonly string[]).includes(o["kind"] as string)) return { ok: false, problem: "unknown kind" };
  if (!(LEDGER_CLASSES as readonly string[]).includes(o["dataClass"] as string)) return { ok: false, problem: "unknown data class" };
  if (typeof o["at"] !== "string" || !ISO.test(o["at"]) || Number.isNaN(Date.parse(o["at"]))) return { ok: false, problem: "the time is not a timestamp" };
  if (typeof o["prev"] !== "string" || (o["prev"] !== "" && !HEX.test(o["prev"]))) return { ok: false, problem: "the previous hash is not a hash" };
  if (typeof o["sha256"] !== "string" || !HEX.test(o["sha256"])) return { ok: false, problem: "the hash is not a hash" };
  const entry = o as unknown as LedgerEntry;
  if (hashOf(entry) !== entry.sha256) return { ok: false, problem: "the hash does not match: the entry was changed" };
  return { ok: true, entry };
}

export function ledgerKey(tenantId: string, id: string): string {
  if (!isUuid(tenantId) || !isUuid(id)) throw new Error("A ledger key is made of a company id and an entry id");
  return `ledger/${tenantId}/${id}.json`;
}

/** Counts the places where an entry does not name the one before it (an entry missing, added or moved). */
export function checkChain(entries: LedgerEntry[]): { breaks: number } {
  let breaks = 0;
  let expected = "";
  for (const e of entries) {
    if (e.prev !== expected) breaks++;
    expected = e.sha256;
  }
  return { breaks };
}

export interface ReplayResult {
  entries: number;
  applied: number;
  alreadyApplied: number;
  missing: number;
  invalid: number;
  chainBreaks: number;
  runs: string[];
}

export class ErasureLedger {
  constructor(private readonly d: PrivacyDeps & { store: ObjectStore | null; files: FileRemovalService }) {}

  /** Queues the intent to write an entry. Part of the erasure's or purge's own transaction. */
  static async queue(tx: Tx, tenantId: string, input: LedgerInput, now: Date): Promise<void> {
    const all = [...input.ids];
    do {
      const part = all.splice(0, CHUNK);
      await tx.query(`INSERT INTO erasure_ledger_pending (id, tenant_id, payload, created_at) VALUES ($1,$2,$3,$4)`, [newId(), tenantId, JSON.stringify({ ...input, ids: part, extraIds: all.length === 0 ? input.extraIds : [] }), now]);
    } while (all.length > 0);
  }

  private async lastHash(store: ObjectStore, tenantId: string): Promise<string> {
    const keys = await store.list(`ledger/${tenantId}/`);
    const last = keys[keys.length - 1];
    if (!last) return "";
    try {
      const v = verifyEntry(JSON.parse(Buffer.from(await store.get(last)).toString()));
      return v.ok ? v.entry.sha256 : "";
    } catch {
      return "";
    }
  }

  /** Writes the pending entries of one company to object storage, in order, stopping at the first that fails (it and the rest are retried by the next sweep). */
  async flush(tenantId: string): Promise<{ written: number; failed: number; pending: number }> {
    const store = this.d.store;
    const rows = await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM erasure_ledger_pending WHERE status = 'pending' ORDER BY created_at, id LIMIT 100`));
    const pendingNow = async () => Number((await this.d.db.withTenant(tenantId, (tx) => tx.query(`SELECT count(*)::int AS n FROM erasure_ledger_pending WHERE status = 'pending'`)))[0]!["n"]);
    if (!store || rows.length === 0) return { written: 0, failed: 0, pending: await pendingNow() };
    let written = 0;
    let failed = 0;
    let prev = await this.lastHash(store, tenantId).catch(() => "");
    for (const r of rows) {
      const p = r["payload"] as LedgerInput;
      const entry = sealEntry({ v: 1, id: r["id"], tenantId, kind: p.kind, dataClass: p.dataClass, ids: p.ids, extraIds: p.extraIds, requestId: p.requestId, purgeRunId: p.purgeRunId, at: (r["created_at"] as Date).toISOString(), prev });
      const key = ledgerKey(tenantId, entry.id);
      const now = this.d.clock.now();
      try {
        let sha = entry.sha256;
        try {
          await store.put(key, Buffer.from(JSON.stringify(entry)), "application/json");
        } catch (e) {
          // written already (the process stopped before the database was told): accept what is there if it is a valid entry
          if (!/already exists/i.test(e instanceof Error ? e.message : String(e))) throw e;
          const v = verifyEntry(JSON.parse(Buffer.from(await store.get(key)).toString()));
          if (!v.ok) throw new Error("an entry is already stored under this key but does not verify");
          sha = v.entry.sha256;
        }
        await this.d.db.withTenant(tenantId, (tx) => tx.query(`UPDATE erasure_ledger_pending SET status = 'written', written_at = $2, storage_key = $3, attempts = attempts + 1, last_error = NULL WHERE id = $1`, [r["id"], now, key]));
        prev = sha;
        written++;
      } catch (e) {
        failed++;
        const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300) || "write failed";
        await this.d.db.withTenant(tenantId, (tx) => tx.query(`UPDATE erasure_ledger_pending SET attempts = attempts + 1, last_error = $2 WHERE id = $1`, [r["id"], msg]));
        break;
      }
    }
    return { written, failed, pending: await pendingNow() };
  }

  /** Every entry of a company's ledger, in order, each verified; what does not verify or does not belong is reported, never used. */
  async read(tenantId: string): Promise<{ entries: LedgerEntry[]; invalid: Array<{ key: string; problem: string }>; chainBreaks: number }> {
    const store = this.d.store;
    if (!store) throw new Error("The erasure ledger needs object storage, which is not configured.");
    const keys = await store.list(`ledger/${tenantId}/`);
    const entries: LedgerEntry[] = [];
    const invalid: Array<{ key: string; problem: string }> = [];
    for (const key of keys) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.from(await store.get(key)).toString());
      } catch {
        invalid.push({ key, problem: "not readable as an entry" });
        continue;
      }
      const v = verifyEntry(parsed);
      if (!v.ok) invalid.push({ key, problem: v.problem });
      else if (v.entry.tenantId !== tenantId) invalid.push({ key, problem: "names another company" });
      else if (key !== ledgerKey(tenantId, v.entry.id)) invalid.push({ key, problem: "is not stored where its id says" });
      else entries.push(v.entry);
    }
    entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { entries, invalid, chainBreaks: checkChain(entries).breaks };
  }

  /**
   * After a restore: applies every entry the restored database does not reflect yet, as an execution that names its ledger entry, through the
   * same guarded path as a purge (the database refuses the deletes otherwise). Safe to repeat. A dry replay says what it would do and changes nothing.
   * It never writes to the ledger.
   */
  async replay(tenantId: string, o: { dryRun?: boolean } = {}): Promise<ReplayResult> {
    const { entries, invalid, chainBreaks } = await this.read(tenantId);
    const result: ReplayResult = { entries: entries.length, applied: 0, alreadyApplied: 0, missing: 0, invalid: invalid.length, chainBreaks, runs: [] };
    for (const entry of entries) {
      const state = await this.d.db.withTenant(tenantId, (tx) => this.stateOf(tx, entry));
      result.alreadyApplied += state.already;
      result.missing += state.missing;
      const n = state.todo.length + state.todoExtra.length;
      if (n === 0) continue;
      result.applied += n;
      if (o.dryRun) continue;
      const runId = newId();
      await this.d.db.withTenant(tenantId, async (tx) => {
        const now = this.d.clock.now();
        await tx.query(
          `INSERT INTO purge_run (id, tenant_id, data_class, mode, cutoff, period_text, protected, eligible_count, purged_count, sample_ids, reason, requested_by, approved_by, ledger_entry_id, policy_confirmed, run_at)
           VALUES ($1,$2,$3,'execute',NULL,'replayed from the erasure ledger',false,$4,$4,$5,'Replay of the erasure ledger after a restore',NULL,NULL,$6,false,$7)`,
          [runId, tenantId, entry.dataClass, n, JSON.stringify(state.todo.slice(0, 20)), entry.id, now],
        );
        await nameRun(tx, runId);
        if (entry.dataClass === "employee_anonymisation") for (const id of state.todo) await anonymiseEmployee(tx, id, now, runId);
        else if (entry.dataClass === "report_exports") await queueExportRemovals(tx, runId, state.todo, now);
        else if (entry.dataClass === "outbox") await tx.query(`DELETE FROM outbox WHERE id = ANY($1::uuid[])`, [state.todo]);
        else if (entry.dataClass === "notifications") {
          await tx.query(`DELETE FROM notification_delivery WHERE id = ANY($1::uuid[])`, [state.todoExtra]);
          await tx.query(`DELETE FROM notification WHERE id = ANY($1::uuid[])`, [state.todo]);
        }
        await recordAudit(tx, { tenantId, action: "privacy.ledger_replay", entity: "purge_run", entityId: runId, actorUserId: null, after: { entryId: entry.id, dataClass: entry.dataClass, applied: n }, occurredAt: now });
      });
      result.runs.push(runId);
      // the stored files of anyone just erased again: the removal is queued with the anonymisation and worked off now
      if (entry.dataClass === "employee_anonymisation" || entry.dataClass === "report_exports") await this.d.files.process(tenantId, { runId });
    }
    return result;
  }

  async replayAll(o: { dryRun?: boolean; tenantIds?: string[] } = {}): Promise<ReplayResult & { tenants: number }> {
    const rows = await this.d.db.withWorker((tx) => tx.query(`SELECT id FROM tenant WHERE status = 'active' AND kind = 'customer' AND deleted_at IS NULL ORDER BY id`));
    const tenants = rows.map((r) => r["id"] as string).filter((id) => !o.tenantIds || o.tenantIds.includes(id));
    const total: ReplayResult & { tenants: number } = { tenants: tenants.length, entries: 0, applied: 0, alreadyApplied: 0, missing: 0, invalid: 0, chainBreaks: 0, runs: [] };
    for (const t of tenants) {
      const r = await this.replay(t, o.dryRun ? { dryRun: true } : {});
      total.entries += r.entries;
      total.applied += r.applied;
      total.alreadyApplied += r.alreadyApplied;
      total.missing += r.missing;
      total.invalid += r.invalid;
      total.chainBreaks += r.chainBreaks;
      total.runs.push(...r.runs);
    }
    return total;
  }

  /** What of an entry the database already reflects. */
  private async stateOf(tx: Tx, e: LedgerEntry): Promise<{ todo: string[]; todoExtra: string[]; already: number; missing: number }> {
    if (e.dataClass === "employee_anonymisation") {
      const rows = await tx.query(`SELECT id, erased_at FROM employee WHERE id = ANY($1::uuid[])`, [e.ids]);
      const todo = rows.filter((r) => r["erased_at"] === null).map((r) => r["id"] as string);
      return { todo, todoExtra: [], already: rows.length - todo.length, missing: e.ids.length - rows.length };
    }
    if (e.dataClass === "outbox") {
      const todo = (await tx.query(`SELECT id FROM outbox WHERE id = ANY($1::uuid[])`, [e.ids])).map((r) => r["id"] as string);
      return { todo, todoExtra: [], already: e.ids.length - todo.length, missing: 0 };
    }
    if (e.dataClass === "report_exports") {
      const todo = (
        await tx.query(
          `SELECT x.id FROM report_export x WHERE x.id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM stored_file_removal r WHERE r.file_kind = 'report_export' AND r.source_id = x.id AND r.status = 'removed')`,
          [e.ids],
        )
      ).map((r) => r["id"] as string);
      return { todo, todoExtra: [], already: e.ids.length - todo.length, missing: 0 };
    }
    const todo = (await tx.query(`SELECT id FROM notification WHERE id = ANY($1::uuid[])`, [e.ids])).map((r) => r["id"] as string);
    const todoExtra = (await tx.query(`SELECT id FROM notification_delivery WHERE id = ANY($1::uuid[])`, [e.extraIds])).map((r) => r["id"] as string);
    return { todo, todoExtra, already: e.ids.length + e.extraIds.length - todo.length - todoExtra.length, missing: 0 };
  }
}
