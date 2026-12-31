import { spawnSync } from "node:child_process";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { exportPostgresSql } from "./export-postgres-sql";
import { readAndValidateSqlite } from "./validate-sqlite";

function safeTarget(url: string) {
  const parsed = new URL(url);
  const allowed = process.env.UNIMAIL_POSTGRES_ALLOW_LOCAL === "true" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  if (!allowed || !parsed.pathname || parsed.pathname === "/") throw new Error("Refusing import: require a named localhost PostgreSQL database and UNIMAIL_POSTGRES_ALLOW_LOCAL=true");
}

/** Transactional import through psql; SQLite is read-only and the target is local disposable PostgreSQL only. */
export function importSqliteToPostgres(sqlitePath: string, databaseUrl: string) {
  safeTarget(databaseUrl);
  const { data, auth, report } = readAndValidateSqlite(sqlitePath);
  if (!report.valid) throw new Error(`Reconciliation failed: ${report.errors.join("; ")}`);
  const file = `/tmp/unimail-import-${randomUUID()}.sql`;
  try {
    writeFileSync(file, exportPostgresSql(data, auth), { flag: "wx", mode: 0o600 });
    const result = spawnSync("psql", [databaseUrl, "-v", "ON_ERROR_STOP=1", "-f", file], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`PostgreSQL import failed (${result.status ?? "signal"})`);
    return report;
  } finally { if (existsSync(file)) unlinkSync(file); }
}

if (process.argv[1]?.endsWith("import-postgres.js")) {
  const sqlitePath = process.argv[2];
  const databaseUrl = process.env.POSTGRES_MIGRATION_URL;
  if (!sqlitePath || !databaseUrl) throw new Error("Usage: POSTGRES_MIGRATION_URL=postgresql://localhost/db UNIMAIL_POSTGRES_ALLOW_LOCAL=true import-postgres.js SQLITE_PATH");
  const report = importSqliteToPostgres(sqlitePath, databaseUrl);
  process.stdout.write(JSON.stringify({ imported: true, counts: report.counts }) + "\n");
}
