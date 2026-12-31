import nodemailer, { type Transporter } from "nodemailer";
import { config } from "./config";
import { redactText } from "./security-log";
import type { OutboxRow, Store } from "./store";
import type { MailTransport, NotDelivered, OutboxMessage } from "./postgres/outbox";

type Transport = (email: OutboxRow) => Promise<void>;

let smtp: Transporter | undefined;
/** Sends through any standard mail server. Unencrypted delivery must be allowed explicitly (local test servers). */
async function sendSmtp(email: { id: string; recipient: string; subject: string; body: string; html?: string | null }) {
  const c = config.mail.smtp;
  if (!c.host) throw new Error("UNIMAIL_SMTP_HOST is not set");
  smtp ??= nodemailer.createTransport({
    host: c.host, port: c.port, secure: c.secure, requireTLS: !c.secure && !c.allowPlaintext, ignoreTLS: !c.secure && c.allowPlaintext,
    ...(c.user ? { auth: { user: c.user, pass: c.password ?? "" } } : {}),
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
    // Message content is ours, never a file path or address to fetch.
    disableFileAccess: true, disableUrlAccess: true,
  });
  // A stable Message-ID lets mail servers drop a duplicate if a retry follows a lost reply.
  await smtp.sendMail({ from: config.mail.from, to: { name: "", address: email.recipient }, subject: email.subject, text: email.body, ...(email.html ? { html: email.html } : {}), messageId: `<${email.id.replace(/[^\w.-]/g, "")}@${config.mail.from.replace(/^.*@|>.*$/g, "") || "mail2go"}>` });
}

const transports: Record<typeof config.mail.transport, Transport | null> = {
  disabled: null,
  log: async (email) => {
    console.log(`[mail] to=${redactText(email.recipient)} subject=${JSON.stringify(email.subject)}`);
  },
  /** POSTs to an HTTP mail relay (e.g. a Resend/SES/SendGrid bridge). */
  webhook: async (email) => {
    if (!config.mail.webhookUrl) throw new Error("UNIMAIL_MAIL_WEBHOOK_URL is not set");
    const res = await fetch(config.mail.webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: config.mail.from, to: email.recipient, subject: email.subject, text: email.body, idempotencyKey: email.id }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Mail relay responded ${res.status}`);
  },
  smtp: sendSmtp,
  /** Resend (resend.com). Idempotency key prevents duplicates on retry. */
  resend: async (email) => {
    if (!config.mail.resendApiKey) throw new Error("RESEND_API_KEY is not set");
    const res = await fetch(config.mail.resendUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.mail.resendApiKey}`, "idempotency-key": email.id },
      body: JSON.stringify({ from: config.mail.from, to: [email.recipient], subject: email.subject, text: email.body }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Resend responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
  },
};

/** Delivers queued notification emails with retries; status is recorded per email. */
export async function deliverPending(store: Store) {
  const send = transports[config.mail.transport];
  if (!send) return store.institution.heartbeat("email-outbox", true, "transport disabled");
  let failed = 0;
  const batch = store.pendingEmails(config.mail.maxAttempts);
  for (const email of batch) {
    try {
      await send(email);
      // Log-only "delivery" reached no mailbox: record it as a final non-delivery, never as sent.
      if (config.mail.transport === "log") store.markEmail(email.id, { sent: false, error: "LOG_ONLY: logged, not delivered", final: true });
      else store.markEmail(email.id, { sent: true });
    } catch (e) {
      failed++;
      store.markEmail(email.id, { sent: false, error: e instanceof Error ? e.message : String(e), final: email.attempts + 1 >= config.mail.maxAttempts });
    }
  }
  store.institution.heartbeat("email-outbox", failed === 0, `${batch.length} processed, ${failed} failed`);
}

export function startMailer(store: Store) {
  if (config.production && config.mail.transport === "log") console.warn("[mail] UNIMAIL_MAIL_TRANSPORT=log in production: emails are only logged.");
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await deliverPending(store);
    } finally {
      running = false;
    }
  }, config.mail.intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** Whether the beta allow-list permits delivery to this address (see config.mail.recipientAllowlist). */
export function recipientAllowed(recipient: string, mail: Pick<typeof config.mail, "recipientAllowlist" | "allowAllRecipients"> = config.mail, production = config.production): boolean {
  const address = recipient.trim().toLowerCase();
  if (!mail.recipientAllowlist.length) return mail.allowAllRecipients || !production;
  const domain = address.slice(address.lastIndexOf("@"));
  return mail.recipientAllowlist.includes(address) || (domain.length > 1 && mail.recipientAllowlist.includes(domain));
}

/** PostgreSQL worker transport. It deliberately shares the configured transport
 * policy while keeping the PostgreSQL outbox worker independent of SQLite. */
export function createPostgresMailTransport(): MailTransport {
  const send = async (email: Pick<OutboxMessage, "id" | "recipient" | "subject" | "body" | "html">): Promise<void | NotDelivered> => {
    if (config.mail.transport === "disabled") return { delivered: false, code: "TRANSPORT_DISABLED" };
    // Refused before any provider call; the outbox records the failure and retries stay bounded.
    if (config.mail.transport !== "log" && !recipientAllowed(email.recipient)) throw Object.assign(new Error("Recipient is not on the allow-list"), { code: "RECIPIENT_NOT_ALLOWED" });
    if (config.mail.transport === "log") {
      console.log(`[mail] to=${redactText(email.recipient)} subject=${JSON.stringify(email.subject)}`);
      return { delivered: false, code: "LOG_ONLY" };
    }
    if (config.mail.transport === "smtp") return sendSmtp(email);
    if (config.mail.transport === "webhook") {
      if (!config.mail.webhookUrl) throw new Error("UNIMAIL_MAIL_WEBHOOK_URL is not set");
      const res = await fetch(config.mail.webhookUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: config.mail.from, to: email.recipient, subject: email.subject, text: email.body, ...(email.html ? { html: email.html } : {}), idempotencyKey: email.id }), signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Mail relay responded ${res.status}`);
      return;
    }
    if (!config.mail.resendApiKey) throw new Error("RESEND_API_KEY is not set");
    const res = await fetch(config.mail.resendUrl, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${config.mail.resendApiKey}`, "idempotency-key": email.id }, body: JSON.stringify({ from: config.mail.from, to: [email.recipient], subject: email.subject, text: email.body, ...(email.html ? { html: email.html } : {}) }), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Resend responded ${res.status}`);
  };
  return { send };
}
