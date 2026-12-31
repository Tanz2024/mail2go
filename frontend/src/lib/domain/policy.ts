import { organization } from "../organization";
import { z } from "zod";
import type { DemoData, ID, IdentityMethod, ParcelCategory, ParcelSize } from "../types";
import { IDENTITY_METHODS, PARCEL_CATEGORIES } from "../types";

/**
 * Centre policies: versioned, centre-owned, effective from a point in time.
 *
 * Safe defaults reproduce today's behaviour. Anything that would physically
 * dispose of or return a parcel stays disabled until a version records an
 * institutional approval reference — the software never invents that approval.
 */

/** The organisation's time zone (UNIMAIL_TIME_ZONE); each collection point can override it in its policy. */
export const DEFAULT_TIME_ZONE = organization().timeZone;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM times.");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD dates.");
const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const dayHours = z.object({ open: hhmm, close: hhmm }).refine((h) => h.open < h.close, "Opening time must be before closing time.").nullable();

export const centrePolicySchema = z
  .object({
    timeZone: z.string().refine(validZone, "Unknown time zone."),
    /** Index 0 = Sunday … 6 = Saturday; null = closed all day. */
    operatingHours: z.array(dayHours).length(7),
    closures: z.array(z.object({ date: isoDate, label: z.string().min(1).max(120) })).max(366),
    /** Counted in days the centre is open (closures and closed weekdays don't count). */
    holdingPeriodDays: z.number().int().min(1).max(90),
    gracePeriodDays: z.number().int().min(0).max(30),
    /** Open days after "ready" on which a reminder is generated (each at most once). */
    reminderDays: z.array(z.number().int().min(1).max(90)).max(10),
    /** Open days after "ready" when the parcel is escalated to supervisors. */
    escalationAfterDays: z.number().int().min(1).max(120),
    shelfCapacity: z.number().int().min(1).max(100_000).nullable(),
    maxParcelSize: z.enum(["S", "M", "L"]),
    restrictedCategories: z.array(z.enum(PARCEL_CATEGORIES)).max(PARCEL_CATEGORIES.length),
    proxy: z.object({ enabled: z.boolean(), maxValidityDays: z.number().int().min(1).max(30) }),
    identification: z.object({
      allowedMethods: z.array(z.enum(IDENTITY_METHODS)).min(1),
      /** Staff must type the last 4 digits from the card; they are compared, never stored. */
      requireIdLast4: z.boolean(),
      /** Allows the restricted "no phone / no QR" exception handover (permission still required). */
      allowQrUnavailableException: z.boolean(),
    }),
    returnToSender: z.object({
      /** Physical returns can only be completed when enabled AND an approval reference is recorded. */
      enabled: z.boolean(),
      approvalReference: z.string().min(3).max(200).nullable(),
    }),
  })
  .superRefine((p, ctx) => {
    if (p.reminderDays.some((d) => d > p.holdingPeriodDays + p.gracePeriodDays)) ctx.addIssue({ code: "custom", message: "Reminders must fall within the holding and grace period." });
    if (p.returnToSender.enabled && !p.returnToSender.approvalReference) ctx.addIssue({ code: "custom", message: "Enabling return-to-sender requires the institutional approval reference." });
    if (p.identification.allowedMethods.includes("manual_attestation") && !p.identification.allowedMethods.some((m) => m !== "manual_attestation")) ctx.addIssue({ code: "custom", message: "Manual attestation can't be the only identification method." });
    if (p.operatingHours.every((h) => h === null)) ctx.addIssue({ code: "custom", message: "The centre must be open on at least one weekday." });
  });

export type CentrePolicy = z.infer<typeof centrePolicySchema>;

export interface CentrePolicyVersion {
  id: ID;
  centreId: ID;
  version: number;
  effectiveFrom: string;
  createdAt: string;
  createdBy: ID;
  changeNote: string;
  policy: CentrePolicy;
}

const weekday = { open: "09:00", close: "17:00" };

/** Today's behaviour, expressed as a policy. Values are demo defaults pending institutional approval. */
export const DEFAULT_POLICY: CentrePolicy = {
  timeZone: DEFAULT_TIME_ZONE,
  operatingHours: [null, weekday, weekday, weekday, weekday, weekday, { open: "09:00", close: "12:00" }],
  closures: [],
  holdingPeriodDays: 14,
  gracePeriodDays: 0,
  reminderDays: [3, 7],
  escalationAfterDays: 10,
  shelfCapacity: null,
  maxParcelSize: "L",
  restrictedCategories: ["restricted"],
  proxy: { enabled: true, maxValidityDays: 7 },
  identification: { allowedMethods: ["student_id_card", "mobile_student_id", "authorized_proxy"], requireIdLast4: false, allowQrUnavailableException: true },
  returnToSender: { enabled: false, approvalReference: null },
};

/** The policy in force at a centre at `at` (latest effective version; ties go to the higher version). */
export function effectivePolicyVersion(data: Pick<DemoData, "policies">, centreId: ID, at: Date = new Date()): CentrePolicyVersion | null {
  const t = at.getTime();
  let best: CentrePolicyVersion | null = null;
  for (const v of data.policies ?? []) {
    if (v.centreId !== centreId || Date.parse(v.effectiveFrom) > t) continue;
    if (!best || Date.parse(v.effectiveFrom) > Date.parse(best.effectiveFrom) || (v.effectiveFrom === best.effectiveFrom && v.version > best.version)) best = v;
  }
  return best;
}

