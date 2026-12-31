import { Pool, type PoolClient, type PoolConfig, type QueryResultRow } from "pg";
import { PersistenceError } from "../persistence/provider";

export class PostgresConnectionError extends PersistenceError {
  constructor(code: "INVALID_CONFIGURATION" | "CONNECTION_FAILED" | "NOT_INITIALIZED" | "ALREADY_CLOSED" | "TRANSACTION_FAILED" | "DETACHED_TRANSACTION", message: string) {
    super(code, message); this.name = "PostgresConnectionError";
  }
}

export interface PostgresTransactionContext {
  readonly provider: "postgres";
  query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

export interface PostgresConnection {
  readonly initialized: boolean;
  connect(): Promise<void>;
  query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
  transaction<T>(fn: (context: PostgresTransactionContext) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/**
 * Validate the minimum schema needed by the supported PostgreSQL integration
 * slice.  Startup must fail closed when a database is reachable but has not
 * been migrated; accepting a partially initialised database is worse than a
 * clear startup error.
 */
/**
 * Core tables plus every table introduced by the current supported runtime,
 * including the 0012 passwordless eligibility/OTP tables.  A release must
 * not start against an older database and fail later when /auth/methods is
 * requested.
 */
const REQUIRED_TABLES = [
  "users", "parcels", "pickup_credentials", "sessions", "audit_events",
  "oidc_pending_logins", "email_verifications", "staff_access_requests",
  "parcel_reminders", "webauthn_credentials", "account_recovery_requests",
  "eligible_identities", "eligibility_imports", "otp_challenges",
  "otp_request_events", "otp_lockouts",
];

export async function verifyPostgresSchema(connection: PostgresConnection): Promise<void> {
  const result = await connection.query<{ table_name: string }>(
    `SELECT table_name
       FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = ANY($1::text[])
      ORDER BY table_name`,
    [REQUIRED_TABLES],
  );
  const found = new Set(result.rows.map((row) => row.table_name));
  const required = REQUIRED_TABLES;
  const missing = required.filter((table) => !found.has(table));
  if (missing.length) {
    throw new PostgresConnectionError("INVALID_CONFIGURATION", `PostgreSQL schema is not at the supported baseline; missing tables: ${missing.join(", ")}.`);
  }
}

type PoolLike = Pick<Pool, "connect" | "query" | "end">;

export interface PostgresConnectionOptions { pool?: PoolLike; }

type State = "new" | "initializing" | "ready" | "closing" | "closed";

const publicInfrastructureError = (code: "CONNECTION_FAILED" | "TRANSACTION_FAILED", error: unknown) =>
  error instanceof PostgresConnectionError ? error : new PostgresConnectionError(code, code === "CONNECTION_FAILED" ? "PostgreSQL connection failed." : "PostgreSQL operation failed.");

export function createPostgresConnection(url = process.env.POSTGRES_RUNTIME_URL, options: PostgresConnectionOptions = {}): PostgresConnection {
  if (!url) throw new PostgresConnectionError("INVALID_CONFIGURATION", "POSTGRES_RUNTIME_URL is required; refusing implicit database selection.");
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new PostgresConnectionError("INVALID_CONFIGURATION", "POSTGRES_RUNTIME_URL is invalid."); }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") throw new PostgresConnectionError("INVALID_CONFIGURATION", "POSTGRES_RUNTIME_URL must use PostgreSQL.");
  if (!parsed.hostname || parsed.pathname === "/") throw new PostgresConnectionError("INVALID_CONFIGURATION", "POSTGRES_RUNTIME_URL must include a database name.");
  const config: PoolConfig = { connectionString: url, max: 10, application_name: "unimail-postgres-readonly" };
  const pool: PoolLike = options.pool ?? new Pool(config);
  let state: State = "new";
  let initializing: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let activeTransactions = 0;
  let transactionSettled: Promise<void> = Promise.resolve();
  let settleTransactions: (() => void) | undefined;
  const operationTimeoutMs = Number(process.env.UNIMAIL_POSTGRES_TRANSACTION_TIMEOUT_MS ?? 30_000);
  const requireReady = () => {
    if (state === "closed" || state === "closing") throw new PostgresConnectionError("ALREADY_CLOSED", "PostgreSQL connection is closed or shutting down.");
    if (state !== "ready") throw new PostgresConnectionError("NOT_INITIALIZED", "PostgreSQL connection is not initialized.");
  };
  const closePool = async () => {
    if (state === "closed") return;
    state = "closing";
    if (activeTransactions) await transactionSettled;
    try { await pool.end(); } catch (error) { throw publicInfrastructureError("CONNECTION_FAILED", error); } finally { state = "closed"; }
  };
  return {
    get initialized() { return state === "ready"; },
    async connect() {
      if (state === "closed" || state === "closing") throw new PostgresConnectionError("ALREADY_CLOSED", "PostgreSQL connection is closed.");
      if (state === "ready") return;
      if (initializing) return initializing;
      state = "initializing";
      initializing = (async () => {
        try {
          const client = await pool.connect();
          try { await client.query("SELECT 1"); } finally { client.release(); }
          if ((state as State) === "closing") { await closePool(); return; }
          state = "ready";
        } catch (error) {
          await pool.end().catch(() => undefined);
          state = "closed";
          throw publicInfrastructureError("CONNECTION_FAILED", error);
        } finally { initializing = undefined; }
      })();
      return initializing;
    },
    async query<T extends QueryResultRow = QueryResultRow>(text: string, values: unknown[] = []) { requireReady(); return pool.query<T>(text, values); },
    async transaction<T>(fn: (context: PostgresTransactionContext) => Promise<T>) {
      requireReady();
      activeTransactions += 1;
      if (activeTransactions === 1) transactionSettled = new Promise<void>((resolve) => { settleTransactions = resolve; });
      let client: PoolClient;
      try { client = await pool.connect(); } catch (error) {
        activeTransactions -= 1;
        if (!activeTransactions) { settleTransactions?.(); settleTransactions = undefined; }
        throw publicInfrastructureError("TRANSACTION_FAILED", error);
      }
      let open = true;
      let released = false;
      const context: PostgresTransactionContext = {
        provider: "postgres",
        query: async <R extends QueryResultRow = QueryResultRow>(text: string, values: unknown[] = []) => {
          if (!open || state === "closing" || state === "closed") throw new PostgresConnectionError("TRANSACTION_FAILED", "PostgreSQL transaction context is closed.");
          const operation = client.query<R>(text, values);
          // A caller may intentionally detach this promise. Attach a rejection
          // handler so driver failures cannot become process-level unhandled
          // rejections; the original promise still rejects for awaited callers.
          operation.catch(() => undefined);
          operations.add(operation);
          operation.finally(() => operations.delete(operation)).catch(() => undefined);
          return operation;
        },
      };
      const operations = new Set<Promise<unknown>>();
      const settleOutstanding = async () => {
        if (!operations.size) return false;
        const pending = [...operations];
        const settled = Promise.allSettled(pending);
        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([settled, new Promise<void>((resolve) => { timer = setTimeout(() => { timedOut = true; resolve(); }, operationTimeoutMs); })]);
        if (timer) clearTimeout(timer);
        if (timedOut) { client.release(new Error("transaction operation timeout")); released = true; open = false; throw new PostgresConnectionError("TRANSACTION_FAILED", "PostgreSQL transaction operation timed out."); }
        return true;
      };
      try {
        await client.query("BEGIN");
        const value = await fn(context);
        const detached = await settleOutstanding();
        if (detached) { await client.query("ROLLBACK"); open = false; throw new PostgresConnectionError("DETACHED_TRANSACTION", "PostgreSQL transaction rejected detached work."); }
        await client.query("COMMIT");
        open = false;
        return value;
      } catch (error) {
        if (open) await client.query("ROLLBACK").catch(() => undefined);
        open = false;
        throw error;
      } finally {
        open = false; if (!released) client.release(); activeTransactions -= 1;
        if (!activeTransactions) { settleTransactions?.(); settleTransactions = undefined; }
      }
    },
    async close() {
      if (closing) return closing;
      if (state === "closed") return;
      closing = (async () => {
        if (state === "new" || state === "initializing" || state === "ready") state = "closing";
        if (initializing) await initializing.catch(() => undefined);
        await closePool();
      })();
      return closing;
    },
  };
}
