// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { checkSettings, demoSeedProblem, environmentReference, isMicrosoftIssuer, RETIRED, secureCookiesByDefault, SETTINGS } from "../../backend/src/settings";

const key = Buffer.alloc(32, 7).toString("base64");
const good = { NODE_ENV: "production", UNIMAIL_RUNTIME_PROVIDER: "postgres", POSTGRES_RUNTIME_URL: "postgresql://app@db/parcels", UNIMAIL_WEB_URL: "https://parcels.example.org", UNIMAIL_PROXY_CODE_KEY: key, UNIMAIL_DATA_CLASSIFICATION: "operational", UNIMAIL_SMTP_HOST: "mail", UNIMAIL_MAIL_FROM: "Parcels <parcels@example.org>", UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS: "true" };
const errors = (extra: Record<string, string | undefined>) => checkSettings({ ...good, ...extra }).errors.join("\n");

describe("settings", () => {
  it("accepts a complete production configuration without a word", () => expect(checkSettings(good)).toEqual({ errors: [], warnings: [] }));

  it("knows every variable the code reads, and documents nothing that is unused", () => {
    const files = ["backend/src", "frontend/src"].flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => path.join(dir, f))).concat("frontend/next.config.ts").filter((f) => /\.tsx?$/.test(f) && f !== path.join("backend/src", "settings.ts"));
    expect(files.length).toBeGreaterThan(100);
    const source = files.map((f) => readFileSync(f, "utf8")).join("\n");
    const names = new Set([...source.matchAll(/(?:process\.env|\benv)(?:\.|\[")([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]));
    const known = new Set([...SETTINGS.map((s) => s.name), ...RETIRED, "USER", "SUDO_USER"]);
    expect([...names].filter((n) => !known.has(n))).toEqual([]);
    expect(SETTINGS.filter((s) => !source.includes(s.name) && s.name !== "UNIMAIL_ALLOW_DEMO_DATA").map((s) => s.name)).toEqual([]) // that one is read by settings.ts itself;
  });

  it("keeps docs/ENVIRONMENT.md and .env.example in step", () => {
    expect(readFileSync("docs/ENVIRONMENT.md", "utf8").trim()).toBe(environmentReference().trim());
    const known = new Set(SETTINGS.map((s) => s.name));
    const listed = [...readFileSync(".env.example", "utf8").matchAll(/^#?\s?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]);
    // The Docker setup's own variables; the containers turn them into the settings above.
    const compose = new Set(["POSTGRES_PASSWORD", "POSTGRES_APP_PASSWORD", "WEB_PORT", "WEB_BIND", "COMPOSE_PROFILES", "OFFSITE_REPOSITORY", "OFFSITE_FOLDER", "OFFSITE_KEY_ID", "OFFSITE_KEY_SECRET", "OFFSITE_KEEP_DAYS", "OFFSITE_PASSWORD"]);
    expect(listed.filter((n) => !known.has(n) && !compose.has(n))).toEqual([]);
  });

  it("names the variable that is wrong, never its value", () => {
    const out = errors({ UNIMAIL_PROXY_CODE_KEY: "hunter2-value", UNIMAIL_SMTP_PORT: "secret-port", UNIMAIL_ORG_TYPE: "castle", UNIMAIL_STUDENT_EMAIL_PATTERN: "([" });
    for (const name of ["UNIMAIL_PROXY_CODE_KEY", "UNIMAIL_SMTP_PORT", "UNIMAIL_ORG_TYPE", "UNIMAIL_STUDENT_EMAIL_PATTERN"]) expect(out).toContain(name);
    expect(out).not.toMatch(/hunter2|secret-port|castle/);
  });

  it("warns about misspelt and retired names", () => {
    const { warnings } = checkSettings({ ...good, UNIMAIL_SMPT_HOST: "x", UNIMAIL_POSTGRES_STAGING: "true" });
    expect(warnings).toEqual([expect.stringMatching(/UNIMAIL_SMPT_HOST.*spelling/), expect.stringMatching(/UNIMAIL_POSTGRES_STAGING.*no longer/)]);
  });

  it("requires HTTPS or an explicit decision", () => {
    expect(errors({ UNIMAIL_WEB_URL: undefined })).toMatch(/UNIMAIL_WEB_URL is required/);
    expect(errors({ UNIMAIL_WEB_URL: "http://parcels.lan" })).toMatch(/HTTPS/);
    expect(errors({ UNIMAIL_WEB_URL: "http://parcels.lan", UNIMAIL_COOKIE_SECURE: "false" })).toBe("");
    expect(errors({ UNIMAIL_COOKIE_SECURE: "false" })).toMatch(/UNIMAIL_COOKIE_SECURE/);
    expect(secureCookiesByDefault(good)).toBe(true);
    expect(secureCookiesByDefault({ ...good, UNIMAIL_WEB_URL: "http://localhost:3000" })).toBe(false);
  });

  it("never lets demonstration switches open a real installation", () => {
    expect(errors({ UNIMAIL_DEMO_MODE: "true" })).toMatch(/must end in _demo/);
    const demo = { UNIMAIL_DEMO_MODE: "true", POSTGRES_RUNTIME_URL: "postgresql://app@127.0.0.1/parcels_demo", UNIMAIL_DATA_CLASSIFICATION: "synthetic" };
    expect(errors(demo)).toBe("");
    expect(errors({ ...demo, API_HOST: "0.0.0.0" })).toMatch(/loopback/);
    expect(errors({ ...demo, UNIMAIL_DATA_CLASSIFICATION: "operational" })).toMatch(/operational/);
    expect(errors({ UNIMAIL_DEMO_GOOGLE_ENABLED: "true" })).toMatch(/UNIMAIL_DEMO_GOOGLE_ENABLED/);
    expect(errors({ UNIMAIL_ALLOW_DEMO_DATA: "true" })).toMatch(/UNIMAIL_ALLOW_DEMO_DATA/);
  });

  it("guards the demonstration accounts of the SQLite server", () => {
    expect(demoSeedProblem({})).toBeUndefined();
    expect(demoSeedProblem({ API_HOST: "0.0.0.0" })).toMatch(/well-known password/);
    expect(demoSeedProblem({ API_HOST: "0.0.0.0", UNIMAIL_SEED_PASSWORD: "mine" })).toBeUndefined();
    expect(demoSeedProblem({ NODE_ENV: "production", UNIMAIL_SEED_PASSWORD: "a-long-password-of-my-own" })).toMatch(/UNIMAIL_ALLOW_DEMO_DATA/);
    expect(demoSeedProblem({ NODE_ENV: "production", UNIMAIL_ALLOW_DEMO_DATA: "true", UNIMAIL_SEED_PASSWORD: "short" })).toMatch(/12 characters/);
    expect(demoSeedProblem({ NODE_ENV: "production", UNIMAIL_ALLOW_DEMO_DATA: "true", UNIMAIL_SEED_PASSWORD: "a-long-password-of-my-own" })).toBeUndefined();
  });

  it("recognises Microsoft by the host, not by a name somewhere in the address", () => {
    expect(isMicrosoftIssuer("https://login.microsoftonline.com/common/v2.0")).toBe(true);
    for (const other of ["https://login.microsoftonline.com.example.org/x", "https://id.example.org/login.microsoftonline.com", "https://loginXmicrosoftonline.com", "not an address", "", undefined]) expect(isMicrosoftIssuer(other)).toBe(false);
  });

  it("refuses sign-in settings nobody could use or that anyone could", () => {
    expect(errors({ UNIMAIL_LEGACY_PASSWORD_LOGIN: "false" })).toMatch(/Nobody could sign in/);
    expect(errors({ UNIMAIL_OTP_ENABLED: "true", UNIMAIL_OTP_SECRET: "mail2go-development-otp-secret-not-for-production" })).toMatch(/UNIMAIL_OTP_SECRET/);
    expect(errors({ UNIMAIL_OIDC_ENABLED: "true", UNIMAIL_OIDC_ISSUER: "https://login.microsoftonline.com/common/v2.0" })).toMatch(/UNIMAIL_OIDC_TENANT_ID/);
    expect(errors({ UNIMAIL_ID_RP_ID: "other.example" })).toMatch(/UNIMAIL_ID_RP_ID/);
  });
});