export function effectivePolicy(data: Pick<DemoData, "policies">, centreId: ID, at: Date = new Date()): CentrePolicy {
  return effectivePolicyVersion(data, centreId, at)?.policy ?? DEFAULT_POLICY;
}

export type PolicyResult = { ok: true; version: CentrePolicyVersion } | { ok: false; message: string };

/**
 * Validates and builds the next version. Versions can't be backdated (history is
 * never rewritten) and can be scheduled at most a year ahead.
 */
export function buildPolicyVersion(data: Pick<DemoData, "policies" | "centres">, input: { centreId: ID; effectiveFrom?: string; changeNote: string; policy: unknown }, actorId: ID, now: Date, id: string): PolicyResult {
  if (!data.centres.some((c) => c.id === input.centreId)) return { ok: false, message: "Unknown collection centre." };
  const parsed = centrePolicySchema.safeParse(input.policy);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid policy." };
  const note = input.changeNote?.trim() ?? "";
  if (note.length < 5 || note.length > 500) return { ok: false, message: "Describe the change (5–500 characters)." };
  const effective = input.effectiveFrom ? new Date(input.effectiveFrom) : now;
  if (Number.isNaN(effective.getTime())) return { ok: false, message: "Invalid effective date." };
  if (effective.getTime() < now.getTime() - 60_000) return { ok: false, message: "Policies can't take effect in the past." };
  if (effective.getTime() > now.getTime() + 366 * 864e5) return { ok: false, message: "Policies can be scheduled at most a year ahead." };
  const prior = (data.policies ?? []).filter((v) => v.centreId === input.centreId);
  const version = prior.reduce((m, v) => Math.max(m, v.version), 0) + 1;
  return { ok: true, version: { id, centreId: input.centreId, version, effectiveFrom: effective.toISOString(), createdAt: now.toISOString(), createdBy: actorId, changeNote: note, policy: parsed.data } };
}

// ---------------------------------------------------------------- calendar (time-zone aware)

/** Local calendar date (YYYY-MM-DD) and weekday of an instant in a time zone. */
export function localDate(at: Date, timeZone: string): { date: string; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  return { date, weekday: new Date(`${date}T00:00:00Z`).getUTCDay() };
}

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** The UTC instant of local midnight at the start of `date` in `timeZone` (handles DST zones too). */
export function zonedStartOfDay(date: string, timeZone: string): Date {
  const guess = Date.parse(`${date}T00:00:00Z`);
  let t = guess;
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t));
    const g = (k: string) => Number(parts.find((p) => p.type === k)?.value);
    const asLocal = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second"));
    t = guess - (asLocal - t);
  }
  return new Date(t);
}

export function isOpenDay(policy: CentrePolicy, date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return policy.operatingHours[day] !== null && !policy.closures.some((c) => c.date === date);
}

/**
 * Number of open days fully elapsed since `from` (the local day of `from` itself
 * doesn't count), up to and including the local day of `to`.
 */
export function openDaysBetween(policy: CentrePolicy, from: Date, to: Date): number {
  const start = localDate(from, policy.timeZone).date;
  const end = localDate(to, policy.timeZone).date;
  let n = 0;
  for (let d = addDays(start, 1); d <= end; d = addDays(d, 1)) if (isOpenDay(policy, d)) n++;
  return n;
}

/** The local date of the Nth open day after `from` (N ≥ 1). */
export function nthOpenDayAfter(policy: CentrePolicy, from: Date, n: number): string {
  let d = localDate(from, policy.timeZone).date;
  for (let found = 0; found < n; ) {
    d = addDays(d, 1);
    if (isOpenDay(policy, d)) found++;
  }
  return d;
}

/** Collection deadline: end of the last holding (+grace) open day, as a UTC instant. */
export function collectionDeadline(policy: CentrePolicy, readyAt: Date): Date {
  const last = nthOpenDayAfter(policy, readyAt, policy.holdingPeriodDays + policy.gracePeriodDays);
  return new Date(zonedStartOfDay(addDays(last, 1), policy.timeZone).getTime() - 1);
}

/** Is the centre open at this instant (operating hours on an open day)? */
export function isOpenAt(policy: CentrePolicy, at: Date): boolean {
  const { date, weekday: wd } = localDate(at, policy.timeZone);
  const hours = policy.operatingHours[wd];
  if (!hours || !isOpenDay(policy, date)) return false;
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: policy.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  return time >= hours.open && time < hours.close;
}

// ---------------------------------------------------------------- enforcement helpers (used by the engine)

const SIZE_ORDER: ParcelSize[] = ["S", "M", "L"];

export function intakeProblem(policy: CentrePolicy, size: ParcelSize, category: ParcelCategory | undefined): string | null {
  if (SIZE_ORDER.indexOf(size) > SIZE_ORDER.indexOf(policy.maxParcelSize)) return `This centre doesn't accept parcels larger than size ${policy.maxParcelSize}.`;
  if (category && policy.restrictedCategories.includes(category)) return `This centre doesn't accept "${category.replace("_", " ")}" parcels. Follow the restricted-item procedure.`;
  return null;
}

export function identityMethodAllowed(policy: CentrePolicy, method: IdentityMethod): boolean {
  return policy.identification.allowedMethods.includes(method);
}
