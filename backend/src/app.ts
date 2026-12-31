import { terms } from "../../frontend/src/lib/organization";
import { Body, Controller, Get, Headers, HttpCode, HttpException, Inject, Ip, Module, Param, Post, Query, Res } from "@nestjs/common";
import { z } from "zod";
import * as engine from "../../frontend/src/lib/domain/engine";
import { HISTORY_MAX_PAGE_SIZE, pageActivity, pageCollections } from "../../frontend/src/lib/domain/history";
import { IMPORT_MAX_BYTES, importParcels, planImport } from "../../frontend/src/lib/domain/import";
import { localMatch } from "../../frontend/src/lib/domain/recipient-match";
import type { DemoData, Result } from "../../frontend/src/lib/types";
import { AuthError, Store, type Session } from "./store";
import { maskCredential, snapshotFor, staffProxyRequests } from "./views";
import { config } from "./config";
import { clearSessionCookies, setSessionCookies, WEB_CLIENT_HEADER } from "./session-cookies";
import { authorizationUrl, completeLogin, SsoError, ssoEnabled } from "./sso";
import { Access, fail, parse } from "./http";
import { redactText } from "./security-log";
import { AdminController } from "./admin";
import { assessHealth, type AlertEngine, type Metrics } from "./monitoring";
import { parseQueueCategory, parseQueueLimit } from "./queue";

type Redirector = { redirect(status: number, url: string): void };
type CookieRes = Parameters<typeof setSessionCookies>[0];

const importSchema = z.object({ csv: z.string().min(1, "Choose a CSV file.").max(IMPORT_MAX_BYTES, "That file is too large."), collectionCentreId: z.string().min(1).optional() });
const holdSchema = z.object({ reason: z.enum(["missing_on_shelf", "wrong_recipient", "damaged", "unmatched_recipient", "other"]), note: z.string().max(280).optional() });
const readySchema = z.object({ studentConfirmed: z.boolean(), locationConfirmed: z.boolean(), physicallyPresent: z.boolean() });
const handoverSchema = z.object({
  code: z.string().min(1).max(64),
  identityConfirmed: z.boolean(),
  identityMethod: z.enum(["student_id_card", "mobile_student_id", "manual_attestation", "authorized_proxy"]),
  proxyName: z.string().max(120).optional(),
  proxyAuthorizationRef: z.string().max(120).optional(),
  idLast4: z.string().max(4).optional(),
  attestationReason: z.string().max(280).optional(),
});
const exceptionHandoverSchema = z.object({ parcelId: z.string().min(1).max(80), identityConfirmed: z.boolean(), identityMethod: z.enum(["student_id_card", "mobile_student_id"]), idLast4: z.string().regex(/^\d{4}$/, terms("Enter the last 4 digits of the student ID.")), reason: z.string().min(1).max(280) });
const passwordResetRequestSchema = z.object({ email: z.string().email().max(200) });
const passwordResetSchema = z.object({ token: z.string().min(20).max(200), password: z.string().min(8).max(200) });
const proxyRequestSchema = z.object({ parcelId: z.string().min(1), proxyName: z.string().min(2).max(120), identityDetails: z.string().max(280).optional(), expiresAt: z.string().datetime() });
const proxyReviewSchema = z.object({ status: z.enum(["approved", "rejected"]), reason: z.string().max(280).optional() });
const shelfSearchSchema = z.object({ found: z.boolean(), searchedLocationId: z.string().optional(), note: z.string().max(280).optional() });

export const STORE = Symbol("Store");
export const ACCESS = Symbol.for("unimail.access");
export const ALERTS = Symbol.for("unimail.alerts");

const centreOfStaff = (data: DemoData, session: Session) => data.staff.find((s) => s.id === session.subjectId)?.collectionCentreId ?? null;

@Controller("api")
export class ApiController {
  constructor(@Inject(STORE) private readonly store: Store, @Inject(ACCESS) private readonly access: Access) {}

  private auth(header: string | undefined, role?: Session["role"]): Session {
    return this.access.session(header, role);
  }

  /** Every successful call returns the caller's fresh, role-scoped snapshot. */
  private respond<T>(session: Session, res: Result<T>, view: (value: T) => unknown = (v) => v) {
    if (!res.ok) fail(res.error);
    const value = (res as { ok: true; value: T }).value;
    return { ok: true, value: view(value), ...snapshotFor(this.store.read(), session) };
  }

