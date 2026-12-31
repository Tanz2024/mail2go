/**
 * Who runs this installation: names, colours, language and the words used for people and places.
 *
 * Everything comes from environment variables read when the server starts, so one build serves any
 * organisation. The web server puts the public values on <html data-org>, which the browser reads here;
 * the API reads the same variables for emails and messages. No secrets belong in this file.
 */

import { COURIERS, type Courier } from "./types";

export const ORGANIZATION_TYPES = ["university", "student_accommodation", "apartment", "condominium", "office", "other"] as const;
export type OrganizationType = (typeof ORGANIZATION_TYPES)[number];
export const MEMBER_TERMS = ["student", "resident", "tenant", "employee", "member"] as const;
export type MemberTerm = (typeof MEMBER_TERMS)[number];
export type Locale = "en" | "ms";

export interface Organization {
  /** Product name shown in the header, emails and page titles. */
  appName: string;
  /** The organisation running the parcel service, e.g. "Riverside Apartments". */
  name: string;
  address: string;
  type: OrganizationType;
  memberTerm: MemberTerm;
  logoUrl: string;
  /** #rrggbb, or "" for the built-in theme. */
  color: string;
  accentColor: string;
  defaultLanguage: Locale;
  timeZone: string;
  webUrl: string;
  supportEmail: string;
  /** Example shown in the sign-in email field. */
  emailExample: string;
  /** Staff email domains: only decides when the sign-in form asks for a staff ID. The server checks the address. */
  staffDomains: string[];
  /** Couriers offered when registering a parcel; "Other" is always there. */
  couriers: Courier[];
}

type Env = Readonly<Record<string, string | undefined>>;
const DEFAULT_APP_NAME = "Mail2Go";
const HEX = /^#[0-9a-f]{6}$/i;

const validZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};
const validUrl = (value: string) => {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};
/** Logos are served by this site only: the security policy blocks other hosts. */
const validLogo = (value: string) => /^\/(?!\/)[\w./%-]+$/.test(value);

const courierNames = (value: string) => value.split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);

/** Problems in the organisation settings; the API refuses to start in production while there are any. */
export function organizationErrors(env: Env): string[] {
  const out: string[] = [];
  const check = (key: string, ok: (v: string) => boolean, expected: string) => {
    const value = env[key]?.trim();
    if (value && !ok(value)) out.push(`${key} ${expected}`);
  };
  check("UNIMAIL_ORG_TYPE", (v) => (ORGANIZATION_TYPES as readonly string[]).includes(v), `must be one of: ${ORGANIZATION_TYPES.join(", ")}`);
  check("UNIMAIL_MEMBER_TERM", (v) => (MEMBER_TERMS as readonly string[]).includes(v), `must be one of: ${MEMBER_TERMS.join(", ")}`);
  check("UNIMAIL_BRAND_COLOR", (v) => HEX.test(v), "must be a colour like #0756B5");
  check("UNIMAIL_ACCENT_COLOR", (v) => HEX.test(v), "must be a colour like #FFD400");
  check("UNIMAIL_DEFAULT_LANGUAGE", (v) => v === "en" || v === "ms", "must be en or ms");
  check("UNIMAIL_TIME_ZONE", validZone, "must be an IANA time zone such as Europe/London");
  check("UNIMAIL_LOGO_URL", validLogo, "must be a path on this site, such as /branding/logo.svg");
  check("UNIMAIL_COURIERS", (v) => courierNames(v).every((n) => COURIERS.some((c) => c.toLowerCase() === n)), `may only name: ${COURIERS.join(", ")}`);
  check("UNIMAIL_WEB_URL", validUrl, "must be a full http(s) address");
  return out;
}

