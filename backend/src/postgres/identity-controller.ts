import { terms } from "../../../frontend/src/lib/organization";
import { Body, Controller, Get, Headers, HttpCode, HttpException, Inject, Ip, Param, Post, Query, Res } from "@nestjs/common";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { config, googleEnabled } from "../config";
import { hashKey, rule, type RuleName } from "../rate-limit";
import { parseCookies, SESSION_COOKIE, setSessionCookies } from "../session-cookies";
import { resolveAuthorizationContext, resolveSession, type AuthenticatedIdentity } from "./auth";
import type { PostgresConnection } from "./connection";
import {
  authenticationOptions, completeAccountLink, completeStaffApplication, completeStudentEnrollment, createSession, decideRecovery, IdentityError, queueNewDeviceAlert,
  listPasskeys, listRecoveryRequests, listSessions, markReauthenticated, previewLink, registrationOptions, renamePasskey, requestRecovery,
  requireRecentPasskey, revokePasskey, revokeSessions, startStaffApplication, startStudentEnrollment, verifyAuthentication, verifyRegistration,
} from "./identity";
import { PostgresRateLimitStore } from "./rate-limit";

export const IDENTITY_DB = Symbol("IdentityDb");
type CookieResponse = { cookie(name: string, value: string, opts: Record<string, unknown>): void; clearCookie(name: string, opts: Record<string, unknown>): void };

const STATUS: Record<IdentityError["code"], number> = { NOT_FOUND: 404, CONFLICT: 409, FORBIDDEN: 403, INVALID: 401, VALIDATION: 400, DISABLED: 403, REAUTH_REQUIRED: 403 };
const fail = (e: unknown) => (e instanceof IdentityError ? new HttpException({ ok: false, error: { code: e.code, message: e.message } }, STATUS[e.code]) : e);
const bad = (message: string) => new HttpException({ ok: false, error: { code: "VALIDATION", message } }, 400);
const ENROLL_REPLY = terms("Check your university inbox for a link to continue. It expires in 30 minutes.");
const RECOVER_REPLY = "If an account exists for that address, we've sent the next steps to it.";
const token = z.string().min(20).max(200);
const webauthnResponse = z.object({ id: z.string().min(1).max(1024), rawId: z.string().max(1024), type: z.literal("public-key"), response: z.record(z.string(), z.unknown()) }).passthrough();

/**
 * Mail2Go ID HTTP API (PostgreSQL runtime). Every route answers 404 unless UNIMAIL_ID_ENABLED=true.
 * Pre-session routes need no CSRF token (there is no session to ride); session routes go through the
 * global cookie/CSRF middleware like every other state-changing route.
 */
@Controller("api/id")
export class IdentityController {
  private readonly limiter: PostgresRateLimitStore;
  constructor(@Inject(IDENTITY_DB) private readonly db: PostgresConnection) { this.limiter = new PostgresRateLimitStore(db); }

  private on() { if (!config.id.enabled) throw new HttpException({ ok: false, error: { code: "NOT_FOUND", message: "Not found." } }, 404); }
  /** Self-enrolment, staff applications and link recovery are replaced by registry-checked email codes. */
  private registryOnly() { if (config.otp.enabled) throw new HttpException({ ok: false, error: { code: "GONE", message: "Sign in with your registered email instead — a code is sent to your inbox and your account is set up automatically." } }, 410); }
  private async limit(name: RuleName, parts: string[], counting = true) {
    const r = rule(name);
    const d = counting ? await this.limiter.hit(hashKey(r, ...parts), r) : await this.limiter.peek(hashKey(r, ...parts), r);
    return d.allowed ? null : Math.ceil(d.retryAfterMs / 1000);
  }
  private async enforce(name: RuleName, parts: string[]) {
    const wait = await this.limit(name, parts);
    if (wait !== null) throw new HttpException({ ok: false, error: { code: "RATE_LIMITED", message: "Too many attempts. Please wait and try again.", retryAfterSeconds: wait } }, 429);
  }
  private tokenOf(authorization?: string, cookie?: string) { return (authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined) ?? parseCookies(cookie)[SESSION_COOKIE]; }
  private async session(authorization?: string, cookie?: string): Promise<{ token: string; identity: AuthenticatedIdentity }> {
    const t = this.tokenOf(authorization, cookie);
    const identity = t ? await resolveSession(this.db, t).catch(() => null) : null;
    if (!t || !identity) throw new HttpException({ ok: false, error: { code: "UNAUTHORIZED", message: "Please sign in." } }, 401);
    return { token: t, identity };
  }
  /** New session; any session the browser presented is ended first (no fixation). */
  private async signIn(res: CookieResponse, accountId: string, method: string, userAgent?: string, presented?: string) {
    if (presented) await this.db.query(`DELETE FROM legacy_auth_sessions WHERE token_hash=$1`, [createHash("sha256").update(presented).digest("hex")]);
    const s = await createSession(this.db, accountId, method, userAgent);
    setSessionCookies(res, s.token, s.expiresAt.toISOString());
  }

