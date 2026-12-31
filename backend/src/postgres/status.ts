import type { PostgresConnection } from "./connection";

type Db = Pick<PostgresConnection, "query">;

/** The worker writes one every minute; a monitor can tell a stuck worker from an idle one. */
export const beat = (db: Db, ok = true, detail: string | null = null) =>
  db.query(`INSERT INTO worker_heartbeats (name,at,ok,detail) VALUES ('mail-worker',now(),$1,$2) ON CONFLICT (name) DO UPDATE SET at=now(),ok=EXCLUDED.ok,detail=EXCLUDED.detail`, [ok, detail]);

export const WORKER_SILENT_SECONDS = 180;

export async function workerAlive(db: Db): Promise<boolean> {
  return !!(await db.query(`SELECT 1 FROM worker_heartbeats WHERE name='mail-worker' AND at > now() - make_interval(secs => $1)`, [WORKER_SILENT_SECONDS])).rows[0];
}

export interface Status { problems: string[]; facts: Record<string, string | number> }

/** Numbers only: safe to paste into a public issue. */
export async function installationStatus(db: Db): Promise<Status> {
  const r = (await db.query<Record<string, any>>(`SELECT
    current_setting('server_version') AS version, pg_size_pretty(pg_database_size(current_database())) AS size,
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database()) AS connections, current_setting('max_connections')::int AS max_connections,
    (SELECT count(*)::int FROM parcels WHERE status NOT IN ('collected','returned')) AS open_parcels, (SELECT count(*)::int FROM parcels) AS parcels,
    (SELECT count(*)::int FROM users WHERE status='active') AS people,
    (SELECT count(*)::int FROM email_outbox WHERE status IN ('pending','leased')) AS waiting,
    (SELECT coalesce(extract(epoch FROM now()-min(created_at)),0)::int FROM email_outbox WHERE status IN ('pending','leased') AND attempts=0) AS waiting_seconds,
    (SELECT count(*)::int FROM email_outbox WHERE status='failed' AND created_at>now()-interval '1 day') AS failed,
    (SELECT extract(epoch FROM now()-at)::int FROM worker_heartbeats WHERE name='mail-worker') AS worker_seconds`)).rows[0];
  const problems: string[] = [];
  if (r.worker_seconds === null) problems.push("The worker has never reported. Is it running?");
  else if (r.worker_seconds > WORKER_SILENT_SECONDS) problems.push(`The worker last reported ${Math.round(r.worker_seconds / 60)} minutes ago.`);
  if (r.waiting_seconds > 900) problems.push(`Email has been waiting for ${Math.round(r.waiting_seconds / 60)} minutes.`);
  if (r.failed > 0) problems.push(`${r.failed} email(s) could not be delivered in the last day.`);
  if (r.connections > r.max_connections * 0.8) problems.push(`${r.connections} of ${r.max_connections} database connections are in use.`);
  return { problems, facts: { PostgreSQL: r.version, "Database size": r.size, Connections: `${r.connections} of ${r.max_connections}`, "Open parcels": r.open_parcels, "All parcels": r.parcels, "Active people": r.people, "Email waiting": r.waiting, "Email failed (24 h)": r.failed, "Worker last seen": r.worker_seconds === null ? "never" : `${r.worker_seconds} s ago` } };
}
