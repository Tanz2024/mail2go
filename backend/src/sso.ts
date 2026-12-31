import { terms } from "../../frontend/src/lib/organization";
import { constants, createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto";
import { config } from "./config";

/**
 * OpenID Connect authorization-code flow with PKCE, state and nonce.
 *
 * The ID token is validated locally (signature against the provider's JWKS,
 * issuer, audience/azp, expiry, issued-at, nonce and optional max auth age).
 * The result is the provider's stable issuer + subject pair — never an email:
 * an email address alone grants nothing (see Store.loginInstitutional).
 *
 * Disabled unless UNIMAIL_OIDC_ENABLED=true and a provider is fully configured.
 * No institution's endpoints or client credentials are built in.
 */

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

interface Jwk {
  kty?: string;
  [k: string]: unknown;
  kid?: string;
  alg?: string;
  use?: string;
}

type Pending = { nonce: string; verifier: string; next: string; createdAt: number };
/** SQLite implements this synchronously, PostgreSQL asynchronously. */
export interface PendingStore {
  savePending(stateHash: string, p: { nonce: string; verifier: string; next: string }): void | Promise<void>;
  takePending(stateHash: string): Pending | null | Promise<Pending | null>;
}

export class SsoError extends Error {
  constructor(public readonly reason: string, message: string) {
    super(message);
  }
}

export interface InstitutionalIdentity {
  issuer: string;
  subject: string;
  /** Informational only. Never used to find, link or authorise an account. */
  email?: string;
  authTime?: number;
  /** Microsoft Entra directory (tenant) id, when the provider sends `tid`. */
  tenantId?: string;
  /** `preferred_username` (the UPN for Entra work/school accounts). */
  username?: string;
  name?: string;
}

const PENDING_TTL_MS = 10 * 60_000;
const CLOCK_SKEW_S = 60;
const ALGS = new Set(["RS256", "PS256", "ES256"]);
const b64url = (buf: Buffer) => buf.toString("base64url");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const ssoEnabled = () => config.oidc.enabled && !!(config.oidc.issuer && config.oidc.clientId && config.oidc.clientSecret && config.oidc.redirectUri);

/** Microsoft's tenant for personal (consumer) accounts: never accepted. */
export const MICROSOFT_CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

const cache = new Map<string, { at: number; discovery: Discovery; jwks?: { at: number; keys: Jwk[] } }>();

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
  if (!r.ok) throw new SsoError("provider_unavailable", terms("University sign-in is unavailable right now."));
  return (await r.json()) as T;
}

function secureEndpoint(url: string, issuer: string) {
  const u = new URL(url);
  const local = ["127.0.0.1", "localhost", "::1"].includes(new URL(issuer).hostname);
  if (u.protocol !== "https:" && !(local && !config.production)) throw new SsoError("insecure_provider", "The identity provider must use HTTPS.");
}

export async function discover(issuer = config.oidc.issuer!): Promise<Discovery> {
  const hit = cache.get(issuer);
  if (hit && Date.now() - hit.at < 60 * 60_000) return hit.discovery;
  const d = await getJson<Discovery>(`${issuer}/.well-known/openid-configuration`);
  // The document must describe exactly the configured issuer (prevents mix-up attacks).
  if (d.issuer !== issuer) throw new SsoError("issuer_mismatch", "The identity provider's configuration doesn't match.");
  for (const k of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
    if (typeof d[k] !== "string") throw new SsoError("bad_discovery", "The identity provider's configuration is incomplete.");
    secureEndpoint(d[k], issuer);
  }
  cache.set(issuer, { at: Date.now(), discovery: d });
  return d;
}

async function keys(issuer: string, refresh = false): Promise<Jwk[]> {
  const d = await discover(issuer);
  const entry = cache.get(issuer)!;
  if (!refresh && entry.jwks && Date.now() - entry.jwks.at < 60 * 60_000) return entry.jwks.keys;
  const set = await getJson<{ keys?: Jwk[] }>(d.jwks_uri);
  entry.jwks = { at: Date.now(), keys: Array.isArray(set.keys) ? set.keys : [] };
  return entry.jwks.keys;
}

/** Only same-site paths survive the round trip. */
export const safeNext = (next: unknown) => (typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "");

export async function authorizationUrl(pending: PendingStore, next: string): Promise<string> {
  const d = await discover();
  const state = b64url(randomBytes(24));
  const nonce = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(32));
  await pending.savePending(sha256(state), { nonce, verifier, next: safeNext(next) });
  const url = new URL(d.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.oidc.clientId!,
    redirect_uri: config.oidc.redirectUri!,
    scope: config.oidc.scope,
    state,
    nonce,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    ...(config.oidc.maxAuthAgeSeconds ? { max_age: String(config.oidc.maxAuthAgeSeconds) } : {}),
  }).toString();
  return url.toString();
}

