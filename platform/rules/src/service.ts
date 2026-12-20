import { z } from "zod";
import { isUuid, newId, recordAudit, type Clock, type Db, type Tx } from "@northgate/platform-db";
import { authorize, type Principal } from "@northgate/platform-identity";
import { DomainError, forbidden, notFound } from "@northgate/validation";
import { runExamples, runRule, validateRuleBody, type RuleBody } from "./body.js";
import { ExpressionError } from "./expression.js";

type Row = Record<string, any>;

export const RULE_TYPES = ["leave_accrual", "attendance", "overtime", "night_differential", "holiday_pay", "contribution_table", "tax_table", "rounding", "other"] as const;
const KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s: unknown): s is string => typeof s === "string" && ISO.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const fail = (status: number, code: string, message: string, details?: unknown) => new DomainError(status, code, message, details);

export interface SetView {
  id: string;
  key: string;
  ruleType: string;
  origin: "platform_pack" | "tenant_policy";
  countryCode: string | null;
  packKey: string | null;
  name: string;
}
export interface VersionView {
  id: string;
  ruleSetId: string;
  key: string;
  ruleType: string;
  origin: "platform_pack" | "tenant_policy";
  version: number;
  status: "draft" | "published" | "retired";
  effectiveFrom: string;
  sourceRef: string | null;
  packVersion: string | null;
  verification: "unverified" | "verified";
  verifiedBy: string | null;
  verifiedAt: string | null;
  /** The rule's expression, so anyone looking at a figure can see how it was worked out. */
  formula: string;
  body: RuleBody;
  createdBy: string | null;
  publishedBy: string | null;
}

/** What a computation keeps as evidence (BRS AC-19): which version, which formula, which inputs. Plain data, exact decimals. */
export interface Evaluation {
  ruleKey: string;
  ruleVersionId: string;
  version: number;
  effectiveFrom: string;
  formulaRef: string;
  formula: string;
  inputs: Record<string, string | boolean>;
  parameters: Record<string, string | boolean>;
  tablesUsed: string[];
  value: string | boolean;
  origin: "platform_pack" | "tenant_policy";
  verification: "unverified" | "verified";
  sourceRef: string | null;
}

const VERSION_SQL = `SELECT v.*, to_char(v.effective_from,'YYYY-MM-DD') AS eff_s, s.key, s.rule_type, s.origin, s.pack_key, s.name AS set_name
                       FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id AND s.tenant_id = v.tenant_id`;

const versionView = (r: Row): VersionView => ({
  id: r["id"], ruleSetId: r["rule_set_id"], key: r["key"], ruleType: r["rule_type"], origin: r["origin"], version: r["version"], status: r["status"],
  effectiveFrom: r["eff_s"], sourceRef: r["source_ref"], packVersion: r["pack_version"], verification: r["verification"], verifiedBy: r["verified_by"],
  verifiedAt: r["verified_at"] ? (r["verified_at"] as Date).toISOString() : null, formula: r["body"]["expression"], body: r["body"], createdBy: r["created_by"], publishedBy: r["published_by"],
});
const setView = (r: Row): SetView => ({
  id: r["id"], key: r["key"], ruleType: r["rule_type"], origin: r["origin"], countryCode: r["country_code"], packKey: r["pack_key"], name: r["name"],
});

const setInput = z.object({ key: z.string(), ruleType: z.enum(RULE_TYPES), name: z.string().trim().min(1).max(200) }).strict();

/**
 * Rules as data (BRS C6). Tenants write their own policy rules (policy.*); statutory rules are installed from a country pack
 * by the platform and are read-only to tenants. Every version is a draft, then published by a second person after its own
 * examples pass, then immutable. Computations name the exact version they used, so nothing is silently recomputed.
 */
/** The document paths a source reference cites (after inputs/), for the uploaded-source check (D337). Same reading as the documents module. */
const citedPathsOf = (sourceRef: string): string[] => {
  const out: string[] = [];
  for (const part of String(sourceRef ?? "").split(" ;; ")) {
    const m = /^inputs\/([A-Za-z0-9._/-]{3,200}) \|/.exec(part.trim());
    if (m && !out.includes(m[1]!)) out.push(m[1]!);
  }
  return out;
};

export interface RuleOptions {
  /**
   * D336: the operator lets a company's own payroll head (role payroll_rule_signoff, permission rules.signoff) sign off statutory rules.
   * For a deployment in the client's own cloud. Off by default: on the shared service only the vendor's payroll specialist verifies.
   */
  clientSignoff?: boolean;
}