  /** Runs an engine operation with the caller's explicit permissions available to it. */
  private mutateAs<T extends { data: DemoData }>(session: Session, op: (data: DemoData, ctx: engine.EngineContext) => Result<T>) {
    return this.store.mutate(session.subjectId, (d, ctx) => op(d, { ...ctx, can: this.access.can(session, d) }));
  }

  private staffOp<T extends { data: DemoData }>(header: string | undefined, op: (data: DemoData, ctx: engine.EngineContext) => Result<T>, view?: (value: Omit<T, "data">) => unknown) {
    const session = this.auth(header, "staff");
    return this.respond(session, this.mutateAs(session, op), view);
  }

  /** Authenticate and scope a parcel mutation before the engine can inspect client input. */
  private staffParcelOp<T extends { data: DemoData }>(header: string | undefined, parcelId: string, op: (data: DemoData, ctx: engine.EngineContext) => Result<T>, view?: (value: Omit<T, "data">) => unknown) {
    const session = this.auth(header, "staff");
    this.assertStaffCentre(session, this.store.read(), parcelId);
    return this.respond(session, this.mutateAs(session, op), view);
  }

  private staffCentre(session: Session, data: DemoData): string {
    return this.access.staffCentre(session, data);
  }

  private assertStaffCentre(session: Session, data: DemoData, parcelId: string) {
    const staff = data.staff.find((member) => member.id === session.subjectId);
    const parcel = data.parcels.find((item) => item.id === parcelId);
    if (!staff || !parcel || staff.collectionCentreId !== parcel.collectionCentreId) {
      this.access.event({ action: "security.denied", accountId: session.id, actorId: session.id, centreId: staff?.collectionCentreId ?? null, detail: "Cross-centre parcel access refused" });
      fail({ code: "FORBIDDEN", message: "This parcel belongs to another collection centre." });
    }
  }

  /** Liveness + database readiness (public; no internal detail). Full detail: /api/admin/monitoring. */
  @Get("health") health() {
    const h = assessHealth(this.store);
    const db = h.checks.find((c) => c.name === "database")?.status === "ok";
    if (!db) throw new HttpException({ ok: false, service: "unimail-api", db }, 503);
    return { ok: true, service: "unimail-api", db, status: h.status, uptimeSeconds: Math.round(process.uptime()) };
  }

  // ------------------------------------------------------------- SSO

  /** What the login page may offer. Email codes, passkeys and Google sign-in need the PostgreSQL runtime. */
  @Get("auth/methods") methods() {
    return { otp: false, passkeys: false, google: false, sso: ssoEnabled(), legacyPassword: true };
  }

  @Get("auth/sso/config") ssoConfig() {
    return { enabled: ssoEnabled(), label: config.oidc.label };
  }

  @Get("auth/sso/start") async ssoStart(@Query("next") next: string | undefined, @Ip() ip: string, @Res() res: Redirector) {
    if (!ssoEnabled()) return res.redirect(302, `${config.webUrl}/login?error=${encodeURIComponent(terms("University sign-in isn't configured."))}`);
    try {
      this.access.limit("sso.source", [ip]);
      res.redirect(302, await authorizationUrl(this.store.institution, next ?? ""));
    } catch {
      res.redirect(302, `${config.webUrl}/login?error=${encodeURIComponent(terms("University sign-in is unavailable right now."))}`);
    }
  }

  /** The provider returns here; the session goes only into the HttpOnly cookie. */
  @Get("auth/sso/callback") async ssoCallback(@Query("code") code: string | undefined, @Query("state") state: string | undefined, @Query("error") error: string | undefined, @Ip() ip: string, @Res() res: Redirector & CookieRes) {
    const back = (message: string) => res.redirect(302, `${config.webUrl}/login?error=${encodeURIComponent(message)}`);
    if (error || !code || !state) return back(terms("University sign-in was cancelled."));
    try {
      this.access.limit("sso.source", [ip]);
      const { identity, next } = await completeLogin(this.store.institution, code, state);
      const { token, session } = this.store.loginInstitutional(identity.issuer, identity.subject);
      this.access.event({ action: "auth.sso_login", accountId: session.id, actorId: session.id, detail: "Signed in with institutional identity" });
      setSessionCookies(res, token, session.expiresAt);
      res.redirect(302, `${config.webUrl}/login/sso#${new URLSearchParams({ next })}`);
    } catch (e) {
      const reason = e instanceof SsoError ? e.reason : e instanceof AuthError ? "not_linked_or_inactive" : "error";
      this.access.event({ action: "auth.login_failed", detail: `SSO sign-in refused (${reason})` });
      back(e instanceof SsoError || e instanceof AuthError ? e.message : terms("University sign-in failed."));
    }
  }

