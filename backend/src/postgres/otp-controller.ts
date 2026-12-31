import { terms } from "../../../frontend/src/lib/organization";
import { Body, Controller, Get, Headers, HttpCode, HttpException, Inject, Ip, Post, Res } from "@nestjs/common";
import { createHash } from "node:crypto";
import { z } from "zod";
import { config, googleEnabled } from "../config";
import { hashKey, rule } from "../rate-limit";
import { parseCookies, SESSION_COOKIE, setSessionCookies } from "../session-cookies";
import { ssoEnabled } from "../sso";
import { resolveSession } from "./auth";
import type { PostgresConnection } from "./connection";
import { listPasskeys, queueNewDeviceAlert } from "./identity";
import { classifyAddress, otpReadiness, requestOtp, selectStaffCentre, staffCentres, verifyOtp } from "./otp";
import { PostgresRateLimitStore } from "./rate-limit";

export const OTP_DB = Symbol("OtpDb");
type CookieResponse = { cookie(name: string, value: string, opts: Record<string, unknown>): void; clearCookie(name: string, opts: Record<string, unknown>): void };

const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => new HttpException({ ok: false, error: { code, message, ...extra } }, status);
/** Same words whether or not the identity exists, is active, or the address matches. */
export const OTP_ACCEPTED = terms("If your details are eligible, a verification code will be sent to your university email.");
const tooMany = (seconds: number) => err(429, "RATE_LIMITED", seconds <= 120 ? `Please wait ${seconds} seconds before requesting another code.` : "Too many verification requests. Please try again in 15 minutes.", { retryAfterSeconds: seconds });

/**
 * One passwordless sign-in for students and staff (PostgreSQL runtime, migration 0012):
 * request a six-digit code → enter it → signed in. Pre-session routes are CSRF-exempt like /auth/login;
 * the centre routes need a session and the normal CSRF header.
 */
@Controller("api")
export class OtpController {
  private readonly limiter: PostgresRateLimitStore;
  constructor(@Inject(OTP_DB) private readonly db: PostgresConnection) { this.limiter = new PostgresRateLimitStore(db); }

  /** What the login page may offer. Email codes appear only when the registry is ready (fail closed). */
  @Get("auth/methods")
  async methods() {
    const otp = await otpReadiness(this.db);
    return { otp: otp.ready, passkeys: config.id.enabled, google: googleEnabled(), sso: ssoEnabled() && !googleEnabled(), legacyPassword: config.legacyPasswordLogin && !otp.ready, features: ["claims", "centres"] };
  }

  @Post("auth/otp/request") @HttpCode(200)
  async request(@Body() body: unknown, @Ip() ip: string) {
    const input = z.object({ email: z.string().trim().email().max(200), identityNumber: z.string().trim().max(40).optional(), expectedRole: z.enum(["student", "staff"]).optional() }).safeParse(body);
    if (!input.success) throw err(400, "VALIDATION", "Enter your email address.");
    // Address rules are public; only existence in the registry is secret.
    const c = classifyAddress(input.data.email, input.data.identityNumber, input.data.expectedRole);
    if (!c.type) throw err(400, "VALIDATION", c.reason === "staff_id_required" ? "Enter your staff ID to continue." : terms("Use your registered student or staff email address."), { field: c.reason === "staff_id_required" ? "identityNumber" : "email" });
    // Judged from the address alone. Looking the account up here would tell anyone which addresses have one.
    if (input.data.expectedRole && c.type !== input.data.expectedRole) throw err(403, "NOT_ELIGIBLE", "This address is not for this sign-in area.");
    const outcome = await requestOtp(this.db, { email: input.data.email, identityNumber: input.data.identityNumber, expectedRole: input.data.expectedRole, ip });
    if (outcome.kind === "unavailable") throw err(503, "UNAVAILABLE", "Email sign-in is temporarily unavailable. Use your passkey, or try again later.");
    if (outcome.kind === "rate_limited") throw tooMany(outcome.retryAfterSeconds);
    return { ok: true, message: OTP_ACCEPTED, challengeId: outcome.challengeId, expiresInSeconds: config.otp.ttlMs / 1000, resendAfterSeconds: config.otp.resendIntervalMs / 1000 };
  }