  @Get("config") idConfig() {
    return { enabled: config.id.enabled, google: googleEnabled() };
  }

  // ---------------------------------------------------------------- enrolment

  @Post("enroll/student") @HttpCode(200)
  async enrollStudent(@Body() body: unknown, @Ip() ip: string) {
    this.on(); this.registryOnly();
    const input = z.object({ email: z.string().email().max(200) }).safeParse(body);
    if (!input.success) throw bad(terms("Enter your university student email address."));
    await this.enforce("id.enroll.source", [ip]);
    try {
      // Throttled addresses get the same reply, so this can't be used to probe or flood an inbox.
      if ((await this.limit("id.enroll.account", [input.data.email.trim().toLowerCase()])) === null && (await startStudentEnrollment(this.db, input.data.email)) === "invalid_address") throw bad(terms("Use your university student email address."));
    } catch (e) { throw fail(e); }
    return { ok: true, message: ENROLL_REPLY };
  }

  @Post("enroll/staff") @HttpCode(200)
  async enrollStaff(@Body() body: unknown, @Ip() ip: string) {
    this.on(); this.registryOnly();
    const input = z.object({ email: z.string().email().max(200), staffNumber: z.string().min(3).max(20) }).safeParse(body);
    if (!input.success) throw bad(terms("Enter your university work email and staff ID."));
    await this.enforce("id.enroll.source", [ip]);
    try {
      if ((await this.limit("id.enroll.account", [input.data.email.trim().toLowerCase()])) === null && (await startStaffApplication(this.db, input.data.email, input.data.staffNumber.trim())) === "invalid_address") throw bad(terms("Use your university work email address."));
    } catch (e) { throw fail(e); }
    return { ok: true, message: ENROLL_REPLY };
  }

  @Get("verify/preview")
  async preview(@Query("token") t: string | undefined, @Ip() ip: string) {
    this.on();
    await this.enforce("id.link.source", [ip]);
    try { return { ok: true, value: await previewLink(this.db, t ?? "") }; } catch (e) { throw fail(e); }
  }

  @Post("verify/student") @HttpCode(201)
  async verifyStudent(@Body() body: unknown, @Ip() ip: string, @Headers("user-agent") ua: string | undefined, @Headers("cookie") cookie: string | undefined, @Res({ passthrough: true }) res: CookieResponse) {
    this.on(); this.registryOnly();
    const input = z.object({ token, displayName: z.string().min(2).max(80), campusId: z.string().min(1).max(100) }).safeParse(body);
    if (!input.success) throw bad(terms("Enter your name and choose your campus."));
    await this.enforce("id.link.source", [ip]);
    try {
      const done = await completeStudentEnrollment(this.db, input.data.token, input.data);
      await this.signIn(res, done.accountId, "email_enrollment", ua, parseCookies(cookie)[SESSION_COOKIE]);
      return { ok: true, next: "passkey" };
    } catch (e) { throw fail(e); }
  }