export class RuleCore {
  constructor(
    protected readonly db: Db,
    protected readonly clock: Clock,
    protected readonly options: RuleOptions = {},
  ) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Authorisation
  // ---------------------------------------------------------------------------------------------------------------

  protected need(p: Principal, permission: string, tenantId: string): void {
    if (!authorize(p, permission, { tenantId }).allowed) throw forbidden();
  }
  async assertPlatform(tenantId: string, p: Principal): Promise<void> {
    if (!this.isPlatform(p, tenantId)) throw forbidden("Only the platform can do this.");
  }
  protected isPlatform(p: Principal, tenantId: string): boolean {
    return authorize(p, "platform.tenant.manage", { tenantId }).allowed;
  }
  /** Tenant policy rules follow the tenant's permissions; statutory rules belong to the platform. */
  private mayWrite(p: Principal, tenantId: string, origin: string, permission: "rules.manage" | "rules.publish"): void {
    if (origin === "platform_pack") {
      if (!this.isPlatform(p, tenantId)) throw forbidden("Statutory rules can only be changed by the platform.");
    } else this.need(p, permission, tenantId);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Rules
  // ---------------------------------------------------------------------------------------------------------------

  async createSet(tenantId: string, principal: Principal, input: unknown): Promise<SetView> {
    this.need(principal, "rules.manage", tenantId);
    const r = setInput.safeParse(input);
    if (!r.success) throw fail(400, "validation_error", `Invalid request: ${r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
    const d = r.data;
    if (!KEY.test(d.key) || d.key.length > 80 || !d.key.startsWith("policy.")) {
      throw fail(400, "invalid_key", "A rule key looks like policy.my_rule: lowercase, starting with policy. (the other namespaces belong to country packs).");
    }
    return this.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM rule_set WHERE key = $1`, [d.key])).length > 0) throw fail(409, "duplicate_key", "A rule with that key already exists.");
      const id = newId();
      const [row] = await tx.query(
        `INSERT INTO rule_set (id, tenant_id, key, rule_type, origin, name, created_by) VALUES ($1,$2,$3,$4,'tenant_policy',$5,$6) RETURNING *`,
        [id, tenantId, d.key, d.ruleType, d.name, principal.userId],
      );
      await recordAudit(tx, { tenantId, action: "rule_set.create", entity: "rule_set", entityId: id, actorUserId: principal.userId, after: { key: d.key, ruleType: d.ruleType }, occurredAt: this.clock.now() });
      return setView(row!);
    });
  }

  async listSets(tenantId: string, principal: Principal): Promise<SetView[]> {
    this.need(principal, "rules.read", tenantId);
    const rows = await this.db.withTenant(tenantId, (tx) => tx.query(`SELECT * FROM rule_set WHERE deleted_at IS NULL ORDER BY key`));
    return rows.map(setView);
  }

  async getSet(tenantId: string, principal: Principal, id: string): Promise<SetView & { versions: Array<Omit<VersionView, "body">> }> {
    if (!isUuid(id)) throw notFound("Rule");
    return this.db.withTenant(tenantId, async (tx) => {
      const [s] = await tx.query(`SELECT * FROM rule_set WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!s) throw notFound("Rule");
      this.need(principal, "rules.read", tenantId);
      const rows = await tx.query(`${VERSION_SQL} WHERE v.rule_set_id = $1 AND v.deleted_at IS NULL ORDER BY v.version DESC`, [id]);
      return { ...setView(s), versions: rows.map((r) => { const v: Partial<VersionView> = versionView(r); delete v.body; return v as Omit<VersionView, "body">; }) };
    });
  }

  private async loadVersion(tx: Tx, id: string, forUpdate = false): Promise<Row> {
    if (!isUuid(id)) throw notFound("Rule version");
    const [r] = await tx.query(`${VERSION_SQL} WHERE v.id = $1 AND v.deleted_at IS NULL ${forUpdate ? "FOR UPDATE OF v" : ""}`, [id]);
    if (!r) throw notFound("Rule version");
    return r;
  }

  async getVersion(tenantId: string, principal: Principal, id: string): Promise<VersionView> {
    return this.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadVersion(tx, id);
      this.need(principal, "rules.read", tenantId);
      return versionView(r);
    });
  }

  async createVersion(tenantId: string, principal: Principal, setId: string, input: { effectiveFrom?: unknown; body?: unknown; sourceRef?: unknown }): Promise<VersionView> {
    if (!isUuid(setId)) throw notFound("Rule");
    return this.db.withTenant(tenantId, async (tx) => {
      const [s] = await tx.query(`SELECT * FROM rule_set WHERE id = $1 AND deleted_at IS NULL`, [setId]);
      if (!s) throw notFound("Rule");
      this.mayWrite(principal, tenantId, s["origin"], "rules.manage");
      const v = this.checkVersionInput(input, s["origin"] === "platform_pack");
      return this.insertVersion(tx, tenantId, principal.userId, s, v, null);
    });
  }

  /** The shape of a new version: a real date, a valid body and (for statutory rules) a citation. */
  protected checkVersionInput(input: { effectiveFrom?: unknown; body?: unknown; sourceRef?: unknown }, statutory: boolean): { effectiveFrom: string; body: RuleBody; sourceRef: string | null } {
    if (!isDate(input.effectiveFrom)) throw fail(400, "validation_error", "Invalid request: effectiveFrom must be a real date like 2025-06-01.");
    let sourceRef: string | null = null;
    if (input.sourceRef !== undefined && input.sourceRef !== null) {
      if (typeof input.sourceRef !== "string" || input.sourceRef.length > 500) throw fail(400, "validation_error", "Invalid request: sourceRef must be text of at most 500 characters.");
      sourceRef = input.sourceRef.trim() || null;
    }
    if (statutory && !sourceRef) throw fail(400, "source_required", "A statutory rule must cite the official issuance it comes from (sourceRef).");
    return { effectiveFrom: input.effectiveFrom, body: validateRuleBody(input.body), sourceRef };
  }

  protected async insertVersion(tx: Tx, tenantId: string, actor: string | null, set: Row, v: { effectiveFrom: string; body: RuleBody; sourceRef: string | null }, packVersion: string | null): Promise<VersionView> {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 21))`, [`rule:${set["id"]}`]);
    const [n] = await tx.query(`SELECT COALESCE(max(version), 0) + 1 AS n FROM rule_version WHERE rule_set_id = $1`, [set["id"]]);
    const id = newId();
    await tx.query(
      `INSERT INTO rule_version (id, tenant_id, rule_set_id, version, status, effective_from, body, source_ref, pack_version, created_by)
       VALUES ($1,$2,$3,$4,'draft',$5::date,$6,$7,$8,$9)`,
      [id, tenantId, set["id"], n!["n"], v.effectiveFrom, JSON.stringify(v.body), v.sourceRef, packVersion, actor],
    );
    await recordAudit(tx, {
      tenantId, action: "rule_version.create", entity: "rule_version", entityId: id, actorUserId: actor,
      after: { key: set["key"], version: Number(n!["n"]), effectiveFrom: v.effectiveFrom, ...(packVersion ? { packVersion } : {}) }, occurredAt: this.clock.now(),
    });
    return versionView(await this.loadVersion(tx, id));
  }

  async updateDraft(tenantId: string, principal: Principal, versionId: string, patch: { effectiveFrom?: unknown; body?: unknown; sourceRef?: unknown }): Promise<VersionView> {
    return this.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadVersion(tx, versionId, true);
      this.mayWrite(principal, tenantId, r["origin"], "rules.manage");
      if (r["status"] !== "draft") throw fail(409, "version_not_draft", "Only a draft can be edited. Create a new version instead.");
      if (patch.effectiveFrom === undefined && patch.body === undefined && patch.sourceRef === undefined) throw fail(400, "validation_error", "Invalid request: nothing to change.");
      const merged = this.checkVersionInput(
        { effectiveFrom: patch.effectiveFrom ?? r["eff_s"], body: patch.body ?? r["body"], sourceRef: patch.sourceRef === undefined ? r["source_ref"] : patch.sourceRef },
        r["origin"] === "platform_pack",
      );
      await tx.query(`UPDATE rule_version SET effective_from = $2::date, body = $3, source_ref = $4, updated_by = $5 WHERE id = $1`, [versionId, merged.effectiveFrom, JSON.stringify(merged.body), merged.sourceRef, principal.userId]);
      await recordAudit(tx, { tenantId, action: "rule_version.update", entity: "rule_version", entityId: versionId, actorUserId: principal.userId, after: { key: r["key"], version: r["version"] }, occurredAt: this.clock.now() });
      return versionView(await this.loadVersion(tx, versionId));
    });
  }

  /** Publishes a draft: by someone other than its author, after its own examples pass. */
  protected async publishIn(tx: Tx, tenantId: string, principal: Principal, r: Row): Promise<void> {
    if (r["created_by"] && r["created_by"] === principal.userId) throw fail(403, "second_person_required", "A rule must be published by someone other than the person who wrote it.");
    if (r["status"] !== "draft") throw fail(409, "version_not_draft", "Only a draft can be published.");
    if (r["origin"] === "platform_pack" && !String(r["source_ref"] ?? "").trim()) throw fail(400, "source_required", "A statutory rule must cite its source before it can be published.");
    const body = validateRuleBody(r["body"]);
    const failures = runExamples(body);
    if (failures.length > 0) {
      const f = failures[0]!;
      throw fail(422, "example_failed", `Example "${f.name}" ${f.error ? `could not run: ${f.error}` : `gave ${String(f.actual)}, expected ${String(f.expected)}`}.`, { key: r["key"], failures: failures.map((x) => x.name) });
    }
    if ((await tx.query(`SELECT 1 FROM rule_version WHERE rule_set_id = $1 AND effective_from = $2::date AND status = 'published'`, [r["rule_set_id"], r["eff_s"]])).length > 0) {
      throw fail(409, "duplicate_effective_from", "Another published version of this rule already starts on that day.");
    }
    await tx.query(`UPDATE rule_version SET status = 'published', published_by = $2, published_at = $3, updated_by = $2 WHERE id = $1`, [r["id"], principal.userId, this.clock.now()]);
    await recordAudit(tx, { tenantId, action: "rule_version.publish", entity: "rule_version", entityId: r["id"], actorUserId: principal.userId, after: { key: r["key"], version: r["version"], effectiveFrom: r["eff_s"] }, occurredAt: this.clock.now() });
  }

  async publishOne(tenantId: string, principal: Principal, versionId: string): Promise<VersionView> {
    return this.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadVersion(tx, versionId, true);
      this.mayWrite(principal, tenantId, r["origin"], "rules.publish");
      await this.publishIn(tx, tenantId, principal, r);
      return versionView(await this.loadVersion(tx, versionId));
    });
  }

  async retire(tenantId: string, principal: Principal, versionId: string): Promise<VersionView> {
    return this.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadVersion(tx, versionId, true);
      this.mayWrite(principal, tenantId, r["origin"], "rules.publish");
      if (r["status"] !== "published") throw fail(409, "version_not_published", "Only a published version can be retired.");
      await tx.query(`UPDATE rule_version SET status = 'retired', retired_by = $2, retired_at = $3, updated_by = $2 WHERE id = $1`, [versionId, principal.userId, this.clock.now()]);
      await recordAudit(tx, { tenantId, action: "rule_version.retire", entity: "rule_version", entityId: versionId, actorUserId: principal.userId, after: { key: r["key"], version: r["version"] }, occurredAt: this.clock.now() });
      return versionView(await this.loadVersion(tx, versionId));
    });
  }

  /**
   * Verification of a statutory rule by the vendor's payroll specialist (A8), or, where the operator switched client sign-off on (D336), by
   * the company's own payroll head. Anyone else, including the author, is refused.
   */
  async verify(tenantId: string, principal: Principal, versionId: string, input: { note?: unknown }): Promise<VersionView> {
    return this.db.withTenant(tenantId, async (tx) => {
      const r = await this.loadVersion(tx, versionId, true);
      const specialist = authorize(principal, "rules.verify", { tenantId }).allowed;
      const client = !specialist && this.options.clientSignoff === true && authorize(principal, "rules.signoff", { tenantId }).allowed;
      if (!specialist && !client) throw forbidden("Only a payroll specialist can verify statutory rules.");
      const note = typeof input.note === "string" ? input.note.trim() : "";
      if (note.length === 0 || note.length > 500) throw fail(400, "validation_error", "Invalid request: a verification note (up to 500 characters) is required.");
      if (r["origin"] !== "platform_pack") throw fail(400, "not_statutory", "Only statutory rules are verified; a tenant's own policy rules are the tenant's responsibility.");
      if (r["created_by"] === principal.userId) throw fail(403, "second_person_required", "A rule cannot be verified by the person who wrote it.");
      // D337: a company signs off only against the official document itself, uploaded in the system for every path the rule cites
      if (client) {
        const paths = citedPathsOf(r["source_ref"]);
        const have = paths.length === 0 ? [] : (await tx.query(`SELECT cited_path FROM rule_source_document WHERE replaced_at IS NULL AND cited_path = ANY($1::text[])`, [paths])).map((x) => x["cited_path"] as string);
        const missing = paths.filter((x) => !have.includes(x));
        if (missing.length > 0) throw fail(409, "source_missing", `Upload the official document first: ${missing.map((x) => `inputs/${x}`).join(", ")}.`, { missing });
      }
      await tx.query(`UPDATE rule_version SET verification = 'verified', verified_by = $2, verified_at = $3, verification_note = $4, updated_by = $2 WHERE id = $1`, [versionId, principal.userId, this.clock.now(), note]);
      await recordAudit(tx, { tenantId, action: "rule_version.verify", entity: "rule_version", entityId: versionId, actorUserId: principal.userId, after: { key: r["key"], version: r["version"], by: client ? "client_signoff" : "payroll_specialist" }, reason: note, occurredAt: this.clock.now() });
      return versionView(await this.loadVersion(tx, versionId));
    });
  }

  /**
   * The statutory rules in force for this company, for the sign-off screen (D336): every published Country Pack version with its source,
   * and whether it is verified, by whom and when. Readable with rules.read or rules.signoff.
   */
  async signoffList(tenantId: string, principal: Principal): Promise<{ enabled: boolean; canSignOff: boolean; canUpload: boolean; versions: Array<Record<string, unknown>> }> {
    const may = (perm: string) => authorize(principal, perm, { tenantId }).allowed;
    if (!may("rules.signoff") && !may("rules.read")) throw forbidden();
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx.query(
        `SELECT v.id, s.key, s.name, v.version, to_char(v.effective_from,'YYYY-MM-DD') AS eff, v.verification, v.source_ref, v.verified_at, v.verification_note, v.pack_version
           FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id
          WHERE s.origin = 'platform_pack' AND s.deleted_at IS NULL AND v.deleted_at IS NULL AND v.status = 'published'
          ORDER BY s.key, v.effective_from`,
      ),
    );
    const enabled = this.options.clientSignoff === true;
    // D337: the uploaded official document, if any, for each path a version cites
    const docs = await this.db.withTenant(tenantId, (tx) => tx.query(`SELECT id, cited_path, original_name, size_bytes, sha256, created_at FROM rule_source_document WHERE replaced_at IS NULL`));
    const docOf = new Map(docs.map((d) => [d["cited_path"] as string, { id: d["id"], fileName: d["original_name"], sizeBytes: Number(d["size_bytes"]), sha256: d["sha256"], uploadedAt: (d["created_at"] as Date).toISOString() }]));
    return {
      enabled,
      canSignOff: enabled && may("rules.signoff"),
      canUpload: may("rules.signoff") || may("rules.manage"),
      versions: rows.map((r) => ({
        id: r["id"], key: r["key"], name: r["name"], version: r["version"], effectiveFrom: r["eff"], verification: r["verification"], sourceRef: r["source_ref"],
        verifiedAt: r["verified_at"] ? (r["verified_at"] as Date).toISOString() : null, verificationNote: r["verification_note"] ?? null, packVersion: r["pack_version"] ?? null,
        sources: citedPathsOf(r["source_ref"]).map((path) => ({ path, document: docOf.get(path) ?? null })),
      })),
    };
  }

  /** Whether this deployment lets a company sign off its own statutory rules (D336), for the screens. */
  clientSignoffEnabled(): boolean {
    return this.options.clientSignoff === true;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Resolving and evaluating: the engine other modules call
  // ---------------------------------------------------------------------------------------------------------------

  private async production(tx: Tx, tenantId: string, explicit: boolean | undefined): Promise<boolean> {
    if (explicit !== undefined) return explicit;
    const [t] = await tx.query(`SELECT production_mode FROM tenant WHERE id = $1`, [tenantId]);
    return Boolean(t?.["production_mode"]);
  }

  /** The published version in force on a date: the one with the latest start on or before it. Never a draft, never a retired one. */
  private async resolveIn(tx: Tx, tenantId: string, key: string, asOf: string, production?: boolean): Promise<Row> {
    if (!isDate(asOf)) throw fail(400, "validation_error", "The date must be a real date like 2025-06-01.");
    const [s] = await tx.query(`SELECT id FROM rule_set WHERE key = $1 AND deleted_at IS NULL`, [key]);
    if (!s) throw fail(404, "rule_not_found", `There is no rule "${key}".`);
    const [r] = await tx.query(
      `${VERSION_SQL} WHERE v.rule_set_id = $1 AND v.status = 'published' AND v.effective_from <= $2::date AND v.deleted_at IS NULL ORDER BY v.effective_from DESC LIMIT 1`,
      [s["id"], asOf],
    );
    if (!r) throw fail(404, "no_effective_version", `Rule "${key}" has no published version in force on ${asOf}.`);
    await this.checkProduction(tx, tenantId, r, production);
    return r;
  }

  private async checkProduction(tx: Tx, tenantId: string, r: Row, production?: boolean): Promise<void> {
    if (r["origin"] === "platform_pack" && r["verification"] !== "verified" && (await this.production(tx, tenantId, production))) {
      throw fail(409, "unverified_rule", `Rule "${r["key"]}" version ${r["version"]} has not been verified by a payroll specialist, so it cannot be used in production.`, { ruleKey: r["key"], version: r["version"] });
    }
  }

  async resolve(tenantId: string, key: string, asOf: string, opts: { production?: boolean } = {}): Promise<VersionView> {
    return this.db.withTenant(tenantId, async (tx) => versionView(await this.resolveIn(tx, tenantId, key, asOf, opts.production)));
  }

  /**
   * Runs a rule as of a date, or pinned to a version. The result names the exact version and formula used. A rule that
   * cannot run is a 422 that names the rule and version, so one employee's failure can be recorded without stopping the run.
   */
  async evaluate(
    tenantId: string,
    key: string,
    asOf: string,
    variables: Record<string, unknown>,
    opts: { versionId?: string; production?: boolean } = {},
  ): Promise<Evaluation> {
    return this.db.withTenant(tenantId, async (tx) => {
      let r: Row;
      if (opts.versionId) {
        r = await this.loadVersion(tx, opts.versionId);
        if (r["key"] !== key) throw notFound("Rule version");
        if (r["status"] === "draft") throw fail(409, "version_not_published", "A draft cannot be used to compute anything.");
        await this.checkProduction(tx, tenantId, r, opts.production);
      } else {
        r = await this.resolveIn(tx, tenantId, key, asOf, opts.production);
      }
      const body = r["body"] as RuleBody;
      let result;
      try {
        result = runRule(body, variables);
      } catch (e) {
        if (e instanceof ExpressionError) throw fail(422, "rule_error", `Rule "${key}" could not be worked out: ${e.message}`, { ruleKey: key, ruleVersionId: r["id"], version: r["version"] });
        throw e;
      }
      const inputs: Record<string, string | boolean> = {};
      for (const v of body.variables) {
        const x = variables[v.name];
        inputs[v.name] = typeof x === "number" ? String(x) : (x as string | boolean);
      }
      return {
        ruleKey: key, ruleVersionId: r["id"], version: r["version"], effectiveFrom: r["eff_s"], formulaRef: `${key}@v${r["version"]}`, formula: body.expression,
        inputs, parameters: { ...(body.parameters ?? {}) } as Record<string, string | boolean>, tablesUsed: result.tablesUsed, value: result.value,
        origin: r["origin"], verification: r["verification"], sourceRef: r["source_ref"],
      };
    });
  }

  /** The same, for a person: needs rules.read. */
  async evaluateAs(tenantId: string, principal: Principal, input: { key?: unknown; asOf?: unknown; variables?: unknown; versionId?: unknown }): Promise<Evaluation> {
    this.need(principal, "rules.read", tenantId);
    if (typeof input.key !== "string" || typeof input.asOf !== "string" || (input.variables !== undefined && (typeof input.variables !== "object" || input.variables === null || Array.isArray(input.variables)))) {
      throw fail(400, "validation_error", "Invalid request: key and asOf are text, variables is an object.");
    }
    if (input.versionId !== undefined && typeof input.versionId !== "string") throw fail(400, "validation_error", "Invalid request: versionId is text.");
    return this.evaluate(tenantId, input.key, input.asOf, (input.variables ?? {}) as Record<string, unknown>, typeof input.versionId === "string" ? { versionId: input.versionId } : {});
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Production gate (A8)
  // ---------------------------------------------------------------------------------------------------------------

  /** A tenant can only go into production mode once every published statutory rule it holds has been verified. Platform only. */
  async setProductionMode(tenantId: string, principal: Principal, enabled: unknown): Promise<{ productionMode: boolean }> {
    if (!this.isPlatform(principal, tenantId)) throw forbidden("Only the platform can change production mode.");
    if (typeof enabled !== "boolean") throw fail(400, "validation_error", "Invalid request: enabled must be true or false.");
    if (enabled) {
      const open = await this.db.withTenant(tenantId, (tx) =>
        tx.query(
          `SELECT DISTINCT s.key FROM rule_version v JOIN rule_set s ON s.id = v.rule_set_id
            WHERE s.origin = 'platform_pack' AND v.status = 'published' AND v.verification <> 'verified' ORDER BY s.key`,
        ),
      );
      if (open.length > 0) throw fail(409, "unverified_rules", `These statutory rules are published but not verified: ${open.map((o) => o["key"]).join(", ")}.`, { keys: open.map((o) => o["key"]) });
    }
    await this.db.withPlatform(async (tx) => {
      const rows = await tx.query(`UPDATE tenant SET production_mode = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [tenantId, enabled]);
      if (rows.length === 0) throw notFound("Tenant");
      await recordAudit(tx, { tenantId, action: "tenant.production_mode", entity: "tenant", entityId: tenantId, actorUserId: principal.userId, after: { productionMode: enabled }, occurredAt: this.clock.now() });
    });
    return { productionMode: enabled };
  }
}

// -------------------------------------------------------------------------------------------------------------------
// Country packs
// -------------------------------------------------------------------------------------------------------------------

const packSchema = z
  .object({
    packKey: z.string().regex(/^[a-z]{2,8}$/, "2 to 8 lowercase letters"),
    packVersion: z.string().regex(/^v\d+(\.\d+)*$/, "like v1 or v1.2"),
    countryCode: z.string().regex(/^[A-Z]{2}$/, "a two-letter country code"),
    rules: z
      .array(
        z
          .object({
            key: z.string(),
            ruleType: z.enum(RULE_TYPES),
            name: z.string().trim().min(1).max(200),
            versions: z
              .array(z.object({ effectiveFrom: z.string(), sourceRef: z.string(), body: z.unknown() }).strict())
              .min(1)
              .max(20),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

export interface PackSummary {
  packKey: string;
  packVersion: string;
  rules: number;
  versions: number;
}

/**
 * The Country Pack framework: a pack is a manifest of rules and dated versions with citations, installed into a tenant by the
 * platform as DRAFT and UNVERIFIED, published by a second platform administrator, and verified by a payroll specialist before
 * the tenant may use it in production. This code carries no statutory data of its own.
 */
export class CountryPackService extends RuleCore {
  private parseManifest(input: unknown) {
    const bad = (m: string) => fail(400, "invalid_pack", `Invalid country pack: ${m}`);
    const r = packSchema.safeParse(input);
    if (!r.success) throw bad(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    const m = r.data;
    const keys = new Set<string>();
    const rules = m.rules.map((rule) => {
      if (!KEY.test(rule.key) || rule.key.length > 80 || !rule.key.startsWith(`${m.packKey}.`)) throw bad(`rule key "${rule.key}" must look like ${m.packKey}.something`);
      if (keys.has(rule.key)) throw bad(`rule key "${rule.key}" appears twice`);
      keys.add(rule.key);
      const days = new Set<string>();
      const versions = rule.versions.map((v) => {
        if (!isDate(v.effectiveFrom)) throw bad(`${rule.key}: effectiveFrom must be a real date`);
        if (days.has(v.effectiveFrom)) throw bad(`${rule.key}: two versions start on ${v.effectiveFrom}`);
        days.add(v.effectiveFrom);
        if (v.sourceRef.trim().length === 0 || v.sourceRef.length > 500) throw bad(`${rule.key}: every version must cite its source (sourceRef, up to 500 characters)`);
        let body: RuleBody;
        try {
          body = validateRuleBody(v.body);
        } catch (e) {
          throw bad(`${rule.key}: ${e instanceof DomainError ? e.message : String(e)}`);
        }
        return { effectiveFrom: v.effectiveFrom, sourceRef: v.sourceRef.trim(), body };
      });
      return { key: rule.key, ruleType: rule.ruleType, name: rule.name, versions };
    });
    return { ...m, rules };
  }

  async install(tenantId: string, principal: Principal, manifest: unknown): Promise<PackSummary> {
    if (!this.isPlatform(principal, tenantId)) throw forbidden("Only the platform can install a country pack.");
    const m = this.parseManifest(manifest);
    return this.db.withTenant(tenantId, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM tenant_country_pack WHERE pack_key = $1 AND pack_version = $2`, [m.packKey, m.packVersion])).length > 0) {
        throw fail(409, "pack_already_installed", `Country pack ${m.packKey} ${m.packVersion} is already installed.`);
      }
      let versions = 0;
      for (const rule of m.rules) {
        let [set] = await tx.query(`SELECT * FROM rule_set WHERE key = $1`, [rule.key]);
        if (set && (set["origin"] !== "platform_pack" || set["pack_key"] !== m.packKey)) throw fail(409, "key_taken", `The key "${rule.key}" already belongs to another rule.`);
        if (!set) {
          const id = newId();
          [set] = await tx.query(
            `INSERT INTO rule_set (id, tenant_id, key, rule_type, origin, country_code, pack_key, name, created_by) VALUES ($1,$2,$3,$4,'platform_pack',$5,$6,$7,$8) RETURNING *`,
            [id, tenantId, rule.key, rule.ruleType, m.countryCode, m.packKey, rule.name, principal.userId],
          );
        }
        for (const v of rule.versions) {
          await this.insertVersion(tx, tenantId, principal.userId, set!, v, m.packVersion);
          versions++;
        }
      }
      await tx.query(`INSERT INTO tenant_country_pack (id, tenant_id, pack_key, pack_version, country_code, installed_by) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), tenantId, m.packKey, m.packVersion, m.countryCode, principal.userId]);
      await recordAudit(tx, { tenantId, action: "country_pack.install", entity: "tenant", entityId: tenantId, actorUserId: principal.userId, after: { packKey: m.packKey, packVersion: m.packVersion, rules: m.rules.length, versions }, occurredAt: this.clock.now() });
      return { packKey: m.packKey, packVersion: m.packVersion, rules: m.rules.length, versions };
    });
  }

  /** Publishes every draft of a pack version, all or nothing, by someone other than whoever installed it. */
  async publish(tenantId: string, principal: Principal, packKey: string, packVersion: string): Promise<{ published: number }> {
    if (!this.isPlatform(principal, tenantId)) throw forbidden("Only the platform can publish a country pack.");
    return this.db.withTenant(tenantId, async (tx) => {
      const all = await tx.query(`${VERSION_SQL} WHERE s.pack_key = $1 AND v.pack_version = $2 AND v.deleted_at IS NULL ORDER BY s.key, v.version FOR UPDATE OF v`, [packKey, packVersion]);
      if (all.length === 0) throw notFound("Country pack");
      const drafts = all.filter((r) => r["status"] === "draft");
      if (drafts.length === 0) throw fail(409, "already_published", "Everything in that pack version is already published.");
      if (drafts.some((r) => r["created_by"] === principal.userId)) throw fail(403, "second_person_required", "A pack must be published by someone other than the person who installed it.");
      for (const r of drafts) await this.publishIn(tx, tenantId, principal, r);
      await recordAudit(tx, { tenantId, action: "country_pack.publish", entity: "tenant", entityId: tenantId, actorUserId: principal.userId, after: { packKey, packVersion, versions: drafts.length }, occurredAt: this.clock.now() });
      return { published: drafts.length };
    });
  }

  /** For the platform's Country Pack screen: a company's statutory rules and their versions, to pick from. Read only; platform staff and the payroll specialist. */
  async listForPlatform(tenantId: string, principal: Principal): Promise<{ tenant: { id: string; name: string; slug: string }; sets: Array<{ id: string; key: string; name: string; ruleType: string; packKey: string | null; versions: Array<{ id: string; version: number; status: string; verification: string; effectiveFrom: string; packVersion: string | null }> }> }> {
    if (!this.isPlatform(principal, tenantId) && !authorize(principal, "rules.verify", { tenantId }).allowed) throw forbidden("Only the platform can do this.");
    return this.db.withTenant(tenantId, async (tx) => {
      const [t] = await tx.query(`SELECT id, name, slug FROM tenant WHERE id = $1`, [tenantId]);
      if (!t) throw notFound("Tenant");
      const rows = await tx.query(`${VERSION_SQL} WHERE s.origin = 'platform_pack' AND s.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY s.key, v.version DESC`);
      const sets = new Map<string, { id: string; key: string; name: string; ruleType: string; packKey: string | null; versions: Array<{ id: string; version: number; status: string; verification: string; effectiveFrom: string; packVersion: string | null }> }>();
      for (const r of rows) {
        const id = r["rule_set_id"] as string;
        if (!sets.has(id)) sets.set(id, { id, key: r["key"], name: r["set_name"], ruleType: r["rule_type"], packKey: r["pack_key"], versions: [] });
        sets.get(id)!.versions.push({ id: r["id"], version: r["version"], status: r["status"], verification: r["verification"], effectiveFrom: r["eff_s"], packVersion: r["pack_version"] });
      }
      return { tenant: { id: t["id"], name: t["name"], slug: t["slug"] }, sets: [...sets.values()] };
    });
  }

  async installed(tenantId: string): Promise<Array<{ packKey: string; packVersion: string; countryCode: string; installedAt: string }>> {
    const rows = await this.db.withTenant(tenantId, (tx) => tx.query(`SELECT pack_key, pack_version, country_code, installed_at FROM tenant_country_pack WHERE deleted_at IS NULL ORDER BY installed_at, pack_version`));
    return rows.map((r) => ({ packKey: r["pack_key"], packVersion: r["pack_version"], countryCode: r["country_code"], installedAt: (r["installed_at"] as Date).toISOString() }));
  }
}

/** The service other code uses: the core, with its single-version publish under the name callers expect. */
export class RuleService extends RuleCore {
  publish(tenantId: string, principal: Principal, versionId: string): Promise<VersionView> {
    return this.publishOne(tenantId, principal, versionId);
  }
}
