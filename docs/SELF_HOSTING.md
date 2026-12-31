# Self-hosting

The recommended set-up is Docker Compose with PostgreSQL. It runs these services:

| Service | What it does | Reachable from |
| --- | --- | --- |
| `web` | Web pages; forwards `/api` to the API | This computer, port 3000 |
| `api` | All rules and data access | Only `web` |
| `worker` | Sends queued email and reminders | Nothing connects to it |
| `db` | PostgreSQL 18 | Only the other services; no internet access |
| `migrate` | Creates or updates the tables, then stops | – |
| `backup` | Daily database backup | – |
| `offsite` | Optional encrypted copy of it in another place | – |

The API and worker use a database role that can read and write data but cannot change tables.

The quickest way is `./scripts/install.sh`, which does steps 1 and 2 by asking a few questions. On Windows, run it inside WSL with Docker Desktop.

## 1. Settings

```bash
./scripts/create-env.sh
```

This writes `.env` with new secrets and never overwrites an existing file. Then edit:

- `UNIMAIL_WEB_URL`: the address people will type, for example `https://parcels.example.org`.
- `UNIMAIL_ORG_NAME` and `UNIMAIL_ORG_TYPE`: the type chooses the wording (students, residents, employees and so on).
- `UNIMAIL_TIME_ZONE` and `UNIMAIL_DEFAULT_LANGUAGE`.

For your own logo, put the file in `frontend/public/branding/` and set `UNIMAIL_LOGO_URL=/branding/logo.svg`. `UNIMAIL_BRAND_COLOR` sets the main colour. After changing `.env`, run `docker compose up -d`.

[ENVIRONMENT.md](ENVIRONMENT.md) lists every setting. The API refuses to start with an unsafe or incomplete set-up and says which setting to fix: `docker compose logs api`.

Keep a copy of `.env` somewhere safe. Its keys are not in the database backup.

## 2. Start and set up

```bash
docker compose up -d --build
docker compose ps                         # web, api and db should be "healthy"
docker compose run --rm manage setup \
  --name "Riverside Apartments" --site "Building A" --centre "Front desk" \
  --address "1 River Road" --hours "Mon-Fri 9:00-18:00" --racks A,B --levels 4 \
  --admin-name "Your Name" --admin-email you@example.org
```

It prints a one-time link for the administrator. More commands:

```bash
docker compose run --rm manage help
docker compose run --rm manage list                       # ids of buildings and collection points
docker compose run --rm manage add-staff  --name "…" --email … --centre building-a-front-desk
docker compose run --rm manage add-member --name "…" --email … --number A-12-3 --site building-a
docker compose run --rm manage move-staff --email … --centre …
docker compose run --rm manage link --email …             # new activation or password link
```

Links work once. Activation links last 24 hours and password links 30 minutes. Add `--send` to email a link instead of printing it.

## 3. HTTPS