  @Post("verify/staff") @HttpCode(200)
  async verifyStaff(@Body() body: unknown, @Ip() ip: string) {
    this.on(); this.registryOnly();
    const input = z.object({ token, displayName: z.string().min(2).max(80) }).safeParse(body);
    if (!input.success) throw bad("Enter your name.");
    await this.enforce("id.link.source", [ip]);
    try { await completeStaffApplication(this.db, input.data.token, input.data); return { ok: true, pending: true }; } catch (e) { throw fail(e); }
  }

  /** Passkey-setup (after staff approval) and recovery links. */
  @Post("verify/link") @HttpCode(200)
  async verifyLink(@Body() body: unknown, @Ip() ip: string, @Headers("user-agent") ua: string | undefined, @Headers("cookie") cookie: string | undefined, @Res({ passthrough: true }) res: CookieResponse) {
    this.on();
    const input = z.object({ token }).strict().safeParse(body);
    if (!input.success) throw bad("This link is incomplete.");
    await this.enforce("id.link.source", [ip]);
    try {
      const done = await completeAccountLink(this.db, input.data.token);
      await this.signIn(res, done.accountId, done.method, ua, parseCookies(cookie)[SESSION_COOKIE]);
      return { ok: true, next: "passkey", recovered: done.method === "recovery" };
    } catch (e) { throw fail(e); }
  }

  // ---------------------------------------------------------------- passkey sign-in

  @Post("passkeys/login/options") @HttpCode(200)
  async loginOptions(@Ip() ip: string) {
    this.on();
    await this.enforce("id.passkey.source", [ip]);
    return { ok: true, value: await authenticationOptions(this.db) };
  }

  @Post("passkeys/login/verify") @HttpCode(200)
  async loginVerify(@Body() body: unknown, @Ip() ip: string, @Headers("user-agent") ua: string | undefined, @Headers("cookie") cookie: string | undefined, @Res({ passthrough: true }) res: CookieResponse) {
    this.on();
    const input = z.object({ response: webauthnResponse }).safeParse(body);
    if (!input.success) throw bad("The passkey response was malformed.");
    await this.enforce("id.passkey.source", [ip]);
    try {
      const who = await verifyAuthentication(this.db, input.data.response as unknown as AuthenticationResponseJSON);
      await this.signIn(res, who.accountId, "passkey", ua, parseCookies(cookie)[SESSION_COOKIE]);
      await queueNewDeviceAlert(this.db, who.userId, ua);
      const role = (await this.db.query<{ student: boolean }>(`SELECT EXISTS (SELECT 1 FROM student_profiles WHERE user_id=$1) AS student`, [who.userId])).rows[0].student ? "student" : "staff";
      return { ok: true, role };
    } catch (e) { throw fail(e); }
  }

  // ---------------------------------------------------------------- signed-in: passkeys, sessions, step-up

  @Post("passkeys/register/options") @HttpCode(200)
  async registerOptions(@Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { token: t, identity } = await this.session(a, c);
    try {
      // Adding a passkey to an account that already has one needs a fresh passkey check.
      if ((await listPasskeys(this.db, identity.userId)).length) await requireRecentPasskey(this.db, t, { freshEmailCode: true });
      return { ok: true, value: await registrationOptions(this.db, identity.userId) };
    } catch (e) { throw fail(e); }
  }

  @Post("passkeys/register/verify") @HttpCode(201)
  async registerVerify(@Body() body: unknown, @Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { token: t, identity } = await this.session(a, c);
    const input = z.object({ response: webauthnResponse, name: z.string().max(60).default("") }).safeParse(body);
    if (!input.success) throw bad("The passkey response was malformed.");
    try {
      const saved = await verifyRegistration(this.db, identity.userId, input.data.response as unknown as RegistrationResponseJSON, input.data.name);
      await markReauthenticated(this.db, t);
      return { ok: true, value: saved };
    } catch (e) { throw fail(e); }
  }

  @Get("passkeys")
  async passkeys(@Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { identity } = await this.session(a, c);
    return { ok: true, value: await listPasskeys(this.db, identity.userId) };
  }

