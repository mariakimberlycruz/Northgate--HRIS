import type { KmsAdapter } from "./index.js";

export interface AzureKmsOptions {
  /** For example https://northgate-prod.vault.azure.net */
  vaultUrl: string;
  /** An RSA key in the vault. Key Vault wraps with RSA-OAEP-256, so the master key never leaves the vault. */
  keyName: string;
  /** Returns a bearer token for https://vault.azure.net. Default: the managed identity endpoint of the host (Azure VM, App Service, Container Apps). */
  tokenProvider?: () => Promise<string>;
  /** Tests against a local stand-in only. */
  allowInsecureHttp?: boolean;
}

const API = "api-version=7.4";
const ALG = "RSA-OAEP-256";
const FORMAT = 1;

/** Token from the managed identity endpoint of the host. Not usable on a laptop; set a tokenProvider there. */
export function managedIdentityTokens(fetchImpl: typeof fetch = fetch): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | null = null;
  return async () => {
    if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;
    const appService = process.env["IDENTITY_ENDPOINT"];
    const url = appService
      ? `${appService}?resource=https://vault.azure.net&api-version=2019-08-01`
      : "http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https://vault.azure.net";
    const headers: Record<string, string> = appService ? { "X-IDENTITY-HEADER": process.env["IDENTITY_HEADER"] ?? "" } : { Metadata: "true" };
    const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`the managed identity endpoint answered ${r.status}`);
    const b = (await r.json()) as { access_token?: string; expires_on?: string | number };
    if (!b.access_token) throw new Error("the managed identity endpoint gave no token");
    cached = { token: b.access_token, expiresAt: b.expires_on ? Number(b.expires_on) * 1000 : Date.now() + 5 * 60_000 };
    return cached.token;
  };
}

/**
 * Wraps and unwraps tenant data keys with an Azure Key Vault key through its REST API (no Azure SDK). The blob records the exact key
 * version that wrapped it, so the vault key can be rotated and old blobs still open. Layout: [format 1B][address length 2B][key
 * address][wrapped value]. Tested against a stand-in for the REST API, NOT against Azure.
 */
export function createAzureKms(o: AzureKmsOptions | undefined): KmsAdapter {
  if (!o) throw new Error("The azure-key-vault provider needs its settings (AZURE_KEY_VAULT_URL and AZURE_KEY_NAME)");
  if (!o.keyName?.trim()) throw new Error("The azure-key-vault provider needs a key name (AZURE_KEY_NAME)");
  let vault: URL;
  try {
    vault = new URL(o.vaultUrl);
  } catch {
    throw new Error("AZURE_KEY_VAULT_URL is not a valid address");
  }
  if (vault.protocol !== "https:" && !o.allowInsecureHttp) throw new Error("AZURE_KEY_VAULT_URL must be https");
  const base = `${vault.origin}/keys/${encodeURIComponent(o.keyName)}`;
  const token = o.tokenProvider ?? managedIdentityTokens();
  const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");

  async function call(url: string, value: Uint8Array): Promise<{ kid: string; value: Buffer }> {
    const res = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
      body: JSON.stringify({ alg: ALG, value: b64u(value) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Key Vault answered ${res.status}`);
    const body = (await res.json()) as { kid?: string; value?: string };
    if (!body.kid || !body.value) throw new Error("Key Vault gave an incomplete answer");
    return { kid: body.kid, value: Buffer.from(body.value, "base64url") };
  }

  return {
    async wrap(key) {
      try {
        const r = await call(`${base}/wrapkey?${API}`, key);
        const kid = Buffer.from(r.kid, "utf8");
        return Buffer.concat([Buffer.from([FORMAT, kid.length >> 8, kid.length & 255]), kid, r.value]);
      } catch (e) {
        throw new Error(`Azure Key Vault could not wrap the key: ${(e as Error).message}`);
      }
    },
    async unwrap(wrapped) {
      const buf = Buffer.from(wrapped);
      if (buf.length < 4 || buf[0] !== FORMAT) throw new Error("Wrapped key is malformed");
      const len = buf.readUInt16BE(1);
      if (buf.length < 3 + len + 1) throw new Error("Wrapped key is malformed");
      const kid = buf.subarray(3, 3 + len).toString("utf8");
      // the address inside the blob is data from the database: it is only ever used if it is this vault and this key
      if (!kid.startsWith(`${base}/`) || /[?#]/.test(kid) || kid.slice(base.length + 1).includes("/")) {
        throw new Error("The wrapped key does not belong to the configured vault key");
      }
      try {
        return Uint8Array.from((await call(`${kid}/unwrapkey?${API}`, buf.subarray(3 + len))).value);
      } catch (e) {
        throw new Error(`Azure Key Vault could not unwrap the key: ${(e as Error).message}`);
      }
    },
  };
}