  // ------------------------------------------------------------- auth

  @Post("auth/login") @HttpCode(200) login(@Body() body: unknown, @Headers(WEB_CLIENT_HEADER) webClient: string | undefined, @Ip() ip: string, @Res({ passthrough: true }) res: CookieRes) {
    const { email, password } = parse(z.object({ email: z.string().min(3).max(200), password: z.string().min(1).max(200) }), body);
    const account = email.trim().toLowerCase();
    // Shared counters (all instances): failures per account, attempts per source.
    const wait = this.access.blocked("login.account", [account]);
    if (wait) fail({ code: "UNAUTHORIZED", message: "Too many failed sign-in attempts. Try again in 15 minutes.", retryAfterSeconds: wait });
    this.access.limit("login.source", [ip]);
    try {
      // A fresh token on every sign-in (session rotation).
      const { token, session } = this.store.login(email, password);
      setSessionCookies(res, token, session.expiresAt);
      // The web app relies on the HttpOnly cookie and never sees the raw token; API clients still get it.
      return { ...(webClient ? {} : { token }), ...snapshotFor(this.store.read(), session) };
    } catch (e) {
      if (e instanceof AuthError) {
        const known = this.store.accountByEmail(account);
        const centre = known?.role === "staff" ? (this.store.read().staff.find((s) => s.id === known.subjectId)?.collectionCentreId ?? null) : null;
        this.access.event({ action: "auth.login_failed", accountId: known?.id ?? null, centreId: centre, detail: "Password sign-in failed" });
        this.access.count("login.account", [account]);
        fail(e.error);
      }
      throw e;
    }
  }

  @Post("auth/logout") @HttpCode(200) logout(@Headers("authorization") auth: string | undefined, @Res({ passthrough: true }) res: CookieRes) {
    this.store.logout(auth);
    clearSessionCookies(res);
    return { ok: true };
  }

  @Post("auth/password-reset/request") @HttpCode(200) requestPasswordReset(@Body() body: unknown, @Ip() ip: string) {
    const { email } = parse(passwordResetRequestSchema, body);
    this.access.limit("reset.source", [ip]);
    // Same reply whether or not the address exists or is throttled, so accounts can't be probed.
    if (this.access.count("reset.account", [email.trim().toLowerCase()]).allowed) this.store.requestPasswordReset(email);
    return { ok: true, message: "If an account exists for that email, a password reset link has been sent." };
  }

  @Post("auth/password-reset/confirm") @HttpCode(200) confirmPasswordReset(@Body() body: unknown, @Ip() ip: string) {
    const { token, password } = parse(passwordResetSchema, body);
    this.access.limit("reset.confirm.source", [ip]);
    try {
      this.store.resetPassword(token, password);
      return { ok: true, message: "Your password has been updated. You can sign in now." };
    } catch (e) {
      if (e instanceof AuthError) fail(e.error);
      throw e;
    }
  }

  @Get("auth/me") me(@Headers("authorization") auth?: string) {
    return snapshotFor(this.store.read(), this.auth(auth)).viewer;
  }

  @Get("snapshot") snapshot(@Headers("authorization") auth?: string) {
    return snapshotFor(this.store.read(), this.auth(auth));
  }

  // ------------------------------------------------------------- student

  @Get("tracking/:tracking") tracking(@Param("tracking") tracking: string, @Ip() ip: string) {
    this.access.limit("tracking.source", [ip]);
    const value = tracking.trim().toUpperCase();
    const parcel = this.store.read().parcels.find((item) => item.trackingNumber.toUpperCase() === value);
    if (!parcel) throw new HttpException({ ok: false, error: { code: "NOT_FOUND", message: "Tracking number is not registered yet." } }, 404);
    return { trackingNumber: parcel.trackingNumber, status: parcel.status };
  }

