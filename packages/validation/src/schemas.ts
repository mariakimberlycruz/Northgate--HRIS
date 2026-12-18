import { z } from "zod";
import { DomainError } from "./errors.js";

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, "3-63 chars: a-z, 0-9, hyphen");

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "not a UUID");

export const schemas = {
  workflowNote: z.object({ note: z.string().max(2000) }).strict(),
  notificationSettings: z
    .object({
      quietStart: z.string().max(5).nullable().optional(),
      quietEnd: z.string().max(5).nullable().optional(),
      timezone: z.string().max(64).optional(),
      digest: z.string().max(10).optional(),
    })
    .strict(),
  notificationPreference: z.object({ category: z.string().max(32), channel: z.string().max(16), enabled: z.boolean() }).strict(),
  notificationBranding: z
    .object({ displayName: z.string().max(100).optional(), primaryColor: z.string().max(7).optional(), footerText: z.string().max(500).nullable().optional() })
    .strict(),
  notificationTemplate: z.object({ key: z.string().max(64), subject: z.string().max(1000), body: z.string().max(20000) }).strict(),
  createDelegation: z.object({
    delegatorUserId: uuid.optional(),
    delegateUserId: uuid,
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    workflowKey: z.string().regex(/^[a-z][a-z0-9_]{1,62}$/).optional(),
  }).strict(),
  login: z.object({
    tenantSlug: z.string().min(1).max(63),
    email: z.string().min(1).max(254),
    password: z.string().min(1).max(256),
    totpCode: z.string().max(12).optional(),
    recoveryCode: z.string().max(32).optional(),
  }).strict(),
  activate: z.object({ tenantSlug: z.string().min(1).max(63), token: z.string().min(10).max(200), password: z.string().min(1).max(256) }).strict(),
  refresh: z.object({ refreshToken: z.string().min(1).max(2048) }).strict(),
  mfaVerify: z.object({ code: z.string().min(1).max(12) }).strict(),
  inviteUser: z.object({
    email,
    displayName: z.string().trim().min(1).max(200),
    roleKeys: z.array(z.string().min(1).max(64)).min(1).max(10),
  }).strict(),
  patchTenantSettings: z.object({ name: z.string().trim().min(1).max(200).optional(), passwordMinLength: z.number().int().min(8).max(128).optional() }).strict().refine((v) => Object.keys(v).length > 0, "nothing to change"),
  patchSignIn: z.object({
    password: z.boolean().optional(),
    microsoft: z.boolean().optional(),
    google: z.boolean().optional(),
    microsoftDirectory: z.string().trim().toLowerCase().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "The directory ID looks like 00000000-0000-0000-0000-000000000000.").nullable().optional(),
    googleDomain: z.string().trim().toLowerCase().regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, "Enter a domain such as acme.com.").max(200).nullable().optional(),
  }).strict().refine((v) => Object.keys(v).length > 0, "nothing to change"),
  ssoStart: z.object({ tenantSlug: z.string().trim().min(1).max(64), app: z.boolean().optional() }).strict(),
  ssoComplete: z.object({ code: z.string().min(1).max(4096), state: z.string().min(1).max(4096), appVerifier: z.string().min(1).max(200).optional() }).strict(),
  setRoles: z.object({ roleKeys: z.array(z.string().min(1).max(64)).min(1).max(10) }).strict(),
  createTenant: z.object({
    name: z.string().trim().min(1).max(200),
    slug,
    seatLimit: z.number().int().min(1).max(100000),
    ownerEmail: email,
    ownerName: z.string().trim().min(1).max(200),
  }).strict(),
  patchTenant: z.object({ status: z.enum(["active", "suspended"]) }).strict(),
};

/** Parse untrusted input, turning any problem into a 400 DomainError. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const detail = result.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    throw new DomainError(400, "validation_error", `Invalid request: ${detail}`);
  }
  return result.data;
}