function verifyJws(alg: string, data: Buffer, signature: Buffer, jwk: Jwk): boolean {
  const key = createPublicKey({ key: jwk, format: "jwk" } as Parameters<typeof createPublicKey>[0]);
  if (alg === "RS256") return verifySignature("sha256", data, key, signature);
  if (alg === "PS256") return verifySignature("sha256", data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, signature);
  if (alg === "ES256") return verifySignature("sha256", data, { key, dsaEncoding: "ieee-p1363" }, signature);
  return false;
}

/** Validates an ID token. Exported for tests with a synthetic provider. */
export async function verifyIdToken(idToken: string, expected: { issuer: string; audience: string; nonce: string; maxAgeSeconds?: number; now?: number; tenantId?: string }): Promise<InstitutionalIdentity> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new SsoError("malformed_token", terms("The university sign-in response was invalid."));
  let header: { alg?: string; kid?: string };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw new SsoError("malformed_token", terms("The university sign-in response was invalid."));
  }
  if (!header.alg || !ALGS.has(header.alg)) throw new SsoError("bad_alg", terms("The university sign-in response used an unsupported signature."));
  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], "base64url");
  const pick = (list: Jwk[]) => list.filter((k) => (!header.kid || k.kid === header.kid) && (!k.use || k.use === "sig") && (!k.alg || k.alg === header.alg));
  let candidates = pick(await keys(expected.issuer));
  if (!candidates.length) candidates = pick(await keys(expected.issuer, true));
  if (!candidates.some((k) => { try { return verifyJws(header.alg!, signingInput, signature, k); } catch { return false; } })) {
    throw new SsoError("bad_signature", terms("The university sign-in response couldn't be verified."));
  }
  const now = Math.floor((expected.now ?? Date.now()) / 1000);
  if (claims.iss !== expected.issuer) throw new SsoError("wrong_issuer", terms("The university sign-in came from an unexpected provider."));
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(expected.audience)) throw new SsoError("wrong_audience", terms("The university sign-in wasn't issued for UniMail."));
  if (aud.length > 1 && claims.azp !== expected.audience) throw new SsoError("wrong_audience", terms("The university sign-in wasn't issued for UniMail."));
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S < now) throw new SsoError("expired", terms("Your university sign-in has expired. Please try again."));
  if (typeof claims.iat !== "number" || claims.iat - CLOCK_SKEW_S > now) throw new SsoError("bad_iat", terms("The university sign-in response was invalid."));
  if (typeof claims.nonce !== "string" || claims.nonce !== expected.nonce) throw new SsoError("bad_nonce", terms("The university sign-in response didn't match this browser session."));
  if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) throw new SsoError("bad_subject", terms("The university sign-in response was invalid."));
  if (expected.maxAgeSeconds) {
    if (typeof claims.auth_time !== "number" || now - claims.auth_time > expected.maxAgeSeconds + CLOCK_SKEW_S) throw new SsoError("stale_auth", terms("Please sign in to your university account again."));
  }
  // Pinned directory: only the approved institution's tenant, never Microsoft personal accounts.
  const tid = typeof claims.tid === "string" ? claims.tid : undefined;
  if (tid === MICROSOFT_CONSUMER_TENANT) throw new SsoError("personal_account", terms("Personal Microsoft accounts can't be used. Sign in with your university account."));
  if (expected.tenantId && tid !== expected.tenantId) throw new SsoError("wrong_tenant", terms("This account doesn't belong to the approved university directory."));
  const str = (k: string) => (typeof claims[k] === "string" && (claims[k] as string).length <= 320 ? (claims[k] as string) : undefined);
  return { issuer: claims.iss as string, subject: claims.sub, email: str("email"), authTime: typeof claims.auth_time === "number" ? claims.auth_time : undefined, tenantId: tid, username: str("preferred_username"), name: str("name") };
}

/** Completes the flow: single-use state, PKCE code exchange, then ID-token validation. */
export async function completeLogin(pending: PendingStore, code: string, state: string): Promise<{ identity: InstitutionalIdentity; next: string }> {
  const p = await pending.takePending(sha256(state));
  if (!p) throw new SsoError("unknown_state", "Sign-in link expired or was already used. Please try again.");
  if (Date.now() - p.createdAt > PENDING_TTL_MS) throw new SsoError("expired_state", "Sign-in link expired. Please try again.");
  const d = await discover();
  const tokenRes = await fetch(d.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: config.oidc.redirectUri!, client_id: config.oidc.clientId!, client_secret: config.oidc.clientSecret!, code_verifier: p.verifier }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!tokenRes.ok) throw new SsoError("token_exchange", terms("The university sign-in could not be completed."));
  const { id_token } = (await tokenRes.json()) as { id_token?: string };
  if (!id_token) throw new SsoError("no_id_token", terms("The university sign-in could not be completed."));
  const identity = await verifyIdToken(id_token, { issuer: config.oidc.issuer!, audience: config.oidc.clientId!, nonce: p.nonce, maxAgeSeconds: config.oidc.maxAuthAgeSeconds, tenantId: config.oidc.tenantId });
  return { identity, next: p.next };
}

/** Test hook: forget cached discovery/JWKS. */
export function resetOidcCache() {
  cache.clear();
}