  @Get("student/parcels") studentParcels(@Headers("authorization") auth?: string) {
    return snapshotFor(this.store.read(), this.auth(auth, "student")).snapshot.parcels;
  }

  @Get("student/proxy-requests") studentProxyRequests(@Headers("authorization") auth?: string) {
    const session = this.auth(auth, "student");
    return this.store.read().proxyRequests.filter((r) => r.studentId === session.subjectId);
  }

  @Post("student/proxy-requests") @HttpCode(201) createProxyRequest(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.auth(auth, "student");
    const input = parse(proxyRequestSchema, body);
    return this.respond(session, this.store.mutate(session.subjectId, (d, ctx) => engine.createProxyRequest(d, input.parcelId, session.subjectId, input.proxyName, input.identityDetails, input.expiresAt, ctx)));
  }

  @Post("student/proxy-requests/:id/cancel") @HttpCode(200) cancelProxyRequest(@Headers("authorization") auth: string | undefined, @Param("id") id: string) {
    const session = this.auth(auth, "student");
    return this.respond(session, this.store.mutate(session.subjectId, (d, ctx) => engine.cancelProxyRequest(d, id, session.subjectId, ctx)));
  }

  @Get("student/notifications") studentNotifications(@Headers("authorization") auth?: string) {
    return snapshotFor(this.store.read(), this.auth(auth, "student")).snapshot.notifications;
  }

  @Post("student/notifications/read") @HttpCode(200) readNotifications(@Headers("authorization") auth?: string) {
    const session = this.auth(auth, "student");
    this.store.replace((d) => engine.markNotificationsRead(d, session.subjectId));
    return this.respond(session, { ok: true, value: undefined });
  }

  @Post("student/parcels/:id/credential") @HttpCode(200) refreshCredential(@Headers("authorization") auth: string | undefined, @Param("id") id: string) {
    const session = this.auth(auth, "student");
    this.access.limit("credential.reissue", [session.id], { accountId: session.id });
    return this.respond(session, this.store.mutate(session.subjectId, (d, ctx) => engine.refreshCredential(d, id, session.subjectId, ctx)));
  }

  // ------------------------------------------------------------- staff: parcels

  @Get("staff/parcels") staffParcels(@Headers("authorization") auth?: string) {
    return snapshotFor(this.store.read(), this.auth(auth, "staff")).snapshot.parcels;
  }

  /** Bounded, centre-scoped Queue reads. SQLite currently uses the authoritative snapshot. */
  @Get("staff/queue/summary") staffQueueSummary(@Headers("authorization") auth?: string) {
    const session = this.auth(auth, "staff");
    const data = this.store.read();
    return this.store.queueSummary(this.staffCentre(session, data));
  }

  @Get("staff/queue/tasks") staffQueueTasks(@Headers("authorization") auth?: string, @Query("category") category?: string, @Query("limit") limit?: string, @Query("cursor") cursor?: string) {
    const session = this.auth(auth, "staff");
    const data = this.store.read();
    const page = this.store.queuePage(this.staffCentre(session, data), parseQueueCategory(category), parseQueueLimit(limit), cursor ? Number(Buffer.from(cursor, "base64url").toString("utf8")) : 0);
    return { ...page, nextCursor: page.nextCursor ? Buffer.from(page.nextCursor).toString("base64url") : null };
  }

  @Get("staff/parcels/search") staffParcelSearch(@Headers("authorization") auth?: string, @Query("q") query?: string, @Query("limit") limit?: string, @Query("status") status?: string) {
    const session = this.auth(auth, "staff");
    const data = this.store.read();
    const size = parseQueueLimit(limit);
    if (!query?.trim()) return [];
    return this.store.searchParcels(this.staffCentre(session, data), query, size, status?.trim() || undefined);
  }

  @Get("staff/proxy-requests") staffProxyRequests(@Headers("authorization") auth?: string) {
    const session = this.auth(auth, "staff");
    const data = this.store.read();
    return staffProxyRequests(data, this.staffCentre(session, data));
  }

