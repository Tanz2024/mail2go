import { organization, terms, tt } from "../../../frontend/src/lib/organization";
import { createHash, randomBytes } from "node:crypto";
import { config } from "../config";
import { emailColors, emailSender, emailWordmark } from "../email/design";
import type { PostgresTransactionContext } from "./connection";

/**
 * Parcel notifications (PostgreSQL runtime): one in-app notification plus one outbox email per
 * event, queued INSIDE the transaction that performs the parcel change. If that transaction rolls
 * back, nothing is queued, so a student is never told about a change that didn't happen.
 *
 * Emails carry the courier tracking number and public centre details only: no internal ids, QR or
 * pickup codes, session or account tokens, or staff notes. Links point at the signed-in dashboard.
 */

export type ParcelNotificationKind = "received" | "ready" | "hold" | "released" | "collected" | "reminder";
const ALL_KINDS: ParcelNotificationKind[] = ["received", "ready", "hold", "released", "collected", "reminder"];

/** Which events send email (in-app notifications are always recorded). Default: all. */
export function enabledEmailKinds(env: Record<string, string | undefined> = process.env): Set<ParcelNotificationKind> {
  const raw = env.UNIMAIL_PARCEL_EMAIL_EVENTS;
  if (raw === undefined) return new Set(ALL_KINDS);
  return new Set(raw.split(",").map((v) => v.trim()).filter((v): v is ParcelNotificationKind => (ALL_KINDS as string[]).includes(v)));
}

const HOLD_EXPLANATION: Record<string, string> = {
  missing_on_shelf: "Our staff are locating your parcel on the shelves. You don't need to do anything yet.",
  damaged: "Your parcel arrived with damaged packaging. Please visit or contact the collection centre before collecting it.",
  wrong_recipient: "We need to confirm who this parcel belongs to. Please contact the collection centre if you were expecting it.",
  unmatched_recipient: "We need to confirm who this parcel belongs to. Please contact the collection centre if you were expecting it.",
  other: "Staff need to check this parcel before it can be collected. Please contact the collection centre if you have questions.",
};

export interface ParcelEmailData {
  studentName: string;
  courier: string;
  trackingNumber: string;
  centreName: string;
  centreAddress: string;
  centreHours: string;
  campusName: string;
  holdReason?: string | null;
  collectedAt?: Date | null;
  reminderStage?: number;
}

/** Fictional preview data only; never used by production queueing. */
export const EMAIL_PREVIEW_FIXTURE: ParcelEmailData = { studentName: "Aina Rahman", courier: "Example Courier", trackingNumber: "TEST-M2G-0001", centreName: terms("North Campus Parcel Centre"), centreAddress: terms("12 Campus Way"), centreHours: "Mon–Fri, 9:00 am–5:00 pm", campusName: terms("North Campus"), collectedAt: new Date("2026-01-15T09:30:00+08:00"), holdReason: "other" };

export const STATUS_LABEL: Record<ParcelNotificationKind, string> = {
  received: "Received — not ready yet",
  ready: "Ready for collection",
  hold: "On hold",
  released: "Processing",
  collected: "Collected",
  reminder: "Ready for collection",
};

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const STATUS_STYLE: Record<ParcelNotificationKind, string> = { received: "background:#E8F1FF;color:#0756B5", ready: "background:#E8F1FF;color:#0756B5", hold: "background:#FFF1D6;color:#8A5A00", released: "background:#E8F1FF;color:#0756B5", collected: "background:#E5F5EC;color:#17663A", reminder: "background:#E8F1FF;color:#0756B5" };
/** Header-safe single line (subjects): no CR/LF injection, bounded length. */
const oneLine = (v: string, max = 120) => v.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);

interface Content { subject: string; headline: string; intro: string; next: string[]; title: string; message: string }

