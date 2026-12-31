# Watching over an installation

## Is it healthy?

```bash
docker compose ps                              # every service should be "healthy"
docker compose run --rm manage status
```

`status` shows the database size, connections, open parcels, waiting and failed email and when the worker last reported. It ends with what needs attention, and with exit code 1 if something does. For an alert, run it from cron on the server:

```
*/15 * * * * cd /srv/mail2go && docker compose run --rm manage status > /tmp/mail2go-status 2>&1 || mail -s "Mail2Go needs attention" you@example.org < /tmp/mail2go-status
```

From another computer, check `https://parcels.example.org/api/health` with any uptime monitor. It answers 200 only when the API reaches its database.

| Service | Becomes unhealthy when |
| --- | --- |
| `api` | It cannot reach the database |
| `worker` | It has not reported for 3 minutes |
| `backup` | The newest backup is more than 26 hours old |
| `offsite` | The last copy is more than 26 hours old |

Docker shows an unhealthy service but does not restart it by itself, nor tell anyone.

## Logs

`docker compose logs --since 1h api worker`. Docker keeps logs without a limit by default. Set one in `/etc/docker/daemon.json`:

```json
{ "log-driver": "local", "log-opts": { "max-size": "20m", "max-file": "5" } }
```

## PostgreSQL

The defaults of PostgreSQL suit a single organisation. Look at the size and the slowest tables now and then:

```bash
docker compose exec db psql -U mail2go_owner -d mail2go -c "SELECT relname, n_live_tup, pg_size_pretty(pg_total_relation_size(relid)) FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 10"
docker compose exec db psql -U mail2go_owner -d mail2go -c "SELECT pid, state, now()-query_start AS running, left(query,60) FROM pg_stat_activity WHERE datname='mail2go' AND state<>'idle'"
```

Growth comes from parcels, notifications and the audit log. [Retention periods](DATA_RETENTION.md) keep it in check. PostgreSQL reuses the space of deleted records, but its files do not shrink.

Keep at least three times the size of the database free on disk. PostgreSQL stops when the disk is full.

## Limits to know about

What is untested or missing is in [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

- **One of everything.** There is one database and one API. If the computer is down, so is Mail2Go. There is no replication or automatic failover, and an update means a short interruption.
- **You can lose up to a day.** Backups are daily, without a continuous archive of changes. Make an extra one before anything risky, or run `backup.sh once` more often from cron.
- **Connections.** The API and the worker each use up to 10. PostgreSQL allows 100.
- **Size.** When staff sign in, and when something changes, their browser receives every parcel of their collection points, old ones included. Measured on a laptop with made-up data at one collection point:

  | Parcels kept | Sent to the browser | Time in the API |
  | --- | --- | --- |
  | 1,000 | 0.5 MB | 0.03 s |
  | 10,000 | 5 MB | 0.08 s |
  | 50,000 | 27 MB | 0.4 s |

  The API used 340 MB of memory at the last step. Beyond about 10,000 parcels at one collection point, expect slow staff pages on phones and weak connections: set a retention period. Other lists are sent in pages and stay fast. Many people working at once has not been measured.
- **No metrics endpoint** for Prometheus or similar. `manage status` and the health checks are what there is.
- **Built-in alerts** (`UNIMAIL_ALERT_…`) belong to the SQLite runtime. With PostgreSQL use the checks above.