  @Post("passkeys/:id/rename") @HttpCode(200)
  async rename(@Param("id") credentialId: string, @Body() body: unknown, @Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { identity } = await this.session(a, c);
    const input = z.object({ name: z.string().min(1).max(60) }).safeParse(body);
    if (!input.success) throw bad("Give the passkey a name.");
    try { await renamePasskey(this.db, identity.userId, credentialId, input.data.name); return { ok: true }; } catch (e) { throw fail(e); }
  }

  @Post("passkeys/:id/remove") @HttpCode(200)
  async remove(@Param("id") credentialId: string, @Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { token: t, identity } = await this.session(a, c);
    try { await requireRecentPasskey(this.db, t); await revokePasskey(this.db, identity.userId, credentialId); return { ok: true }; } catch (e) { throw fail(e); }
  }

  @Get("sessions")
  async sessions(@Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { token: t, identity } = await this.session(a, c);
    return { ok: true, value: await listSessions(this.db, identity.userId, t) };
  }

  @Post("sessions/revoke-others") @HttpCode(200)
  async revokeOthers(@Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { token: t, identity } = await this.session(a, c);
    return { ok: true, value: { revoked: await revokeSessions(this.db, identity.userId, t, { others: true }) } };
  }

  @Post("sessions/:id/revoke") @HttpCode(200)
  async revokeOne(@Param("id") sessionId: string, @Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { token: t, identity } = await this.session(a, c);
    try { await revokeSessions(this.db, identity.userId, t, { sessionId }); return { ok: true }; } catch (e) { throw fail(e); }
  }

  @Post("reauth/options") @HttpCode(200)
  async reauthOptions(@Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { identity } = await this.session(a, c);
    return { ok: true, value: await authenticationOptions(this.db, "reauthentication", identity.userId) };
  }

  @Post("reauth/verify") @HttpCode(200)
  async reauthVerify(@Body() body: unknown, @Ip() ip: string, @Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { token: t, identity } = await this.session(a, c);
    const input = z.object({ response: webauthnResponse }).safeParse(body);
    if (!input.success) throw bad("The passkey response was malformed.");
    await this.enforce("id.passkey.source", [ip]);
    try {
      await verifyAuthentication(this.db, input.data.response as unknown as AuthenticationResponseJSON, "reauthentication", identity.userId);
      await markReauthenticated(this.db, t);
      return { ok: true };
    } catch (e) { throw fail(e); }
  }

  // ---------------------------------------------------------------- recovery

  @Post("recover") @HttpCode(200)
  async recover(@Body() body: unknown, @Ip() ip: string) {
    this.on(); this.registryOnly();
    const input = z.object({ email: z.string().email().max(200) }).safeParse(body);
    if (!input.success) throw bad(terms("Enter your university email address."));
    await this.enforce("id.enroll.source", [ip]);
    if ((await this.limit("id.enroll.account", [input.data.email.trim().toLowerCase()])) === null) await requestRecovery(this.db, input.data.email);
    return { ok: true, message: RECOVER_REPLY };
  }

  @Get("admin/recovery-requests")
  async recoveryRequests(@Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { identity } = await this.session(a, c);
    if (identity.role !== "staff") throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: "Staff authorization required." } }, 403);
    await resolveAuthorizationContext(this.db, identity).catch(() => { throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: "Staff authorization required." } }, 403); });
    return { ok: true, value: await listRecoveryRequests(this.db, identity.userId) };
  }

  @Post("admin/recovery-requests/:id/decision") @HttpCode(200)
  async decide(@Param("id") requestId: string, @Body() body: unknown, @Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    this.on();
    const { token: t, identity } = await this.session(a, c);
    if (identity.role !== "staff") throw new HttpException({ ok: false, error: { code: "FORBIDDEN", message: "Staff authorization required." } }, 403);
    const input = z.object({ approve: z.boolean(), note: z.string().max(300).optional() }).safeParse(body);
    if (!input.success) throw bad("Choose approve or reject.");
    try { await requireRecentPasskey(this.db, t); await decideRecovery(this.db, identity.userId, requestId, input.data.approve, input.data.note); return { ok: true }; } catch (e) { throw fail(e); }
  }
}
