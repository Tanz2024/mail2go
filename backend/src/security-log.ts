import { randomUUID } from "node:crypto";

/**
 * Structured logging with redaction. Nothing that could act as a credential —
 * passwords, session or reset tokens, pickup and approval codes, cookies,
 * authorization headers — is ever written, and personal identifiers in
 * free text are masked.
 */

const SENSITIVE_KEY = /pass(word)?|secret|token|authorization|cookie|code|credential|otp|reset|api[-_]?key|session|verifier|nonce|id_token|access_token/i;

const TEXT_PATTERNS: [RegExp, string][] = [
  [/\bUM-[A-Z0-9]{4}-[A-Z0-9]{4}\b/gi, "[pickup-code]"],
  [/\bUNIMAIL-DEMO-PICKUP:[^\s"]+/gi, "[pickup-code]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [/([?&#](?:token|code|state|id_token|access_token)=)[^&#\s"]+/gi, "$1[redacted]"],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, "[jwt]"],
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]"],
  [/\b\d{8,}\b/g, "[number]"],
  [/\b[A-Za-z0-9_-]{32,}\b/g, "[token]"],
];

export function redactText(text: string): string {
  let out = text;
  for (const [re, sub] of TEXT_PATTERNS) out = out.replace(re, sub);
  return out;
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[depth]";
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
    return out;
  }
  return value;
}

export type LogLevel = "debug" | "info" | "warn" | "error" | "fatal";
export type LogSink = (line: string) => void;

let sink: LogSink = (line) => console.log(line);

/** Tests can capture log lines to assert on redaction. */
export function setLogSink(next: LogSink) {
  const prev = sink;
  sink = next;
  return () => {
    sink = prev;
  };
}

export function log(level: LogLevel, msg: string, fields: Record<string, unknown> = {}) {
  sink(JSON.stringify({ level, msg, at: new Date().toISOString(), ...(redact(fields) as Record<string, unknown>) }));
}

/** Accepts a caller's correlation id only if it is short and plain; otherwise issues a new one. */
export function requestId(header: unknown): string {
  return typeof header === "string" && /^[A-Za-z0-9._-]{8,64}$/.test(header) ? header : randomUUID();
}
