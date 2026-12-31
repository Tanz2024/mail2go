// @vitest-environment node
import { execSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DemoData } from "@/lib/types";
import { startSyntheticIdp } from "./synthetic-idp";
import { startMailRelay } from "./mail-relay";

const relay = await startMailRelay();
afterAll(() => relay.close());

/**
 * Black-box tests against the compiled API: a real HTTP server, a fresh SQLite
 * database per server, and only the public endpoints.
 */

const ROOT = resolve(__dirname, "../../..");
const PASSWORD = "test-password";
const STAFF = "rahman@campus.example";
const AINA = "2023456789@student.campus.example";
const HAZIQ = "2022123456@student.campus.example";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- response bodies vary per endpoint
type Json = Record<string, unknown> & { ok?: boolean; error?: { code: string; message: string }; snapshot?: DemoData; value?: any };

interface Server {
  url: string;
  proc: ChildProcess;
  dir: string;
}

const servers: Server[] = [];

async function startServer(port: number, env: Record<string, string> = {}): Promise<Server> {
  const dir = mkdtempSync(join(tmpdir(), "unimail-api-"));
  const proc = spawn(process.execPath, ["backend/dist/backend/src/main.js"], {
    cwd: ROOT,
    env: { ...process.env, API_PORT: String(port), UNIMAIL_DB: join(dir, "db.sqlite"), UNIMAIL_SEED_PASSWORD: PASSWORD, UNIMAIL_MAIL_TRANSPORT: "webhook", UNIMAIL_MAIL_WEBHOOK_URL: relay.url, UNIMAIL_MAIL_INTERVAL_MS: "100", NODE_ENV: "test", ...env },
    stdio: "pipe",
  });
  const url = `http://127.0.0.1:${port}/api`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${url}/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const server = { url, proc, dir };
  servers.push(server);
  return server;
}

function client(base: string) {
  let token = "";
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Json };
  };
  return {
    call,
    get: (path: string) => call("GET", path),
    post: (path: string, body: unknown = {}) => call("POST", path, body),
    token: () => token,
    async login(email: string, password = PASSWORD) {
      const r = await call("POST", "/auth/login", { email, password });
      if (r.status === 200) token = String(r.json.token);
      return r;
    },
  };
}

let api: Server;

beforeAll(async () => {
  execSync("npx tsc -p backend/tsconfig.json", { cwd: ROOT, stdio: "inherit" });
  api = await startServer(4610);
}, 120_000);