  @Post("staff/proxy-requests/:id/review") @HttpCode(200) reviewProxyRequest(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(proxyReviewSchema, body);
    const session = this.auth(auth, "staff");
    const current = this.store.read().proxyRequests.find((r) => r.id === id);
    if (!current) fail({ code: "NOT_FOUND", message: "Proxy request not found." });
    this.assertStaffCentre(session, this.store.read(), current!.parcelId);
    // The approval code goes to the student (notification + their portal), never back to staff.
    return this.respond(session, this.store.mutate(session.subjectId, (d, ctx) => engine.reviewProxyRequest(d, id, input.status, input.reason, ctx)), (v) => ({ request: { ...v.request, authorizationCode: undefined } }));
  }

  /** Matches the details printed on a label to a student of the officer's campus. Assigns nothing. */
  @Post("staff/recipients/resolve") @HttpCode(200) resolveRecipient(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.auth(auth, "staff");
    this.access.limit("search.account", [session.id], { accountId: session.id });
    const input = parse(z.object({ labelName: z.string().max(200).optional(), reference: z.string().max(40).optional(), studentId: z.string().max(80).optional(), email: z.string().max(200).optional() }).strict(), body);
    const data = this.store.read();
    const campusId = data.centres.find((c) => c.id === this.staffCentre(session, data))?.campusId;
    const match = localMatch(data.students.filter((s) => s.campusId === campusId), input.labelName ?? "", input.reference ?? input.studentId ?? input.email ?? "");
    return { ok: true, value: { nameMatches: match.status === "likely" ? 1 : 0, match, confirmationEmail: false } };
  }

  @Post("staff/parcels") @HttpCode(201) register(@Headers("authorization") auth: string | undefined, @Body() body: engine.RegisterParcelInput) {
    const session = this.auth(auth, "staff");
    const data = this.store.read();
    const centre = this.staffCentre(session, data);
    if (body.collectionCentreId !== centre) {
      this.access.event({ action: "security.denied", accountId: session.id, actorId: session.id, centreId: body.collectionCentreId ?? null, detail: "Registration outside the assigned collection centre refused" });
      fail({ code: "FORBIDDEN", message: "You can only register parcels for your assigned collection centre." });
    }
    return this.respond(session, this.mutateAs(session, (d, ctx) => engine.registerParcel(d, body, ctx)));
  }

  // ------------------------------------------------------------- staff: CSV import

  /** Classifies rows without writing anything, so staff can review before committing. */
  @Post("staff/parcels/import/preview") @HttpCode(200) importPreview(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.auth(auth, "staff");
    this.access.limit("import.account", [session.id], { accountId: session.id });
    const { csv } = parse(importSchema, body);
    const plan = planImport(this.store.read(), csv);
    if (!plan.ok) fail(plan.error);
    return { ok: true, value: (plan as { ok: true; value: unknown }).value };
  }

  /** Atomically registers matched rows and routes unmatched ones to Exceptions. */
  @Post("staff/parcels/import") @HttpCode(200) importCommit(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const session = this.auth(auth, "staff");
    this.access.limit("import.account", [session.id], { accountId: session.id });
    const { csv, collectionCentreId } = parse(importSchema, body);
    const own = this.store.read().staff.find((s) => s.id === session.subjectId)?.collectionCentreId ?? "";
    // Imports go to the caller's own centre only.
    if (collectionCentreId && collectionCentreId !== own) fail({ code: "FORBIDDEN", message: "You can only import parcels for your own collection centre." });
    return this.respond(session, this.store.mutate(session.subjectId, (d, ctx) => importParcels(d, csv, own, ctx)));
  }

  @Post("staff/parcels/:id/processing") @HttpCode(200) processing(@Headers("authorization") auth: string | undefined, @Param("id") id: string) {
    return this.staffParcelOp(auth, id, (d, ctx) => engine.startProcessing(d, id, ctx));
  }

  @Post("staff/parcels/:id/ready") @HttpCode(200) ready(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const checks = parse(readySchema, body);
    return this.staffParcelOp(auth, id, (d, ctx) => engine.markReady(d, id, checks, ctx), (v) => ({ credential: maskCredential(v.credential) }));
  }

  @Post("staff/parcels/:id/hold") @HttpCode(200) hold(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const { reason, note } = parse(holdSchema, body);
    return this.staffParcelOp(auth, id, (d, ctx) => engine.placeOnHold(d, id, reason, note, ctx));
  }

