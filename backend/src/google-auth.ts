import { terms } from "../../frontend/src/lib/organization";
import { constants, createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto";
import { config, demoGoogleEmailKind, googleEnabled } from "./config";
import type { PendingStore } from "./sso";

export class GoogleAuthError extends Error {
  constructor(public readonly reason: string, message: string) {
    super(message);
  }
}

export interface GoogleVerifiedIdentity {
  issuer: string;
  subject: string;
  email: string;
  /** Which approved Workspace domain the account belongs to. */
  kind: "student" | "staff";
  /** Students only: from the verified address, never typed by the user. */
  studentNumber?: string;
  name?: string;
  hostedDomain: string;
  emailVerified: true;
}

/** Student number from a verified student address under the Google student rule, else null. */
export function googleStudentNumber(email: string): string | null {
  const m = config.google.studentEmailPattern?.exec(email.trim());
  return m && m[0].length === email.trim().length && m[1] ? m[1].toUpperCase() : null;
}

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

const PENDING_TTL_MS = 10 * 60_000;
const CLOCK_SKEW_S = 60;
const ALGS = new Set(["RS256", "PS256", "ES256"]);
const b64url = (buf: Buffer) => buf.toString("base64url");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const cache = new Map<string, { at: number; discovery: Discovery; jwks?: { at: number; keys: Jwk[] } }>();

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
  if (!r.ok) throw new GoogleAuthError("provider_unavailable", "Google sign-in is unavailable right now.");
  return (await r.json()) as T;
}

function secureEndpoint(url: string, issuer: string) {
  const u = new URL(url);
  const local = ["127.0.0.1", "localhost", "::1"].includes(new URL(issuer).hostname);
  if (u.protocol !== "https:" && !(local && !config.production)) {
    throw new GoogleAuthError("insecure_provider", "The Google identity provider must use HTTPS.");
  }
}

export async function discoverGoogle(issuer = config.google.issuer): Promise<Discovery> {
  const hit = cache.get(issuer);
  if (hit && Date.now() - hit.at < 60 * 60_000) return hit.discovery;
  const d = await getJson<Discovery>(`${issuer}/.well-known/openid-configuration`);
  // Google's discovery endpoint may advertise https://accounts.google.com or accounts.google.com
  const isGoogleIssuer = (iss: string) => iss === "https://accounts.google.com" || iss === "accounts.google.com";
  if (!isGoogleIssuer(issuer) && d.issuer !== issuer) {
    throw new GoogleAuthError("issuer_mismatch", "The Google identity provider's configuration doesn't match.");
  }
  for (const k of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
    if (typeof d[k] !== "string") throw new GoogleAuthError("bad_discovery", "The Google identity provider's configuration is incomplete.");
    secureEndpoint(d[k], issuer);
  }
  cache.set(issuer, { at: Date.now(), discovery: d });
  return d;
}

async function googleKeys(issuer: string, refresh = false): Promise<Jwk[]> {
  const d = await discoverGoogle(issuer);
  const entry = cache.get(issuer)!;
  if (!refresh && entry.jwks && Date.now() - entry.jwks.at < 60 * 60_000) return entry.jwks.keys;
  const set = await getJson<{ keys?: Jwk[] }>(d.jwks_uri);
  entry.jwks = { at: Date.now(), keys: Array.isArray(set.keys) ? set.keys : [] };
  return entry.jwks.keys;
}

export const safeNext = (next: unknown) =>
  typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "";