  @Post("auth/otp/verify") @HttpCode(200)
  async verify(@Body() body: unknown, @Ip() ip: string, @Headers("user-agent") ua: string | undefined, @Headers("cookie") cookie: string | undefined, @Res({ passthrough: true }) res: CookieResponse) {
    const input = z.object({ challengeId: z.string().max(80), code: z.string().trim().max(12) }).safeParse(body);
    if (!input.success) throw err(400, "VALIDATION", "Enter the 6-digit code from your email.");
    const r = rule("otp.verify.source");
    const d = await this.limiter.hit(hashKey(r, ip), r);
    if (!d.allowed) throw tooMany(Math.ceil(d.retryAfterMs / 1000));
    const outcome = await verifyOtp(this.db, { challengeId: input.data.challengeId, code: input.data.code.replace(/\s+/g, ""), userAgent: ua });
    if (outcome.kind === "invalid") throw err(401, "INVALID_CODE", outcome.attemptsLeft ? `That code isn't right. ${outcome.attemptsLeft} attempt${outcome.attemptsLeft === 1 ? "" : "s"} left.` : "That code isn't right. Check the latest email and try again.", { attemptsLeft: outcome.attemptsLeft });
    if (outcome.kind === "expired") throw err(410, "CODE_EXPIRED", "This code has expired or was already used. Request a new code.");
    if (outcome.kind === "locked") throw err(429, "RATE_LIMITED", `Too many incorrect codes. Please try again in ${Math.ceil(outcome.retryAfterSeconds / 60)} minutes, or sign in with your passkey.`, { retryAfterSeconds: outcome.retryAfterSeconds });
    if (outcome.kind === "refused") throw err(403, "NOT_ELIGIBLE", "We couldn't sign you in with these details. Contact your parcel centre if you think this is a mistake.");
    // The new session replaces whatever the browser presented (no fixation).
    const presented = parseCookies(cookie)[SESSION_COOKIE];
    if (presented) await this.db.query(`DELETE FROM legacy_auth_sessions WHERE token_hash=$1`, [createHash("sha256").update(presented).digest("hex")]);
    setSessionCookies(res, outcome.session.token, outcome.session.expiresAt.toISOString());
    if (!outcome.firstSignIn) await queueNewDeviceAlert(this.db, outcome.userId, ua);
    const offerPasskey = config.id.enabled && (await listPasskeys(this.db, outcome.userId)).length === 0;
    const next = outcome.role === "staff" ? (outcome.needsCentre ? "/staff/centre" : "/staff") : outcome.onboarding ? "/student/onboarding" : "/student";
    return { ok: true, role: outcome.role, next, needsCentre: outcome.needsCentre, onboarding: outcome.onboarding, offerPasskey, firstSignIn: outcome.firstSignIn };
  }

  private async staffSession(authorization?: string, cookie?: string) {
    const t = (authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined) ?? parseCookies(cookie)[SESSION_COOKIE];
    const identity = t ? await resolveSession(this.db, t).catch(() => null) : null;
    if (!identity) throw err(401, "UNAUTHORIZED", "Please sign in.");
    if (identity.role !== "staff") throw err(403, "FORBIDDEN", "Staff authorization required.");
    return identity;
  }

  /** Centres the signed-in registry staff member may operate at (reachable before a centre is chosen). */
  @Get("staff/centres")
  async centres(@Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    const identity = await this.staffSession(a, c);
    const value = await staffCentres(this.db, identity.userId);
    if (!value) throw err(403, "FORBIDDEN", "Centre selection is available to registry staff only. Contact your administrator.");
    return { ok: true, value };
  }

  @Post("staff/centre") @HttpCode(200)
  async chooseCentre(@Body() body: unknown, @Headers("authorization") a: string | undefined, @Headers("cookie") c: string | undefined) {
    const identity = await this.staffSession(a, c);
    const input = z.object({ centreId: z.string().min(1).max(100) }).safeParse(body);
    if (!input.success) throw err(400, "VALIDATION", "Choose a collection centre.");
    if (!(await selectStaffCentre(this.db, identity.userId, input.data.centreId))) throw err(403, "FORBIDDEN", "You can't operate at this centre.");
    return { ok: true };
  }
}