  @Post("staff/parcels/:id/release") @HttpCode(200) release(@Headers("authorization") auth: string | undefined, @Param("id") id: string) {
    return this.staffParcelOp(auth, id, (d, ctx) => engine.releaseHold(d, id, ctx));
  }

  @Post("staff/parcels/:id/recipient") @HttpCode(200) recipient(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const { studentId } = parse(z.object({ studentId: z.string().min(1) }), body);
    return this.staffParcelOp(auth, id, (d, ctx) => engine.assignRecipient(d, id, studentId, ctx));
  }

  @Post("staff/parcels/:id/storage") @HttpCode(200) storage(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const { locationId } = parse(z.object({ locationId: z.string().min(1) }), body);
    return this.staffParcelOp(auth, id, (d, ctx) => engine.assignStorage(d, id, locationId, ctx));
  }

  @Post("staff/parcels/:id/reminder") @HttpCode(200) reminder(@Headers("authorization") auth: string | undefined, @Param("id") id: string) {
    return this.staffParcelOp(auth, id, (d, ctx) => engine.sendReminder(d, id, ctx));
  }

  @Post("staff/parcels/:id/shelf-search") @HttpCode(200) shelfSearch(@Headers("authorization") auth: string | undefined, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(shelfSearchSchema, body);
    const session = this.auth(auth, "staff");
    this.assertStaffCentre(session, this.store.read(), id);
    return this.respond(session, this.store.mutate(session.subjectId, (d, ctx) => engine.recordShelfSearch(d, id, input.found, input.searchedLocationId, input.note, ctx)));
  }

  // ------------------------------------------------------------- staff: pickup

  @Post("staff/pickup/verify") @HttpCode(200) verify(@Headers("authorization") auth: string | undefined, @Body() body: unknown, @Ip() ip: string) {
    const session = this.auth(auth, "staff");
    const { code } = parse(z.object({ code: z.string().min(1).max(200) }), body);
    const data = this.store.read();
    const centre = centreOfStaff(data, session);
    // Failure-only limit per staff account (code guessing) + overall per-source cap.
    const wait = this.access.blocked("pickup.verify.failures", [session.id]);
    if (wait) fail({ code: "RATE_LIMITED", message: "Too many unrecognised pickup codes. Wait 10 minutes, then try again.", retryAfterSeconds: wait });
    this.access.limit("pickup.verify.source", [ip], { accountId: session.id, centreId: centre });
    const result = engine.verifyPickup(data, code);
    if (!result.ok) {
      this.access.event({ action: "pickup.verify_failed", accountId: session.id, actorId: session.id, centreId: centre, detail: `QR verification refused (${result.error.code})` });
      if (result.error.code === "CREDENTIAL_UNKNOWN") this.access.count("pickup.verify.failures", [session.id]);
    }
    if (result.ok) this.assertStaffCentre(session, data, result.value.parcel.id);
    return this.respond(session, result);
  }

  @Post("staff/pickup/confirm") @HttpCode(200) confirm(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const input = parse(handoverSchema, body);
    const session = this.auth(auth, "staff");
    // Bounds guessing of proxy approval codes and ID digits.
    const wait = this.access.blocked("pickup.confirm.failures", [session.id]);
    if (wait) fail({ code: "RATE_LIMITED", message: "Too many failed handover checks. Wait 10 minutes, then try again.", retryAfterSeconds: wait });
    const res = this.mutateAs(session, (d, ctx) => {
      const verification = engine.verifyPickup(d, input.code, ctx.now());
      if (verification.ok) this.assertStaffCentre(session, d, verification.value.parcel.id);
      return engine.confirmHandover(d, input, ctx);
    });
    if (!res.ok && res.error.code !== "ALREADY_COLLECTED") {
      this.access.count("pickup.confirm.failures", [session.id]);
      this.access.event({ action: "pickup.handover_refused", accountId: session.id, actorId: session.id, centreId: centreOfStaff(this.store.read(), session), detail: `Handover refused (${res.error.code})` });
    }
    return this.respond(session, res);
  }