function content(kind: ParcelNotificationKind, d: ParcelEmailData): Content {
  const ref = oneLine(d.trackingNumber, 60);
  switch (kind) {
    case "received":
      return { subject: tt`Mail2Go — Parcel received (${ref})`, headline: "We've received your parcel", title: "Parcel received",
        intro: `Your ${d.courier} parcel has arrived at ${d.centreName}. It is not ready for collection yet — staff still need to process and shelve it.`,
        next: ["Please don't come to collect it yet.", "We'll email you again as soon as it's ready."],
        message: `Your ${d.courier} parcel ${ref} has arrived at ${d.centreName}. It isn't ready for collection yet — we'll notify you when it is.` };
    case "ready":
      return { subject: tt`Mail2Go — Your parcel is ready for collection (${ref})`, headline: "Your parcel is ready for collection", title: "Ready for collection",
        intro: `Your ${d.courier} parcel has been processed and placed on the shelf at ${d.centreName}.`,
        next: [`Collect it during opening hours: ${d.centreHours}.`, terms("Sign in to Mail2Go and show your pickup QR code at the counter."), terms("Bring your student ID only if requested by parcel centre staff.")],
        message: tt`Your ${d.courier} parcel ${ref} is ready for collection at ${d.centreName}. Sign in to Mail2Go and show your pickup QR code at the counter.` };
    case "reminder":
      return { subject: tt`Mail2Go — Reminder: your parcel is waiting (${ref})`, headline: "Your parcel is still waiting for you", title: "Collection reminder",
        intro: `Your ${d.courier} parcel is still ready for collection at ${d.centreName}.`,
        next: [`Collect it during opening hours: ${d.centreHours}.`, terms("Sign in to Mail2Go and show your pickup QR code at the counter."), terms("Bring your student ID only if requested by parcel centre staff.")],
        message: `Reminder: your ${d.courier} parcel ${ref} is still waiting at ${d.centreName}.` };
    case "hold":
      return { subject: tt`Mail2Go — Your parcel is on hold (${ref})`, headline: "Your parcel is on hold", title: "Parcel on hold",
        intro: HOLD_EXPLANATION[d.holdReason ?? "other"] ?? HOLD_EXPLANATION.other,
        next: ["Your parcel can't be collected while it's on hold, and any pickup QR code has been cancelled.", "We'll email you when the hold is released."],
        message: `Your ${d.courier} parcel ${ref} is on hold at ${d.centreName}. It can't be collected until the hold is released.` };
    case "released":
      return { subject: tt`Mail2Go — Hold released (${ref})`, headline: "The hold on your parcel has been released", title: "Hold released",
        intro: `Staff at ${d.centreName} have released the hold on your ${d.courier} parcel. It is being processed again.`,
        next: ["It isn't ready for collection yet.", "We'll email you as soon as it's ready."],
        message: `The hold on your ${d.courier} parcel ${ref} was released; it's being processed again. We'll notify you when it's ready.` };
    case "collected": {
      const when = d.collectedAt ? d.collectedAt.toLocaleString("en-GB", { timeZone: organization().timeZone, dateStyle: "medium", timeStyle: "short" }) : "just now";
      return { subject: tt`Mail2Go — Parcel collected (${ref})`, headline: "Your parcel has been collected", title: "Parcel collected",
        intro: `Your ${d.courier} parcel was collected from ${d.centreName} on ${when}.`,
        next: ["If you didn't collect this parcel, contact the collection centre straight away."],
        message: `Your ${d.courier} parcel ${ref} was collected from ${d.centreName} on ${when}.` };
    }
  }
}

