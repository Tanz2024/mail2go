import { afterEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { createPostgresConnection, PostgresConnectionError, type PostgresTransactionContext, verifyPostgresSchema } from "../../backend/src/postgres/connection";
import { readRuntimePersistenceConfig } from "../../backend/src/persistence/runtime-config";

const deferred = <T>() => { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };

afterEach(() => vi.restoreAllMocks());

describe("PostgreSQL provider boundary", () => {
  it("keeps SQLite selected unless an explicitly authorized switch exists", () => {
    expect(readRuntimePersistenceConfig({ DATABASE_URL: "postgresql://example.invalid/db" })).toEqual({ provider: "sqlite" });
    expect(() => readRuntimePersistenceConfig({ UNIMAIL_RUNTIME_PROVIDER: "postgres" })).toThrow(/POSTGRES_RUNTIME_URL is required/);
    expect(readRuntimePersistenceConfig({ UNIMAIL_RUNTIME_PROVIDER: "postgres", POSTGRES_RUNTIME_URL: "postgresql://127.0.0.1/unimail_staging_test_boundary" })).toEqual({ provider: "postgres" });
    expect(() => readRuntimePersistenceConfig({ UNIMAIL_RUNTIME_PROVIDER: "mysql" })).toThrow(/must be sqlite or postgres/i);
  });

  it("rejects missing, non-PostgreSQL, and database-less URLs without exposing secrets", () => {
    expect(() => createPostgresConnection()).toThrow(PostgresConnectionError);
    expect(() => createPostgresConnection("file:./unimail.sqlite")).toThrow(/must use PostgreSQL/i);
    expect(() => createPostgresConnection("postgresql://user:secret@example.test/")).toThrow(/database name/i);
    try { createPostgresConnection("postgresql://user:secret@example.test/"); } catch (error) {
      expect(String(error)).not.toContain("secret");
    }
  });

  it("fails closed when the connected database is below the supported schema baseline", async () => {
    const pool = {
      connect: vi.fn(async () => ({ query: vi.fn(async () => undefined), release: vi.fn() })),
      query: vi.fn(async () => ({ rows: [{ table_name: "users" }] })),
      end: vi.fn(async () => undefined),
    };
    const connection = createPostgresConnection("postgresql://synthetic/unimail_test", { pool: pool as never });
    await connection.connect();
    await expect(verifyPostgresSchema(connection)).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
    await expect(verifyPostgresSchema(connection)).rejects.toThrow(/missing tables/);
    await connection.close();
  });

  it("rejects use before initialization and permits repeated shutdown", async () => {
    const connection = createPostgresConnection("postgresql://127.0.0.1:1/unimail_test");
    await expect(connection.query("SELECT 1")).rejects.toMatchObject({ code: "NOT_INITIALIZED" });
    await connection.close();
    await connection.close();
    expect(connection.initialized).toBe(false);
  });

  it("A: concurrent connect calls share one initialization", async () => {
    const gate = deferred<void>();
    const client = { query: vi.fn(async () => gate.promise), release: vi.fn() };
    const pool = { connect: vi.fn(async () => client), query: vi.fn(), end: vi.fn(async () => undefined) };
    const connection = createPostgresConnection("postgresql://synthetic/unimail_test", { pool: pool as never });
    const first = connection.connect(); const second = connection.connect();
    expect(pool.connect).toHaveBeenCalledTimes(1);
    gate.resolve(); await Promise.all([first, second]);
    expect(connection.initialized).toBe(true);
    await connection.close();
  });

  it("B: close during initialization prevents a usable pool surviving shutdown", async () => {
    const gate = deferred<void>();
    const client = { query: vi.fn(async () => gate.promise), release: vi.fn() };
    const pool = { connect: vi.fn(async () => client), query: vi.fn(), end: vi.fn(async () => undefined) };
    const connection = createPostgresConnection("postgresql://synthetic/unimail_test", { pool: pool as never });
    const connecting = connection.connect(); const closing = connection.close();
    expect(connection.initialized).toBe(false);
    gate.resolve();
    await Promise.all([connecting, closing]);
    expect(connection.initialized).toBe(false);
    expect(pool.end).toHaveBeenCalledTimes(1);
    await expect(connection.connect()).rejects.toMatchObject({ code: "ALREADY_CLOSED" });
  });

  it("C: concurrent close calls complete safely", async () => {
    const pool = { connect: vi.fn(), query: vi.fn(), end: vi.fn(async () => undefined) };
    const connection = createPostgresConnection("postgresql://synthetic/unimail_test", { pool: pool as never });
    await Promise.all([connection.close(), connection.close(), connection.close()]);
    expect(pool.end).toHaveBeenCalledTimes(1);
  });

  it("D: failed initialization is cleaned up and remains permanently closed", async () => {
    const pool = { connect: vi.fn(async () => { throw new Error("driver-secret"); }), query: vi.fn(), end: vi.fn(async () => undefined) };
    const connection = createPostgresConnection("postgresql://synthetic/unimail_test", { pool: pool as never });
    await expect(connection.connect()).rejects.toMatchObject({ code: "CONNECTION_FAILED" });
    await connection.close();
    expect(pool.end).toHaveBeenCalledTimes(1);
    await expect(connection.connect()).rejects.toMatchObject({ code: "ALREADY_CLOSED" });
  });

  it("does not expose driver causes after initialization failure", async () => {
    const connection = createPostgresConnection("postgresql://user:synthetic-secret@127.0.0.1:1/unimail_test");
    await expect(connection.connect()).rejects.toSatisfy((error: unknown) => {
      const serialized = JSON.stringify(error);
      return !String(error).includes("synthetic-secret") && !serialized.includes("synthetic-secret") && !(error as { cause?: unknown }).cause;
    });
  });

  it.skipIf(!process.env.POSTGRES_PROVIDER_TEST_URL)("commits and rolls back synthetic transaction work", async () => {
    const connection = createPostgresConnection(process.env.POSTGRES_PROVIDER_TEST_URL);
    await connection.connect();
    await connection.query("CREATE TABLE provider_boundary_probe (id integer PRIMARY KEY, value text)");
    try {
      let committedContext!: PostgresTransactionContext;
      await connection.transaction(async (context) => { committedContext = context; await context.query("INSERT INTO provider_boundary_probe VALUES ($1, $2)", [1, "committed"]); });
      await expect(committedContext.query("SELECT 1")).rejects.toMatchObject({ code: "TRANSACTION_FAILED" });
      let failedContext!: PostgresTransactionContext;
      await expect(connection.transaction(async (client) => {
        failedContext = client;
        await client.query("INSERT INTO provider_boundary_probe VALUES ($1, $2)", [2, "rolled-back"]);
        throw new Error("synthetic transaction failure");
      })).rejects.toThrow("synthetic transaction failure");
      await expect(failedContext.query("SELECT 1")).rejects.toMatchObject({ code: "TRANSACTION_FAILED" });
      await expect(connection.transaction(async (context) => {
        void context.query("SELECT pg_sleep(0.05)");
      })).rejects.toMatchObject({ code: "DETACHED_TRANSACTION" });
      const result = await connection.query<{ id: number }>("SELECT id FROM provider_boundary_probe ORDER BY id");
      expect(result.rows.map((row) => row.id)).toEqual([1]);
    } finally {
      await connection.query("DROP TABLE provider_boundary_probe");
      await connection.close();
    }
  });

  it.skipIf(!process.env.POSTGRES_PROVIDER_TEST_URL)("coordinates concurrent initialization and shutdown", async () => {
    const connection = createPostgresConnection(process.env.POSTGRES_PROVIDER_TEST_URL);
    await Promise.all([connection.connect(), connection.connect()]);
    expect(connection.initialized).toBe(true);
    await Promise.all([connection.close(), connection.close()]);
    expect(connection.initialized).toBe(false);
    await expect(connection.connect()).rejects.toMatchObject({ code: "ALREADY_CLOSED" });
  });

  it("waits for an active transaction before shutdown and rejects new work", async () => {
    const callbackGate = deferred<void>();
    const events: string[] = [];
    const client = { query: vi.fn(async (sql: string) => { events.push(sql); }), release: vi.fn() };
    vi.spyOn(Pool.prototype, "connect").mockResolvedValue(client as never);
    vi.spyOn(Pool.prototype, "end").mockImplementation(async () => { events.push("pool.end"); });
    const connection = createPostgresConnection("postgresql://synthetic/unimail_test");
    await connection.connect();
    const transaction = connection.transaction(async () => { await callbackGate.promise; });
    await Promise.resolve();
    const closing = connection.close();
    await expect(connection.query("SELECT 1")).rejects.toMatchObject({ code: "ALREADY_CLOSED" });
    await expect(connection.transaction(async () => undefined)).rejects.toMatchObject({ code: "ALREADY_CLOSED" });
    expect(events).not.toContain("pool.end");
    callbackGate.resolve();
    await transaction;
    await closing;
    expect(events.at(-1)).toBe("pool.end");
    expect(client.release).toHaveBeenCalled();
  });

  it("disposes a client when detached work exceeds the transaction timeout", async () => {
    vi.stubEnv("UNIMAIL_POSTGRES_TRANSACTION_TIMEOUT_MS", "10");
    const client = { query: vi.fn((sql: string) => sql === "SELECT 1" || sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" ? Promise.resolve(undefined) : new Promise(() => undefined)), release: vi.fn() };
    vi.spyOn(Pool.prototype, "connect").mockResolvedValue(client as never);
    vi.spyOn(Pool.prototype, "end").mockResolvedValue(undefined);
    const connection = createPostgresConnection("postgresql://synthetic/unimail_test");
    await connection.connect();
    await expect(connection.transaction(async (context) => { void context.query("SELECT pending"); })).rejects.toMatchObject({ code: "TRANSACTION_FAILED" });
    expect(client.release).toHaveBeenCalledWith(expect.any(Error));
    await connection.close();
  });

  it("I: converts actual driver initialization and shutdown failures without diagnostics", async () => {
    const secret = "driver-secret-message";
    const driver = Object.assign(new Error(secret), {
      stack: `${secret}\n at driver`,
      cause: { password: secret, nested: [{ diagnostics: secret }] },
      routine: secret, detail: secret, connectionParameters: { password: secret, host: secret },
    });
    const pool = { connect: vi.fn(async () => { throw driver; }), query: vi.fn(), end: vi.fn(async () => undefined) };
    const connection = createPostgresConnection("postgresql://synthetic/unimail_test", { pool: pool as never });
    const error = await connection.connect().catch((value) => value);
    const visible = [String(error), JSON.stringify(error), JSON.stringify(error), (error as Error).stack ?? ""].join("\n");
    expect(visible).not.toContain(secret);
    expect((error as { cause?: unknown }).cause).toBeUndefined();

    const shutdownDriver = Object.assign(new Error(secret), { cause: { nested: secret } });
    const shutdownPool = { connect: vi.fn(async () => ({ query: vi.fn(async () => undefined), release: vi.fn() })), query: vi.fn(), end: vi.fn(async () => { throw shutdownDriver; }) };
    const shutdown = createPostgresConnection("postgresql://synthetic/unimail_test", { pool: shutdownPool as never });
    await shutdown.connect();
    const shutdownError = await shutdown.close().catch((value) => value);
    expect(String(shutdownError)).not.toContain(secret);
    expect(shutdown.initialized).toBe(false);
  });
});
