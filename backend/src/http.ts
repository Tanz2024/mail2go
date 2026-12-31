import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from "@nestjs/common";
import { z } from "zod";
import type { DemoData, DomainError, DomainErrorCode, Role } from "../../frontend/src/lib/types";
import { canAtCentre, resolveCentreScope, type Permission } from "../../frontend/src/lib/domain/permissions";
import { AuthError, type Session, type Store } from "./store";
import { hashKey, rule, type RuleName } from "./rate-limit";
import { log } from "./security-log";
import type { Metrics } from "./monitoring";

export const STATUS: Record<DomainErrorCode, number> = {
  VALIDATION: 400,
  UNAUTHORIZED: 401,
  SESSION_EXPIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CREDENTIAL_UNKNOWN: 404,
  DUPLICATE_TRACKING: 409,
  INVALID_TRANSITION: 409,
  LOCATION_UNAVAILABLE: 409,
  ALREADY_COLLECTED: 409,
  NOT_READY: 409,
  CREDENTIAL_REVOKED: 410,
  CREDENTIAL_EXPIRED: 410,
  UNKNOWN_STUDENT: 422,
  READINESS_INCOMPLETE: 422,
  POLICY_VIOLATION: 422,
  RATE_LIMITED: 429,
  NETWORK: 503,
};

export const fail = (error: DomainError & { retryAfterSeconds?: number }): never => {
  throw new HttpException({ ok: false, error }, STATUS[error.code] ?? 400);
};

export function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) fail({ code: "VALIDATION", message: r.error.issues[0]?.message ?? "Invalid request." });
  return r.data as z.infer<S>;
}

/** Authentication, scoped authorization and abuse limits shared by every controller. */
export class Access {
  constructor(readonly store: Store, readonly metrics: Metrics) {}

  event(e: Parameters<Store["institution"]["recordEvent"]>[0]) {
    try {
      this.store.institution.recordEvent(e);
    } catch (err) {
      log("error", "security_event.write_failed", { error: err instanceof Error ? err.message : String(err) });
    }
  }

  /**
   * Resolves the session. Staff additionally need an active staff membership at
   * their centre, so a revoked membership or a deprovisioned account loses access
   * on the very next request.
   */
  session(header: string | undefined, role?: Role, requestId?: string): Session {
    let session: Session;
    try {
      session = this.store.session(header);
    } catch (e) {
      if (e instanceof AuthError) fail(e.error);
      throw e;
    }
    if (role && session!.role !== role) fail({ code: "FORBIDDEN", message: "Your account can't perform this action." });
    if (session!.role === "staff") {
      const centre = this.store.read().staff.find((s) => s.id === session.subjectId)?.collectionCentreId;
      if (!this.store.institution.activeStaffMembership(session!.id, centre)) {
        this.event({ action: "security.denied", accountId: session!.id, actorId: session!.id, centreId: centre ?? null, detail: "Staff request without an active centre membership", requestId });
        fail({ code: "FORBIDDEN", message: "Your staff access for this collection centre has been revoked." });
      }
    }
    return session!;
  }

  staffCentre(session: Session, data: DemoData): string {
    const centre = data.staff.find((member) => member.id === session.subjectId)?.collectionCentreId;
    if (!centre) fail({ code: "FORBIDDEN", message: "Your account isn't assigned to a collection centre." });
    return centre!;
  }

  /** Permission check function for the engine (explicit grants only). */
  can(session: Session, data: DemoData) {
    const grants = this.store.institution.grants(session.id);
    return (permission: Permission, centreId: string) => canAtCentre(grants, permission, data, centreId);
  }

  /** Centres the caller may act on for a permission, honouring an optional requested campus/centre. */
  scope(session: Session, permission: Permission, data: DemoData, requested: { centreId?: string; campusId?: string } = {}, requestId?: string): string[] {
    const r = resolveCentreScope(this.store.institution.grants(session.id), permission, data, requested);
    if (!r.ok) {
      this.event({ action: "security.denied", accountId: session.id, actorId: session.id, centreId: requested.centreId ?? null, detail: `Denied ${permission}: ${r.reason}`, requestId });
      fail({ code: "FORBIDDEN", message: r.reason });
    }
    return (r as { centres: string[] }).centres;
  }

  /** Counts an attempt against a shared limit; refuses with 429 + Retry-After when exceeded. */
  limit(name: RuleName, parts: (string | undefined | null)[], context: { accountId?: string | null; centreId?: string | null; requestId?: string } = {}) {
    const r = rule(name);
    const d = this.store.limiter.hit(hashKey(r, ...parts), r);
    if (!d.allowed) {
      this.metrics.inc(`rate_limited.${name}`);
      this.event({ action: "security.rate_limited", accountId: context.accountId ?? null, centreId: context.centreId ?? null, detail: `Limit ${name} reached`, requestId: context.requestId });
      fail({ code: "RATE_LIMITED", message: "Too many attempts. Please wait and try again.", retryAfterSeconds: Math.ceil(d.retryAfterMs / 1000) });
    }
    return d;
  }

  /** Counts an event (e.g. a failure) without refusing the current request. */
  count(name: RuleName, parts: (string | undefined | null)[]) {
    const r = rule(name);
    return this.store.limiter.hit(hashKey(r, ...parts), r);
  }

  /** Reads a limit without counting (for failure-only limits). */
  blocked(name: RuleName, parts: (string | undefined | null)[]) {
    const r = rule(name);
    const d = this.store.limiter.peek(hashKey(r, ...parts), r);
    return d.allowed ? null : Math.ceil(d.retryAfterMs / 1000);
  }
}

type Res = { status(n: number): Res; json(b: unknown): void; setHeader(k: string, v: string): void; headersSent?: boolean };

/** JSON errors for every route; Retry-After on 429; unexpected errors logged (redacted) and recorded. */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  constructor(private readonly store: Store, private readonly metrics: Metrics) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const res = http.getResponse<Res>();
    const req = http.getRequest<{ method: string; originalUrl: string; headers: Record<string, unknown> }>();
    if (res.headersSent) return;
    if (exception instanceof HttpException) {
      const body = exception.getResponse() as { error?: { retryAfterSeconds?: number } };
      if (body?.error?.retryAfterSeconds) res.setHeader("Retry-After", String(body.error.retryAfterSeconds));
      res.status(exception.getStatus()).json(typeof body === "string" ? { ok: false, error: { code: "VALIDATION", message: body } } : body);
      return;
    }
    const requestId = String(req.headers["x-request-id"] ?? "");
    log("error", "request.unhandled_error", { method: req.method, path: req.originalUrl.split("?")[0], requestId, error: exception instanceof Error ? exception.message : String(exception) });
    this.metrics.inc("errors.unhandled");
    try {
      this.store.institution.recordEvent({ action: "workflow.error", detail: `Unexpected error on ${req.method} ${req.originalUrl.split("?")[0]}`, requestId });
    } catch {
      /* database may be the failing component */
    }
    res.status(500).json({ ok: false, error: { code: "NETWORK", message: "Something went wrong on our side. Please try again.", requestId } });
  }
}
