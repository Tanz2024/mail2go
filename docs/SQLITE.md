# SQLite

SQLite is the trial database: one file, made-up data, no database server. **Use PostgreSQL for real parcels.** SQLite support may be removed in a later release.

`docker-compose.sqlite.yml` uses it, and so does `npm run api:start` when `UNIMAIL_RUNTIME_PROVIDER` is not set.

## Limits

- One API process only. The whole data set is held in memory and saved as one record, so it slows down as it grows.
- It starts with made-up people and parcels. In production it refuses to create them unless `UNIMAIL_ALLOW_DEMO_DATA=true` and a password of your own are set.
- There is no supported way to move its data to PostgreSQL. Start PostgreSQL with `manage setup`.
- The `manage` command does not work with it.

## What it does not have

These need PostgreSQL. The pages are hidden or show that nothing is available.

- Self-registration, choosing a building after registration, and staff access requests
- Sign-in codes, passkeys, Google sign-in, signed-in devices and account recovery
- Claims for parcels with an unclear label, delivery references and likely matches
- Switching between collection points
- Live updates between devices without reloading (pages refresh at intervals)

Some optional requests from the member pages return "not found" on SQLite. This is harmless.

## What only it has

These older parts have not been moved to PostgreSQL. Its menu does not show them.

- Operations dashboard with charts and CSV export
- Alert rules and the monitoring page
- The list for linking and deactivating accounts
- Handing over a parcel without a code, by exception

## Backups

```bash
UNIMAIL_BACKUP_KEY=$(openssl rand -base64 32) npm run api:backup -- create ./backups
```

Keep the key: without it the backup cannot be read. The tool can also `verify` and `restore`. A restore always writes a new file and never touches the database in use.
