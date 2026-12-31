import { terms } from "../../../frontend/src/lib/organization";
import { createHash, randomBytes } from "node:crypto";
import { Body, Controller, Get, Headers, HttpCode, HttpException, Inject, Ip, Module, Param, Post, Put, Query, Res } from "@nestjs/common";
import { z } from "zod";
import { authenticatePassword, resolveAuthorizationContext, resolveSession, revokeSession, SignInRefused, type AuthenticatedIdentity } from "./auth";
import type { PostgresConnection } from "./connection";
import { clearSessionCookies, parseCookies, setSessionCookies, SESSION_COOKIE } from "../session-cookies";
import { assignRecipient, assignStorage, confirmHandover, markReadyWithConfirmations, placeOnHold, recordShelfSearch, registerParcelWithAssignments, releaseHold, sendParcelReminder, transitionParcel, verifyPickup } from "./parcel-workflows";
import { issuePickupCredential } from "./credentials";
import { auditExportCsv } from "../../../frontend/src/lib/domain/audit-export";
import { auditExport, auditPage, createStorage, hasPermission, pageStorage, updateStorage } from "./admin-storage";
import { createReadRepositories } from "./repositories";
import { AccountLinkError, completeAccountLink, issueActivation, requestAccountLink } from "./account-links";
import { completeOnboarding, completeStudentRegistration, confirmGoogleAccountLink, decideStaffAccess, listStaffAccessRequests, onboardingState, pgPendingStore, RegistrationError, requestStudentRegistration, resolveGoogleIdentity, resolveSsoIdentity, revokeStaffAccess, verificationPreview } from "./registration";
import { authorizationUrl, completeLogin, SsoError, ssoEnabled } from "../sso";
import { completeGoogleLogin, googleAuthorizationUrl, GoogleAuthError } from "../google-auth";
import { config, googleEnabled } from "../config";
import { PostgresRateLimitStore } from "./rate-limit";
import { IdentityController, IDENTITY_DB } from "./identity-controller";
import { OtpController, OTP_DB } from "./otp-controller";
import { requireRecentPasskey, IdentityError } from "./identity";
import { hashKey, rule, type RuleName } from "../rate-limit";
import { cancelProxyRequest, createProxyRequest, listStaffProxyRequests, listStudentProxyRequests, reviewProxyRequest } from "./proxy";
import { commitImport, previewImport } from "./import";
import { normalizeTracking, resolveRecipient, rotateDeliveryReference, studentDeliveryDetails } from "./delivery";
import { decideClaim, listCentreClaims, listMyClaims, sendNameConfirmation, submitClaim, listLikelyMatches } from "./claims";
import { activityPage, collectionsPage } from "./history";
import { releaseSha } from "../release";
import { authorizeReturn, cancelReturn, completeReturn, effectivePolicyVersion, ENFORCED_POLICY_FIELDS, parcelCentre, policyHistory, requestReturn, ReturnError, returnCaseCentre, savePolicyVersion, unclaimedView } from "./returns";
import { addLegalHold, holdTargetCentres, legalHold, releaseLegalHold, RetentionError, retentionView, setRetentionPolicy } from "./retention";
import { DEFAULT_POLICY } from "../../../frontend/src/lib/domain/policy";
import { deletionMode, deletionPlan, erasePerson, erasurePreview, runDeletion } from "./deletion";

/** Ownership evidence (see verifyEvidence in parcel-workflows): checked against the directory by the server. */
// "verified_claim" is deliberately not accepted here: only claim approval (decideClaim) may use it.
const recipientEvidenceSchema = z.object({ method: z.string().max(40).refine((m) => m !== "verified_claim", "Use the claims queue to approve a claim."), labelIdentifier: z.string().max(200).optional(), labelName: z.string().max(200).optional(), shipmentRecordType: z.string().max(40).optional(), shipmentReference: z.string().max(80).optional(), idCardChecked: z.boolean().optional(), recordShowsTrackingAndRecipient: z.boolean().optional() }).strict();
const DELETION_OFF_REASON = "Deletion is disabled on this server. Whoever runs it can allow it with UNIMAIL_RETENTION_DELETION.";
const auditQuerySchema = z.object({ from: z.string().datetime().optional(), to: z.string().datetime().optional(), centreId: z.string().max(100).optional(), source: z.enum(["operations", "security"]).optional(), actions: z.string().max(400).optional(), page: z.coerce.number().int().min(1).max(10_000).optional(), pageSize: z.coerce.number().int().min(1).max(200).optional(), format: z.enum(["csv", "json"]).optional() });
const loginSchema = z.object({ email: z.string().min(3).max(200), password: z.string().min(1).max(200), role: z.enum(["student", "staff"]).optional() });
const accountLinkRequestSchema = z.object({ email: z.string().email().max(200) });
const accountLinkConfirmSchema = z.object({ token: z.string().min(20).max(200), password: z.string().min(8).max(200) });
const registerRequestSchema = z.object({ email: z.string().email().max(200) });
const registerCompleteSchema = z.object({ token: z.string().min(20).max(200), password: z.string().min(8).max(200), displayName: z.string().min(2).max(80), campusId: z.string().min(1).max(100) });
const onboardingSchema = z.object({ displayName: z.string().min(2).max(80), campusId: z.string().min(1).max(100) });
const staffDecisionSchema = z.union([
  z.object({ approve: z.literal(true), centreId: z.string().min(1).max(100), role: z.enum(["counter_staff", "supervisor"]), permissions: z.array(z.string().max(60)).max(10).default([]) }),
  z.object({ approve: z.literal(false), note: z.string().max(300).optional() }),
]);
const REGISTRATION_STATUS: Record<RegistrationError["code"], number> = { NOT_ELIGIBLE: 403, CONFLICT: 409, DISABLED: 403, PENDING: 403, INVALID_TOKEN: 401, NOT_FOUND: 404, FORBIDDEN: 403, VALIDATION: 400, NOT_CONFIGURED: 503 };
const registrationFailure = (error: unknown) => error instanceof RegistrationError ? new HttpException({ ok: false, error: { code: error.code, message: error.message } }, REGISTRATION_STATUS[error.code]) : error;
type Redirector = { redirect(status: number, url: string): void };
const LINK_REQUESTED = "If an account exists for that email, a secure link has been sent to its registered email address.";
const bearer = (header: string | undefined) => header?.startsWith("Bearer ") ? header.slice(7) : undefined;
const POSTGRES_DB = Symbol("PostgresDb");
type CookieResponse = { cookie(name: string, value: string, opts: Record<string, unknown>): void; clearCookie(name: string, opts: Record<string, unknown>): void };
/** Mail2Go passwords and their reset links, once retired (UNIMAIL_LEGACY_PASSWORD_LOGIN=false). Hashes are kept. */
const passwordRetired = () => { if (!config.legacyPasswordLogin) throw new HttpException({ ok: false, error: { code: "GONE", message: terms("Password sign-in has been retired. Sign in with a code sent to your university email, or with your passkey.") } }, 410); };
/** With the eligibility registry on (UNIMAIL_OTP_ENABLED), accounts are only ever created from it. */
/** Staff never receive a usable pickup code: only the student's own endpoint issues one. */
const maskPickupToken = (token: string) => `••••-${token.slice(-4)}`;

const registrationClosed = () => { if (config.otp.enabled) throw new HttpException({ ok: false, error: { code: "GONE", message: terms("There's no separate sign-up. Sign in with your university email — your account is set up automatically.") } }, 410); };

/** Admin sections the PostgreSQL runtime doesn't serve yet; the admin UI shows them as unavailable instead of failing. */
const UNAVAILABLE_ADMIN_SECTIONS = ["analytics.view", "analytics.export", "monitoring.view", "alerts.manage", "admin.identity.manage", "pickup.exception"];

@Controller("api")
class PostgresAuthController {
  private readonly limiter: PostgresRateLimitStore;
  constructor(@Inject(POSTGRES_DB) private readonly db: PostgresConnection) { this.limiter = new PostgresRateLimitStore(db); }

  /** Shared PostgreSQL counters (same rules and thresholds as the SQLite runtime). */
  private async limit(name: RuleName, parts: string[], counting = true) {
    const r = rule(name);
    const decision = counting ? await this.limiter.hit(hashKey(r, ...parts), r) : await this.limiter.peek(hashKey(r, ...parts), r);
    return decision.allowed ? null : Math.ceil(decision.retryAfterMs / 1000);
  }

  private async enforce(name: RuleName, parts: string[]) {
    const wait = await this.limit(name, parts);
    if (wait !== null) throw new HttpException({ ok: false, error: { code: "RATE_LIMITED", message: "Too many attempts. Please wait and try again.", retryAfterSeconds: wait } }, 429);
  }

  /** Public tracking lookup: the tracking number, a broad status and whether an owner is confirmed. Never internal states or people. */
  @Get("tracking/:tracking")
  async publicTracking(@Param("tracking") tracking: string, @Ip() ip: string) {
    await this.enforce("tracking.source", [ip]);
    const value = normalizeTracking(tracking);
    if (value.length < 4 || value.length > 80) throw new HttpException({ ok: false, error: { code: "NOT_FOUND", message: "Tracking number is not registered yet." } }, 404);
    const row = (await this.db.query<{ trackingNumber: string; status: string; ownerVerified: boolean }>(`SELECT tracking_number AS "trackingNumber",status,(student_user_id IS NOT NULL) AS "ownerVerified" FROM parcels WHERE upper(regexp_replace(tracking_number,'[^A-Za-z0-9]','','g'))=$1 AND status NOT IN ('returned') LIMIT 1`, [value])).rows[0];
    if (!row) throw new HttpException({ ok: false, error: { code: "NOT_FOUND", message: "Tracking number is not registered yet." } }, 404);
    const status = row.status === "ready" || row.status === "collected" ? row.status : "processing";
    return { trackingNumber: row.trackingNumber, status, ownerVerified: row.ownerVerified };
  }