Compose publishes the site on `127.0.0.1:3000` only. Put a reverse proxy with a certificate in front. With [Caddy](https://caddyserver.com) this is the whole configuration:

```
parcels.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

Set `UNIMAIL_WEB_URL=https://parcels.example.org`. The camera (barcodes, QR codes, labels) and passkeys work only over HTTPS or on `localhost`.

If your proxy runs on another computer, set `WEB_BIND` to the private address it should use. Do not publish port 3000 to the internet.

## 4. Email

Any SMTP server works:

```
UNIMAIL_SMTP_HOST=smtp.example.org
UNIMAIL_SMTP_PORT=587
UNIMAIL_SMTP_USER=parcels
UNIMAIL_SMTP_PASSWORD=…
UNIMAIL_MAIL_FROM=Parcel desk <parcels@example.org>
UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS=true
```

Until the last line is `true`, nobody receives email. To test with a few people first, list them in `UNIMAIL_MAIL_RECIPIENT_ALLOWLIST` instead.

Without email, everything works except notifications, self-registration, sign-in codes and "Forgot password?". Use `manage link` for passwords.

To see the messages without sending them to anyone, use the test mailbox: set `UNIMAIL_SMTP_HOST=mailbox`, `UNIMAIL_SMTP_PORT=1025` and `UNIMAIL_SMTP_ALLOW_PLAINTEXT=true`, run `docker compose --profile mailbox up -d` and open <http://localhost:8025>.

## 5. Who can sign in

By default only people you add can sign in, with an email address and password. You can also turn on:

- **Self-registration** for addresses at your domains: `UNIMAIL_MEMBER_EMAIL_DOMAINS` and `UNIMAIL_STUDENT_MAILBOX_REGISTRATION=true`.
- **Codes by email** for people on an eligibility list: `UNIMAIL_OTP_ENABLED=true`. Import the list as below.
- **Passkeys**: `UNIMAIL_ID_ENABLED=true`. See [MAIL2GO_ID.md](MAIL2GO_ID.md).
- **Single sign-on** with an OpenID Connect provider or Google Workspace.

To import an eligibility list, make a CSV file with the columns `identity_type` (`student` or `staff`), `identity_number`, `email`, `status` (`active`) and optionally `campus_code` (the site id):

```bash
docker compose run --rm -v "$PWD/people.csv:/people.csv:ro" --entrypoint node manage \
  backend/dist/backend/src/postgres/eligibility-import.js \
  --file /people.csv --university org --source "Residents list" --operator "Your Name"
```

This only shows what would change. Add `--apply` to save it.

## 6. Going live

- Read the [known limitations](KNOWN_LIMITATIONS.md). This is a beta: start with a few people, and keep your present way of working beside it.
- Set `UNIMAIL_DATA_CLASSIFICATION=operational`. This removes the "demonstration data" notices.
- Send yourself a parcel notification and collect a test parcel.
- Set up an [encrypted copy of the backups](BACKUPS.md) in another place and rehearse a restore.
- Arrange to hear about problems: [OPERATIONS.md](OPERATIONS.md).
- Check what your local privacy law asks of you. The database holds names, email addresses, unit or student numbers and parcel history.
- Decide how long to keep records. Nothing is deleted until you allow it: [DATA_RETENTION.md](DATA_RETENTION.md) covers this and requests from people who want to be forgotten.

## Backups

A backup is written daily on this computer, unencrypted. **Set up an encrypted copy in another place before you use real records.** It takes three lines in `.env`. [BACKUPS.md](BACKUPS.md) explains that, and restoring.

## Updating

```bash
docker compose exec backup sh /backup.sh once
git pull
docker compose up -d --build
```

`migrate` updates the tables before the API starts. If it fails, it changes nothing: see `docker compose logs migrate`. There is no automatic way back to an older version; restore the backup together with the older code.

The major version of PostgreSQL is fixed at 18 in `docker-compose.yml`. Moving to a newer one needs a backup and restore, not just a new image.

## Problems

| What you see | What to do |
| --- | --- |
| `api` keeps restarting | `docker compose logs api` names the setting to fix |
| Signing in seems to work but you are signed out again | The site is opened over `http` or at another address than `UNIMAIL_WEB_URL` |
| No email | `docker compose logs worker`, and check `UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS` |
| "This account is registered as staff" | Use the Staff tab on the sign-in page |
| The camera does not open | It needs HTTPS |
| A changed database password is refused | The passwords in `.env` are used only when the database is first created. Change it in PostgreSQL too: `docker compose exec db psql -U mail2go_owner -d mail2go -c '\password mail2go_app'` |

## Without Docker

You need Node.js 24 and PostgreSQL 18, the version this is tested with. `docker/init-roles.sh` shows the database roles to create.

```bash
npm ci
npm run api:build && API_PROXY_TARGET=http://127.0.0.1:4000 npm run build
npm run manage -- migrate        # with POSTGRES_MIGRATION_URL set
npm run api:start                # each of these three as its own service
npm run api:worker
npm start
```

The programs read settings from the environment, not from `.env`. Check them with `npm run settings:check`. Behind a process manager, `UNIMAIL_WORKER_MARKER` can name a file in which the worker records the version it runs.
