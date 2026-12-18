import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTVerifyGetKey, type CryptoKey, type KeyObject, type JWK } from "jose";
import { DomainError, invalidCredentials } from "@northgate/validation";
import type { Clock } from "@northgate/platform-db";
import { randomToken, sha256Hex } from "./tokens.js";

/**
 * Sign in with Microsoft or Google (D324), by plain OpenID Connect (authorization-code flow, the server holds the client secret).
 * This file only proves WHO the person is at the provider; AuthService decides whether that person may enter and starts the session.
 */
export type SsoProvider = "microsoft" | "google";
export const SSO_PROVIDERS: readonly SsoProvider[] = ["microsoft", "google"];

export interface SsoClient {
  clientId: string;
  clientSecret: string;
}
export interface SsoConfig {
  /** Where the provider sends the person back to: the web app's address, which must also be listed with each provider. */
  redirectUri: string;
  /** The phone app's way back: an address on the API that hands the answer to the app (see /v1/auth/sso/app-return). Also listed with each provider. Without it the app shows no buttons. */
  appRedirectUri?: string;
  microsoft?: SsoClient;
  google?: SsoClient;
  /** Tests: a fake provider (how its token endpoint is reached and which key signs its tokens). */
  fetchImpl?: typeof fetch;
  keyResolver?: JWTVerifyGetKey | CryptoKey | KeyObject | JWK | Uint8Array;
}

/** What the provider vouches for. */
export interface SsoIdentity {
  provider: SsoProvider;
  issuer: string;
  subject: string;
  email: string;
  /** Microsoft: the directory (tenant) the account belongs to. Google: the Workspace domain, when there is one. */
  directory: string | null;
}

const ENDPOINTS = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    jwks: "https://www.googleapis.com/oauth2/v3/certs",
  },
  microsoft: {
    // "organizations": work and school accounts of any directory; the company's own directory is checked afterwards (see AuthService)
    authorize: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/organizations/oauth2/v2.0/token",
    jwks: "https://login.microsoftonline.com/organizations/discovery/v2.0/keys",
  },
} as const;

const STATE_TTL_SECONDS = 10 * 60;

export function ssoConfigFromEnv(env: Record<string, string | undefined>, redirectFallback: string): SsoConfig {
  const pair = (p: string): SsoClient | undefined => {
    const clientId = env[`SSO_${p}_CLIENT_ID`]?.trim();
    const clientSecret = env[`SSO_${p}_CLIENT_SECRET`]?.trim();
    return clientId && clientSecret ? { clientId, clientSecret } : undefined;
  };
  const microsoft = pair("MICROSOFT");
  const google = pair("GOOGLE");
  const app = env["SSO_APP_REDIRECT_URI"]?.trim();
  return { redirectUri: (env["SSO_REDIRECT_URI"]?.trim() || redirectFallback).replace(/\/?$/, "/"), ...(app ? { appRedirectUri: app } : {}), ...(microsoft ? { microsoft } : {}), ...(google ? { google } : {}) };
}

export class SsoService {
  private readonly key: Uint8Array;
  private readonly jwks = new Map<SsoProvider, JWTVerifyGetKey>();

  constructor(
    secret: string,
    private readonly clock: Clock,
    private readonly cfg: SsoConfig | null,
  ) {
    this.key = new TextEncoder().encode(`sso-state:${secret}`);
  }

  /** The providers this server has client credentials for. A company can only switch on one of these. */
  configured(): SsoProvider[] {
    return SSO_PROVIDERS.filter((p) => this.cfg?.[p]);
  }

  /** Whether the phone app can use Microsoft / Google here (its return address is set up). */
  appReady(): boolean {
    return !!this.cfg?.appRedirectUri;
  }

  private client(provider: SsoProvider): SsoClient {
    const c = this.cfg?.[provider];
    if (!c) throw new DomainError(404, "sso_not_configured", "Signing in with that provider is not set up on this server.");
    return c;
  }