export function readOrganization(env: Env): Organization {
  const text = (key: string, max = 120) => (env[key] ?? "").trim().slice(0, max);
  const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => (allowed.includes(text(key) as T) ? (text(key) as T) : fallback);
  const hex = (key: string) => (HEX.test(text(key)) ? text(key) : "");
  const type = pick("UNIMAIL_ORG_TYPE", ORGANIZATION_TYPES, "university");
  const zone = text("UNIMAIL_TIME_ZONE");
  const chosen = courierNames(text("UNIMAIL_COURIERS", 400)).filter((n) => COURIERS.some((c) => c.toLowerCase() === n));
  const webUrl = text("UNIMAIL_WEB_URL", 300);
  return {
    appName: text("UNIMAIL_APP_NAME", 40) || DEFAULT_APP_NAME,
    name: text("UNIMAIL_ORG_NAME"),
    address: text("UNIMAIL_ORG_ADDRESS", 240),
    type,
    memberTerm: pick("UNIMAIL_MEMBER_TERM", MEMBER_TERMS, WORDS[type].member),
    logoUrl: validLogo(text("UNIMAIL_LOGO_URL", 300)) ? text("UNIMAIL_LOGO_URL", 300) : "",
    color: hex("UNIMAIL_BRAND_COLOR"),
    accentColor: hex("UNIMAIL_ACCENT_COLOR"),
    defaultLanguage: pick("UNIMAIL_DEFAULT_LANGUAGE", ["en", "ms"] as const, "en"),
    timeZone: zone && validZone(zone) ? zone : "UTC",
    webUrl: (validUrl(webUrl) ? webUrl : "http://localhost:3000").replace(/\/$/, ""),
    supportEmail: text("UNIMAIL_SUPPORT_EMAIL", 200),
    staffDomains: text("UNIMAIL_STAFF_EMAIL_DOMAINS", 400).split(",").map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean),
    couriers: chosen.length ? COURIERS.filter((c) => c === "Other" || chosen.includes(c.toLowerCase())) : [...COURIERS],
    emailExample: text("UNIMAIL_EMAIL_EXAMPLE", 200) || "name@example.org",
  };
}

/** Courier choices for a form, always including the one already picked (it may come from a label). */
export const courierChoices = (current: Courier | null): Courier[] => COURIERS.filter((c) => c === current || organization().couriers.includes(c));

let cached: Organization | undefined;
/** The current organisation, on the server and in the browser. */
export function organization(): Organization {
  if (cached) return cached;
  if (typeof document === "undefined") return (cached = readOrganization(process.env));
  const raw = document.documentElement.dataset.org;
  const fallback = readOrganization({});
  if (!raw) return fallback;
  try {
    return (cached = { ...fallback, ...(JSON.parse(raw) as Partial<Organization>) });
  } catch {
    return fallback;
  }
}
/** Tests only. */
export function resetOrganization(value?: Organization) {
  cached = value;
}

// ----------------------------------------------------------------- wording

/** member: the default word for people; place: "campus"; institution: "university". English and Malay. */
const WORDS: Record<OrganizationType, { member: MemberTerm; place: [string, string]; places: string; institution: [string, string]; institutions: string }> = {
  university: { member: "student", place: ["campus", "kampus"], places: "campuses", institution: ["university", "universiti"], institutions: "universities" },
  student_accommodation: { member: "student", place: ["residence", "kediaman"], places: "residences", institution: ["accommodation", "kediaman"], institutions: "accommodation providers" },
  apartment: { member: "resident", place: ["building", "bangunan"], places: "buildings", institution: ["residence", "kediaman"], institutions: "residences" },
  condominium: { member: "resident", place: ["building", "bangunan"], places: "buildings", institution: ["residence", "kediaman"], institutions: "residences" },
  office: { member: "employee", place: ["office", "pejabat"], places: "offices", institution: ["company", "syarikat"], institutions: "companies" },
  other: { member: "member", place: ["site", "tapak"], places: "sites", institution: ["organisation", "organisasi"], institutions: "organisations" },
};
const MEMBER_MS: Record<MemberTerm, string> = { student: "pelajar", resident: "penduduk", tenant: "penyewa", employee: "pekerja", member: "ahli" };

