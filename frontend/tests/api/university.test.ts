// @vitest-environment node
import { execSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startSyntheticIdp } from "./synthetic-idp";
import { startMailRelay } from "./mail-relay";

const relay = await startMailRelay();
afterAll(() => relay.close());

/**
 * Black-box tests for the university-grade features against the compiled API
 * (real HTTP, fresh SQLite per server, synthetic identity provider, synthetic
 * records only). Compiled to its own directory so it can run alongside
 * lifecycle.test.ts.
 */

const ROOT = resolve(__dirname, "../../..");
const OUT = "backend/.dist-university-test";
const PASSWORD = "test-password";
const RAHMAN = "rahman@campus.example";
const SUPERVISOR = "supervisor@campus.example";
const ADMIN = "admin@campus.example";
const FARIS = "overflow@campus.example";
const HAZIQ = "2022123456@student.campus.example";
const AINA = "2023456789@student.campus.example";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- response bodies vary per endpoint
type Json = any;
interface Server { url: string; proc: ChildProcess; dir: string; db: string; logs: string[] }
const servers: Server[] = [];

async function startServer(port: number, env: Record<string, string> = {}, dbDir?: string): Promise<Server> {
  const dir = dbDir ?? mkdtempSync(join(tmpdir(), "unimail-uni-"));
  const db = join(dir, "db.sqlite");
  const logs: string[] = [];
  const proc = spawn(process.execPath, [`${OUT}/backend/src/main.js`], {
    cwd: ROOT,
    env: { ...process.env, API_PORT: String(port), UNIMAIL_DB: db, UNIMAIL_SEED_PASSWORD: PASSWORD, UNIMAIL_MAIL_TRANSPORT: "webhook", UNIMAIL_MAIL_WEBHOOK_URL: relay.url, UNIMAIL_MAIL_INTERVAL_MS: "100", UNIMAIL_ALERT_TRANSPORT: "memory", UNIMAIL_ALERT_INTERVAL_MS: "0", UNIMAIL_UNCLAIMED_SWEEP_MS: "0", NODE_ENV: "test", ...env },
    stdio: "pipe",
  });
  proc.stdout!.on("data", (b) => logs.push(String(b)));
  proc.stderr!.on("data", (b) => logs.push(String(b)));
  const url = `http://127.0.0.1:${port}/api`;
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`${url}/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const server = { url, proc, dir, db, logs };
  servers.push(server);
  return server;
}

function client(base: string) {
  let token = "";
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: Json; text: string; headers: Headers }> => {
    const res = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: Json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* CSV */
    }
    return { status: res.status, json, text, headers: res.headers };
  };
  return {
    get: (p: string) => call("GET", p),
    post: (p: string, b: unknown = {}) => call("POST", p, b),
    put: (p: string, b: unknown = {}) => call("PUT", p, b),
    token: () => token,
    async login(email: string, password = PASSWORD) {
      const r = await call("POST", "/auth/login", { email, password });
      if (r.status === 200) token = String(r.json.token);
      return r;
    },
  };
}

beforeAll(() => {
  execSync(`npx tsc -p backend/tsconfig.json --outDir ${OUT}`, { cwd: ROOT, stdio: "inherit" });
}, 180_000);

afterAll(() => {
  for (const s of servers) {
    s.proc.kill();
    rmSync(s.dir, { recursive: true, force: true });
  }
  rmSync(join(ROOT, OUT), { recursive: true, force: true });
});

// =================================================================== identity

describe("institutional identity (synthetic OIDC provider)", () => {
  const idp = startSyntheticIdp(4642, { id: "unimail-test", secret: "synthetic-secret" });
  let s: Server;
  const admin = () => {
    const c = client(s.url);
    return c.login(ADMIN).then(() => c);
  };

  beforeAll(async () => {
    await idp.listen();
    s = await startServer(4641, {
      UNIMAIL_OIDC_ENABLED: "true",
      UNIMAIL_OIDC_ISSUER: idp.issuer,
      UNIMAIL_OIDC_CLIENT_ID: "unimail-test",
      UNIMAIL_OIDC_CLIENT_SECRET: "synthetic-secret",
      UNIMAIL_OIDC_REDIRECT_URI: "http://127.0.0.1:4641/api/auth/sso/callback",
      UNIMAIL_OIDC_MAX_AUTH_AGE_SECONDS: "600",
      UNIMAIL_WEB_URL: "http://web.test",
    });
  }, 60_000);
  afterAll(() => idp.close());

  async function sso(): Promise<{ landing: URL; cookie: string | null; callbackUrl: string }> {
    const start = await fetch(`${s.url}/auth/sso/start?next=/staff`, { redirect: "manual" });
    const authorize = await fetch(start.headers.get("location")!, { redirect: "manual" });
    const callbackUrl = authorize.headers.get("location")!;
    const callback = await fetch(callbackUrl, { redirect: "manual" });
    const cookie = callback.headers.getSetCookie().find((c) => c.startsWith("unimail_session="))?.split(";")[0] ?? null;
    return { landing: new URL(callback.headers.get("location")!), cookie, callbackUrl };
  }
  const me = (cookie: string) => fetch(`${s.url}/auth/me`, { headers: { cookie } });
  const staffParcels = (cookie: string) => fetch(`${s.url}/staff/parcels`, { headers: { cookie } });

  const records = () => [
    { issuer: idp.issuer, subject: "syn-stu-1", email: "syn.student1@student.example", displayName: "Synthetic Student One", kind: "student", status: "active", campusId: "campus-main", studentNumber: "2030000001" },
    { issuer: idp.issuer, subject: "syn-staff-1", email: "syn.staff1@staff.example", displayName: "Synthetic Officer", kind: "staff", status: "active", campusId: "campus-main", centreId: "centre-angsana", staffRole: "parcel_officer" },
    // Same email as an existing account (Haziq): must be reported, never merged.
    { issuer: idp.issuer, subject: "syn-clash", email: HAZIQ, displayName: "Clash", kind: "student", status: "active", campusId: "campus-main", studentNumber: "2030000009" },
    { issuer: idp.issuer, subject: "syn-bad", email: "x@y.example", displayName: "Bad", kind: "student", status: "active", campusId: "campus-nowhere", studentNumber: "2030000010" },
  ];

  it("provisions from an authoritative source, reports email clashes and rejects invalid records", async () => {
    const a = await admin();
    const r = await a.post("/admin/identity/sync", { source: "synthetic-directory", mode: "incremental", records: records() });
    expect(r.status).toBe(200);
    expect(r.json.value.created).toHaveLength(2);
    expect(r.json.value.conflicts).toEqual([expect.objectContaining({ subject: "syn-clash" })]);
    expect(r.json.value.rejected).toEqual([expect.objectContaining({ index: 3 })]);
    // Idempotent: re-running changes nothing.
    const again = await a.post("/admin/identity/sync", { source: "synthetic-directory", mode: "incremental", records: records() });
    expect(again.json.value).toMatchObject({ created: [], updated: [], deprovisioned: [] });
  });

  it("signs in a provisioned identity by issuer + subject", async () => {
    idp.set({ subject: "syn-stu-1", email: "syn.student1@student.example" });
    const { landing, cookie } = await sso();
    expect(landing.pathname).toBe("/login/sso");
    expect(await (await me(cookie!)).json()).toMatchObject({ role: "student", email: "syn.student1@student.example" });
  });

  const refused = async (behaviour: Parameters<typeof idp.set>[0]) => {
    idp.set(behaviour);
    const { landing, cookie } = await sso();
    expect(landing.pathname).toBe("/login");
    expect(cookie).toBeNull();
    return landing.searchParams.get("error") ?? "";
  };

  it("rejects a token from the wrong issuer", async () => expect(await refused({ subject: "syn-stu-1", iss: "http://127.0.0.1:9/evil" })).toMatch(/unexpected provider/));
  it("rejects the wrong audience", async () => expect(await refused({ subject: "syn-stu-1", aud: "another-app" })).toMatch(/wasn't issued for Mail2Go/));
  it("rejects multi-audience tokens without a matching azp", async () => expect(await refused({ subject: "syn-stu-1", aud: ["unimail-test", "other"] })).toMatch(/wasn't issued/));
  it("rejects a nonce mismatch", async () => expect(await refused({ subject: "syn-stu-1", nonce: "forged" })).toMatch(/didn't match/));
  it("rejects an expired token", async () => expect(await refused({ subject: "syn-stu-1", expOffsetS: -600 })).toMatch(/expired/));
  it("rejects a stale authentication (max auth age)", async () => expect(await refused({ subject: "syn-stu-1", authTimeOffsetS: -3600 })).toMatch(/sign in to your university account again/));
  it("rejects a token signed by an unknown key", async () => expect(await refused({ subject: "syn-stu-1", signWithForeignKey: true })).toMatch(/couldn't be verified/));
  it("rejects a mismatched (unlinked) subject even with a matching email", async () => expect(await refused({ subject: "not-syn-stu-1", email: "syn.student1@student.example" })).toMatch(/isn't registered/));

  it("rejects a replayed state/callback", async () => {
    idp.set({ subject: "syn-stu-1" });
    const first = await sso();
    expect(first.cookie).not.toBeNull();
    const replay = await fetch(first.callbackUrl, { redirect: "manual" });
    expect(new URL(replay.headers.get("location")!).searchParams.get("error")).toMatch(/already used|expired/);
  });

  it("refuses discovery documents for a different issuer", async () => {
    // Fresh server so the discovery cache is empty.
    const other = await startServer(4643, { UNIMAIL_OIDC_ENABLED: "true", UNIMAIL_OIDC_ISSUER: idp.issuer, UNIMAIL_OIDC_CLIENT_ID: "unimail-test", UNIMAIL_OIDC_CLIENT_SECRET: "synthetic-secret", UNIMAIL_OIDC_REDIRECT_URI: "http://127.0.0.1:4643/api/auth/sso/callback", UNIMAIL_WEB_URL: "http://web.test" });
    idp.set({ subject: "syn-stu-1", discoveryIssuer: "http://127.0.0.1:9/mixup" });
    const start = await fetch(`${other.url}/auth/sso/start`, { redirect: "manual" });
    expect(new URL(start.headers.get("location")!).searchParams.get("error")).toMatch(/unavailable/);
    idp.set({ subject: "syn-stu-1" });
  });

  it("only authorised administrators can link identities, never to an already-linked identity or themselves", async () => {
    const rahman = client(s.url);
    await rahman.login(RAHMAN);
    expect((await rahman.post("/admin/identity/links", { accountId: "x", issuer: idp.issuer, subject: "x", verification: "trying to self-link" })).status).toBe(403);
    const a = await admin();
    const accounts = (await a.get("/admin/identity/accounts")).json.value as { id: string; email: string }[];
    const haziq = accounts.find((x) => x.email === HAZIQ)!;
    const self = accounts.find((x) => x.email === ADMIN)!;
    expect((await a.post("/admin/identity/links", { accountId: haziq.id, issuer: idp.issuer, subject: "syn-stu-1", verification: "Synthetic verification note" })).status).toBe(400);
    expect((await a.post("/admin/identity/links", { accountId: self.id, issuer: idp.issuer, subject: "admin-sub", verification: "Synthetic verification note" })).status).toBe(403);
    expect((await a.post("/admin/identity/links", { accountId: haziq.id, issuer: idp.issuer, subject: "syn-haziq", verification: "Matched synthetic enrolment record" })).status).toBe(201);
    // Second, different subject for the same account at the same issuer: refused.
    expect((await a.post("/admin/identity/links", { accountId: haziq.id, issuer: idp.issuer, subject: "syn-haziq-2", verification: "Matched synthetic enrolment record" })).status).toBe(400);
    const events = (await a.get(`/admin/audit?source=security&actions=identity.`)).json.value.items as { action: string }[];
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(["identity.linked", "identity.link_refused", "identity.provisioned"]));
    // A campus-scoped auditor doesn't see university-wide identity events.
    const sup = client(s.url);
    await sup.login(SUPERVISOR);
    const scoped = (await sup.get(`/admin/audit?source=security&actions=identity.`)).json.value.items as { action: string; centreId: string | null }[];
    expect(scoped.every((e) => e.centreId === "centre-angsana" || e.centreId === "centre-melati")).toBe(true);
    expect(scoped.some((e) => e.action === "identity.linked")).toBe(false);
  });

  it("deprovisioned staff lose access on their very next request", async () => {
    idp.set({ subject: "syn-staff-1" });
    const { cookie } = await sso();
    expect((await staffParcels(cookie!)).status).toBe(200);
    const a = await admin();
    const inactive = records().slice(0, 2).map((r) => (r.subject === "syn-staff-1" ? { ...r, status: "inactive" } : r));
    const r = await a.post("/admin/identity/sync", { source: "synthetic-directory", mode: "incremental", records: inactive });
    expect(r.json.value.deprovisioned).toHaveLength(1);
    expect((await staffParcels(cookie!)).status).toBe(401);
    // And can't sign in again while inactive.
    expect((await sso()).cookie).toBeNull();
  });

  it("a centre move ends old sessions; full sync deprovisions accounts missing from the feed", async () => {
    const a = await admin();
    const moved = [{ ...records()[1], status: "active", centreId: "centre-melati" }, records()[0]];
    await a.post("/admin/identity/sync", { source: "synthetic-directory", mode: "incremental", records: moved });
    idp.set({ subject: "syn-staff-1" });
    const first = await sso();
    expect((await staffParcels(first.cookie!)).status).toBe(200);
    const parcels = (await (await staffParcels(first.cookie!)).json()) as { collectionCentreId: string }[];
    expect(parcels.length).toBeGreaterThan(0);
    await a.post("/admin/identity/sync", { source: "synthetic-directory", mode: "incremental", records: [{ ...moved[0], centreId: "centre-angsana" }] });
    expect((await staffParcels(first.cookie!)).status).toBe(401);
    const full = await a.post("/admin/identity/sync", { source: "synthetic-directory", mode: "full", records: [records()[1]] });
    // Student syn-stu-1 was absent from the full feed.
    expect(full.json.value.deprovisioned).toHaveLength(1);
    idp.set({ subject: "syn-stu-1" });
    expect((await sso()).cookie).toBeNull();
  });

  it("a revoked membership blocks staff immediately even with a valid session", async () => {
    const rahman = client(s.url);
    await rahman.login(RAHMAN);
    expect((await rahman.get("/staff/parcels")).status).toBe(200);
    const db = new DatabaseSync(s.db, { timeout: 5000 });
    db.prepare("UPDATE memberships SET active = 0 WHERE account_id = (SELECT id FROM accounts WHERE email = ?)").run(RAHMAN);
    db.close();
    const r = await rahman.get("/staff/parcels");
    expect(r.status).toBe(403);
    expect(r.json.error.message).toMatch(/revoked/);
  });

  it("deactivating an account through the admin API revokes sessions", async () => {
    const aina = client(s.url);
    await aina.login(AINA);
    expect((await aina.get("/auth/me")).status).toBe(200);
    const a = await admin();
    const id = ((await a.get("/admin/identity/accounts")).json.value as { id: string; email: string }[]).find((x) => x.email === AINA)!.id;
    expect((await a.post(`/admin/identity/accounts/${id}/deactivate`, { reason: "Synthetic test" })).status).toBe(200);
    expect((await aina.get("/auth/me")).status).toBe(401);
    expect((await client(s.url).login(AINA)).status).toBe(401);
  });
});

// =================================================================== authorization & features

describe("scoped administration, verification, unclaimed parcels, audit and retention", () => {
  let s: Server;
  const as = async (email: string) => {
    const c = client(s.url);
    const r = await c.login(email);
    expect(r.status).toBe(200);
    return c;
  };

  beforeAll(async () => {
    s = await startServer(4644);
  }, 60_000);

  it("a generic staff role confers no administrative access", async () => {
    const rahman = await as(RAHMAN);
    expect((await rahman.get("/admin/me")).json.permissions).toEqual({});
    for (const path of ["/admin/analytics", "/admin/audit", "/admin/unclaimed", "/admin/monitoring", "/admin/policies", "/admin/retention", "/admin/identity/accounts"]) {
      expect((await rahman.get(path)).status, path).toBe(403);
    }
    const student = await as(AINA);
    expect((await student.get("/admin/analytics")).status).toBe(403);
  });

  it("denies cross-campus and cross-centre analytics, audit and unclaimed queries", async () => {
    const sup = await as(SUPERVISOR);
    expect((await sup.get("/admin/analytics")).status).toBe(200);
    expect((await sup.get("/admin/analytics?centreId=centre-overflow")).status).toBe(403);
    expect((await sup.get("/admin/analytics?campusId=campus-annex")).status).toBe(403);
    expect((await sup.get("/admin/audit?centreId=centre-overflow")).status).toBe(403);
    expect((await sup.get("/admin/unclaimed?centreId=centre-overflow")).status).toBe(403);
    const report = (await sup.get("/admin/analytics")).json.value;
    expect(report.centres.map((c: { centreId: string }) => c.centreId).sort()).toEqual(["centre-angsana", "centre-melati"]);
    expect(report.dataClassification).toBe("synthetic");
    expect(JSON.stringify(report)).not.toMatch(/@|stu-/);
    const faris = await as(FARIS);
    expect((await faris.post("/staff/pickup/verify", { code: "UM-AINA-8Q4K" })).status).toBe(403);
  });

  it("exports analytics as CSV only with the export permission and logs it", async () => {
    const sup = await as(SUPERVISOR);
    const csv = await sup.get("/admin/analytics/export");
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toMatch(/text\/csv/);
    expect(csv.text).toMatch(/^# data classification: synthetic/);
    expect(csv.text).not.toMatch(/@/);
    const page = await sup.get("/admin/analytics/parcels?pageSize=3");
    expect(page.json.value.items).toHaveLength(3);
  });

  it("supports alternative identity checks and the controlled no-QR exception", async () => {
    const rahman = await as(RAHMAN);
    // Mobile student ID with a QR (default policy allows it).
    expect((await rahman.post("/staff/pickup/confirm", { code: "UM-C3YP-8GUB", identityConfirmed: true, identityMethod: "mobile_student_id", idLast4: "6677" })).status).toBe(200);
    // Manual attestation isn't enabled by the default policy.
    expect((await rahman.post("/staff/pickup/confirm", { code: "UM-AINA-8Q4K", identityConfirmed: true, identityMethod: "manual_attestation", attestationReason: "Synthetic attestation" })).json.error.code).toBe("POLICY_VIOLATION");
    // Generic staff can't do a no-QR handover.
    const exception = { parcelId: "p-004", identityConfirmed: true, identityMethod: "student_id_card", idLast4: "3456", reason: "Phone battery flat (synthetic)" };
    expect((await rahman.post("/staff/pickup/exception", exception)).status).toBe(403);
    const sup = await as(SUPERVISOR);
    expect((await sup.post("/staff/pickup/exception", { ...exception, idLast4: "0000" })).status).toBe(400);
    const done = await sup.post("/staff/pickup/exception", exception);
    expect(done.status).toBe(200);
    expect(done.json.value.record.verification).toMatchObject({ credentialPresented: false, idLast4Matched: true });
    // The student's QR can't be used afterwards; no double handover.
    expect((await rahman.post("/staff/pickup/verify", { code: "UM-H4ZQ-9RMT" })).json.error.code).toBe("ALREADY_COLLECTED");
    expect((await sup.post("/staff/pickup/exception", exception)).json.error.code).toBe("ALREADY_COLLECTED");
  });

  it("enforces centre policy edits: permission, validation, isolation and effect", async () => {
    const rahman = await as(RAHMAN);
    const sup = await as(SUPERVISOR);
    const current = (await sup.get("/admin/policies?centreId=centre-angsana")).json.value[0].effective.policy;
    const policy = { ...current, identification: { ...current.identification, allowedMethods: ["student_id_card", "authorized_proxy"] } };
    expect((await rahman.post("/admin/policies", { centreId: "centre-angsana", changeNote: "Try", policy })).status).toBe(403);
    expect((await sup.post("/admin/policies", { centreId: "centre-overflow", changeNote: "Outside scope", policy })).status).toBe(403);
    expect((await sup.post("/admin/policies", { centreId: "centre-angsana", changeNote: "Bad", policy: { ...policy, holdingPeriodDays: 0 } })).status).toBe(400);
    expect((await sup.post("/admin/policies", { centreId: "centre-angsana", changeNote: "No mobile ID for synthetic test", policy })).status).toBe(201);
    // Mobile ID is now refused at this centre.
    expect((await rahman.post("/staff/pickup/confirm", { code: "UM-AINA-8Q4K", identityConfirmed: true, identityMethod: "mobile_student_id" })).json.error.code).toBe("POLICY_VIOLATION");
    const history = (await sup.get("/admin/policies?centreId=centre-angsana")).json.value[0].history;
    expect(history[0]).toMatchObject({ version: 1, changeNote: "No mobile ID for synthetic test" });
  });

  it("runs the unclaimed workflow: queue, idempotent sweep, review, two-person authorisation and recorded return", async () => {
    const sup = await as(SUPERVISOR);
    const admin = await as(ADMIN);
    const rahman = await as(RAHMAN);
    expect((await rahman.get("/admin/unclaimed")).status).toBe(403);
    const current = (await sup.get("/admin/policies?centreId=centre-angsana")).json.value[0].effective.policy;
    await sup.post("/admin/policies", { centreId: "centre-angsana", changeNote: "Short holding period (synthetic)", policy: { ...current, holdingPeriodDays: 2, reminderDays: [1], escalationAfterDays: 2 } });
    const queue = (await sup.get("/admin/unclaimed")).json.value;
    const p5 = queue.items.find((i: { parcelId: string }) => i.parcelId === "p-005");
    expect(p5).toMatchObject({ overdue: true, hasRecipient: true });
    const first = (await sup.post("/admin/unclaimed/sweep")).json.value;
    const second = (await sup.post("/admin/unclaimed/sweep")).json.value;
    expect(first.reminders).toBeGreaterThan(0);
    expect(second).toEqual({ reminders: 0, escalations: 0 });
    const opened = await sup.post("/admin/returns", { parcelId: "p-005", reason: "Uncollected after holding period (synthetic)" });
    expect(opened.status).toBe(201);
    const id = opened.json.value.returnCase.id;
    expect((await sup.post(`/admin/returns/${id}/authorize`, {})).json.error.code).toBe("FORBIDDEN"); // same person
    expect((await admin.post(`/admin/returns/${id}/authorize`, {})).json.error.code).toBe("POLICY_VIOLATION"); // not approved
    await sup.post("/admin/policies", { centreId: "centre-angsana", changeNote: "Enable returns (synthetic approval)", policy: { ...current, holdingPeriodDays: 2, reminderDays: [1], escalationAfterDays: 2, returnToSender: { enabled: true, approvalReference: "SYNTHETIC-TEST-APPROVAL" } } });
    expect((await admin.post(`/admin/returns/${id}/authorize`, { note: "Shelf checked" })).status).toBe(200);
    expect((await rahman.post(`/admin/returns/${id}/complete`, { carrierReference: "RTS-1" })).status).toBe(403);
    const done = await sup.post(`/admin/returns/${id}/complete`, { carrierReference: "RTS-SYN-001" });
    expect(done.json.value.returnCase.status).toBe("returned");
    const parcels = (await rahman.get("/staff/parcels")).json as { id: string; status: string; storageLocationId: string | null }[];
    expect(parcels.find((p) => p.id === "p-005")).toMatchObject({ status: "returned", storageLocationId: null });
    // The student sees the outcome, not staff details.
    const izzati = await as("2023112233@student.campus.example");
    const snap = (await izzati.get("/snapshot")).json.snapshot;
    expect(snap.returns[0]).toMatchObject({ status: "returned", requestedBy: "", notes: [] });
  });

  it("searches and exports audit records with redaction, formula protection and export logging", async () => {
    const sup = await as(SUPERVISOR);
    const page = (await sup.get("/admin/audit?pageSize=10")).json.value;
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((i: { centreId: string }) => ["centre-angsana", "centre-melati"].includes(i.centreId))).toBe(true);
    const csv = await sup.get("/admin/audit/export?format=csv");
    expect(csv.status).toBe(200);
    const lines = csv.text.trim().split("\r\n");
    expect(lines[0]).toMatch(/^# Mail2Go audit export exp-/);
    expect(lines.slice(1).every((l) => l.startsWith('"'))).toBe(true);
    expect(csv.text).not.toMatch(/UM-[A-Z0-9]{4}-[A-Z0-9]{4}|@student|2022123456/);
    const json = (await sup.get("/admin/audit/export?format=json")).json;
    expect(json.metadata).toMatchObject({ redacted: true, truncated: false });
    const logged = (await sup.get("/admin/audit?source=security&actions=audit.exported")).json.value;
    expect(logged.total).toBeGreaterThanOrEqual(1);
    const rahman = await as(RAHMAN);
    expect((await rahman.get("/admin/audit/export")).status).toBe(403);
  });

  it("previews retention without ever deleting, honours holds and restricts changes", async () => {
    const sup = await as(SUPERVISOR);
    const admin = await as(ADMIN);
    const view = (await sup.get("/admin/retention")).json.value;
    expect(view.purgeEnabled).toBe(false);
    expect(view.preview.every((r: { eligible: number }) => r.eligible === 0)).toBe(true);
    expect((await sup.put("/admin/retention/collections", { retentionDays: 365, approvalReference: "SYN" })).status).toBe(403);
    expect((await admin.put("/admin/retention/security_audit", { retentionDays: 365 })).status).toBe(400);
    expect((await admin.put("/admin/retention/collections", { retentionDays: 30 })).status).toBe(200);
    const hold = await sup.post("/admin/legal-holds", { scopeType: "parcel", scopeId: "p-002", reason: "Synthetic investigation hold" });
    expect(hold.status).toBe(201);
    expect((await sup.post("/admin/legal-holds", { scopeType: "centre", scopeId: "centre-overflow", reason: "Outside my scope" })).status).toBe(403);
    const purge = await admin.post("/admin/retention/purge");
    expect(purge.status).toBe(403);
    const db = new DatabaseSync(s.db, { timeout: 5000 });
    const audit = db.prepare("SELECT action FROM security_events WHERE action LIKE 'retention.%'").all() as { action: string }[];
    db.close();
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["retention.policy_changed", "retention.legal_hold_added", "retention.purge_refused"]));
    // Data is still there after the "purge".
    expect((await sup.get("/admin/audit?pageSize=1")).json.value.total).toBeGreaterThan(0);
  });

  it("keeps security events append-only", () => {
    const db = new DatabaseSync(s.db, { timeout: 5000 });
    expect(() => db.prepare("UPDATE security_events SET detail = 'x'").run()).toThrow(/append-only/);
    expect(() => db.prepare("DELETE FROM security_events").run()).toThrow(/append-only/);
    db.close();
  });

  it("restricts monitoring, raises alerts once, suppresses duplicates and resolves", async () => {
    const rahman = await as(RAHMAN);
    expect((await rahman.get("/admin/monitoring")).status).toBe(403);
    const sup = await as(SUPERVISOR);
    const mon = (await sup.get("/admin/monitoring")).json.value;
    expect(mon.health.checks.find((c: { name: string }) => c.name === "database").status).toBe("ok");
    expect(mon.rateLimiter).toEqual({ kind: "sqlite", sharedAcrossInstances: "same-host" });
    // Only alerts.manage (university admin) may change rules.
    expect((await sup.put("/admin/alerts/rules/outbox_backlog", { enabled: true, threshold: 0 })).status).toBe(403);
    const admin = await as(ADMIN);
    expect((await admin.put("/admin/alerts/rules/outbox_backlog", { enabled: true, threshold: 0 })).status).toBe(200);
    const first = (await admin.post("/admin/alerts/evaluate")).json.value.notifications as { ruleId: string; state: string }[];
    expect(first).toEqual(expect.arrayContaining([expect.objectContaining({ ruleId: "outbox_backlog", state: "firing" })]));
    const second = (await admin.post("/admin/alerts/evaluate")).json.value.notifications as { ruleId: string }[];
    expect(second.some((n) => n.ruleId === "outbox_backlog")).toBe(false);
    await admin.put("/admin/alerts/rules/outbox_backlog", { enabled: true, threshold: 1_000_000 });
    const third = (await admin.post("/admin/alerts/evaluate")).json.value.notifications as { ruleId: string; state: string }[];
    expect(third).toEqual(expect.arrayContaining([expect.objectContaining({ ruleId: "outbox_backlog", state: "resolved" })]));
  });

  it("never writes pickup codes, tokens or passwords to the logs", async () => {
    const c = client(s.url);
    await c.login(RAHMAN);
    await c.post("/staff/pickup/verify", { code: "UM-ZZZZ-9999" });
    await fetch(`${s.url}/auth/password-reset/request`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: HAZIQ }) });
    await new Promise((r) => setTimeout(r, 300));
    const logs = s.logs.join("");
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain(c.token());
    expect(logs).not.toMatch(/UM-[A-Z0-9]{4}-[A-Z0-9]{4}/);
    expect(logs).not.toContain(PASSWORD);
    expect(logs).not.toMatch(/reset-password\?token=/);
    expect(logs).toMatch(/"requestId":"/);
  });
});

// =================================================================== shared rate limits

describe("rate limits shared by independent API instances (same SQLite file)", () => {
  let a: Server;
  let b: Server;
  beforeAll(async () => {
    a = await startServer(4645);
    b = await startServer(4646, {}, a.dir);
  }, 60_000);

  it("blocks an account after 5 failures spread across both instances", async () => {
    const statuses: { status: number; message: string }[] = [];
    for (let i = 0; i < 7; i++) {
      const target = i % 2 ? b : a;
      const r = await client(target.url).login(RAHMAN, "wrong-password");
      statuses.push({ status: r.status, message: r.json.error.message });
    }
    expect(statuses.slice(0, 5).every((s) => /don't match/.test(s.message))).toBe(true);
    expect(statuses.slice(5).every((s) => /Too many/.test(s.message))).toBe(true);
    // Correct password is also refused while blocked, on either instance.
    expect((await client(b.url).login(RAHMAN)).status).toBe(401);
  });

  it("cannot be bypassed by concurrent requests across instances", async () => {
    // tracking.source: 60 per 10 minutes per client address.
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => fetch(`${(i % 2 ? b : a).url}/tracking/NOPE${i}`).then((r) => r.status)));
    expect(results.filter((s) => s !== 429)).toHaveLength(60);
    expect(results.filter((s) => s === 429)).toHaveLength(40);
  });
});

// =================================================================== outbox data minimisation (password-reset fix)

describe("notification outbox: scoping and reset-link minimisation", () => {
  let s: Server;
  const as = async (email: string) => {
    const c = client(s.url);
    expect((await c.login(email)).status).toBe(200);
    return c;
  };
  const RESET_LINK = /reset-password\?token=|token=[A-Za-z0-9_-]{20,}/;

  beforeAll(async () => {
    s = await startServer(4647, { UNIMAIL_WEB_URL: "http://web.test" });
    // A centre-melati officer on the same campus: provisioned from the synthetic directory, then given
    // the synthetic test password directly in the disposable database (no SSO needed for this test).
    const admin = await as(ADMIN);
    const sync = await admin.post("/admin/identity/sync", { source: "synthetic-directory", mode: "incremental", records: [{ issuer: "http://127.0.0.1:9/synthetic", subject: "melati-officer", email: "melati.officer@staff.example", displayName: "Melati Officer", kind: "staff", status: "active", campusId: "campus-main", centreId: "centre-melati" }] });
    expect(sync.json.value.created).toHaveLength(1);
    const db = new DatabaseSync(s.db, { timeout: 5000 });
    db.prepare("UPDATE accounts SET password_hash = (SELECT password_hash FROM accounts WHERE email = ?) WHERE email = ?").run(RAHMAN, "melati.officer@staff.example");
    db.close();
    // One Angsana notification email, and one password reset.
    const rahman = await as(RAHMAN);
    expect((await rahman.post("/staff/parcels/p-006/ready", { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true })).status).toBe(200);
    await fetch(`${s.url}/auth/password-reset/request`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: HAZIQ }) });
    await new Promise((r) => setTimeout(r, 600)); // mail worker runs every 100 ms
  }, 60_000);

  it("shows staff only their own centre's notification emails, without bodies or reset emails", async () => {
    const rows = (await (await as(RAHMAN)).get("/staff/notifications/outbox")).json as Record<string, unknown>[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => !("body" in r))).toBe(true);
    expect(rows.some((r) => String(r.subject).includes("Reset"))).toBe(false);
    expect(JSON.stringify(rows)).not.toMatch(RESET_LINK);
  });

  it("denies other centres on the same campus and other campuses", async () => {
    expect((await (await as("melati.officer@staff.example")).get("/staff/notifications/outbox")).json).toEqual([]);
    expect((await (await as(FARIS)).get("/staff/notifications/outbox")).json).toEqual([]);
  });

  it("refuses students", async () => {
    expect((await (await as(AINA)).get("/staff/notifications/outbox")).status).toBe(403);
  });

  it("gives university administrators no bypass: no endpoint returns bodies or reset links", async () => {
    const admin = await as(ADMIN);
    const staffView = (await admin.get("/staff/notifications/outbox")).json as Record<string, unknown>[];
    expect(staffView.every((r) => !("body" in r) && !String(r.subject).includes("Reset"))).toBe(true);
    for (const path of ["/admin/analytics", "/admin/monitoring", "/admin/retention", "/admin/audit?pageSize=200", "/admin/audit/export?format=json", "/admin/identity/accounts", "/snapshot"]) {
      const r = await admin.get(path);
      expect(r.status, path).toBe(200);
      expect(r.text, path).not.toMatch(RESET_LINK);
    }
  });

  it("removes the reset link from the database once delivered, and keeps it out of logs", () => {
    const db = new DatabaseSync(s.db, { timeout: 5000 });
    const rows = db.prepare("SELECT status, body FROM email_outbox WHERE notification_id LIKE 'password-reset-%'").all() as { status: string; body: string }[];
    db.close();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("sent");
    expect(rows[0].body).not.toMatch(RESET_LINK);
    const logs = s.logs.join("");
    expect(logs).not.toMatch(RESET_LINK);
    expect(logs).not.toContain(HAZIQ);
  });
});

// =================================================================== storage kinds (individual slots + shared shelves)

describe("storage: individual slots and shared shelves (two API processes, one SQLite file)", () => {
  let a: Server;
  let b: Server;
  const as = async (url: string, email: string) => {
    const c = client(url);
    expect((await c.login(email)).status).toBe(200);
    return c;
  };
  /** Registers `n` synthetic parcels at Angsana without storage; returns their ids. */
  async function parcels(c: ReturnType<typeof client>, prefix: string, n: number) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const r = await c.post("/staff/parcels", { trackingNumber: `${prefix}${String(i).padStart(4, "0")}`, courier: "Pos Laju", size: "S", studentId: "stu-aina", labelName: "Synthetic", collectionCentreId: "centre-angsana" });
      expect(r.status).toBe(201);
      ids.push(r.json.value.parcel.id);
    }
    return ids;
  }
  const occupancy = (db: string, loc: string) => {
    const d = new DatabaseSync(db);
    const data = JSON.parse((d.prepare("SELECT data FROM app_state WHERE id = 1").get() as { data: string }).data) as { parcels: { storageLocationId: string | null; status: string }[] };
    d.close();
    return data.parcels.filter((p) => p.storageLocationId === loc && p.status !== "collected" && p.status !== "returned").length;
  };

  beforeAll(async () => {
    a = await startServer(4648);
    b = await startServer(4649, {}, a.dir);
  }, 60_000);

  it("lets only authorised administrators configure storage, within their scope", async () => {
    const rahman = await as(a.url, RAHMAN);
    expect((await rahman.get("/admin/storage")).status).toBe(403);
    expect((await rahman.post("/admin/storage", { centreId: "centre-angsana", kind: "shared_shelf", rack: "S", level: 2, size: "L", capacity: 5 })).status).toBe(403);
    const sup = await as(a.url, SUPERVISOR);
    expect((await sup.post("/admin/storage", { centreId: "centre-overflow", kind: "shared_shelf", rack: "S", level: 2, size: "L", capacity: 5 })).status).toBe(403);
    expect((await sup.post("/admin/storage", { centreId: "centre-angsana", kind: "shared_shelf", rack: "S", level: 2, size: "L", capacity: 0 })).status).toBe(400);
    const created = await sup.post("/admin/storage", { centreId: "centre-angsana", kind: "shared_shelf", rack: "S", level: 2, size: "L", capacity: 5 });
    expect(created.status).toBe(201);
    expect(created.json.value.location).toMatchObject({ id: "centre-angsana:S-02-shared", kind: "shared_shelf", capacity: 5 });
    expect((await sup.post("/admin/storage", { centreId: "centre-angsana", kind: "individual_slot", rack: "S", level: 3, slot: 1, size: "M" })).status).toBe(201);
    const inv = (await sup.get("/admin/storage?centreId=centre-angsana&rack=S")).json.value as { items: { id: string; availability: { used: number; capacity: number } }[] };
    expect(inv.items.find((l) => l.id === "centre-angsana:S-02-shared")!.availability).toMatchObject({ used: 0, capacity: 5 });
    expect((await sup.get("/admin/storage?centreId=centre-overflow")).status).toBe(403);
    // Staff see the configured shelf in their snapshot (backend state drives the picker).
    const snap = (await rahman.get("/snapshot")).json.snapshot as { locations: { id: string; kind?: string }[] };
    expect(snap.locations.find((l) => l.id === "centre-angsana:S-02-shared")?.kind).toBe("shared_shelf");
  });

  it("20 concurrent assignments across two processes fill a capacity-5 shelf exactly", async () => {
    const ra = await as(a.url, RAHMAN);
    const rb = await as(b.url, RAHMAN);
    const ids = await parcels(ra, "SHRC", 20);
    const snapshotOf = () => {
      const d = new DatabaseSync(a.db, { timeout: 5000 });
      const data = JSON.parse((d.prepare("SELECT data FROM app_state WHERE id = 1").get() as { data: string }).data) as { parcels: { id: string }[] };
      d.close();
      return new Map(data.parcels.filter((p) => ids.includes(p.id)).map((p) => [p.id, JSON.stringify(p)]));
    };
    const before = snapshotOf();
    const results = await Promise.all(ids.map((id, i) => (i % 2 ? rb : ra).post(`/staff/parcels/${id}/storage`, { locationId: "centre-angsana:S-02-shared" })));
    // Every refused parcel is exactly as it was (no partial writes).
    const after = snapshotOf();
    const refused = ids.filter((_, i) => results[i].status === 409);
    expect(refused.every((id) => after.get(id) === before.get(id))).toBe(true);
    expect(results.filter((r) => r.status === 200)).toHaveLength(5);
    expect(results.filter((r) => r.status === 409).every((r) => /full/.test(r.json.error.message))).toBe(true);
    expect(results.filter((r) => r.status === 409)).toHaveLength(15);
    expect(occupancy(a.db, "centre-angsana:S-02-shared")).toBe(5);
  });

  it("10 concurrent assignments across two processes give an individual slot to exactly one parcel", async () => {
    const ra = await as(a.url, RAHMAN);
    const rb = await as(b.url, RAHMAN);
    const ids = await parcels(ra, "SLTC", 10);
    const results = await Promise.all(ids.map((id, i) => (i % 2 ? rb : ra).post(`/staff/parcels/${id}/storage`, { locationId: "centre-angsana:S-03-01" })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(9);
    expect(occupancy(a.db, "centre-angsana:S-03-01")).toBe(1);
  });

  it("refuses capacity below occupancy, refuses disabled shelves, and keeps existing parcels there", async () => {
    const sup = await as(a.url, SUPERVISOR);
    const r = await sup.post("/admin/storage/centre-angsana:S-02-shared", { capacity: 4 });
    expect(r.status).toBe(409);
    expect(r.json.error.message).toMatch(/holds 5 parcels/);
    expect((await sup.post("/admin/storage/centre-angsana:S-02-shared", { capacity: 6, disabled: true })).status).toBe(200);
    const rahman = await as(a.url, RAHMAN);
    const [id] = await parcels(rahman, "DISB", 1);
    const refused = await rahman.post(`/staff/parcels/${id}/storage`, { locationId: "centre-angsana:S-02-shared" });
    expect(refused.status).toBe(409);
    expect(refused.json.error.message).toMatch(/isn't taking new parcels/);
    expect(occupancy(a.db, "centre-angsana:S-02-shared")).toBe(5);
    expect((await sup.post("/admin/storage/centre-angsana:S-02-shared", { disabled: false })).status).toBe(200);
    expect((await rahman.post(`/staff/parcels/${id}/storage`, { locationId: "centre-angsana:S-02-shared" })).status).toBe(200);
    expect(occupancy(a.db, "centre-angsana:S-02-shared")).toBe(6);
  });

  it("releases exactly one allocation when two handovers of the same parcel race", async () => {
    const rahman = await as(a.url, RAHMAN);
    const other = await as(b.url, RAHMAN);
    const db = new DatabaseSync(a.db, { timeout: 5000 });
    const data = JSON.parse((db.prepare("SELECT data FROM app_state WHERE id = 1").get() as { data: string }).data) as { parcels: { id: string; storageLocationId: string | null; status: string }[] };
    db.close();
    const id = data.parcels.find((p) => p.storageLocationId === "centre-angsana:S-02-shared" && p.status === "received")!.id;
    expect((await rahman.post(`/staff/parcels/${id}/processing`)).status).toBe(200);
    expect((await rahman.post(`/staff/parcels/${id}/ready`, { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true })).status).toBe(200);
    const student = await as(a.url, AINA);
    const cred = ((await student.get("/snapshot")).json.snapshot.credentials as { parcelId: string; code: string; redeemedAt?: string }[]).find((c) => c.parcelId === id && !c.redeemedAt)!;
    const before = occupancy(a.db, "centre-angsana:S-02-shared");
    const body = { code: cred.code, identityConfirmed: true, identityMethod: "student_id_card" };
    const [x, y] = await Promise.all([rahman.post("/staff/pickup/confirm", body), other.post("/staff/pickup/confirm", body)]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect(occupancy(a.db, "centre-angsana:S-02-shared")).toBe(before - 1);
  });

  it("denies another centre's officer any storage change to this centre's parcels", async () => {
    const rahman = await as(a.url, RAHMAN);
    const [id] = await parcels(rahman, "XCEN", 1);
    const faris = await as(a.url, FARIS);
    const r = await faris.post(`/staff/parcels/${id}/storage`, { locationId: "centre-angsana:S-02-shared" });
    expect(r.status).toBe(403);
    const db = new DatabaseSync(a.db, { timeout: 5000 });
    const data = JSON.parse((db.prepare("SELECT data FROM app_state WHERE id = 1").get() as { data: string }).data) as { parcels: { id: string; storageLocationId: string | null }[] };
    db.close();
    expect(data.parcels.find((p) => p.id === id)!.storageLocationId).toBeNull();
    expect((await faris.post("/admin/storage/centre-angsana:S-02-shared", { capacity: 50 })).status).toBe(403);
  });
});

// =================================================================== storage administration at scale + granting the permission

describe("storage administration: paging, search and authorised permission grants on an existing database", () => {
  let s: Server;
  const as = async (email: string) => {
    const c = client(s.url);
    expect((await c.login(email)).status).toBe(200);
    return c;
  };

  beforeAll(async () => {
    s = await startServer(4650);
  }, 60_000);

  it("pages the centre's locations with rack summaries, search and a bounded page size", async () => {
    const sup = await as(SUPERVISOR);
    const first = (await sup.get("/admin/storage?centreId=centre-angsana")).json.value;
    expect(first.total).toBeGreaterThan(100);
    expect(first.items).toHaveLength(25);
    expect(first.pageCount).toBe(Math.ceil(first.total / 25));
    expect(first.racks.map((r: { rack: string }) => r.rack)).toEqual(["A", "B", "C"]);
    const rackB = (await sup.get("/admin/storage?centreId=centre-angsana&rack=B&pageSize=100")).json.value;
    expect(rackB.items.every((l: { rack: string }) => l.rack === "B")).toBe(true);
    expect(rackB.total).toBe(first.racks.find((r: { rack: string }) => r.rack === "B").locations);
    expect((await sup.get("/admin/storage?pageSize=1000")).status).toBe(400);
    // Search by a tracking number finds the place holding it.
    const occupied = first.items.find((l: { parcels: unknown[] }) => l.parcels.length) ?? (await sup.get("/admin/storage?centreId=centre-angsana&status=full")).json.value.items[0];
    const tn = occupied.parcels[0].trackingNumber as string;
    const found = (await sup.get(`/admin/storage?search=${encodeURIComponent(tn)}`)).json.value;
    expect(found.items.map((l: { id: string }) => l.id)).toEqual([occupied.id]);
    // Without a centre filter the scope is still only the supervisor's campus.
    const all = (await sup.get("/admin/storage?pageSize=100")).json.value;
    expect(all.items.every((l: { collectionCentreId: string }) => l.collectionCentreId !== "centre-overflow")).toBe(true);
  });

  it("does not grant the new permission automatically on an existing database; an authorised admin can, with an audit record", async () => {
    // Simulate a database created before admin.storage.manage existed.
    let db = new DatabaseSync(s.db, { timeout: 5000 });
    db.prepare("DELETE FROM permission_grants WHERE permission = 'admin.storage.manage' AND account_id = (SELECT id FROM accounts WHERE email = ?)").run(SUPERVISOR);
    db.close();
    // Restarting the API on that database must not hand the permission back.
    s.proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    s = await startServer(4650, {}, s.dir);
    const sup = await as(SUPERVISOR);
    expect((await sup.get("/admin/storage")).status).toBe(403);

    const accounts = (await (await as(ADMIN)).get("/admin/identity/accounts")).json.value as { id: string; email: string }[];
    const supId = accounts.find((a) => a.email === SUPERVISOR)!.id;
    const adminId = accounts.find((a) => a.email === ADMIN)!.id;
    // Generic staff can't grant; nobody can grant themselves.
    expect((await (await as(RAHMAN)).post("/admin/permissions", { accountId: supId, permission: "admin.storage.manage", scopeType: "centre", scopeId: "centre-angsana" })).status).toBe(403);
    expect((await sup.post("/admin/permissions", { accountId: supId, permission: "admin.storage.manage", scopeType: "centre", scopeId: "centre-angsana" })).status).toBe(403);
    const admin = await as(ADMIN);
    expect((await admin.post("/admin/permissions", { accountId: adminId, permission: "admin.storage.manage", scopeType: "centre", scopeId: "centre-angsana" })).status).toBe(403);

    const granted = await admin.post("/admin/permissions", { accountId: supId, permission: "admin.storage.manage", scopeType: "centre", scopeId: "centre-angsana" });
    expect(granted.status).toBe(201);
    // Effective immediately, and only at the granted centre.
    expect((await sup.get("/admin/storage?centreId=centre-angsana")).status).toBe(200);
    expect((await sup.get("/admin/storage?centreId=centre-melati")).status).toBe(403);
    db = new DatabaseSync(s.db, { timeout: 5000 });
    const event = db.prepare("SELECT action, detail FROM security_events WHERE action = 'authz.grant_added' ORDER BY seq DESC LIMIT 1").get() as { action: string; detail: string };
    db.close();
    expect(event.detail).toMatch(/admin\.storage\.manage at centre:centre-angsana granted to/);
  });
});