/** Renders the email for one event: subject, plain text and responsive HTML (all dynamic values escaped). */
export function renderParcelEmail(kind: ParcelNotificationKind, d: ParcelEmailData, dashboardUrl = `${config.webUrl}/student`) {
  const c = content(kind, d);
  const rows: [string, string][] = [["Tracking number", d.trackingNumber], ["Courier", d.courier], ["Status", STATUS_LABEL[kind]], ["Collection centre", d.centreName], [terms("Campus"), d.campusName]];
  if (kind === "ready" || kind === "reminder") rows.push(["Address", d.centreAddress], ["Opening hours", d.centreHours]);
  const hello = `Hello ${d.studentName || "there"},`;
  const text = [hello, "", c.intro, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", ...c.next.map((n) => `- ${n}`), "", `View your parcels (sign-in required): ${dashboardUrl}`, "", "Thank you,", emailSender(), "", terms("You receive this because a parcel at your campus collection centre was registered to your student account.")].join("\n");
  const e = escapeHtml;
  const { brand } = emailColors();
  const badge = STATUS_STYLE[kind].replace("color:#0756B5", `color:${brand}`);
  const html = tt`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${e(c.subject)}</title></head>
<style>@media (prefers-color-scheme:dark){.m2g-card{background:#202124!important;color:#f5f5f5!important}.m2g-text{color:#f5f5f5!important}.m2g-muted{color:#c7c7c7!important}}@media(max-width:600px){.m2g-pad{padding-left:18px!important;padding-right:18px!important}}</style>
<body style="margin:0;padding:0;background:#F7F6F4;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#17152B;">
<span style="display:none;max-height:0;overflow:hidden;">${e(c.message)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F7F6F4;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" class="m2g-card" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border:1px solid #DDD8E0;border-radius:16px;">
<tr><td style="padding:24px 24px 8px;font-size:24px;font-weight:700;letter-spacing:-0.5px;color:${brand};">${emailWordmark()}</td></tr>
<tr><td style="padding:8px 24px 0;"><h1 style="margin:0;font-size:22px;line-height:1.3;color:#17152B;">${e(c.headline)}</h1><span style="display:inline-block;margin-top:10px;border-radius:999px;padding:6px 10px;font-size:12px;font-weight:700;${badge}">${e(STATUS_LABEL[kind])}</span></td></tr>
<tr><td style="padding:16px 24px 0;font-size:16px;line-height:1.6;">${e(hello)}</td></tr>
<tr><td style="padding:8px 24px 0;font-size:16px;line-height:1.6;">${e(c.intro)}</td></tr>
<tr><td style="padding:16px 24px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #DDD8E0;border-radius:12px;">
${rows.map(([k, v], i) => `<tr><td style="padding:10px 14px;font-size:14px;color:#5C5568;${i ? "border-top:1px solid #EEEAF0;" : ""}width:40%;">${e(k)}</td><td style="padding:10px 14px;font-size:15px;font-weight:600;color:#17152B;${i ? "border-top:1px solid #EEEAF0;" : ""}word-break:break-word;">${e(v)}</td></tr>`).join("")}
</table></td></tr>
<tr><td style="padding:16px 24px 0;"><ul style="margin:0;padding-left:20px;font-size:15px;line-height:1.6;">${c.next.map((n) => `<li>${e(n)}</li>`).join("")}</ul></td></tr>
<tr><td style="padding:24px;"><a href="${e(dashboardUrl)}" style="display:inline-block;background:${brand};color:#FFFFFF;text-decoration:none;font-weight:600;font-size:16px;padding:14px 22px;border-radius:10px;">View my parcels</a><p style="margin:10px 0 0;font-size:13px;color:#5C5568;">You'll be asked to sign in.</p></td></tr>
<tr><td style="padding:16px 24px 24px;border-top:1px solid #EEEAF0;font-size:12px;line-height:1.5;color:#5C5568;">${e(emailSender())}. You receive this because a parcel at your campus collection centre was registered to your student account.</td></tr>
</table></td></tr></table></body></html>`;
  return { subject: oneLine(c.subject, 150), text, html, title: c.title, message: c.message };
}

const nid = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;

/**
 * Queues the in-app notification and (if enabled) the email for a parcel event, in the caller's
 * transaction. `cycle` distinguishes repeat events (e.g. a second Ready after a hold). Returns the
 * notification id, or null when nothing was queued (no student, inactive student, or duplicate).
 */
export async function queueParcelNotification(tx: PostgresTransactionContext, parcelId: string, kind: ParcelNotificationKind, cycle: string, extra: Partial<ParcelEmailData> = {}): Promise<string | null> {
  const row = (await tx.query<{ student_user_id: string; email: string; name: string | null; courier: string; tracking_number: string; centre: string; address: string; hours: string; campus: string; hold_reason: string | null; collected_at: Date | null }>(
    `SELECT p.student_user_id,u.email,u.display_name AS name,p.courier,p.tracking_number,c.name AS centre,c.address,c.hours,cp.name AS campus,p.hold_reason,p.collected_at
       FROM parcels p
       JOIN users u ON u.id=p.student_user_id AND u.status='active'
       JOIN student_profiles sp ON sp.user_id=p.student_user_id
       JOIN campus_memberships cm ON cm.user_id=p.student_user_id AND cm.campus_id=(SELECT campus_id FROM collection_centres WHERE id=p.collection_centre_id)
         AND cm.valid_from<=now() AND (cm.valid_until IS NULL OR cm.valid_until>now())
       JOIN collection_centres c ON c.id=p.collection_centre_id AND c.active
       JOIN campuses cp ON cp.id=c.campus_id
      WHERE p.id=$1`, [parcelId])).rows[0];
  if (!row) return null;
  const key = `parcel:${kind}:${parcelId}:${cycle}`;
  // Serialise on the key so a concurrent duplicate waits and then sees the first one, instead of failing the parcel change.
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 7))`, [key]);
  // Deterministic id: the notification's primary key is the duplicate guard, with or without email.
  const notificationId = `ntf_${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
  if ((await tx.query(`SELECT 1 FROM notifications WHERE id=$1 UNION ALL SELECT 1 FROM email_outbox WHERE idempotency_key=$2`, [notificationId, key])).rows[0]) return null;
  const email = renderParcelEmail(kind, { studentName: row.name ?? "", courier: row.courier, trackingNumber: row.tracking_number, centreName: row.centre, centreAddress: row.address, centreHours: row.hours, campusName: row.campus, holdReason: row.hold_reason, collectedAt: row.collected_at, ...extra });
  const sendEmail = enabledEmailKinds().has(kind);
  await tx.query(`INSERT INTO notifications (id,student_user_id,parcel_id,kind,title,message,email_to,email_subject,email_body) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [notificationId, row.student_user_id, parcelId, kind, email.title, email.message, sendEmail ? row.email : null, sendEmail ? email.subject : null, sendEmail ? email.text : null]);
  if (sendEmail) {
    await tx.query(`INSERT INTO email_outbox (id,notification_id,recipient,subject,body,html_body,kind,status,attempts,next_attempt_at,idempotency_key,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',0,now(),$8,now())`,
      [nid("outbox"), notificationId, row.email, email.subject, email.text, email.html, kind, key]);
  }
  return notificationId;
}