  /** The address to send the person to, and a signed state that comes back with them (it carries the company, the provider and a nonce). */
  async start(provider: SsoProvider, tenantSlug: string, app = false): Promise<{ url: string; state: string; verifier?: string }> {
    const client = this.client(provider);
    if (app && !this.cfg?.appRedirectUri) throw new DomainError(404, "sso_not_configured", "Signing in from the app is not set up on this server.");
    const nonce = randomToken(16);
    // the phone's way back is a link another app on the phone could also receive, so the app is given a secret now (over this answer, never through
    // the link) and must show it when finishing; only its hash is in the state
    const verifier = app ? randomToken(32) : undefined;
    const iat = Math.floor(this.clock.now().getTime() / 1000);
    const state = await new SignJWT({ tn: tenantSlug, p: provider, n: nonce, ...(verifier ? { ac: sha256Hex(verifier) } : {}) })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(iat)
      .setExpirationTime(iat + STATE_TTL_SECONDS)
      .sign(this.key);
    const u = new URL(ENDPOINTS[provider].authorize);
    u.searchParams.set("client_id", client.clientId);
    u.searchParams.set("redirect_uri", app ? this.cfg!.appRedirectUri! : this.cfg!.redirectUri);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", "openid email profile");
    u.searchParams.set("state", state);
    u.searchParams.set("nonce", nonce);
    u.searchParams.set("prompt", "select_account");
    return { url: u.toString(), state, ...(verifier ? { verifier } : {}) };
  }

  /** Reads back a state we signed. */
  async readState(state: string): Promise<{ tenantSlug: string; provider: SsoProvider; nonce: string; appChallenge: string | null }> {
    try {
      const { payload } = await jwtVerify(state, this.key, { algorithms: ["HS256"], currentDate: this.clock.now() });
      const provider = payload["p"];
      if ((provider !== "microsoft" && provider !== "google") || typeof payload["tn"] !== "string" || typeof payload["n"] !== "string") throw new Error("shape");
      return { tenantSlug: payload["tn"], provider, nonce: payload["n"], appChallenge: typeof payload["ac"] === "string" ? payload["ac"] : null };
    } catch {
      throw new DomainError(400, "sso_state_invalid", "The sign-in took too long or was not started here. Start again.");
    }
  }

  /** Trades the code for the provider's id token and checks it: signature, issuer, audience, expiry, nonce. Anything wrong is a plain refusal. */
  async identify(provider: SsoProvider, code: string, nonce: string, app?: { challenge: string; verifier: string | undefined } | null): Promise<SsoIdentity> {
    if (app && (!app.verifier || sha256Hex(app.verifier) !== app.challenge)) throw invalidCredentials();
    const client = this.client(provider);
    const fetcher = this.cfg!.fetchImpl ?? fetch;
    let idToken: string;
    try {
      const res = await fetcher(ENDPOINTS[provider].token, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: app ? this.cfg!.appRedirectUri! : this.cfg!.redirectUri,
          client_id: client.clientId,
          client_secret: client.clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`token endpoint ${res.status}`);
      const body = (await res.json()) as { id_token?: unknown };
      if (typeof body.id_token !== "string") throw new Error("no id_token");
      idToken = body.id_token;
    } catch {
      throw invalidCredentials();
    }

    try {
      const verify = (key: Parameters<typeof jwtVerify>[1]) => jwtVerify(idToken, key as never, { audience: client.clientId, currentDate: this.clock.now() });
      const { payload } = await verify(this.cfg!.keyResolver ?? this.remoteKeys(provider));
      if (payload["nonce"] !== nonce) throw new Error("nonce");
      const sub = payload.sub;
      if (!sub) throw new Error("no sub");
      if (provider === "google") {
        if (payload.iss !== "https://accounts.google.com" && payload.iss !== "accounts.google.com") throw new Error("issuer");
        const email = payload["email"];
        if (typeof email !== "string" || payload["email_verified"] !== true) throw new Error("email not verified");
        return { provider, issuer: "https://accounts.google.com", subject: sub, email: email.toLowerCase(), directory: typeof payload["hd"] === "string" ? payload["hd"].toLowerCase() : null };
      }
      const tid = payload["tid"];
      if (typeof tid !== "string" || payload.iss !== `https://login.microsoftonline.com/${tid}/v2.0`) throw new Error("issuer");
      const email = typeof payload["email"] === "string" ? payload["email"] : payload["preferred_username"];
      if (typeof email !== "string" || !email.includes("@")) throw new Error("no email");
      return { provider, issuer: payload.iss, subject: sub, email: email.toLowerCase(), directory: tid.toLowerCase() };
    } catch {
      throw invalidCredentials();
    }
  }

  private remoteKeys(provider: SsoProvider): JWTVerifyGetKey {
    let k = this.jwks.get(provider);
    if (!k) {
      k = createRemoteJWKSet(new URL(ENDPOINTS[provider].jwks), { timeoutDuration: 10_000 });
      this.jwks.set(provider, k);
    }
    return k;
  }
}