  private async staffContext(authorization: string | undefined, cookieHeader: string | undefined) {
    const token = bearer(authorization) ?? parseCookies(cookieHeader)[SESSION_COOKIE];
    if (!token) throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Please sign in." } }, 401);
    try {
      const identity = await resolveSession(this.db, token);
      const context = await resolveAuthorizationContext(this.db, identity);
      if (context.role !== "staff") throw new Error("Staff authorization required.");
      return { token, context: { ...context, actorId: identity.userId } };
    } catch (error) {
      const status = error instanceof Error && (error.message.includes("authorized") || error.message.includes("Staff authorization")) ? 403 : 401;
      throw new HttpException({ ok: false, error: { code: status === 403 ? "FORBIDDEN" : "UNAUTHORIZED", message: status === 403 ? "Staff authorization required." : "Your session has expired." } }, status);
    }
  }

  private async identityContext(authorization: string | undefined, cookieHeader: string | undefined, role: "student" | "staff") {
    const token = bearer(authorization) ?? parseCookies(cookieHeader)[SESSION_COOKIE];
    if (!token) throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Please sign in." } }, 401);
    try {
      const identity = await resolveSession(this.db, token);
      if (identity.role !== role) throw new Error("Role is not authorized.");
      const context = await resolveAuthorizationContext(this.db, identity);
      return { token, identity, context: { ...context, actorId: identity.userId } };
    } catch { throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Your session is invalid or unauthorized." } }, 401); }
  }

  /** With Mail2Go ID on, approving or revoking staff needs a passkey check in the last few minutes. */
  private async stepUp(authorization: string | undefined, cookieHeader: string | undefined) {
    if (!config.id.enabled) return;
    const t = bearer(authorization) ?? parseCookies(cookieHeader)[SESSION_COOKIE];
    try { await requireRecentPasskey(this.db, t ?? ""); } catch (e) { if (e instanceof IdentityError) throw new HttpException({ ok: false, error: { code: e.code, message: e.message } }, 403); throw e; }
  }

  private async adminCentre(authorization: string | undefined, cookieHeader: string | undefined, requested?: string, permission = "admin.storage.manage") {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const centreId = requested ?? context.collectionCentreId;
    if (!centreId || !(await hasPermission(this.db, context.actorId, permission, centreId))) throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: `${permission} is not permitted for this centre.` } }, 403);
    return { context, centreId };
  }

  @Get("health") async health() {
    await this.db.query("SELECT 1");
    return { ok: true, service: "unimail-api", db: true, provider: "postgres", releaseSha: releaseSha() };
  }

  @Get("version") version() { return { service: "api", releaseSha: releaseSha() }; }

  @Post("auth/login") @HttpCode(200)
  async login(@Body() body: unknown, @Headers("x-unimail-client") webClient: string | undefined, @Ip() ip: string, @Res({ passthrough: true }) res: CookieResponse) {
    passwordRetired();
    const input = loginSchema.safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Email and password are required." } }, 400);
    await this.enforce("login.source", [ip]);
    // Failures per account. The attempt is counted before the password is checked, so parallel guesses can't
    // slip past the limit, and handed back when the password was right. Unknown addresses count the same way.
    const accountRule = rule("login.account");
    const accountKey = hashKey(accountRule, input.data.email.trim().toLowerCase());
    const startedAt = Date.now();
    const attempt = await this.limiter.hit(accountKey, accountRule, startedAt);
    const wait = attempt.allowed ? null : Math.ceil(attempt.retryAfterMs / 1000);
    if (wait !== null) throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Too many failed sign-in attempts. Try again in 15 minutes.", retryAfterSeconds: wait } }, 401);
    let result: Awaited<ReturnType<typeof authenticatePassword>>;
    try { result = await authenticatePassword(this.db, input.data.email, input.data.password, input.data.role); } catch (error) {
      if (!(error instanceof SignInRefused)) { await this.limiter.refund(accountKey, accountRule, startedAt); throw error; }
      if (error.role) {
        await this.limiter.refund(accountKey, accountRule, startedAt);
        throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: terms(`This account is registered as ${error.role}, not ${input.data.role}.`) } }, 403);
      }
      throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Invalid credentials." } }, 401);
    }
    await this.limiter.refund(accountKey, accountRule, startedAt);
    setSessionCookies(res, result.token, result.expiresAt.toISOString());
    const viewer = await this.viewer(result.identity, result.expiresAt);
    return { ...(webClient ? {} : { token: result.token }), viewer, identity: result.identity, expiresAt: result.expiresAt.toISOString(), snapshot: await this.snapshot(result.identity, viewer) };
  }

  // ------------------------------------------------------------ institutional sign-in (OIDC)

  @Get("auth/sso/config") ssoConfig() {
    // Google is the institutional sign-in; Microsoft stays configured-off and hidden while Google is enabled.
    return { enabled: ssoEnabled() && !googleEnabled(), label: config.oidc.label };
  }

  @Get("auth/sso/start") async ssoStart(@Query("next") next: string | undefined, @Ip() ip: string, @Res() res: Redirector) {
    const back = (message: string) => res.redirect(302, `${config.webUrl}/login?error=${encodeURIComponent(message)}`);
    if (!ssoEnabled()) return back(terms("University sign-in isn't configured."));
    if ((await this.limit("sso.source", [ip])) !== null) return back("Too many attempts. Please wait and try again.");
    try { res.redirect(302, await authorizationUrl(pgPendingStore(this.db), next ?? "")); } catch { back(terms("University sign-in is unavailable right now.")); }
  }

  /** The provider returns here (through the web origin's /api proxy); the session goes only into the HttpOnly cookie. */
  @Get("auth/sso/callback") async ssoCallback(@Query("code") code: string | undefined, @Query("state") state: string | undefined, @Query("error") error: string | undefined, @Ip() ip: string, @Res() res: Redirector & CookieResponse) {
    const back = (message: string) => res.redirect(302, `${config.webUrl}/login?error=${encodeURIComponent(message)}`);
    if (error || !code || !state) return back(terms("University sign-in was cancelled."));
    if ((await this.limit("sso.source", [ip])) !== null) return back("Too many attempts. Please wait and try again.");
    try {
      const { identity, next } = await completeLogin(pgPendingStore(this.db), code, state);
      const outcome = await resolveSsoIdentity(this.db, identity);
      if (outcome.kind === "access_requested") return res.redirect(302, `${config.webUrl}/login?notice=access_requested`);
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + config.sessionTtlMs);
      await this.db.query(`INSERT INTO legacy_auth_sessions (token_hash,account_id,created_at,expires_at) VALUES ($1,$2,now(),$3)`, [createHash("sha256").update(token).digest("hex"), outcome.accountId, expiresAt]);
      setSessionCookies(res, token, expiresAt.toISOString());
      res.redirect(302, `${config.webUrl}/login/sso#${new URLSearchParams({ next: outcome.needsCentre ? "/staff/centre" : outcome.onboarding ? "/student/onboarding" : next })}`);
    } catch (e) {
      back(e instanceof SsoError || e instanceof RegistrationError ? e.message : terms("University sign-in could not be completed."));
    }
  }

  // ------------------------------------------------------------ Google Workspace sign-in (students and staff)

  /** Session for an account after a verified sign-in: same server-side session and cookies as password sign-in. */
  private async startSession(res: CookieResponse, accountId: string) {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + config.sessionTtlMs);
    await this.db.query(`INSERT INTO legacy_auth_sessions (token_hash,account_id,created_at,expires_at) VALUES ($1,$2,now(),$3)`, [createHash("sha256").update(token).digest("hex"), accountId, expiresAt]);
    setSessionCookies(res, token, expiresAt.toISOString());
  }

  @Get("auth/google/config")
  googleConfig() {
    return { enabled: googleEnabled(), label: config.google.label };
  }

  @Get("auth/google/start")
  async googleStart(@Query("next") next: string | undefined, @Ip() ip: string, @Res() res: Redirector) {
    const back = (message: string) => res.redirect(302, `${config.webUrl}/login?error=${encodeURIComponent(message)}`);
    if (!googleEnabled()) return back("Google sign-in isn't available yet.");
    if ((await this.limit("sso.source", [ip])) !== null) return back("Too many attempts. Please wait and try again.");
    try { res.redirect(302, await googleAuthorizationUrl(pgPendingStore(this.db), next ?? "")); } catch { back("Google sign-in is unavailable right now."); }
  }

  /** Google returns here through the web origin's /api proxy; the session goes only into the HttpOnly cookie. */
  @Get("auth/google/callback")
  async googleCallback(@Query("code") code: string | undefined, @Query("state") state: string | undefined, @Query("error") error: string | undefined, @Ip() ip: string, @Res() res: Redirector & CookieResponse) {
    const back = (message: string) => res.redirect(302, `${config.webUrl}/login?error=${encodeURIComponent(message)}`);
    if (error || !code || !state) return back("Google sign-in was cancelled.");
    if ((await this.limit("sso.source", [ip])) !== null) return back("Too many attempts. Please wait and try again.");
    try {
      const { identity, next } = await completeGoogleLogin(pgPendingStore(this.db), code, state);
      const outcome = await resolveGoogleIdentity(this.db, identity);
      if (outcome.kind === "access_requested") return res.redirect(302, `${config.webUrl}/staff/login?notice=access_requested`);
      if (outcome.kind === "link_pending") return res.redirect(302, `${config.webUrl}/login?notice=google_link_sent`);
      await this.startSession(res, outcome.accountId);
      res.redirect(302, `${config.webUrl}/login/sso#${new URLSearchParams({ next: outcome.needsCentre ? "/staff/centre" : outcome.onboarding ? "/student/onboarding" : next })}`);
    } catch (e) {
      back(e instanceof GoogleAuthError || e instanceof RegistrationError ? e.message : "Google sign-in could not be completed.");
    }
  }

  /**
   * Confirms linking Google sign-in to an existing account. Only the emailed token is accepted: the Google
   * identity was verified and stored by the server when the token was issued, never taken from a request.
   */
  @Post("auth/google/confirm-link") @HttpCode(200)
  async confirmGoogleLink(@Body() body: unknown, @Ip() ip: string, @Res({ passthrough: true }) res: CookieResponse) {
    const input = z.object({ token: z.string().min(20).max(200) }).strict().safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "This link is incomplete." } }, 400);
    await this.enforce("reset.confirm.source", [ip]);
    try {
      const outcome = await confirmGoogleAccountLink(this.db, input.data.token);
      if (outcome.kind !== "session") return { ok: true, message: "Google sign-in is linked. Your access request is waiting for approval." };
      await this.startSession(res, outcome.accountId);
      return { ok: true, message: "Google sign-in is now linked to your account.", role: outcome.role, onboarding: outcome.onboarding, needsCentre: !!outcome.needsCentre };
    } catch (e) {
      throw registrationFailure(e);
    }
  }

  /**
   * Cheap change marker for the caller's view (indexed aggregates only). Clients poll this often and
   * fetch the full snapshot only when it changes, so new parcels and status changes show up within seconds.
   */
  @Get("sync/version") async syncVersion(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const token = bearer(authorization) ?? parseCookies(cookieHeader)[SESSION_COOKIE];
    const identity = token ? await resolveSession(this.db, token).catch(() => null) : null;
    if (!identity) throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Please sign in." } }, 401);
    if (identity.role === "student") {
      const r = await this.db.query<{ v: string }>(`SELECT concat_ws('|',(SELECT concat(count(*),':',max(updated_at)) FROM parcels WHERE student_user_id=$1),(SELECT concat(count(*),':',count(read_at),':',max(created_at)) FROM notifications WHERE student_user_id=$1)) AS v`, [identity.userId]);
      return { version: r.rows[0].v };
    }
    const scope = await resolveAuthorizationContext(this.db, identity).catch(() => null);
    if (!scope?.collectionCentreId) throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: "Staff authorization required." } }, 403);
    const r = await this.db.query<{ v: string }>(`SELECT concat(count(*),':',max(updated_at)) AS v FROM parcels WHERE collection_centre_id=$1`, [scope.collectionCentreId]);
    return { version: r.rows[0].v };
  }

  @Get("auth/me") async me(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const token = bearer(authorization) ?? parseCookies(cookieHeader)[SESSION_COOKIE];
    if (!token) throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Please sign in." } }, 401);
    let identity: AuthenticatedIdentity;
    try { identity = await resolveSession(this.db, token); } catch { throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Your session has expired." } }, 401); }
    const viewer = await this.viewer(identity, new Date(Date.now() + config.sessionTtlMs));
    const onboarding = identity.role === "student" && !(await onboardingState(this.db, identity.userId).catch(() => ({ onboarded: true }))).onboarded;
    return { ...viewer, onboarding };
  }

  // ------------------------------------------------------------ student self-registration and onboarding

  @Post("auth/register/student") @HttpCode(200)
  async registerStudent(@Body() body: unknown, @Ip() ip: string) {
    registrationClosed();
    const input = registerRequestSchema.safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: terms("Enter your student email address.") } }, 400);
    await this.enforce("register.source", [ip]);
    try {
      // Format is public information; existence is not. Throttled or existing addresses get the same reply.
      if ((await this.limit("register.account", [input.data.email.trim().toLowerCase()])) === null && (await requestStudentRegistration(this.db, input.data.email)) === "invalid_address") {
        throw new HttpException({ ok: false, error: { code: "VALIDATION", message: terms("Use your university student email address.") } }, 400);
      }
    } catch (e) { throw registrationFailure(e); }
    return { ok: true, message: terms("Check your student inbox for a link to confirm your address. It expires in 30 minutes.") };
  }

  @Get("auth/register/verify")
  async registrationPreview(@Query("token") token: string | undefined, @Ip() ip: string) {
    await this.enforce("reset.confirm.source", [ip]);
    try { return { ok: true, value: await verificationPreview(this.db, token ?? "") }; } catch (e) { throw registrationFailure(e); }
  }

  @Post("auth/register/complete") @HttpCode(201)
  async completeRegistration(@Body() body: unknown, @Ip() ip: string) {
    registrationClosed();
    const input = registerCompleteSchema.safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: terms("Enter your name, campus and a password of at least 8 characters.") } }, 400);
    await this.enforce("reset.confirm.source", [ip]);
    try { await completeStudentRegistration(this.db, input.data.token, input.data); return { ok: true, message: terms("Your Mail2Go account is ready. You can sign in now.") }; } catch (e) { throw registrationFailure(e); }
  }

  /** Reachable before onboarding: only a valid student session is required, not a campus membership. */
  private async studentSession(authorization: string | undefined, cookieHeader: string | undefined) {
    const token = bearer(authorization) ?? parseCookies(cookieHeader)[SESSION_COOKIE];
    if (!token) throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Please sign in." } }, 401);
    const identity = await resolveSession(this.db, token).catch(() => null);
    if (!identity || identity.role !== "student") throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Your session is invalid or unauthorized." } }, 401);
    return identity;
  }

  @Get("student/onboarding")
  async onboarding(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const identity = await this.studentSession(authorization, cookieHeader);
    try { return { ok: true, value: await onboardingState(this.db, identity.userId) }; } catch (e) { throw registrationFailure(e); }
  }

  @Post("student/onboarding") @HttpCode(200)
  async saveOnboarding(@Body() body: unknown, @Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const identity = await this.studentSession(authorization, cookieHeader);
    const input = onboardingSchema.safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: terms("Enter your name and choose your campus.") } }, 400);
    try { await completeOnboarding(this.db, identity.userId, input.data); return { ok: true, value: await onboardingState(this.db, identity.userId) }; } catch (e) { throw registrationFailure(e); }
  }

  // ------------------------------------------------------------ staff access administration

  @Get("admin/staff-requests")
  async staffRequests(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    return { ok: true, value: await listStaffAccessRequests(this.db, context.actorId) };
  }

  @Post("admin/staff-requests/:id/decision") @HttpCode(200)
  async decideStaffRequest(@Param("id") requestId: string, @Body() body: unknown, @Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    await this.enforce("admin.write", [context.actorId]);
    await this.stepUp(authorization, cookieHeader);
    const input = staffDecisionSchema.safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Choose approve (with centre and role) or reject." } }, 400);
    try { await decideStaffAccess(this.db, context.actorId, requestId, input.data); return { ok: true }; } catch (e) { throw registrationFailure(e); }
  }

  @Post("admin/staff/:id/revoke") @HttpCode(200)
  async revokeStaff(@Param("id") staffUserId: string, @Body() body: unknown, @Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    await this.enforce("admin.write", [context.actorId]);
    await this.stepUp(authorization, cookieHeader);
    const reason = z.object({ reason: z.string().min(3).max(300) }).safeParse(body);
    if (!reason.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Give a reason for revoking access." } }, 400);
    try { await revokeStaffAccess(this.db, context.actorId, staffUserId, reason.data.reason); return { ok: true }; } catch (e) { throw registrationFailure(e); }
  }

  @Post("auth/password-reset/request") @HttpCode(200)
  async requestAccountLink(@Body() body: unknown, @Ip() ip: string) {
    passwordRetired();
    const input = accountLinkRequestSchema.safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Enter a valid email address." } }, 400);
    await this.enforce("reset.source", [ip]);
    // Same reply whether the account exists, is unactivated, disabled or throttled, so accounts can't be probed.
    if ((await this.limit("reset.account", [input.data.email.trim().toLowerCase()])) === null) await requestAccountLink(this.db, input.data.email);
    return { ok: true, message: LINK_REQUESTED };
  }

  @Post("auth/password-reset/confirm") @HttpCode(200)
  async confirmAccountLink(@Body() body: unknown, @Ip() ip: string) {
    passwordRetired();
    const input = accountLinkConfirmSchema.safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Use a valid link and a password of at least 8 characters." } }, 400);
    await this.enforce("reset.confirm.source", [ip]);
    try {
      const purpose = await completeAccountLink(this.db, input.data.token, input.data.password);
      const message = purpose === "activation" ? terms("Your Mail2Go account is activated. You can sign in now.") : "Your password has been updated. You can sign in now.";
      return { ok: true, message, purpose };
    } catch (error) {
      if (error instanceof AccountLinkError) throw new HttpException({ ok: false, error: { code: error.code === "WEAK_PASSWORD" ? "VALIDATION" : "UNAUTHORIZED", message: error.message } }, error.code === "WEAK_PASSWORD" ? 400 : 401);
      throw error;
    }
  }

  @Post("admin/accounts/:id/activation") @HttpCode(202)
  async inviteAccount(@Param("id") accountId: string, @Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    await this.enforce("admin.write", [context.actorId]);
    try {
      await issueActivation(this.db, context.actorId, accountId);
      return { ok: true, value: { message: "Activation link queued for the account's registered email address." } };
    } catch (error) {
      if (error instanceof AccountLinkError) throw new HttpException({ ok: false, error: { code: error.code, message: error.message } }, error.code === "NOT_FOUND" ? 404 : 409);
      throw error;
    }
  }

  private async viewer(identity: AuthenticatedIdentity, expiresAt: Date) {
    const row = await this.db.query<{ email: string; name: string }>(`SELECT email,COALESCE(display_name,email) AS name FROM users WHERE id=$1`, [identity.userId]);
    return { role: identity.role, subjectId: identity.userId, email: row.rows[0]?.email ?? "", name: row.rows[0]?.name ?? "", expiresAt: expiresAt.toISOString() };
  }

  private async snapshot(identity: AuthenticatedIdentity, viewer?: { role: "student" | "staff"; subjectId: string; email: string; name: string; expiresAt: string }) {
    const repos = createReadRepositories(this.db);
    if (identity.role === "student") {
      const scope = await resolveAuthorizationContext(this.db, identity);
      return { viewer: viewer ?? await this.viewer(identity, new Date(Date.now() + config.sessionTtlMs)), snapshot: await repos.studentSnapshot(identity.userId, scope.campusId) };
    }
    const staffScope = await resolveAuthorizationContext(this.db, identity);
    const data = await repos.hydrate({ campusId: staffScope.campusId }, false);
    if (staffScope.collectionCentreId) {
      const centreId = staffScope.collectionCentreId;
      data.parcels = data.parcels.filter((parcel) => parcel.collectionCentreId === centreId);
      const parcelIds = new Set(data.parcels.map((parcel) => parcel.id));
      data.locations = data.locations.filter((location) => location.collectionCentreId === centreId);
      data.notifications = data.notifications.filter((item) => parcelIds.has(item.parcelId));
      data.collections = data.collections.filter((item) => parcelIds.has(item.parcelId));
      data.proxyRequests = data.proxyRequests.filter((item) => parcelIds.has(item.parcelId));
      data.audit = data.audit.filter((item) => !item.parcelId || parcelIds.has(item.parcelId));
    }
    return { viewer: viewer ?? await this.viewer(identity, new Date(Date.now() + config.sessionTtlMs)), snapshot: data };
  }

  @Get("auth/session")
  async session(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const token = bearer(authorization) ?? parseCookies(cookieHeader)[SESSION_COOKIE];
    if (!token) throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Please sign in." } }, 401);
    let identity: AuthenticatedIdentity;
    try { identity = await resolveSession(this.db, token); } catch { throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Your session has expired." } }, 401); }
    try { return { ok: true, identity, authorization: await resolveAuthorizationContext(this.db, identity) }; }
    catch { throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: "Your account is not authorized." } }, 403); }
  }

  @Get("snapshot")
  async snapshotRoute(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { identity } = await this.identityContext(authorization, cookieHeader, "staff").catch(async () => await this.identityContext(authorization, cookieHeader, "student"));
    return this.snapshot(identity);
  }

  @Post("auth/logout") @HttpCode(200)
  async logout(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Res({ passthrough: true }) res: CookieResponse) {
    const token = bearer(authorization) ?? parseCookies(cookieHeader)[SESSION_COOKIE];
    if (token) await revokeSession(this.db, token);
    clearSessionCookies(res);
    return { ok: true };
  }

  @Get("student/parcels")
  async studentParcels(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { identity } = await this.identityContext(authorization, cookieHeader, "student");
    const result = await this.db.query(`SELECT p.id,p.tracking_number AS "trackingNumber",p.courier,p.size_class AS size,p.student_user_id AS "studentId",p.collection_centre_id AS "collectionCentreId",p.status,p.storage_location_id AS "storageLocationId",p.received_at AS "receivedAt",p.ready_at AS "readyAt",p.collected_at AS "collectedAt",p.updated_at AS "updatedAt" FROM parcels p WHERE p.student_user_id=$1 ORDER BY p.received_at DESC`, [identity.userId]);
    return result.rows;
  }

  @Post("student/parcels/:id/credential") @HttpCode(200)
  async credential(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string) {
    const { identity } = await this.identityContext(authorization, cookieHeader, "student");
    const parcel = await this.db.query<{ status: string; student_user_id: string }>(`SELECT status,student_user_id FROM parcels WHERE id=$1`, [id]);
    if (!parcel.rows[0] || parcel.rows[0].student_user_id !== identity.userId) throw new HttpException({ ok: false, error: { code: "NOT_FOUND", message: "Parcel not found." } }, 404);
    if (parcel.rows[0].status !== "ready") throw new HttpException({ ok: false, error: { code: "NOT_READY", message: "A pickup QR is only available once the parcel is ready." } }, 409);
    const issued = await issuePickupCredential(this.db, { actorId: identity.userId, studentUserId: identity.userId, verified: true, parcelId: id, expiresAt: new Date(Date.now() + config.credentialTtlMs) });
    return { ok: true, credential: { id: issued.credentialId, parcelId: id, studentId: identity.userId, code: issued.token, expiresAt: issued.expiresAt.toISOString() } };
  }

  // ------------------------------------------------------------ delivery references and ownership claims

  /** The signed-in student's own reference and their campus collection-centre address(es). */
  @Get("student/delivery-details")
  async deliveryDetails(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { identity } = await this.identityContext(authorization, cookieHeader, "student");
    try { return { ok: true, value: await studentDeliveryDetails(this.db, identity.userId) }; } catch (e) { throw new HttpException({ ok: false, error: { code: "NOT_FOUND", message: e instanceof Error ? e.message : "Not found." } }, 404); }
  }

  @Post("student/delivery-reference/rotate") @HttpCode(200)
  async rotateReference(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { identity } = await this.identityContext(authorization, cookieHeader, "student");
    await this.enforce("reference.rotate", [identity.userId]);
    return { ok: true, value: { reference: await rotateDeliveryReference(this.db, identity.userId) } };
  }

  @Get("student/claims")
  async myClaims(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { identity } = await this.identityContext(authorization, cookieHeader, "student");
    return { ok: true, value: await listMyClaims(this.db, identity.userId) };
  }

  /** Authenticated, privacy-minimal recovery lookup. Tracking alone never grants ownership. */
  @Post("student/tracking-recovery") @HttpCode(200)
  async trackingRecovery(@Body() body: unknown, @Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.identityContext(authorization, cookieHeader, "student");
    const input = z.object({ trackingNumber: z.string().min(1).max(80) }).strict().safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Enter a tracking number." } }, 400);
    const tracking = normalizeTracking(input.data.trackingNumber);
    if (tracking.length < 4 || tracking.length > 40) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Enter a valid tracking number." } }, 400);
    const rows = (await this.db.query<{ id: string; status: string; centre: string; address: string; hours: string }>(`SELECT p.id,p.status,c.name AS centre,c.address,c.hours FROM parcels p JOIN collection_centres c ON c.id=p.collection_centre_id WHERE c.campus_id=$1 AND upper(regexp_replace(p.tracking_number,'[^A-Za-z0-9]','','g'))=$2 AND p.student_user_id IS NULL AND p.status NOT IN ('collected','returned')`, [context.campusId, tracking])).rows;
    if (rows.length !== 1) return { ok: true, value: { state: rows.length > 1 ? "ambiguous" : "not_found" } };
    const row = rows[0];
    return { ok: true, value: { state: "unmatched", parcelStatus: row.status, centre: { name: row.centre, address: row.address, hours: row.hours } } };
  }

  @Post("student/claims") @HttpCode(202)
  async createClaim(@Body() body: unknown, @Ip() ip: string, @Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { identity, context } = await this.identityContext(authorization, cookieHeader, "student");
    const input = z.object({ trackingNumber: z.string().min(1).max(60), courier: z.string().max(60).optional(), evidenceType: z.string().max(40), evidenceReference: z.string().min(1).max(80), note: z.string().max(500).optional() }).strict().safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Enter the tracking number, where your shipment record is from, and its reference." } }, 400);
    await this.enforce("claim.source", [ip]);
    await this.enforce("claim.account", [identity.userId]);
    try { return { ok: true, value: await submitClaim(this.db, identity.userId, context.campusId, input.data) }; }
    catch (e) { throw new HttpException({ ok: false, error: { code: "VALIDATION", message: e instanceof Error ? e.message : "Claim rejected." } }, 400); }
  }

  /** Intake lookup: exact-name candidate count and printed-reference resolution, inside the staff member's campus. */
  @Post("staff/recipients/resolve") @HttpCode(200)
  async resolveRecipientRoute(@Body() body: unknown, @Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ labelName: z.string().max(200).optional(), reference: z.string().max(40).optional(), studentId: z.string().max(80).optional(), email: z.string().max(200).optional() }).strict().safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: terms("Enter the name, reference, student ID, or university email supplied on the label.") } }, 400);
    await this.enforce("search.account", [context.actorId]);
    return { ok: true, value: await resolveRecipient(this.db, context.campusId, input.data) };
  }

  @Get("staff/claims")
  async staffClaims(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    return { ok: true, value: await listCentreClaims(this.db, context) };
  }

  /** Unmatched parcels saved with a likely (name-only) candidate, awaiting independent verification. */
  @Get("staff/likely-matches")
  async likelyMatches(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    return { ok: true, value: await listLikelyMatches(this.db, context) };
  }

  @Post("staff/parcels/:id/name-confirmation") @HttpCode(202)
  async nameConfirmation(@Param("id") parcelId: string, @Body() body: unknown, @Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ candidateId: z.string().min(1) }).strict().safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "A candidate is required." } }, 400);
    try { return { ok: true, value: await sendNameConfirmation(this.db, context, parcelId, input.data.candidateId) }; }
    catch (e) { throw new HttpException({ ok: false, error: { code: "CONFIRMATION_REJECTED", message: e instanceof Error ? e.message : "Confirmation could not be queued." } }, 409); }
  }

  @Post("staff/claims/:id/decision") @HttpCode(200)
  async decideClaimRoute(@Param("id") claimId: string, @Body() body: unknown, @Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    await this.enforce("admin.write", [context.actorId]);
    const input = z.union([
      z.object({ decision: z.literal("approve"), recordVerified: z.boolean(), reason: z.string().max(300).optional() }).strict(),
      z.object({ decision: z.enum(["reject", "more_info"]), note: z.string().max(300) }).strict(),
    ]).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Choose approve (after verifying the record), reject or ask for more information." } }, 400);
    try { return { ok: true, value: await decideClaim(this.db, context, claimId, input.data) }; }
    catch (e) { const m = e instanceof Error ? e.message : "Decision failed."; throw new HttpException({ ok: false, error: { code: /supervisor|outside/i.test(m) ? "FORBIDDEN" : "CONFLICT", message: m } }, /supervisor|outside/i.test(m) ? 403 : 409); }
  }

  @Get("student/notifications")
  async studentNotifications(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { identity } = await this.identityContext(authorization, cookieHeader, "student");
    const result = await this.db.query(`SELECT id,student_user_id AS "studentId",parcel_id AS "parcelId",kind,title,message,read_at IS NOT NULL AS read,created_at AS "createdAt" FROM notifications n WHERE n.student_user_id=$1 AND EXISTS (SELECT 1 FROM parcels p WHERE p.id=n.parcel_id AND p.student_user_id=n.student_user_id) ORDER BY created_at DESC`, [identity.userId]);
    return result.rows;
  }

  @Post("student/notifications/read") @HttpCode(200)
  async readStudentNotifications(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { identity } = await this.identityContext(authorization, cookieHeader, "student");
    await this.db.query(`UPDATE notifications SET read_at=now() WHERE student_user_id=$1 AND read_at IS NULL`, [identity.userId]);
    return { ok: true };
  }

  @Get("student/proxy-requests")
  async studentProxyRequests(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.identityContext(authorization, cookieHeader, "student");
    return listStudentProxyRequests(this.db, context);
  }

  @Post("student/proxy-requests") @HttpCode(201)
  async createStudentProxyRequest(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const { context } = await this.identityContext(authorization, cookieHeader, "student");
    const input = z.object({ parcelId: z.string().min(1), proxyName: z.string().min(2).max(120), identityDetails: z.string().max(300).optional(), expiresAt: z.string().datetime() }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Valid parcel, collector and expiry details are required." } }, 400);
    try { return { ok: true, value: await createProxyRequest(this.db, context, input.data) }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "PROXY_REJECTED", message: error instanceof Error ? error.message : "Proxy request was rejected." } }, 409); }
  }

  @Post("student/proxy-requests/:id/cancel") @HttpCode(200)
  async cancelStudentProxyRequest(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string) {
    const { context } = await this.identityContext(authorization, cookieHeader, "student");
    try { return { ok: true, value: await cancelProxyRequest(this.db, context, id) }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "PROXY_REJECTED", message: error instanceof Error ? error.message : "Proxy cancellation was rejected." } }, 409); }
  }

  @Get("staff/notifications/outbox")
  async staffOutbox(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const result = await this.db.query(`SELECT eo.id,eo.notification_id AS "notificationId",eo.recipient,eo.subject,eo.status,eo.attempts,eo.last_error AS "lastError",eo.created_at AS "createdAt",eo.sent_at AS "sentAt" FROM email_outbox eo JOIN notifications n ON n.id=eo.notification_id JOIN parcels p ON p.id=n.parcel_id WHERE p.collection_centre_id=$1 ORDER BY eo.created_at DESC LIMIT 100`, [context.collectionCentreId]);
    return result.rows;
  }

  @Get("staff/proxy-requests")
  async staffProxyRequests(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    return listStaffProxyRequests(this.db, context);
  }

  @Post("staff/proxy-requests/:id/review") @HttpCode(200)
  async reviewStaffProxyRequest(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ status: z.enum(["approved", "rejected"]), reason: z.string().max(300).optional() }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Choose an approval decision." } }, 400);
    try { const result = await reviewProxyRequest(this.db, context, id, input.data); return { ok: true, value: { request: { ...result.request, approvalCode: undefined } } }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "PROXY_REJECTED", message: error instanceof Error ? error.message : "Proxy review was rejected." } }, 409); }
  }

  @Get("staff/students")
  async students(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Query("q") query?: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const q = `%${(query ?? "").trim()}%`;
    const result = await this.db.query(`SELECT u.id,sp.student_number AS "studentNumber",u.display_name AS name,u.email,sp.campus_id AS "campusId" FROM users u JOIN student_profiles sp ON sp.user_id=u.id JOIN campus_memberships cm ON cm.user_id=u.id WHERE sp.campus_id=$1 AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now()) AND (u.display_name ILIKE $2 OR u.email ILIKE $2 OR sp.student_number ILIKE $2) ORDER BY u.display_name LIMIT 50`, [context.campusId, q]);
    return result.rows;
  }

  @Get("staff/storage/locations")
  async locations(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const result = await this.db.query(`SELECT sl.id,sl.label,sl.storage_kind AS kind,sl.size_class AS size,sl.capacity,sl.rack,sl.level,sl.slot,sl.active,COUNT(p.id)::int AS occupancy FROM storage_locations sl LEFT JOIN parcels p ON p.storage_location_id=sl.id AND p.status NOT IN ('collected','returned') WHERE sl.collection_centre_id=$1 GROUP BY sl.id ORDER BY sl.rack,sl.level,sl.slot`, [context.collectionCentreId]);
    return result.rows;
  }

  @Get("admin/storage")
  async adminStorage(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Query() query: Record<string, string | undefined>) {
    const { centreId } = await this.adminCentre(authorization, cookieHeader, query.centreId);
    return { ok: true, value: await pageStorage(this.db, centreId, query) };
  }

  @Get("admin/me")
  async adminMe(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const grants = await this.db.query<{ permission: string; scope_type: string; scope_id: string }>(`SELECT permission,scope_type,scope_id FROM permission_grants WHERE user_id=$1 AND revoked_at IS NULL`, [context.actorId]);
    const centres = await this.db.query(`SELECT id,name,campus_id AS "campusId" FROM collection_centres ORDER BY id`);
    const campuses = await this.db.query(`SELECT id,name FROM campuses ORDER BY id`);
    const permissions: Record<string, string[]> = {};
    for (const grant of grants.rows) {
      const covered = await this.db.query<{ id: string }>(`SELECT cc.id FROM collection_centres cc JOIN campuses cp ON cp.id=cc.campus_id WHERE ($1='centre' AND cc.id=$2) OR ($1='campus' AND cp.id=$2) OR ($1='university' AND cp.university_id=$2)`, [grant.scope_type, grant.scope_id]);
      permissions[grant.permission] = [...new Set([...(permissions[grant.permission] ?? []), ...covered.rows.map((row) => row.id)])];
    }
    return { ok: true, value: { accountId: context.actorId, permissions, grants: grants.rows.map((row) => ({ permission: row.permission, scopeType: row.scope_type, scopeId: row.scope_id })), dataClassification: config.dataClassification, centres: centres.rows, campuses: campuses.rows, unavailable: UNAVAILABLE_ADMIN_SECTIONS } };
  }

  // ------------------------------------------------------------ unclaimed parcels, returns, policies, retention

  /** Centres where the signed-in staff member holds `permission` (optionally narrowed to one requested centre). */
  private async permittedCentres(actorId: string, permission: string, requested?: string): Promise<string[]> {
    const r = await this.db.query<{ id: string }>(`SELECT DISTINCT cc.id FROM permission_grants g JOIN collection_centres cc ON true JOIN campuses cp ON cp.id=cc.campus_id
      WHERE g.user_id=$1 AND g.permission=$2 AND g.revoked_at IS NULL AND ((g.scope_type='centre' AND g.scope_id=cc.id) OR (g.scope_type='campus' AND g.scope_id=cp.id) OR (g.scope_type='university' AND g.scope_id=cp.university_id)) ORDER BY cc.id`, [actorId, permission]);
    const all = r.rows.map((row) => row.id);
    if (requested && !all.includes(requested)) throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: `${permission} is not permitted for this centre.` } }, 403);
    if (!all.length) throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: `${permission} is not granted to your account.` } }, 403);
    return requested ? [requested] : all;
  }

  private async requirePermission(actorId: string, permission: string, centreId: string) {
    if (!(await hasPermission(this.db, actorId, permission, centreId))) throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: `${permission} is not permitted for this centre.` } }, 403);
  }

  private adminFailure(error: unknown): never {
    if (error instanceof HttpException) throw error;
    if (error instanceof ReturnError || error instanceof RetentionError) {
      const status = error.code === "NOT_FOUND" ? 404 : error.code === "FORBIDDEN" ? 403 : error.code === "VALIDATION" ? 400 : 409;
      throw new HttpException({ ok: false, error: { code: error.code, message: error.message } }, status);
    }
    // Database constraints (two-person rule, one open case) are the last line of defence: report, don't leak SQL.
    const code = (error as { code?: string }).code;
    if (code === "23514" || code === "23505") throw new HttpException({ ok: false, error: { code: "INVALID_TRANSITION", message: "That change conflicts with the current state of this case. Reload and try again." } }, 409);
    throw error;
  }

  @Get("admin/unclaimed")
  async adminUnclaimed(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Query("centreId") centreId?: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const centres = await this.permittedCentres(context.actorId, "unclaimed.manage", centreId);
    // Reminders are sent by the mail worker (UNIMAIL_REMINDERS_ENABLED); there is no manual sweep on this runtime.
    return { ok: true, value: { ...(await unclaimedView(this.db, centres)), remindersBy: "worker" } };
  }

  @Post("admin/returns") @HttpCode(201)
  async adminOpenReturn(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ parcelId: z.string().min(1).max(80), reason: z.string().max(280) }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Choose a parcel and give a reason." } }, 400);
    await this.enforce("admin.write", [context.actorId]);
    try {
      await this.requirePermission(context.actorId, "unclaimed.manage", await parcelCentre(this.db, input.data.parcelId));
      return { ok: true, value: await requestReturn(this.db, context.actorId, input.data) };
    } catch (error) { this.adminFailure(error); }
  }

  @Post("admin/returns/:id/authorize") @HttpCode(200)
  async adminAuthorizeReturn(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") caseId: string, @Body() body: any) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    await this.enforce("admin.write", [context.actorId]);
    try {
      await this.requirePermission(context.actorId, "return.authorize", await returnCaseCentre(this.db, caseId));
      await this.stepUp(authorization, cookieHeader);
      return { ok: true, value: await authorizeReturn(this.db, context.actorId, caseId, typeof body?.note === "string" ? body.note : "") };
    } catch (error) { this.adminFailure(error); }
  }

  @Post("admin/returns/:id/complete") @HttpCode(200)
  async adminCompleteReturn(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") caseId: string, @Body() body: any) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    await this.enforce("admin.write", [context.actorId]);
    try {
      await this.requirePermission(context.actorId, "unclaimed.manage", await returnCaseCentre(this.db, caseId));
      await this.stepUp(authorization, cookieHeader);
      return { ok: true, value: await completeReturn(this.db, context.actorId, caseId, typeof body?.carrierReference === "string" ? body.carrierReference : "") };
    } catch (error) { this.adminFailure(error); }
  }

  @Post("admin/returns/:id/cancel") @HttpCode(200)
  async adminCancelReturn(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") caseId: string, @Body() body: any) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    await this.enforce("admin.write", [context.actorId]);
    try {
      await this.requirePermission(context.actorId, "unclaimed.manage", await returnCaseCentre(this.db, caseId));
      return { ok: true, value: await cancelReturn(this.db, context.actorId, caseId, typeof body?.reason === "string" ? body.reason : "") };
    } catch (error) { this.adminFailure(error); }
  }

  @Get("admin/policies")
  async adminPolicies(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Query("centreId") centreId?: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const centres = await this.permittedCentres(context.actorId, "admin.policy.edit", centreId);
    const names = new Map((await this.db.query<{ id: string; name: string }>(`SELECT id,name FROM collection_centres WHERE id = ANY($1)`, [centres])).rows.map((r) => [r.id, r.name]));
    const value = [];
    for (const id of centres) {
      const effective = await effectivePolicyVersion(this.db, id);
      value.push({
        centreId: id, centreName: names.get(id) ?? id,
        // No saved version: nothing is enforced. The editor starts from suggested values that are NOT in force.
        effective: effective ?? { version: 0, policy: DEFAULT_POLICY, effectiveFrom: null, changeNote: "No policy saved — no collection deadline or return-to-sender rule is in force at this centre." },
        history: await policyHistory(this.db, id),
        enforcedFields: ENFORCED_POLICY_FIELDS,
      });
    }
    return { ok: true, value };
  }

  @Post("admin/policies") @HttpCode(201)
  async adminSavePolicy(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ centreId: z.string().min(1).max(80), effectiveFrom: z.string().datetime().optional(), changeNote: z.string().max(500), policy: z.unknown() }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Choose a centre, describe the change and provide the policy." } }, 400);
    await this.requirePermission(context.actorId, "admin.policy.edit", input.data.centreId);
    await this.enforce("admin.write", [context.actorId]);
    await this.stepUp(authorization, cookieHeader);
    try { return { ok: true, value: await savePolicyVersion(this.db, context.actorId, input.data) }; } catch (error) { this.adminFailure(error); }
  }

  @Get("admin/retention")
  async adminRetention(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const view = await retentionView(this.db, await this.permittedCentres(context.actorId, "retention.view"));
    const mode = deletionMode(), manages = await this.managesRetention(context.actorId, context.campusId);
    return { ok: true, value: { ...view, purgeEnabled: mode !== "off", purgeDisabledReason: DELETION_OFF_REASON, deletionMode: mode, plan: mode !== "off" && manages ? await deletionPlan(this.db) : null } };
  }

  /** Retention periods are university-wide decisions: a university-scoped retention.manage grant is required. */
  @Put("admin/retention/:category")
  async adminSetRetention(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("category") category: string, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ retentionDays: z.number().int().nullable(), approvalReference: z.string().max(200).nullable().optional() }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Retention must be a whole number of days, or not configured." } }, 400);
    const university = await this.managesRetention(context.actorId, context.campusId);
    if (!university) throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: terms("Changing retention needs a university-wide retention permission.") } }, 403);
    await this.enforce("admin.write", [context.actorId]);
    await this.stepUp(authorization, cookieHeader);
    try { return { ok: true, value: await setRetentionPolicy(this.db, context.actorId, { category, ...input.data }) }; } catch (error) { this.adminFailure(error); }
  }

  /** Deletion and erasure reach every site, so only an organisation-wide retention.manage grant allows them. */
  private async deletionActor(authorization: string | undefined, cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    if (!(await this.managesRetention(context.actorId, context.campusId))) throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: terms("Changing retention needs a university-wide retention permission.") } }, 403);
    if (deletionMode() === "off") {
      await this.db.query(`INSERT INTO audit_events (id,actor_id,campus_id,collection_centre_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,$2,$3,$4,'retention.purge_refused','retention',NULL,'{}'::jsonb,$5)`, [`audit_${randomBytes(16).toString("hex")}`, context.actorId, context.campusId, context.collectionCentreId ?? null, createHash("sha256").update(randomBytes(16)).digest("hex")]);
      throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: DELETION_OFF_REASON } }, 403);
    }
    await this.enforce("admin.write", [context.actorId]);
    await this.stepUp(authorization, cookieHeader);
    return context.actorId;
  }

  private async managesRetention(actorId: string, campusId: string | undefined) {
    return !!(await this.db.query(`SELECT 1 FROM permission_grants g JOIN campuses cp ON cp.university_id=g.scope_id WHERE g.user_id=$1 AND g.permission='retention.manage' AND g.scope_type='university' AND g.revoked_at IS NULL AND cp.id=$2`, [actorId, campusId])).rows[0];
  }

  /** `expected` repeats the numbers from the preview: what was confirmed is what is deleted, or nothing is. */
  @Post("admin/retention/purge") @HttpCode(200)
  async adminPurge(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const actorId = await this.deletionActor(authorization, cookieHeader);
    const n = z.number().int().min(0);
    const input = z.object({ confirm: z.literal("DELETE"), expected: z.object({ collections: n, returns: n, notifications: n, email_outbox: n, operational_audit: n }).strict() }).strict().safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Type DELETE to confirm the numbers shown." } }, 400);
    try { return { ok: true, value: await runDeletion(this.db, actorId, { expected: input.data.expected }) }; } catch (error) { this.adminFailure(error); }
  }

  @Post("admin/erasure/preview") @HttpCode(200)
  async adminErasurePreview(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    await this.deletionActor(authorization, cookieHeader);
    const input = z.object({ email: z.string().min(3).max(200) }).strict().safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Enter the person's email address." } }, 400);
    try { return { ok: true, value: await erasurePreview(this.db, input.data.email) }; } catch (error) { this.adminFailure(error); }
  }

  @Post("admin/erasure") @HttpCode(200)
  async adminErase(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const actorId = await this.deletionActor(authorization, cookieHeader);
    const input = z.object({ email: z.string().min(3).max(200), userId: z.string().min(1).max(100), confirm: z.literal("ERASE") }).strict().safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Type ERASE to confirm." } }, 400);
    try { return { ok: true, value: await erasePerson(this.db, actorId, input.data.email, input.data.userId) }; } catch (error) { this.adminFailure(error); }
  }

  /** Picks a centre of the hold target where the caller holds legal_hold.manage (or refuses). */
  private async holdCentre(actorId: string, scopeType: string, scopeId: string) {
    const centres = await holdTargetCentres(this.db, scopeType, scopeId);
    if (!centres.length) throw new HttpException({ ok: false, error: { code: "NOT_FOUND", message: "Nothing in your scope matches that hold." } }, 404);
    for (const c of centres) if (await hasPermission(this.db, actorId, "legal_hold.manage", c)) return c;
    throw new HttpException({ ok: false, error: { code: "NOT_FOUND", message: "Nothing in your scope matches that hold." } }, 404);
  }

  @Post("admin/legal-holds") @HttpCode(201)
  async adminAddHold(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ scopeType: z.enum(["parcel", "student", "centre"]), scopeId: z.string().min(1).max(80), reason: z.string().max(280) }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Choose what to hold and give a reason." } }, 400);
    await this.enforce("admin.write", [context.actorId]);
    try { return { ok: true, value: await addLegalHold(this.db, context.actorId, await this.holdCentre(context.actorId, input.data.scopeType, input.data.scopeId), input.data) }; } catch (error) { this.adminFailure(error); }
  }

  @Post("admin/legal-holds/:id/release") @HttpCode(200)
  async adminReleaseHold(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") holdId: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const hold = await legalHold(this.db, holdId);
    if (!hold) throw new HttpException({ ok: false, error: { code: "NOT_FOUND", message: "Legal hold not found." } }, 404);
    const centre = await this.holdCentre(context.actorId, hold.scopeType, hold.scopeId);
    await this.enforce("admin.write", [context.actorId]);
    await this.stepUp(authorization, cookieHeader);
    try { return await releaseLegalHold(this.db, context.actorId, centre, holdId); } catch (error) { this.adminFailure(error); }
  }

  @Post("admin/storage") @HttpCode(201)
  async adminCreateStorage(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: any) {
    const { context, centreId } = await this.adminCentre(authorization, cookieHeader, body?.centreId);
    if (body?.centreId !== centreId) throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: "Storage centre is outside your permitted scope." } }, 403);
    try { return { ok: true, value: await createStorage(this.db, context.actorId, body) }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "VALIDATION", message: error instanceof Error ? error.message : "Storage creation failed." } }, 400); }
  }

  @Post("admin/storage/:id") @HttpCode(200)
  async adminUpdateStorage(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string, @Body() body: any) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const found = await this.db.query<{ collection_centre_id: string }>(`SELECT collection_centre_id FROM storage_locations WHERE id=$1`, [id]);
    if (!found.rows[0] || !(await hasPermission(this.db, context.actorId, "admin.storage.manage", found.rows[0].collection_centre_id))) throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: "Storage administration is not permitted for this centre." } }, 403);
    try { return { ok: true, value: await updateStorage(this.db, context.actorId, id, body) }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "LOCATION_UNAVAILABLE", message: error instanceof Error ? error.message : "Storage update failed." } }, 409); }
  }

  /** Only centres the grant covers; events without a centre only for organisation-wide auditors. */
  private async auditQuery(actorId: string, permission: "audit.view" | "audit.export", raw: Record<string, unknown>) {
    const parsed = auditQuerySchema.safeParse(raw);
    if (!parsed.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Check the audit filters." } }, 400);
    const q = parsed.data;
    const centres = await this.permittedCentres(actorId, permission, q.centreId);
    const wide = !!(await this.db.query(`SELECT 1 FROM permission_grants WHERE user_id=$1 AND permission=$2 AND scope_type='university' AND revoked_at IS NULL LIMIT 1`, [actorId, permission])).rows[0];
    return { centres, includeUnscoped: wide && !q.centreId, from: q.from ? new Date(q.from) : undefined, to: q.to ? new Date(q.to) : undefined, source: q.source, actions: q.actions?.split(",").map((a) => a.trim()).filter(Boolean).slice(0, 20), page: q.page, pageSize: q.pageSize, format: q.format ?? "csv" };
  }

  @Get("admin/audit")
  async adminAudit(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Query() query: Record<string, unknown>) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    return { ok: true, value: await auditPage(this.db, await this.auditQuery(context.actorId, "audit.view", query)) };
  }

  @Get("admin/audit/export")
  async adminAuditExport(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) res: { setHeader(name: string, value: string): void }) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const q = await this.auditQuery(context.actorId, "audit.export", query);
    await this.enforce("admin.export", [context.actorId]);
    const result = await auditExport(this.db, context.actorId, q, q.format);
    if (q.format === "json") return result;
    res.setHeader("content-type", "text/csv; charset=utf-8");
    res.setHeader("content-disposition", `attachment; filename="audit-${result.metadata.exportId}.csv"`);
    return auditExportCsv(result);
  }

  @Get("staff/collections")
  async staffCollections(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Query("q") q?: string, @Query("method") method?: string, @Query("page") page?: string, @Query("pageSize") pageSize?: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    return collectionsPage(this.db, context.collectionCentreId!, { q, method, page, pageSize });
  }

  @Get("staff/activity")
  async staffActivity(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Query("q") q?: string, @Query("action") action?: string, @Query("page") page?: string, @Query("pageSize") pageSize?: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    return activityPage(this.db, context.collectionCentreId!, { q, action, page, pageSize });
  }

  @Get("staff/queue/summary")
  async queueSummary(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const result = await this.db.query<{ matching: string; hold: string; processing: string; verify: string; ready: string; overdue: string; active: string }>(`SELECT count(*) FILTER (WHERE p.student_user_id IS NULL AND p.status <> 'collected') AS matching,count(*) FILTER (WHERE p.status='on_hold') AS hold,count(*) FILTER (WHERE p.status='received' AND p.student_user_id IS NOT NULL) AS processing,count(*) FILTER (WHERE p.status='processing') AS verify,count(*) FILTER (WHERE p.status='ready') AS ready,count(*) FILTER (WHERE p.status='ready' AND p.ready_at < now()-interval '7 days') AS overdue,count(*) FILTER (WHERE p.status NOT IN ('collected','returned')) AS active FROM parcels p WHERE p.collection_centre_id=$1`, [context.collectionCentreId]);
    const row = result.rows[0]; const n = (key: keyof typeof row) => Number(row[key] ?? 0);
    return { counts: { matching: n("matching"), hold: n("hold"), processing: n("processing"), verify: n("verify"), ready: n("ready"), overdue: n("overdue"), attention: n("matching") + n("hold") + n("processing") + n("verify") + n("overdue"), active: n("active") }, centreId: context.collectionCentreId };
  }

  @Get("staff/queue/tasks")
  async queueTasks(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Query("category") category?: string, @Query("limit") limit?: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const categories: Record<string, string> = { match: "p.student_user_id IS NULL AND p.status <> 'collected'", hold: "p.status='on_hold'", processing: "p.status='received' AND p.student_user_id IS NOT NULL", verify: "p.status='processing'", ready: "p.status='ready'", overdue: "p.status='ready' AND p.ready_at < now()-interval '7 days'" };
    if (!category || !categories[category]) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Invalid queue category." } }, 400);
    const size = Math.min(50, Math.max(1, Number(limit ?? 20) || 20));
    const result = await this.db.query(`SELECT p.id,p.tracking_number AS "trackingNumber",p.label_name AS "labelName",p.status,p.student_user_id AS "studentId",p.received_at AS "receivedAt",p.ready_at AS "readyAt",COALESCE(u.display_name,p.label_name) AS recipient,sl.label AS location FROM parcels p LEFT JOIN users u ON u.id=p.student_user_id LEFT JOIN storage_locations sl ON sl.id=p.storage_location_id WHERE p.collection_centre_id=$1 AND ${categories[category]} ORDER BY p.received_at,p.id LIMIT $2`, [context.collectionCentreId, size]);
    return { items: result.rows, category, nextCursor: null };
  }

  @Post("staff/parcels") @HttpCode(201)
  async register(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ trackingNumber: z.string().min(1).max(100), courier: z.string().min(1).max(100), sizeClass: z.string().min(1).max(30).optional(), size: z.string().min(1).max(30).optional(), labelName: z.string().min(1).max(200), studentId: z.string().min(1).nullable().optional(), recipientEvidence: recipientEvidenceSchema.optional(), storageLocationId: z.string().min(1).nullable().optional(), suggestedCandidateId: z.string().min(1).max(100).optional() }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Invalid parcel registration." } }, 400);
    try {
      const parcel = await registerParcelWithAssignments(this.db, context, { ...input.data, sizeClass: input.data.sizeClass ?? input.data.size ?? "M", collectionCentreId: context.collectionCentreId!, receivedAt: new Date(), studentUserId: input.data.studentId ?? undefined, storageLocationId: input.data.storageLocationId ?? undefined });
      return { ok: true, value: { parcel } };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Parcel registration failed.";
      throw new HttpException({ ok: false, error: { code: /duplicate/i.test(message) ? "DUPLICATE_TRACKING" : /outside|unavailable|full/i.test(message) ? "FORBIDDEN" : "VALIDATION", message } }, /duplicate/i.test(message) ? 409 : /outside|unavailable|full/i.test(message) ? 403 : 400);
    }
  }

  @Post("staff/parcels/import/preview") @HttpCode(200)
  async importPreview(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ csv: z.string().min(1) }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "CSV content is required." } }, 400);
    try { return { ok: true, value: await previewImport(this.db, context, input.data.csv) }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "IMPORT_REJECTED", message: error instanceof Error ? error.message : "Import preview failed." } }, 400); }
  }

  @Post("staff/parcels/import") @HttpCode(200)
  async importCommit(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ csv: z.string().min(1) }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "CSV content is required." } }, 400);
    try { const report = await previewImport(this.db, context, input.data.csv); return { ok: true, value: await commitImport(this.db, context, { csv: input.data.csv, report }) }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "IMPORT_REJECTED", message: error instanceof Error ? error.message : "Import failed." } }, 409); }
  }

  /**
   * Bounded centre-scoped parcel search used by the staff parcel list.
   * Keep this as a direct PostgreSQL query rather than filtering the full
   * snapshot: the UI deliberately switches to this endpoint for searches so
   * large centres do not expose or transfer another centre's inventory.
   */
  @Get("staff/parcels/search")
  async searchParcels(
    @Headers("authorization") authorization: string | undefined,
    @Headers("cookie") cookieHeader: string | undefined,
    @Query("q") query?: string,
    @Query("limit") limit?: string,
    @Query("status") status?: string,
  ) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const normalizedQuery = (query ?? "").trim();
    if (!normalizedQuery) return [];
    const normalizedStatus = (status ?? "").trim();
    const size = Math.min(50, Math.max(1, Number(limit ?? 25) || 25));
    const like = `%${normalizedQuery}%`;
    const result = await this.db.query(
      `SELECT p.id,
              p.tracking_number AS "trackingNumber",
              p.label_name AS "labelName",
              COALESCE(u.display_name, p.label_name) AS recipient,
              p.status,
              sl.label AS location,
              p.received_at AS "receivedAt",
              p.ready_at AS "readyAt",
              p.updated_at AS "updatedAt"
         FROM parcels p
         LEFT JOIN users u ON u.id = p.student_user_id
         LEFT JOIN student_profiles sp ON sp.user_id = p.student_user_id
         LEFT JOIN storage_locations sl ON sl.id = p.storage_location_id
        WHERE p.collection_centre_id = $1
          AND (
            p.tracking_number ILIKE $2
            OR p.label_name ILIKE $2
            OR COALESCE(u.display_name, '') ILIKE $2
            OR COALESCE(u.email, '') ILIKE $2
            OR COALESCE(sp.student_number, '') ILIKE $2
            OR COALESCE(p.student_user_id, '') ILIKE $2
          )
          AND ($3 = '' OR p.status = $3)
        ORDER BY p.updated_at DESC, p.id ASC
        LIMIT $4`,
      [context.collectionCentreId, like, normalizedStatus, size],
    );
    return result.rows;
  }

  @Get("staff/parcels/:id")
  async parcel(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const result = await this.db.query(`SELECT p.id,p.tracking_number AS "trackingNumber",p.courier,p.size_class AS "sizeClass",p.student_user_id AS "studentId",p.collection_centre_id AS "collectionCentreId",p.label_name AS "labelName",p.status,p.storage_location_id AS "storageLocationId",p.received_at AS "receivedAt",p.updated_at AS "updatedAt" FROM parcels p WHERE p.id=$1 AND p.collection_centre_id=$2`, [id, context.collectionCentreId]);
    if (!result.rows[0]) throw new HttpException({ ok: false, error: { code: "NOT_FOUND", message: "Parcel not found." } }, 404);
    return { ok: true, value: { parcel: result.rows[0] } };
  }

  @Get("staff/audit")
  async audit(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Query("parcelId") parcelId?: string, @Query("limit") limit?: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const size = Math.min(100, Math.max(1, Number(limit ?? 50) || 50));
    const result = await this.db.query(`SELECT ae.id,ae.created_at AS at,ae.actor_id AS "actorId",ae.action,ae.entity_id AS "parcelId",COALESCE(ae.metadata::text,'{}') AS detail FROM audit_events ae WHERE ae.collection_centre_id=$1 AND ae.entity_type='parcel' AND ($2::text IS NULL OR ae.entity_id=$2) ORDER BY ae.created_at DESC LIMIT $3`, [context.collectionCentreId, parcelId ?? null, size]);
    return result.rows;
  }

  @Post("staff/parcels/:id/storage") @HttpCode(200)
  async storage(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    const input = z.object({ locationId: z.string().min(1) }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "A storage location is required." } }, 400);
    try { return { ok: true, value: await assignStorage(this.db, context, id, input.data.locationId) }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "LOCATION_UNAVAILABLE", message: error instanceof Error ? error.message : "Storage assignment failed." } }, 409); }
  }

  @Post("staff/parcels/:id/recipient") @HttpCode(200)
  async recipient(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader); const input = z.object({ studentId: z.string().min(1), reason: z.string().max(300).optional(), recipientEvidence: recipientEvidenceSchema.optional() }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: terms("A student is required.") } }, 400);
    try { return { ok: true, value: await assignRecipient(this.db, context, id, input.data.studentId, { reason: input.data.reason, evidence: input.data.recipientEvidence }) }; } catch (error) { throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: error instanceof Error ? error.message : "Recipient assignment failed." } }, 403); }
  }

  @Post("staff/parcels/:id/processing") @HttpCode(200)
  async processing(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    try { return { ok: true, value: await transitionParcel(this.db, context, id, "processing") }; } catch (error) { throw new HttpException({ ok: false, error: { code: "INVALID_TRANSITION", message: error instanceof Error ? error.message : "Processing failed." } }, 409); }
  }

  @Post("staff/parcels/:id/hold") @HttpCode(200)
  async hold(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader); const input = z.object({ reason: z.string().min(1), note: z.string().optional() }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "A hold reason is required." } }, 400);
    try { return { ok: true, value: await placeOnHold(this.db, context, id, input.data.reason, input.data.note) }; } catch (error) { throw new HttpException({ ok: false, error: { code: "HOLD_REJECTED", message: error instanceof Error ? error.message : "Hold was rejected." } }, 409); }
  }

  @Post("staff/parcels/:id/release") @HttpCode(200)
  async release(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    try { return { ok: true, value: await releaseHold(this.db, context, id) }; } catch (error) { throw new HttpException({ ok: false, error: { code: "RELEASE_REJECTED", message: error instanceof Error ? error.message : "Hold release was rejected." } }, 409); }
  }

  @Post("staff/parcels/:id/shelf-search") @HttpCode(200)
  async shelfSearch(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader); const input = z.object({ found: z.boolean(), searchedLocationId: z.string().optional(), note: z.string().min(1) }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "A search note is required." } }, 400);
    try { return { ok: true, value: await recordShelfSearch(this.db, context, id, input.data.found, input.data.searchedLocationId, input.data.note) }; } catch (error) { throw new HttpException({ ok: false, error: { code: "SEARCH_REJECTED", message: error instanceof Error ? error.message : "Shelf search was rejected." } }, 409); }
  }

  @Post("staff/parcels/:id/reminder") @HttpCode(200)
  async reminder(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string) {
    const { context } = await this.staffContext(authorization, cookieHeader);
    try { return { ok: true, value: await sendParcelReminder(this.db, context, id) }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "REMINDER_REJECTED", message: error instanceof Error ? error.message : "Reminder was rejected." } }, 409); }
  }

  @Post("staff/parcels/:id/ready") @HttpCode(200)
  async ready(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader); const input = z.object({ studentConfirmed: z.boolean(), locationConfirmed: z.boolean(), physicallyPresent: z.boolean() }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Readiness confirmations are required." } }, 400);
    try { const result = await markReadyWithConfirmations(this.db, context, id, input.data, new Date(Date.now() + config.credentialTtlMs)); const owner = await this.db.query<{ student_user_id: string }>(`SELECT student_user_id FROM parcels WHERE id=$1`, [id]); return { ok: true, value: { parcelId: result.parcelId, status: result.status, credential: { id: result.credential.credentialId, parcelId: result.parcelId, studentId: owner.rows[0]?.student_user_id, code: maskPickupToken(result.credential.token), expiresAt: result.credential.expiresAt.toISOString() } } }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "READINESS_INCOMPLETE", message: error instanceof Error ? error.message : "Parcel is not ready." } }, 422); }
  }

  @Post("staff/pickup/verify") @HttpCode(200)
  async verify(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader); const input = z.object({ code: z.string().min(1).max(200) }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "A pickup code is required." } }, 400);
    try {
      const found = await verifyPickup(this.db, context, input.data.code);
      const parcel = await this.db.query(`SELECT p.id,p.tracking_number AS "trackingNumber",p.courier,p.size_class AS size,p.status,p.storage_location_id AS "storageLocationId",p.student_user_id AS "studentId",u.display_name AS "studentName",sp.student_number AS "studentNumber",sl.id AS "locationId",sl.label AS "locationLabel",sl.rack,sl.level,sl.slot FROM parcels p LEFT JOIN users u ON u.id=p.student_user_id LEFT JOIN student_profiles sp ON sp.user_id=p.student_user_id LEFT JOIN storage_locations sl ON sl.id=p.storage_location_id WHERE p.id=$1`, [found.parcelId]);
      const row = parcel.rows[0];
      return { ok: true, value: { credentialId: found.credentialId, credential: { id: found.credentialId, code: input.data.code }, parcel: row, student: { id: row.studentId, name: row.studentName, studentNumber: row.studentNumber }, location: row.locationId ? { id: row.locationId, label: row.locationLabel, rack: row.rack, level: row.level, slot: row.slot } : null } };
    } catch (error) { throw new HttpException({ ok: false, error: { code: "CREDENTIAL_UNKNOWN", message: "Pickup credential is invalid, expired, revoked, or already used." } }, 401); }
  }

  @Post("staff/pickup/confirm") @HttpCode(200)
  async confirm(@Headers("authorization") authorization: string | undefined, @Headers("cookie") cookieHeader: string | undefined, @Body() body: unknown) {
    const { context } = await this.staffContext(authorization, cookieHeader); const input = z.object({ code: z.string().min(1).max(200), identityConfirmed: z.literal(true), identityMethod: z.enum(["student_id_card", "mobile_student_id", "manual_attestation", "authorized_proxy"]) }).safeParse(body);
    if (!input.success) throw new HttpException({ ok: false, error: { code: "VALIDATION", message: "Identity confirmation and method are required." } }, 400);
    try { const result = await confirmHandover(this.db, context, { token: input.data.code, identityConfirmed: true, identityMethod: input.data.identityMethod }); const row = await this.db.query(`SELECT p.tracking_number AS "trackingNumber",p.student_user_id AS "studentId",p.collected_at AS "collectedAt" FROM parcels p WHERE p.id=$1`, [result.parcelId]); return { ok: true, value: { ...result, record: { id: result.credentialId, parcelId: result.parcelId, credentialId: result.credentialId, trackingNumber: row.rows[0]?.trackingNumber, storageLocationLabel: result.storageLocationLabel, studentId: row.rows[0]?.studentId, staffId: context.actorId, identityMethod: input.data.identityMethod, collectedAt: row.rows[0]?.collectedAt?.toISOString?.() ?? new Date().toISOString(), verification: { credentialPresented: true } } } }; }
    catch (error) { throw new HttpException({ ok: false, error: { code: "HANDOVER_REJECTED", message: error instanceof Error ? error.message : "Handover was rejected." } }, 409); }
  }
}

export function createPostgresNestModule(db: PostgresConnection) {
  @Module({ controllers: [PostgresAuthController, IdentityController, OtpController], providers: [{ provide: POSTGRES_DB, useValue: db }, { provide: IDENTITY_DB, useValue: db }, { provide: OTP_DB, useValue: db }] })
  class PostgresNestModule {}
  return PostgresNestModule;
}