export async function googleAuthorizationUrl(pending: PendingStore, next: string): Promise<string> {
  if (!googleEnabled()) throw new GoogleAuthError("not_configured", "Google sign-in is not configured.");
  const d = await discoverGoogle();
  const state = b64url(randomBytes(24));
  const nonce = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(32));
  await pending.savePending(sha256(state), { nonce, verifier, next: safeNext(next) });
  const url = new URL(d.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.google.clientId!,
    redirect_uri: config.google.redirectUri!,
    scope: config.google.scope,
    state,
    nonce,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    // `hd` takes one domain and is only a hint; both approved domains are enforced on the ID token.
    prompt: "select_account",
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

export async function verifyGoogleIdToken(
  idToken: string,
  expected: { issuer: string; clientId: string; nonce: string; studentDomain?: string; staffDomain?: string; now?: number; demoAllowedEmails?: ReadonlySet<string> }
): Promise<GoogleVerifiedIdentity> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new GoogleAuthError("malformed_token", "The Google sign-in response was invalid.");
  let header: { alg?: string; kid?: string };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw new GoogleAuthError("malformed_token", "The Google sign-in response was invalid.");
  }
  if (!header.alg || !ALGS.has(header.alg)) throw new GoogleAuthError("bad_alg", "The Google sign-in response used an unsupported signature.");
  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], "base64url");
  const pick = (list: Jwk[]) => list.filter((k) => (!header.kid || k.kid === header.kid) && (!k.use || k.use === "sig") && (!k.alg || k.alg === header.alg));
  let candidates = pick(await googleKeys(expected.issuer));
  if (!candidates.length) candidates = pick(await googleKeys(expected.issuer, true));
  if (!candidates.some((k) => { try { return verifyJws(header.alg!, signingInput, signature, k); } catch { return false; } })) {
    throw new GoogleAuthError("bad_signature", "The Google sign-in response couldn't be verified.");
  }
  const now = Math.floor((expected.now ?? Date.now()) / 1000);

  // Issuer check
  const isGoogle = (iss: unknown) => iss === "https://accounts.google.com" || iss === "accounts.google.com";
  if (isGoogle(expected.issuer)) {
    if (!isGoogle(claims.iss)) throw new GoogleAuthError("wrong_issuer", "The Google sign-in came from an unexpected provider.");
  } else if (claims.iss !== expected.issuer) {
    throw new GoogleAuthError("wrong_issuer", "The Google sign-in came from an unexpected provider.");
  }

  // Audience check
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(expected.clientId)) throw new GoogleAuthError("wrong_audience", terms("The Google sign-in wasn't issued for Mail2Go."));
  if (aud.length > 1 && claims.azp !== expected.clientId) throw new GoogleAuthError("wrong_audience", terms("The Google sign-in wasn't issued for Mail2Go."));

  // Expiry & Timestamps
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S < now) throw new GoogleAuthError("expired", "Your Google sign-in has expired. Please try again.");
  if (typeof claims.iat !== "number" || claims.iat - CLOCK_SKEW_S > now) throw new GoogleAuthError("bad_iat", "The Google sign-in response was invalid.");
  if (typeof claims.nonce !== "string" || claims.nonce !== expected.nonce) throw new GoogleAuthError("bad_nonce", "The Google sign-in response didn't match this browser session.");
  if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) throw new GoogleAuthError("bad_subject", "The Google sign-in response was invalid.");

  // email_verified MUST be true
  const verified = claims.email_verified === true || claims.email_verified === "true";
  if (!verified) throw new GoogleAuthError("email_not_verified", "Your Google account email address is not verified.");

  // Production accepts only approved Workspace domains. Demo may accept only explicitly listed
  // personal Gmail addresses; credentials and the deployment-mode guard are still required.
  const studentDomain = (expected.studentDomain ?? config.google.studentDomain).toLowerCase();
  const staffDomain = (expected.staffDomain ?? config.google.staffDomain).toLowerCase();
  const tokenHd = typeof claims.hd === "string" ? claims.hd.trim().toLowerCase() : "";
  const email = (typeof claims.email === "string" ? claims.email : "").trim().toLowerCase();
  if (!email.includes("@")) throw new GoogleAuthError("no_email", "Your Google account did not provide an email address.");
  const demoKind = config.demoMode && config.google.demoEnabled && expected.demoAllowedEmails?.has(email) ? demoGoogleEmailKind(email) : null;
  if (!demoKind) {
    if (!tokenHd) throw new GoogleAuthError("personal_account", terms("Personal Google accounts can't be used. Continue with your university Google account."));
    if (tokenHd !== studentDomain && tokenHd !== staffDomain) throw new GoogleAuthError("invalid_workspace_domain", "This Google account isn't from an approved domain.");
  }

  // The address itself must be in the approved domain, except for the exact demo allow-list.
  // Both the organisation (`hd`) and the address must be approved. They may differ when one domain is a
  // secondary domain of the other's Workspace; the address's domain decides student vs staff.
  const emailDomain = email.slice(email.lastIndexOf("@") + 1);
  if (!demoKind && emailDomain !== studentDomain && emailDomain !== staffDomain) throw new GoogleAuthError("domain_mismatch", "This Google account's address isn't in an approved domain.");

  let kind: "student" | "staff" = "staff";
  let studentNumber: string | undefined;
  if (demoKind) {
    kind = demoKind;
  } else if (emailDomain === studentDomain) {
    studentNumber = googleStudentNumber(email) ?? undefined;
    if (!studentNumber) throw new GoogleAuthError("invalid_student_email", terms("This address doesn't match the student email format."));
    kind = "student";
  }

  const name = typeof claims.name === "string" && claims.name.length <= 120 ? claims.name : undefined;
  return {
    issuer: claims.iss as string,
    subject: claims.sub,
    email,
    kind,
    studentNumber,
    name,
    hostedDomain: tokenHd,
    emailVerified: true,
  };
}

export async function completeGoogleLogin(
  pending: PendingStore,
  code: string,
  state: string
): Promise<{ identity: GoogleVerifiedIdentity; next: string }> {
  if (!googleEnabled()) throw new GoogleAuthError("not_configured", "Google sign-in is not configured.");
  const p = await pending.takePending(sha256(state));
  if (!p) throw new GoogleAuthError("unknown_state", "Sign-in link expired or was already used. Please try again.");
  if (Date.now() - p.createdAt > PENDING_TTL_MS) throw new GoogleAuthError("expired_state", "Sign-in link expired. Please try again.");
  const d = await discoverGoogle();
  const tokenRes = await fetch(d.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: config.google.redirectUri!,
      client_id: config.google.clientId!,
      client_secret: config.google.clientSecret!,
      code_verifier: p.verifier,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!tokenRes.ok) throw new GoogleAuthError("token_exchange", "Google sign-in could not be completed.");
  const { id_token } = (await tokenRes.json()) as { id_token?: string };
  if (!id_token) throw new GoogleAuthError("no_id_token", "Google sign-in response contained no identity token.");
  const identity = await verifyGoogleIdToken(id_token, {
    issuer: config.google.issuer,
    clientId: config.google.clientId!,
    nonce: p.nonce,
    demoAllowedEmails: config.demoMode && config.google.demoEnabled
      ? new Set([...config.google.demoStudentEmails, ...config.google.demoStaffEmails])
      : undefined,
  });
  return { identity, next: p.next };
}

export function resetGoogleCache() {
  cache.clear();
}