const likeCase = (sample: string, word: string) => (sample[0] === sample[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word);

/**
 * Interface text is written for a university. This swaps the words for people and places (English and
 * Malay) and the product name. Use it on fixed wording only, never on names or notes people typed.
 */
export function terms(text: string, org: Organization = organization()): string {
  let out = text.replace(/\b(?:UniMail|Mail2Go)\b/g, () => org.appName);
  // People there have an email address of their own, not one from the building.
  if (org.type !== "university") {
    out = out
      .replace(/\b(your|the|a|an|this|registered) (?:university|campus) (?:student |work )?(email|e-mail|inbox)/gi, "$1 $2")
      .replace(/\bUniversity (?:student |work )?(email|e-mail)/g, (_, word: string) => word[0].toUpperCase() + word.slice(1))
      .replace(/\buniversity (?:student |work )?(email|e-mail)/g, "$1")
      .replace(/\b(?:Gmail or university|university or Outlook|university) password/g, "email password")
      .replace(/\bkata laluan universiti(?: atau Outlook)?/g, "kata laluan e-mel")
      .replace(/\bGmail atau universiti anda/g, "e-mel anda")
      .replace(/\b([Ee]-mel) universiti/g, "$1");
    if (/^(?:email|e-mail)\b/.test(out)) out = out[0].toUpperCase() + out.slice(1);
  }
  const w = WORDS[org.type];
  const map: Record<string, string> = {};
  if (org.memberTerm !== "student") Object.assign(map, { student: org.memberTerm, students: `${org.memberTerm}s`, pelajar: MEMBER_MS[org.memberTerm] });
  if (org.type !== "university") Object.assign(map, { campus: w.place[0], campuses: w.places, university: w.institution[0], universities: w.institutions, kampus: w.place[1], universiti: w.institution[1] });
  if (!Object.keys(map).length) return out;
  out = out.replace(/\b(?:(an?)(\s+))?(students?|pelajar|campus(?:es)?|kampus|universit(?:y|ies|i))\b/gi, (match, article: string | undefined, space: string | undefined, word: string) => {
    const next = map[word.toLowerCase()];
    if (!next) return match;
    const swapped = likeCase(word, next);
    return article ? `${likeCase(article, /^[aeiou]/i.test(next) ? "an" : "a")}${space}${swapped}` : swapped;
  });
  return out;
}

/** Template text with `terms` applied to the fixed wording only: inserted names, notes and codes stay as they are. */
export const tt = (strings: TemplateStringsArray, ...values: unknown[]): string => strings.reduce((out, part, i) => out + terms(part) + (i < values.length ? String(values[i]) : ""), "");

/** Applies `terms` to every text in a copy table, including texts built by functions. */
export function termsDeep<T>(value: T): T {
  if (typeof value === "string") return terms(value) as T;
  if (typeof value === "function") return ((...args: unknown[]) => termsDeep((value as unknown as (...a: unknown[]) => unknown)(...args))) as T;
  if (Array.isArray(value)) return value.map(termsDeep) as T;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, termsDeep(v)])) as T;
  return value;
}

// ----------------------------------------------------------------- colours

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (hex: string) => {
  const [r, g, b] = channels(hex).map((c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrastWithWhite = (hex: string) => 1.05 / (luminance(hex) + 0.05);
export const darken = (hex: string, amount: number) => `#${channels(hex).map((c) => Math.round(c * (1 - amount)).toString(16).padStart(2, "0")).join("")}`;

/** The brand colour, darkened until white button text on it is readable (WCAG AA, 4.5:1). */
export function readableBrand(hex: string): string {
  let out = hex;
  for (let i = 0; i < 20 && contrastWithWhite(out) < 4.5; i++) out = darken(out, 0.08);
  return out;
}

/** CSS variables that override the built-in theme (see globals.css). */
export function brandVariables(org: Organization): Record<string, string> {
  const out: Record<string, string> = {};
  if (org.color) {
    const brand = readableBrand(org.color), strong = darken(brand, 0.2), active = darken(brand, 0.4);
    Object.assign(out, { "--brand": brand, "--brand-2": strong, "--brand-active": active, "--action": brand, "--action-2": strong, "--auth": brand, "--auth-2": strong });
  }
  if (org.accentColor) out["--accent"] = org.accentColor;
  return out;
}