  /** Controlled no-QR handover (permission + policy + ID digits + reason). */
  @Post("staff/pickup/exception") @HttpCode(200) exceptionHandover(@Headers("authorization") auth: string | undefined, @Body() body: unknown) {
    const input = parse(exceptionHandoverSchema, body);
    const session = this.auth(auth, "staff");
    const wait = this.access.blocked("pickup.confirm.failures", [session.id]);
    if (wait) fail({ code: "RATE_LIMITED", message: "Too many failed handover checks. Wait 10 minutes, then try again.", retryAfterSeconds: wait });
    this.assertStaffCentre(session, this.store.read(), input.parcelId);
    const res = this.mutateAs(session, (d, ctx) => engine.confirmExceptionHandover(d, input, ctx));
    if (!res.ok) {
      this.access.count("pickup.confirm.failures", [session.id]);
      this.access.event({ action: res.error.code === "FORBIDDEN" ? "security.denied" : "pickup.handover_refused", accountId: session.id, actorId: session.id, centreId: centreOfStaff(this.store.read(), session), detail: `No-QR handover refused (${res.error.code})` });
    } else {
      this.access.event({ action: "pickup.exception_handover", accountId: session.id, actorId: session.id, centreId: centreOfStaff(this.store.read(), session), detail: "No-QR exception handover completed" });
    }
    return this.respond(session, res);
  }

  // ------------------------------------------------------------- staff: history

  /** Audit events for one parcel or recent ones — only for the caller's collection centre. */
  @Get("staff/audit") audit(@Headers("authorization") auth?: string, @Query("parcelId") parcelId?: string, @Query("limit") limit?: string) {
    const session = this.auth(auth, "staff");
    const data = this.store.read();
    return pageActivity(data, this.staffCentre(session, data), { parcelId, pageSize: Number(limit) || HISTORY_MAX_PAGE_SIZE }).items.map((r) => r.event);
  }

  /** Paged handover history for the caller's centre (newest first, filtered server-side). */
  @Get("staff/collections") collections(@Headers("authorization") auth?: string, @Query("q") q?: string, @Query("method") method?: string, @Query("page") page?: string, @Query("pageSize") pageSize?: string) {
    const session = this.auth(auth, "staff");
    if (q) this.access.limit("search.account", [session.id], { accountId: session.id });
    const data = this.store.read();
    return pageCollections(data, this.staffCentre(session, data), { q, method, page: Number(page) || 1, pageSize: Number(pageSize) || undefined });
  }

  /** Paged audit history for the caller's centre (newest first, filtered server-side). */
  @Get("staff/activity") activity(@Headers("authorization") auth?: string, @Query("q") q?: string, @Query("action") action?: string, @Query("page") page?: string, @Query("pageSize") pageSize?: string) {
    const session = this.auth(auth, "staff");
    if (q) this.access.limit("search.account", [session.id], { accountId: session.id });
    const data = this.store.read();
    return pageActivity(data, this.staffCentre(session, data), { q, action, page: Number(page) || 1, pageSize: Number(pageSize) || undefined });
  }

  /**
   * Delivery status for this centre's notification emails. Bodies are never
   * returned (they can carry a proxy approval code meant only for the student),
   * and other centres' or account emails (password resets) are excluded.
   */
  @Get("staff/notifications/outbox") outbox(@Headers("authorization") auth?: string) {
    const session = this.auth(auth, "staff");
    const data = this.store.read();
    const centre = this.staffCentre(session, data);
    const parcels = new Set(data.parcels.filter((p) => p.collectionCentreId === centre).map((p) => p.id));
    const notifications = new Set(data.notifications.filter((n) => parcels.has(n.parcelId)).map((n) => n.id));
    return this.store.outbox(500).filter((r) => notifications.has(r.notificationId)).slice(0, 100).map(({ body: _body, lastError, ...row }) => (void _body, { ...row, lastError: lastError ? redactText(lastError) : null }));
  }
}

export function createAppModule(store: Store, metrics: Metrics, alerts: AlertEngine) {
  const access = new Access(store, metrics);
  @Module({
    controllers: [ApiController, AdminController],
    providers: [
      { provide: STORE, useValue: store },
      { provide: ACCESS, useValue: access },
      { provide: ALERTS, useValue: alerts },
    ],
  })
  class AppModule {}
  return AppModule;
}