/**
 * Prevent an already queued retry from describing a state that has since been
 * replaced. The in-app notification is retained as history; only the email
 * delivery attempt is cancelled. Account-link rows have notification_id NULL
 * and are therefore never touched here.
 */
export async function suppressPendingParcelEmails(tx: PostgresTransactionContext, parcelId: string, kinds: ParcelNotificationKind[], reason: string): Promise<void> {
  if (!kinds.length) return;
  await tx.query(
    `UPDATE email_outbox e
        SET status='cancelled', body='[suppressed]', html_body=NULL, next_attempt_at=NULL,
            lease_token=NULL, lease_expires_at=NULL, last_error=$3, last_error_code='obsolete'
       FROM notifications n
      WHERE e.notification_id=n.id AND n.parcel_id=$1 AND n.kind=ANY($2::text[])
        AND e.status IN ('pending','failed')`,
    [parcelId, kinds, reason],
  );
}

/** Number of earlier events of this type for the parcel, used as the repeat-cycle discriminator. */
export async function eventCycle(tx: PostgresTransactionContext, parcelId: string, eventType: string): Promise<string> {
  const r = await tx.query<{ n: string }>(`SELECT count(*) AS n FROM parcel_events WHERE parcel_id=$1 AND event_type=$2`, [parcelId, eventType]);
  return r.rows[0].n;
}