afterAll(() => {
  for (const s of servers) {
    s.proc.kill();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

describe("authentication", () => {
  it("rejects bad credentials and unauthenticated calls", async () => {
    const c = client(api.url);
    expect((await c.login(STAFF, "wrong")).status).toBe(401);
    const r = await c.get("/staff/parcels");
    expect(r.status).toBe(401);
    expect(r.json.error?.code).toBe("UNAUTHORIZED");
  });

  it("enforces roles from the session, not the request", async () => {
    const student = client(api.url);
    await student.login(AINA);
    const r = await student.post("/staff/parcels/p-001/processing");
    expect(r.status).toBe(403);
    expect(r.json.error?.code).toBe("FORBIDDEN");
  });

  it("scopes student data to the signed-in student", async () => {
    const student = client(api.url);
    const { json } = await student.login(HAZIQ);
    const snap = json.snapshot!;
    expect(snap.students.map((s) => s.id)).toEqual(["stu-haziq"]);
    expect(snap.parcels.every((p) => p.studentId === "stu-haziq")).toBe(true);
    expect(snap.notifications.every((n) => n.studentId === "stu-haziq")).toBe(true);
  });

  it("marks every response as non-cacheable (snapshots contain live pickup codes)", async () => {
    const { json } = await client(api.url).login(AINA);
    const res = await fetch(`${api.url}/snapshot`, { headers: { authorization: `Bearer ${json.token}` } });
    expect(res.headers.get("cache-control")).toBe("no-store, private");
  });

  it("logout revokes the session", async () => {
    const c = client(api.url);
    await c.login(STAFF);
    expect((await c.post("/auth/logout")).status).toBe(200);
    expect((await c.get("/auth/me")).status).toBe(401);
  });
});

describe("full parcel lifecycle", () => {
  it("rejects cross-centre registration and every parcel mutation", async () => {
    const staff = client(api.url);
    await staff.login(STAFF);

    const foreignRegistration = await staff.post("/staff/parcels", {
      trackingNumber: `FOREIGN-${Date.now()}`,
      courier: "Synthetic Courier",
      size: "S",
      studentId: "stu-siti",
      labelName: "Synthetic foreign centre parcel",
      collectionCentreId: "centre-melati",
    });
    expect(foreignRegistration.status).toBe(403);
    expect(foreignRegistration.json.error?.code).toBe("FORBIDDEN");

    for (const [path, body] of [
      ["/staff/parcels/p-010/processing", undefined],
      ["/staff/parcels/p-010/ready", { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true }],
      ["/staff/parcels/p-010/hold", { reason: "other", note: "synthetic" }],
      ["/staff/parcels/p-010/release", undefined],
      ["/staff/parcels/p-010/recipient", { studentId: "stu-siti" }],
      ["/staff/parcels/p-010/storage", { locationId: "centre-melati:M-02-04" }],
      ["/staff/parcels/p-010/reminder", undefined],
    ] as const) {
      const result = await staff.post(path, body);
      expect(result.status, path).toBe(403);
      expect(result.json.error?.code, path).toBe("FORBIDDEN");
    }

    const visible = (await staff.get("/staff/parcels")).json as unknown as { id: string }[];
    expect(visible.some((parcel) => parcel.id === "p-010")).toBe(false);
  });

  it("register → shelve → process → ready → notify → verify → collect, single-use QR", async () => {
    const staff = client(api.url);
    const student = client(api.url);
    const login = await staff.login(STAFF);
    expect(login.status).toBe(200);
    expect(login.json.viewer).toMatchObject({ role: "staff", subjectId: "staff-rahman" });

    // Register
    const reg = await staff.post("/staff/parcels", {
      trackingNumber: "IT-LIFE-0001",
      courier: "Ninja Van",
      size: "S",
      studentId: "stu-aina",
      labelName: "Aina Sofea",
      collectionCentreId: "centre-angsana",
    });
    expect(reg.status).toBe(201);
    const parcelId: string = reg.json.value.parcel.id;
    expect(reg.json.value.parcel.status).toBe("received");

    // Duplicate tracking is rejected server-side
    const dup = await staff.post("/staff/parcels", { trackingNumber: "it life 0001", courier: "Ninja Van", size: "S", studentId: "stu-aina", labelName: "Aina", collectionCentreId: "centre-angsana" });
    expect(dup.status).toBe(409);
    expect(dup.json.error?.code).toBe("DUPLICATE_TRACKING");

    // Readiness cannot be skipped
    const early = await staff.post(`/staff/parcels/${parcelId}/ready`, { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true });
    expect(early.status).toBe(409);

    // Shelf assignment (occupied shelf rejected, free shelf accepted)
    const snap = reg.json.snapshot!;
    const occupied = snap.locations.find((l) => l.collectionCentreId === "centre-angsana" && l.parcelId)!;
    expect((await staff.post(`/staff/parcels/${parcelId}/storage`, { locationId: occupied.id })).json.error?.code).toBe("LOCATION_UNAVAILABLE");
    const free = snap.locations.find((l) => l.collectionCentreId === "centre-angsana" && !l.parcelId && l.size === "S")!;
    const stored = await staff.post(`/staff/parcels/${parcelId}/storage`, { locationId: free.id });
    expect(stored.status).toBe(200);
    expect(stored.json.snapshot!.parcels.find((p) => p.id === parcelId)?.storageLocationId).toBe(free.id);

    expect((await staff.post(`/staff/parcels/${parcelId}/processing`)).status).toBe(200);

    // Incomplete confirmations are rejected
    const partial = await staff.post(`/staff/parcels/${parcelId}/ready`, { studentConfirmed: true, locationConfirmed: false, physicallyPresent: true });
    expect(partial.json.error?.code).toBe("READINESS_INCOMPLETE");

    const ready = await staff.post(`/staff/parcels/${parcelId}/ready`, { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true });
    expect(ready.status).toBe(200);
    // Staff never receive the redeemable code
    expect(ready.json.value.credential.code).toContain("••••");
    expect(ready.json.snapshot!.credentials.every((c) => c.code.includes("••••"))).toBe(true);

    // Student sees the parcel, the notification and the real code, with an expiry
    const s = await student.login(AINA);
    const mine = s.json.snapshot!;
    expect(mine.parcels.find((p) => p.id === parcelId)?.status).toBe("ready");
    const cred = mine.credentials.find((c) => c.parcelId === parcelId && !c.revokedAt)!;
    expect(cred.code).toMatch(/^UM-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(Date.parse(cred.expiresAt!)).toBeGreaterThan(Date.now());
    const readyNote = mine.notifications.find((n) => n.parcelId === parcelId && n.kind === "ready");
    expect(readyNote?.email?.to).toBe(AINA);

    // Notification email is queued and delivered by the worker
    await expect.poll(async () => (await staff.get("/staff/notifications/outbox")).json as unknown as { notificationId: string; status: string }[], { timeout: 5000 })
      .toEqual(expect.arrayContaining([expect.objectContaining({ notificationId: readyNote!.id, status: "sent" })]));

    // Mark-read
    const read = await student.post("/student/notifications/read");
    expect(read.json.snapshot!.notifications.every((n) => n.read)).toBe(true);

    // Verify then confirm handover
    const verify = await staff.post("/staff/pickup/verify", { code: `UNIMAIL-DEMO-PICKUP:${cred.code}` });
    expect(verify.status).toBe(200);
    expect(verify.json.value.parcel.id).toBe(parcelId);

    const noId = await staff.post("/staff/pickup/confirm", { code: cred.code, identityConfirmed: false, identityMethod: "student_id_card" });
    expect(noId.json.error?.code).toBe("VALIDATION");

    const done = await staff.post("/staff/pickup/confirm", { code: cred.code, identityConfirmed: true, identityMethod: "student_id_card" });
    expect(done.status).toBe(200);
    expect(done.json.value.record.parcelId).toBe(parcelId);
    const after = done.json.snapshot!;
    expect(after.parcels.find((p) => p.id === parcelId)?.status).toBe("collected");
    expect(after.locations.find((l) => l.id === free.id)?.parcelId).toBeNull();

    // Single use: the same code can never be redeemed again
    const replay = await staff.post("/staff/pickup/confirm", { code: cred.code, identityConfirmed: true, identityMethod: "student_id_card" });
    expect(replay.status).toBe(409);
    expect(replay.json.error?.code).toBe("ALREADY_COLLECTED");

    // Audit trail covers each step with the staff actor
    const audit = (await staff.get(`/staff/audit?parcelId=${parcelId}`)).json as unknown as { action: string; actorId: string }[];
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["parcel.registered", "parcel.storage_assigned", "parcel.status_changed", "parcel.ready", "pickup.collected"]));
    expect(audit.find((a) => a.action === "pickup.collected")?.actorId).toBe("staff-rahman");

    // Student sees the collected notification
    const final = await student.get("/student/notifications");
    expect((final.json as unknown as { parcelId: string; kind: string }[]).some((n) => n.parcelId === parcelId && n.kind === "collected")).toBe(true);
  });

  it("hold revokes the pickup QR, and concurrent redemption succeeds only once", async () => {
    const staff = client(api.url);
    const student = client(api.url);
    await staff.login(STAFF);
    await student.login(AINA);

    // p-004 is seeded ready for another student; use Aina's own processing parcel p-001
    const ready = await staff.post("/staff/parcels/p-001/ready", { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true });
    expect(ready.status).toBe(200);
    const code1 = (await student.get("/snapshot")).json.snapshot!.credentials.find((c) => c.parcelId === "p-001" && !c.revokedAt && !c.redeemedAt)!.code;

    expect((await staff.post("/staff/parcels/p-001/hold", { reason: "missing_on_shelf" })).status).toBe(200);
    expect((await staff.post("/staff/pickup/verify", { code: code1 })).json.error?.code).toBe("CREDENTIAL_REVOKED");

    expect((await staff.post("/staff/parcels/p-001/release")).status).toBe(200);
    expect((await staff.post("/staff/parcels/p-001/ready", { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true })).status).toBe(200);
    const code2 = (await student.get("/snapshot")).json.snapshot!.credentials.find((c) => c.parcelId === "p-001" && !c.revokedAt && !c.redeemedAt)!.code;
    expect(code2).not.toBe(code1);

    const body = { code: code2, identityConfirmed: true, identityMethod: "student_id_card" };
    const results = await Promise.all([staff.post("/staff/pickup/confirm", body), staff.post("/staff/pickup/confirm", body), staff.post("/staff/pickup/confirm", body)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });
});

describe("CSV bulk import", () => {
  const file = [
    "tracking_number,courier,size,student_id,name,notes",
    "CSVAPI0000001,Pos Laju,S,2023456789,,Leave at counter",
    "CSVAPI0000002,J&T Express,M,,Unknown Person,",
    "MY123456789,Pos Laju,S,2023456789,,",
    ",Pos Laju,S,2023456789,,",
  ].join("\n");

  it("is staff-only", async () => {
    const student = client(api.url);
    await student.login(AINA);
    expect((await student.post("/staff/parcels/import/preview", { csv: file })).status).toBe(403);
  });

  it("previews without writing, then commits matched rows and exceptions atomically", async () => {
    const staff = client(api.url);
    await staff.login(STAFF);
    const before = (await staff.get("/snapshot")).json.snapshot!.parcels.length;

    const preview = await staff.post("/staff/parcels/import/preview", { csv: file });
    expect(preview.status).toBe(200);
    expect(preview.json.value.summary).toEqual({ total: 4, imported: 1, exception: 1, duplicate: 1, invalid: 1 });
    expect((await staff.get("/snapshot")).json.snapshot!.parcels.length).toBe(before);

    const commit = await staff.post("/staff/parcels/import", { csv: file });
    expect(commit.status).toBe(200);
    const parcels = commit.json.snapshot!.parcels;
    expect(parcels.length).toBe(before + 2);
    expect(parcels.find((p) => p.trackingNumber === "CSVAPI0000001")).toMatchObject({ studentId: "stu-aina", status: "received", notes: "Leave at counter" });
    expect(parcels.find((p) => p.trackingNumber === "CSVAPI0000002")).toMatchObject({ studentId: null, labelName: "Unknown Person" });

    // Re-importing the same file creates nothing new: every row is now a duplicate or invalid.
    const again = await staff.post("/staff/parcels/import", { csv: file });
    expect(again.json.value.report.summary).toMatchObject({ imported: 0, exception: 0, duplicate: 3, invalid: 1 });
    expect(again.json.snapshot!.parcels.length).toBe(before + 2);

    // The student sees only their matched parcel.
    const student = client(api.url);
    const mine = (await student.login(AINA)).json.snapshot!.parcels.map((p) => p.trackingNumber);
    expect(mine).toContain("CSVAPI0000001");
    expect(mine).not.toContain("CSVAPI0000002");

    const audit = (await staff.get("/staff/audit")).json as unknown as { action: string }[];
    expect(audit.some((a) => a.action === "parcel.bulk_imported")).toBe(true);
  });

  it("rejects malformed files with a clear message", async () => {
    const staff = client(api.url);
    await staff.login(STAFF);
    const r = await staff.post("/staff/parcels/import/preview", { csv: "courier\nPos Laju" });
    expect(r.status).toBe(400);
    expect(r.json.error?.message).toMatch(/tracking number column/);
  });
});

describe("browser sessions (HttpOnly cookie + CSRF)", () => {
  const cookieHeader = (setCookies: string[]) => setCookies.map((c) => c.split(";")[0]).join("; ");
  const csrfOf = (setCookies: string[]) => setCookies.find((c) => c.startsWith("unimail_csrf="))!.split(";")[0].split("=")[1];

  async function webLogin(email: string) {
    const res = await fetch(`${api.url}/auth/login`, { method: "POST", headers: { "content-type": "application/json", "x-unimail-client": "web" }, body: JSON.stringify({ email, password: PASSWORD }) });
    return { res, body: (await res.json()) as Json, cookies: res.headers.getSetCookie() };
  }

  it("web logins set an HttpOnly, SameSite session cookie and never return the token", async () => {
    const { res, body, cookies } = await webLogin(STAFF);
    expect(res.status).toBe(200);
    expect(body.token).toBeUndefined();
    const session = cookies.find((c) => c.startsWith("unimail_session="))!;
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Lax/i);
    expect(session).toMatch(/Path=\//);
    const csrf = cookies.find((c) => c.startsWith("unimail_csrf="))!;
    expect(csrf).not.toMatch(/HttpOnly/i); // readable so the page can echo it
  });

  it("cookie sessions read freely but writes need a matching CSRF token", async () => {
    const { cookies } = await webLogin(STAFF);
    const cookie = cookieHeader(cookies);
    expect((await fetch(`${api.url}/snapshot`, { headers: { cookie } })).status).toBe(200);

    const write = (headers: Record<string, string>) => fetch(`${api.url}/staff/parcels/p-003/processing`, { method: "POST", headers: { "content-type": "application/json", cookie, ...headers }, body: "{}" });
    const noToken = await write({});
    expect(noToken.status).toBe(403);
    expect(((await noToken.json()) as Json).error?.code).toBe("FORBIDDEN");
    expect((await write({ "x-csrf-token": "forged" })).status).toBe(403);
    expect((await write({ "x-csrf-token": csrfOf(cookies) })).status).toBe(200);
  });

  it("logout revokes the cookie session and clears both cookies", async () => {
    const { cookies } = await webLogin(STAFF);
    const cookie = cookieHeader(cookies);
    const out = await fetch(`${api.url}/auth/logout`, { method: "POST", headers: { cookie, "x-csrf-token": csrfOf(cookies) } });
    expect(out.status).toBe(200);
    expect(out.headers.getSetCookie().join(" ")).toMatch(/unimail_session=;.*Expires=Thu, 01 Jan 1970/);
    expect((await fetch(`${api.url}/auth/me`, { headers: { cookie } })).status).toBe(401);
  });

  it("each sign-in issues a new session (rotation)", async () => {
    const a = (await webLogin(STAFF)).cookies.find((c) => c.startsWith("unimail_session="));
    const b = (await webLogin(STAFF)).cookies.find((c) => c.startsWith("unimail_session="));
    expect(a).not.toBe(b);
  });
});

describe("abuse limits", () => {
  it("password-reset requests are throttled without revealing whether an account exists", async () => {
    const send = (email: string) => fetch(`${api.url}/auth/password-reset/request`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
    const replies = [];
    for (let i = 0; i < 4; i++) replies.push(await (await send("2022123456@student.campus.example")).json());
    // Same generic reply each time, existing or not, throttled or not.
    expect(new Set(replies.map((r) => JSON.stringify(r))).size).toBe(1);
    // Read the outbox table directly: staff can no longer see account emails (reset links) through the API.
    const db = new DatabaseSync(join(api.dir, "db.sqlite"), { timeout: 5000 });
    const resets = db.prepare("SELECT COUNT(*) AS n FROM email_outbox WHERE recipient = ? AND subject LIKE '%Reset%'").get("2022123456@student.campus.example") as { n: number };
    db.close();
    expect(Number(resets.n)).toBe(3);
    const staff = client(api.url);
    await staff.login(STAFF);
    const outbox = (await staff.get("/staff/notifications/outbox")).json as unknown as { recipient: string; subject: string; body?: string }[];
    expect(outbox.some((m) => m.subject.includes("Reset"))).toBe(false);
    expect(outbox.some((m) => "body" in m)).toBe(false);
  });

  it("repeated unknown pickup codes are throttled per staff account", async () => {
    // Own server: the throttle is per account, so it must not affect other tests.
    const own = await startServer(4619);
    const staff = client(own.url);
    await staff.login(STAFF);
    let last = 0;
    let retryAfter: string | null = null;
    for (let i = 0; i < 31; i++) {
      const res = await fetch(`${own.url}/staff/pickup/verify`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${staff.token()}` }, body: JSON.stringify({ code: `UM-ZZZZ-${String(i).padStart(4, "0")}` }) });
      last = res.status;
      retryAfter = res.headers.get("retry-after");
    }
    expect(last).toBe(429);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });
});

describe("proxy collection (someone else collects)", () => {
  type Req = { id: string; status: string; authorizationCode?: string; proxyName: string; parcelId: string; usedAt?: string };
  let seq = 0;

  /** A ready parcel for Aina with its pickup code (as only Aina would see it). */
  async function readyForAina(staff: ReturnType<typeof client>, student: ReturnType<typeof client>) {
    const reg = await staff.post("/staff/parcels", { trackingNumber: `PRX${Date.now().toString().slice(-7)}${seq++}`, courier: "Pos Laju", size: "S", studentId: "stu-aina", labelName: "Aina", collectionCentreId: "centre-angsana" });
    const id: string = reg.json.value.parcel.id;
    const free = reg.json.snapshot!.locations.find((l) => l.collectionCentreId === "centre-angsana" && !l.parcelId)!;
    await staff.post(`/staff/parcels/${id}/storage`, { locationId: free.id });
    await staff.post(`/staff/parcels/${id}/processing`);
    await staff.post(`/staff/parcels/${id}/ready`, { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true });
    const qr = (await student.get("/snapshot")).json.snapshot!.credentials.find((c) => c.parcelId === id && !c.revokedAt && !c.redeemedAt)!.code;
    return { id, qr };
  }
  const expires = () => new Date(Date.now() + 24 * 3600_000).toISOString();

  it("request → approve → collector presents code + name → collected; staff never see the code", async () => {
    const staff = client(api.url);
    const student = client(api.url);
    const other = client(api.url);
    await staff.login(STAFF);
    await student.login(AINA);
    await other.login(HAZIQ);
    const { id, qr } = await readyForAina(staff, student);

    const created = await student.post("/student/proxy-requests", { parcelId: id, proxyName: "Siti Aminah", identityDetails: "IC ending 1234", expiresAt: expires() });
    expect(created.status).toBe(201);
    const reqId: string = created.json.value.request.id;

    // Another student can't see it; staff see it without a code.
    expect(((await other.get("/snapshot")).json.snapshot!.proxyRequests as Req[]).some((r) => r.id === reqId)).toBe(false);
    expect(((await other.get("/student/proxy-requests")).json as unknown as Req[]).length).toBe(0);
    const review = await staff.post(`/staff/proxy-requests/${reqId}/review`, { status: "approved" });
    expect(review.status).toBe(200);
    expect(review.json.value.request.authorizationCode).toBeUndefined();
    expect(((await staff.get("/staff/proxy-requests")).json as unknown as Req[]).find((r) => r.id === reqId)?.authorizationCode).toBeUndefined();
    expect(((await staff.get("/snapshot")).json.snapshot!.proxyRequests as Req[]).find((r) => r.id === reqId)?.authorizationCode).toBeUndefined();

    // The student sees the approved code (live via their snapshot) and an approval notification.
    const mine = (await student.get("/snapshot")).json.snapshot!;
    const code = (mine.proxyRequests as Req[]).find((r) => r.id === reqId)!.authorizationCode!;
    expect(code).toMatch(/^UM-/);
    expect(mine.notifications.some((x) => x.kind === "proxy_approved" && x.parcelId === id)).toBe(true);

    // Staff verify: approved collector's name only.
    const v = await staff.post("/staff/pickup/verify", { code: qr });
    expect(v.json.value.proxy).toMatchObject({ name: "Siti Aminah" });
    expect(JSON.stringify(v.json.value)).not.toContain(code);

    const confirm = (body: Record<string, unknown>) => staff.post("/staff/pickup/confirm", { code: qr, identityConfirmed: true, identityMethod: "authorized_proxy", ...body });
    expect((await confirm({ proxyName: "Siti Aminah", proxyAuthorizationRef: "UM-NOPE-0000" })).json.error?.message).toMatch(/approval code/);
    expect((await confirm({ proxyName: "Wrong Person", proxyAuthorizationRef: code })).json.error?.message).toMatch(/approved collector/);
    const done = await confirm({ proxyName: "Siti Aminah", proxyAuthorizationRef: code });
    expect(done.status).toBe(200);
    expect(done.json.value.record).toMatchObject({ identityMethod: "authorized_proxy", proxyName: "Siti Aminah" });

    // Permission consumed; the student's history shows it as collected.
    const after = (await student.get("/snapshot")).json.snapshot!;
    expect((after.proxyRequests as Req[]).find((r) => r.id === reqId)).toMatchObject({ status: "used" });
    expect(after.parcels.find((p) => p.id === id)!.status).toBe("collected");
    expect((await confirm({ proxyName: "Siti Aminah", proxyAuthorizationRef: code })).status).toBe(409);
  });

  it("approval and rejection emails are queued for the student", async () => {
    const staff = client(api.url);
    const student = client(api.url);
    await staff.login(STAFF);
    await student.login(AINA);
    const a = await readyForAina(staff, student);
    const ra = (await student.post("/student/proxy-requests", { parcelId: a.id, proxyName: "Approve Me", expiresAt: expires() })).json.value.request.id;
    await staff.post(`/staff/proxy-requests/${ra}/review`, { status: "approved" });
    const b = await readyForAina(staff, student);
    const rb = (await student.post("/student/proxy-requests", { parcelId: b.id, proxyName: "Reject Me", expiresAt: expires() })).json.value.request.id;
    expect((await staff.post(`/staff/proxy-requests/${rb}/review`, { status: "rejected" })).status).toBe(400); // reason required
    await staff.post(`/staff/proxy-requests/${rb}/review`, { status: "rejected", reason: "Please collect in person" });
    const outbox = (await staff.get("/staff/notifications/outbox")).json as unknown as { recipient: string; subject: string }[];
    expect(outbox.some((m) => m.recipient === AINA && /permission approved/.test(m.subject))).toBe(true);
    expect(outbox.some((m) => m.recipient === AINA && /not approved/.test(m.subject))).toBe(true);
    const student2 = (await student.get("/snapshot")).json.snapshot!;
    expect((student2.proxyRequests as (Req & { rejectionReason?: string })[]).find((r) => r.id === rb)?.rejectionReason).toBe("Please collect in person");
  });

  it("the student can cancel; a cancelled permission can't be used", async () => {
    const staff = client(api.url);
    const student = client(api.url);
    const other = client(api.url);
    await staff.login(STAFF);
    await student.login(AINA);
    await other.login(HAZIQ);
    const { id, qr } = await readyForAina(staff, student);
    const reqId = (await student.post("/student/proxy-requests", { parcelId: id, proxyName: "Cancel Me", expiresAt: expires() })).json.value.request.id;
    await staff.post(`/staff/proxy-requests/${reqId}/review`, { status: "approved" });
    const code = ((await student.get("/snapshot")).json.snapshot!.proxyRequests as Req[]).find((r) => r.id === reqId)!.authorizationCode!;
    expect((await other.post(`/student/proxy-requests/${reqId}/cancel`)).status).toBe(404); // not theirs
    expect((await student.post(`/student/proxy-requests/${reqId}/cancel`)).status).toBe(200);
    const r = await staff.post("/staff/pickup/confirm", { code: qr, identityConfirmed: true, identityMethod: "authorized_proxy", proxyName: "Cancel Me", proxyAuthorizationRef: code });
    expect(r.json.error?.message).toMatch(/no approved, unexpired collection permission/);
  });

  it("concurrent proxy handovers: exactly one succeeds", async () => {
    const staff = client(api.url);
    const staff2 = client(api.url);
    const student = client(api.url);
    await staff.login(STAFF);
    await staff2.login(STAFF);
    await student.login(AINA);
    const { id, qr } = await readyForAina(staff, student);
    const reqId = (await student.post("/student/proxy-requests", { parcelId: id, proxyName: "Race Collector", expiresAt: expires() })).json.value.request.id;
    await staff.post(`/staff/proxy-requests/${reqId}/review`, { status: "approved" });
    const code = ((await student.get("/snapshot")).json.snapshot!.proxyRequests as Req[]).find((r) => r.id === reqId)!.authorizationCode!;
    const body = { code: qr, identityConfirmed: true, identityMethod: "authorized_proxy", proxyName: "Race Collector", proxyAuthorizationRef: code };
    const results = await Promise.all([staff.post("/staff/pickup/confirm", body), staff2.post("/staff/pickup/confirm", body), staff.post("/staff/pickup/confirm", body), staff2.post("/staff/pickup/confirm", body)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const audit = (await staff.get(`/staff/audit?parcelId=${id}`)).json as unknown as { action: string }[];
    expect(audit.filter((a) => a.action === "proxy.used")).toHaveLength(1);
    expect(audit.filter((a) => a.action === "pickup.collected")).toHaveLength(1);
  });
});

describe("paged history (collections and activity)", () => {
  type PageJson = { items: { event?: { parcelId?: string; at: string }; record?: { parcelId: string } }[]; total: number; page: number; pageSize: number; pageCount: number };

  it("pages activity newest first with metadata, and filters on the server", async () => {
    const staff = client(api.url);
    await staff.login(STAFF);
    const p1 = (await staff.get("/staff/activity?page=1&pageSize=5")).json as unknown as PageJson;
    expect(p1).toMatchObject({ page: 1, pageSize: 5 });
    expect(p1.items.length).toBeLessThanOrEqual(5);
    expect(p1.pageCount).toBe(Math.max(1, Math.ceil(p1.total / 5)));
    const times = p1.items.map((r) => r.event!.at);
    expect([...times].sort().reverse()).toEqual(times);
    const reg = (await staff.get("/staff/activity?action=parcel.registered&pageSize=100")).json as unknown as { items: { event: { action: string } }[] };
    expect(reg.items.every((r) => r.event.action === "parcel.registered")).toBe(true);
  });

  it("never shows another centre's history — including the parcel audit endpoint", async () => {
    const staff = client(api.url);
    await staff.login(STAFF);
    // p-010 belongs to centre-melati; the signed-in officer works at centre-angsana.
    expect(((await staff.get("/staff/audit?parcelId=p-010")).json as unknown as unknown[]).length).toBe(0);
    const activity = (await staff.get("/staff/activity?pageSize=100")).json as unknown as PageJson;
    expect(activity.items.some((r) => r.event!.parcelId === "p-010")).toBe(false);
    const collections = (await staff.get("/staff/collections?pageSize=100")).json as unknown as PageJson;
    expect(collections.items.some((r) => r.record!.parcelId === "p-010")).toBe(false);
  });

  it("is staff-only and caps page size", async () => {
    const student = client(api.url);
    await student.login(AINA);
    expect((await student.get("/staff/collections")).status).toBe(403);
    const staff = client(api.url);
    await staff.login(STAFF);
    expect(((await staff.get("/staff/collections?pageSize=5000")).json as unknown as PageJson).pageSize).toBe(100);
  });
});

describe("first start and restart", () => {
  const read = (dbFile: string) => { const db = new DatabaseSync(dbFile, { readOnly: true }); const r = db.prepare("SELECT data, revision FROM app_state").get() as { data: string; revision: number }; db.close(); return r; };

  it("never changes an existing database, whatever its labels say", async () => {
    const s1 = await startServer(4614);
    const dbFile = join(s1.dir, "db.sqlite");
    s1.proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    const db = new DatabaseSync(dbFile);
    const data = JSON.parse(read(dbFile).data);
    data.centres[0].name = "Name typed by an operator";
    db.prepare("UPDATE app_state SET data = ? WHERE id = 1").run(JSON.stringify(data));
    db.close();
    const before = read(dbFile);
    // An existing database also starts in production mode without the demonstration switch.
    const s2 = await startServer(4615, { UNIMAIL_DB: dbFile, NODE_ENV: "production", UNIMAIL_WEB_URL: "https://parcels.example.org" });
    s2.proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    expect(read(dbFile)).toEqual(before);
  }, 60_000);

  it("refuses to fill an empty database with demonstration accounts in production unless asked", () => {
    const start = (env: Record<string, string>) => {
      const dir = mkdtempSync(join(tmpdir(), "unimail-prod-"));
      const r = spawnSync(process.execPath, [join(process.cwd(), "backend/dist/backend/src/main.js")], { env: { ...process.env, NODE_ENV: "production", API_PORT: "4616", API_HOST: "127.0.0.1", UNIMAIL_DB: join(dir, "db.sqlite"), UNIMAIL_WEB_URL: "https://parcels.example.org", ...env }, encoding: "utf8", timeout: 8000 });
      return { code: r.status, output: r.stderr + r.stdout };
    };
    const plain = start({ UNIMAIL_SEED_PASSWORD: "a-long-password-of-my-own" });
    expect(plain.code).toBe(1);
    expect(plain.output).toMatch(/UNIMAIL_ALLOW_DEMO_DATA/);
    const known = start({ UNIMAIL_ALLOW_DEMO_DATA: "true", UNIMAIL_SEED_PASSWORD: "UniMail-Test-2026!" });
    expect(known.code).toBe(1);
    expect(known.output).toMatch(/password of your own/);
    expect(known.output).not.toContain("UniMail-Test-2026!");
  }, 60_000);
});

describe("expiry", () => {
  it("expired QR codes are rejected and the student can refresh them", async () => {
    const short = await startServer(4611, { UNIMAIL_QR_TTL_MINUTES: "0.005" }); // 300 ms
    const staff = client(short.url);
    const student = client(short.url);
    await staff.login(STAFF);
    await student.login(AINA);
    await staff.post("/staff/parcels/p-001/ready", { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true });
    const old = (await student.get("/snapshot")).json.snapshot!.credentials.find((c) => c.parcelId === "p-001" && !c.revokedAt)!;
    await new Promise((r) => setTimeout(r, 400));
    const expired = await staff.post("/staff/pickup/verify", { code: old.code });
    expect(expired.status).toBe(410);
    expect(expired.json.error?.code).toBe("CREDENTIAL_EXPIRED");

    const refreshed = await student.post("/student/parcels/p-001/credential");
    expect(refreshed.status).toBe(200);
    const fresh = refreshed.json.value.credential;
    expect(fresh.code).not.toBe(old.code);
    expect((await staff.post("/staff/pickup/verify", { code: fresh.code })).status).toBe(200);

    // A student cannot refresh someone else's parcel
    expect((await student.post("/student/parcels/p-004/credential")).status).toBe(404);
  }, 20_000);

  it("expired sessions return SESSION_EXPIRED", async () => {
    const short = await startServer(4612, { UNIMAIL_SESSION_TTL_MINUTES: "0.005" });
    const c = client(short.url);
    await c.login(STAFF);
    expect((await c.get("/auth/me")).status).toBe(200);
    await new Promise((r) => setTimeout(r, 400));
    const r = await c.get("/auth/me");
    expect(r.status).toBe(401);
    expect(r.json.error?.code).toBe("SESSION_EXPIRED");
  }, 20_000);
});

describe("integrations (fake providers)", () => {
  const IDP = "http://127.0.0.1:4630";
  const received: { auth?: string; idem?: string; body: Record<string, unknown> }[] = [];
  let failEmails = 0;
  const idp = startSyntheticIdp(4631, { id: "unimail", secret: "s3cret" });
  const fake = createServer((req, res) => {
    const url = new URL(req.url ?? "/", IDP);
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === "/emails") {
        if (failEmails > 0) {
          failEmails--;
          return json(503, { error: "provider down" });
        }
        received.push({ auth: req.headers.authorization, idem: req.headers["idempotency-key"] as string, body: JSON.parse(raw) });
        return json(200, { id: "re_1" });
      }
      json(404, {});
    });
  });
  let s: Server;

  beforeAll(async () => {
    await new Promise<void>((r) => fake.listen(4630, "127.0.0.1", r));
    await idp.listen();
    s = await startServer(4613, {
      UNIMAIL_OIDC_ENABLED: "true",
      UNIMAIL_OIDC_ISSUER: idp.issuer,
      UNIMAIL_OIDC_CLIENT_ID: "unimail",
      UNIMAIL_OIDC_CLIENT_SECRET: "s3cret",
      UNIMAIL_OIDC_REDIRECT_URI: "http://127.0.0.1:4613/api/auth/sso/callback",
      UNIMAIL_WEB_URL: "http://web.test",
      UNIMAIL_MAIL_TRANSPORT: "",
      RESEND_API_KEY: "re_test",
      UNIMAIL_RESEND_URL: `${IDP}/emails`,
    });
  }, 30_000);
  afterAll(async () => {
    fake.close();
    await idp.close();
  });

  async function ssoLogin(next = "/student") {
    const start = await fetch(`${s.url}/auth/sso/start?next=${encodeURIComponent(next)}`, { redirect: "manual" });
    const authorize = await fetch(start.headers.get("location")!, { redirect: "manual" });
    const callback = await fetch(authorize.headers.get("location")!, { redirect: "manual" });
    lastCookies = callback.headers.getSetCookie();
    return new URL(callback.headers.get("location")!);
  }
  let lastCookies: string[] = [];

  it("signs a linked student in through OIDC (PKCE, state, nonce, signed ID token)", async () => {
    expect((await (await fetch(`${s.url}/auth/sso/config`)).json()).enabled).toBe(true);
    // Identities are linked explicitly by an authorised administrator — never by matching email.
    const admin = client(s.url);
    await admin.login("admin@campus.example");
    const accounts = (await admin.get("/admin/identity/accounts")).json.value as { id: string; email: string }[];
    const aina = accounts.find((a) => a.email === AINA)!;
    expect((await admin.post("/admin/identity/links", { accountId: aina.id, issuer: idp.issuer, subject: "synthetic-aina", verification: "Matched against synthetic enrolment fixture" })).status).toBe(201);
    idp.set({ subject: "synthetic-aina", email: AINA });
    const landing = await ssoLogin("/student");
    expect(landing.origin + landing.pathname).toBe("http://web.test/login/sso");
    const frag = new URLSearchParams(landing.hash.slice(1));
    expect(frag.get("next")).toBe("/student");
    // The session is delivered only as an HttpOnly cookie, never in the URL.
    expect(frag.get("token")).toBeNull();
    const session = lastCookies.find((c) => c.startsWith("unimail_session="))!;
    expect(session).toMatch(/HttpOnly/i);
    const me = await fetch(`${s.url}/auth/me`, { headers: { cookie: session.split(";")[0] } });
    expect(await me.json()).toMatchObject({ role: "student", subjectId: "stu-aina" });
  });

  it("rejects unlinked identities even when the email matches an account, and replayed state", async () => {
    // Same email as an existing account, different (unlinked) subject: no automatic linking.
    idp.set({ subject: "someone-else", email: HAZIQ });
    const landing = await ssoLogin();
    expect(landing.pathname).toBe("/login");
    expect(landing.searchParams.get("error")).toMatch(/isn't registered/);
    const replay = await fetch(`${s.url}/auth/sso/callback?code=abc&state=bogus`, { redirect: "manual" });
    expect(new URL(replay.headers.get("location")!).searchParams.get("error")).toMatch(/expired|already used/);
  });

  it("a failed send is recorded and retried later with backoff, not hammered", async () => {
    const staff = client(s.url);
    await staff.login(STAFF);
    failEmails = 1;
    await staff.post("/staff/parcels/p-006/ready", { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true });
    type Row = { recipient: string; status: string; attempts: number; lastError: string | null; nextAttemptAt: string | null; subject: string };
    const row = async () => ((await staff.get("/staff/notifications/outbox")).json as unknown as Row[]).find((m) => m.subject.includes("ready") && m.recipient.startsWith("2021998877"))!;
    await expect.poll(async () => (await row())?.attempts, { timeout: 5000 }).toBe(1);
    const first = await row();
    expect(first).toMatchObject({ status: "pending", lastError: expect.stringContaining("503") });
    expect(Date.parse(first.nextAttemptAt!) - Date.now()).toBeGreaterThan(50_000); // ~1 minute away
    await new Promise((r) => setTimeout(r, 1000)); // worker runs every 100 ms here
    expect((await row()).attempts).toBe(1);
  });

  it("delivers notification emails through Resend with an idempotency key", async () => {
    const staff = client(s.url);
    await staff.login(STAFF);
    await staff.post("/staff/parcels/p-001/ready", { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true });
    await expect.poll(() => received.length, { timeout: 5000 }).toBeGreaterThan(0);
    expect(received[0]).toMatchObject({ auth: "Bearer re_test", body: { to: [AINA], subject: expect.stringContaining("ready for collection") } });
    expect(received[0].idem).toBeTruthy();
  });

  it("health reports database status", async () => {
    expect(await (await fetch(`${s.url}/health`)).json()).toMatchObject({ ok: true, db: true });
  });
});

describe("sign-in options and label matching (SQLite runtime)", () => {
  it("offers password sign-in, so the login page has something to show", async () => {
    const server = await startServer(4197);
    const r = await client(server.url).get("/auth/methods");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ otp: false, passkeys: false, google: false, sso: false, legacyPassword: true });
  });

  it("matches label details for staff only; a name alone is never verified", async () => {
    const server = servers.at(-1)!;
    const staff = client(server.url);
    const ask = async (body: unknown) => (await staff.post("/staff/recipients/resolve", body)).json.value.match;
    expect((await staff.post("/staff/recipients/resolve", { studentId: "2023456789" })).status).toBe(401);
    await staff.login(STAFF);
    const name = "Nur Aina Sofea binti Azman";
    expect(await ask({ labelName: name, studentId: "2023456789" })).toMatchObject({ status: "verified", student: { id: "stu-aina" }, evidence: { method: "student_id_on_label" } });
    expect(await ask({ labelName: name })).toMatchObject({ status: "likely", reason: "unique_name" });
    expect(await ask({ labelName: "Someone Else", studentId: "2023456789" })).toMatchObject({ status: "conflict", reason: "name_conflict" });
    expect(await ask({ studentId: "0000000000" })).toMatchObject({ status: "unknown" });

    const student = client(server.url);
    await student.login(AINA);
    expect((await student.post("/staff/recipients/resolve", { labelName: name })).status).toBe(403);
  });
});
