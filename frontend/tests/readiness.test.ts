// @vitest-environment node
import { checkEnvironment, type Finding } from "../../backend/src/postgres/readiness";

const ok = { NODE_ENV: "production", API_HOST: "127.0.0.1", UNIMAIL_TRUST_PROXY: "loopback", UNIMAIL_WEB_URL: "https://parcels.example.org", UNIMAIL_MAIL_TRANSPORT: "resend", RESEND_API_KEY: "re_x", UNIMAIL_MAIL_FROM: "Mail2Go <no-reply@mail.example.org>", UNIMAIL_MAIL_RECIPIENT_ALLOWLIST: "tester@example.org" };
const fails = (f: Finding[]) => f.filter((x) => x.level === "FAIL").map((x) => x.check);

describe("production readiness (environment)", () => {
  it("passes the documented production configuration", () => expect(fails(checkEnvironment(ok))).toEqual([]));
  it("fails unsafe basics", () => {
    expect(fails(checkEnvironment({ ...ok, NODE_ENV: "development", API_HOST: "0.0.0.0", UNIMAIL_COOKIE_SECURE: "false", UNIMAIL_WEB_URL: "http://x" }))).toEqual(expect.arrayContaining(["NODE_ENV", "Secure cookies", "UNIMAIL_WEB_URL"]));
    // Containers must listen on every address; that is a prompt to check, not a failure.
    expect(checkEnvironment({ ...ok, API_HOST: "0.0.0.0" }).find((f) => f.check === "API_HOST")?.level).toBe("WARN");
    expect(fails(checkEnvironment({ ...ok, UNIMAIL_WEB_URL: "http://x" }))).toContain("Settings");
  });
  it("fails a placeholder sender or missing Resend key", () => {
    expect(fails(checkEnvironment({ ...ok, RESEND_API_KEY: undefined, UNIMAIL_MAIL_FROM: "UniMail <no-reply@unimail.example>" }))).toEqual(expect.arrayContaining(["Resend key", "Sender"]));
  });
  it("requires a complete, tenant-pinned, first-party OIDC configuration when enabled", () => {
    expect(fails(checkEnvironment({ ...ok, UNIMAIL_OIDC_ENABLED: "true" }))).toEqual(expect.arrayContaining(["UNIMAIL_OIDC_ISSUER", "UNIMAIL_OIDC_CLIENT_ID", "Redirect URI"]));
    // Only Microsoft Entra has directories to pin; other providers have their own issuer.
    expect(fails(checkEnvironment({ ...ok, UNIMAIL_OIDC_ENABLED: "true", UNIMAIL_OIDC_ISSUER: "https://login.microsoftonline.com/common/v2.0" }))).toContain("Tenant pin");
    const tid = "11111111-2222-3333-4444-555555555555";
    expect(fails(checkEnvironment({ ...ok, UNIMAIL_OIDC_ENABLED: "true", UNIMAIL_OIDC_TENANT_ID: tid, UNIMAIL_OIDC_ISSUER: `https://login.microsoftonline.com/${tid}/v2.0`, UNIMAIL_OIDC_CLIENT_ID: "c", UNIMAIL_OIDC_CLIENT_SECRET: "s", UNIMAIL_OIDC_REDIRECT_URI: "https://parcels.example.org/api/auth/sso/callback" }))).toEqual([]);
  });
  it("registration needs OIDC (for SSO), a student address rule and a university", () => {
    expect(fails(checkEnvironment({ ...ok, UNIMAIL_STUDENT_SSO_REGISTRATION: "true" }))).toEqual(expect.arrayContaining(["SSO registration", "Student address rule", "Registration university"]));
    const mailbox = checkEnvironment({ ...ok, UNIMAIL_STUDENT_MAILBOX_REGISTRATION: "true", UNIMAIL_STUDENT_EMAIL_PATTERN: "^([0-9]{10})@members\\.example\\.edu$", UNIMAIL_REGISTRATION_UNIVERSITY_ID: "u" });
    expect(fails(mailbox)).toEqual([]);
    expect(mailbox.find((f) => f.check === "Mailbox registration")?.level).toBe("WARN");
  });
  it("Mail2Go ID: RP ID must be the web host or a parent; origins HTTPS; real mail required", () => {
    expect(fails(checkEnvironment({ ...ok, UNIMAIL_ID_ENABLED: "true", UNIMAIL_ID_RP_ID: "example.org" }))).toEqual([]);
    expect(fails(checkEnvironment({ ...ok, UNIMAIL_ID_ENABLED: "true", UNIMAIL_ID_RP_ID: "evil.example" }))).toContain("Passkey RP ID");
    expect(fails(checkEnvironment({ ...ok, UNIMAIL_ID_ENABLED: "true", UNIMAIL_ID_ORIGINS: "http://parcels.example.org" }))).toContain("Passkey origins");
    expect(fails(checkEnvironment({ ...ok, UNIMAIL_ID_ENABLED: "true", UNIMAIL_MAIL_TRANSPORT: "disabled" }))).toContain("Mail2Go ID email");
  });
});