// ---------------------------------------------------------------- scheduled reminders

export interface ReminderPolicy { enabled: boolean; stagesHours: number[] }

/** UNIMAIL_REMINDERS_ENABLED=true and UNIMAIL_REMINDER_HOURS="48,120" (hours after Ready, one email per stage). */
export function reminderPolicy(env: Record<string, string | undefined> = process.env): ReminderPolicy {
  const stagesHours = (env.UNIMAIL_REMINDER_HOURS ?? "").split(",").map((v) => Number(v.trim())).filter((h) => Number.isFinite(h) && h > 0).sort((a, b) => a - b);
  return { enabled: env.UNIMAIL_REMINDERS_ENABLED === "true" && stagesHours.length > 0, stagesHours };
}

/**
 * Queues due reminders for ready, uncollected parcels. Held, collected and returned parcels are not
 * `ready`, so they never match; a parcel re-marked ready starts a new cycle (keyed by ready_at).
 * Only the next stage is sent per run, and stage N needs stage N-1 first, so a parcel that is long
 * overdue gets one email now, not several at once.
 */
export async function scheduleReminders(db: { transaction<T>(fn: (tx: PostgresTransactionContext) => Promise<T>): Promise<T> }, policy = reminderPolicy(), batch = 200): Promise<number> {
  if (!policy.enabled) return 0;
  return db.transaction(async (tx) => {
    // One scheduler at a time across workers; the parcel_reminders primary key is the hard guard.
    if (!(await tx.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtextextended('mail2go:reminders', 0)) AS ok`)).rows[0].ok) return 0;
    let queued = 0;
    const done = new Set<string>();
    for (let i = policy.stagesHours.length; i >= 1; i--) {
      const due = await tx.query<{ id: string; ready_epoch: string }>(
        `SELECT p.id,(extract(epoch FROM p.ready_at)*1000000)::bigint::text AS ready_epoch FROM parcels p
          WHERE p.status='ready' AND p.student_user_id IS NOT NULL AND p.ready_at <= now() - ($1 * interval '1 hour')
            AND NOT EXISTS (SELECT 1 FROM parcel_reminders r WHERE r.parcel_id=p.id AND r.ready_at=p.ready_at AND r.stage>=$2)
            AND ($2 = 1 OR EXISTS (SELECT 1 FROM parcel_reminders r WHERE r.parcel_id=p.id AND r.ready_at=p.ready_at AND r.stage=$2-1))
          ORDER BY p.ready_at LIMIT $3 FOR UPDATE OF p SKIP LOCKED`, [policy.stagesHours[i - 1], i, batch]);
      for (const parcel of due.rows) {
        if (done.has(parcel.id)) continue;
        // ready_at is copied in SQL: a JS Date would drop PostgreSQL's microseconds and break the cycle match.
        const inserted = await tx.query(`INSERT INTO parcel_reminders (parcel_id,ready_at,stage) SELECT id,ready_at,$2 FROM parcels WHERE id=$1 ON CONFLICT DO NOTHING RETURNING parcel_id`, [parcel.id, i]);
        if (!inserted.rows[0]) continue;
        const notificationId = await queueParcelNotification(tx, parcel.id, "reminder", `${parcel.ready_epoch}:${i}`, { reminderStage: i });
        await tx.query(`UPDATE parcel_reminders r SET notification_id=$3 FROM parcels p WHERE r.parcel_id=$1 AND r.stage=$2 AND p.id=r.parcel_id AND r.ready_at=p.ready_at`, [parcel.id, i, notificationId]);
        await tx.query(`INSERT INTO parcel_events (id,parcel_id,event_type,actor_id,metadata) VALUES ($1,$2,'notification.reminder_scheduled',NULL,$3::jsonb)`, [nid("event"), parcel.id, JSON.stringify({ stage: i, queued: !!notificationId })]);
        done.add(parcel.id);
        if (notificationId) queued++;
      }
    }
    return queued;
  });
}
