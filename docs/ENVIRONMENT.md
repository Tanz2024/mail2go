# Environment variables

<!-- Generated from backend/src/settings.ts by `npm run docs:env`. Do not edit by hand. -->

Copy `.env.example` to `.env` and change what you need; everything else has a default. The API checks these settings when it starts. In production it refuses to start on an error and says which setting to fix. Values are never printed.

Some names say `STUDENT` or `UNIVERSITY` for historical reasons. They apply to every kind of organisation.

## Basics

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `NODE_ENV` | `production`, `development`, `test` | development | `production` turns on the secure defaults and the start-up check. The Docker images set it. |
| `UNIMAIL_WEB_URL` | web address | http://localhost:3000 | The address people type to open the site. Used in emailed links, so it is required in production. |
| `UNIMAIL_RUNTIME_PROVIDER` | `postgres`, `sqlite` | sqlite (the Docker setup uses postgres) | Database. PostgreSQL is recommended; SQLite is for trying the software out (see docs/SQLITE.md). |
| `API_HOST` | text | 127.0.0.1 | Network address the API listens on. Keep it private: only the web app should reach it. |
| `API_PORT` | number | 4000 | Port the API listens on. |
| `API_PROXY_TARGET` | web address | http://127.0.0.1:4000 | Where the web app finds the API. Read when the web app is built. |
| `UNIMAIL_WEB_ORIGINS` | text | local addresses | SQLite only: comma-separated origins allowed to call the API directly. Not needed for normal use. |
| `UNIMAIL_COOKIE_SECURE` | `true` / `false` | true in production, except on http://localhost | Send session cookies over HTTPS only. Set `false` only for a private test network without HTTPS. |
| `UNIMAIL_TRUST_PROXY` | text | loopback, linklocal, uniquelocal | Proxies whose X-Forwarded-For header is believed (Express `trust proxy` syntax). |

## Organisation

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_APP_NAME` | text | Mail2Go | Product name shown in the header, page titles and emails. |
| `UNIMAIL_ORG_NAME` | text | — | Your organisation, for example Riverside Apartments. |
| `UNIMAIL_ORG_ADDRESS` | text | — | Address shown on the home page. |
| `UNIMAIL_ORG_TYPE` | `university`, `student_accommodation`, `apartment`, `condominium`, `office`, `other` | university | Chooses the words used for places and people. |
| `UNIMAIL_MEMBER_TERM` | `student`, `resident`, `tenant`, `employee`, `member` | depends on the organisation type | Overrides the word for the people who receive parcels. |
| `UNIMAIL_LOGO_URL` | text | — | Path of a logo served by this site, for example `/branding/logo.svg`. |
| `UNIMAIL_BRAND_COLOR` | text | #0756B5 | Main colour, as #RRGGBB. Darkened automatically if white text on it would be hard to read. |
| `UNIMAIL_ACCENT_COLOR` | text | #FFD400 | Accent colour, as #RRGGBB. |
| `UNIMAIL_DEFAULT_LANGUAGE` | `en`, `ms` | en | First-visit language: English or Malay. Visitors can switch. |
| `UNIMAIL_TIME_ZONE` | text | UTC | IANA time zone for dates in emails and opening hours, for example Europe/London. |
| `UNIMAIL_SUPPORT_EMAIL` | text | — | Contact address shown to people who need help. |
| `UNIMAIL_EMAIL_EXAMPLE` | text | name@example.org | Example address shown in the sign-in field. |

## Who may sign in

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_REGISTRATION_UNIVERSITY_ID` | text | — | Id of the organisation record new people belong to. The set-up command creates `org` unless told otherwise. |
| `UNIMAIL_MEMBER_EMAIL_DOMAINS` | text | — | Comma-separated email domains of the people who receive parcels. Empty: only the eligibility list decides. |
| `UNIMAIL_STAFF_EMAIL_DOMAINS` | text | — | Comma-separated email domains of staff. |
| `UNIMAIL_STUDENT_EMAIL_PATTERN` | regular expression | — | Exact rule for member addresses, as a regular expression whose first group is the member number. Replaces the domain list. |
| `UNIMAIL_STAFF_EMAIL_PATTERN` | regular expression | — | Exact rule for staff addresses. |
| `UNIMAIL_STUDENT_MAILBOX_REGISTRATION` | `true` / `false` | false | Let people with a matching address register themselves by confirming it. |
| `UNIMAIL_STUDENT_SSO_REGISTRATION` | `true` / `false` | false | Create accounts at the first single sign-on. |
| `UNIMAIL_ID_PILOT_ALLOWED_EMAILS` | text | — | Optional trial run: only these exact addresses can enrol. Empty means no such limit. |

## Email

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_MAIL_TRANSPORT` | `smtp`, `resend`, `webhook`, `log`, `disabled` | chosen from the settings below | How email is sent. `log` sends nothing. |
| `UNIMAIL_MAIL_FROM` | text | — | Sender, for example `Parcel Office <parcels@example.org>`. |
| `UNIMAIL_SMTP_HOST` | text | — | Your mail server. |
| `UNIMAIL_SMTP_PORT` | number | 587 | Mail server port. |
| `UNIMAIL_SMTP_SECURE` | `true` / `false` | false | Use TLS from the first byte (usually port 465). |
| `UNIMAIL_SMTP_ALLOW_PLAINTEXT` | `true` / `false` | false | Allow sending without encryption. Only for a mail server on the same private network. |
| `UNIMAIL_SMTP_USER` | text | — | Mail server user name. |
| `UNIMAIL_SMTP_PASSWORD` | secret | — | Mail server password. |
| `UNIMAIL_MAIL_ALLOW_ALL_RECIPIENTS` | `true` / `false` | false | Allow email to any registered person. In production nobody receives email until this is `true` or the list below is filled in. |
| `UNIMAIL_MAIL_RECIPIENT_ALLOWLIST` | text | — | Comma-separated addresses or `@domain` entries that may receive email. |
| `UNIMAIL_PARCEL_EMAIL_EVENTS` | text | all | Which events send email: received, ready, hold, released, collected, reminder. Present but empty: none. |
| `UNIMAIL_MAIL_INTERVAL_MS` | number | 5000 | How often the outbox is checked. |
| `UNIMAIL_MAIL_WEBHOOK_URL` | web address | — | Send email through your own relay instead of SMTP. |
| `RESEND_API_KEY` | secret | — | Optional: send through the Resend service instead of SMTP. |
| `UNIMAIL_RESEND_URL` | web address | https://api.resend.com/emails | Address of the Resend API. |

## Sign-in codes

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_OTP_ENABLED` | `true` / `false` | false | Sign in with a six-digit code sent by email, for people on the eligibility list. Needs working email. |
| `UNIMAIL_OTP_SECRET` | secret | — | Protects the codes. At least 32 random characters. |
| `UNIMAIL_OTP_STUDENT_EMAIL_PATTERN` | regular expression | UNIMAIL_STUDENT_EMAIL_PATTERN | Member address rule for codes only. |
| `UNIMAIL_OTP_STAFF_EMAIL_PATTERN` | regular expression | UNIMAIL_STAFF_EMAIL_PATTERN | Staff address rule for codes only. |
| `UNIMAIL_OTP_RESEND_SECONDS` | number | 60 | Wait before another code can be requested. |
| `UNIMAIL_OTP_PER_IDENTITY_15M` | number | 3 | Codes per person in 15 minutes. |
| `UNIMAIL_OTP_PER_IDENTITY_24H` | number | 5 | Codes per person in 24 hours. |
| `UNIMAIL_OTP_PER_IP_15M` | number | 150 | Codes per network address in 15 minutes. Generous, because a whole building can share one. |
| `UNIMAIL_OTP_DAILY_EMAIL_BUDGET` | number | 1000 | Most codes sent per day. |
| `UNIMAIL_OTP_BUDGET_ALERT_RATIO` | number | 0.8 | Share of the daily limit that triggers a warning. |

## Passwords and sessions

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_LEGACY_PASSWORD_LOGIN` | `true` / `false` | true | Allow email and password sign-in, activation links and password reset. Set `false` once everyone uses codes, passkeys or single sign-on. |
| `UNIMAIL_SESSION_TTL_MINUTES` | number | 480 | How long a sign-in lasts. |
| `UNIMAIL_ACTIVATION_TTL_MINUTES` | number | 1440 | How long an activation link works. |
| `UNIMAIL_RATE_LIMITS` | JSON | — | Overrides for the request limits, as JSON. |

## Passkeys

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_ID_ENABLED` | `true` / `false` | false | Sign in with a fingerprint, face or security key. |
| `UNIMAIL_ID_RP_ID` | text | host of UNIMAIL_WEB_URL | Domain the passkeys belong to. It cannot change later without everyone enrolling again. |
| `UNIMAIL_ID_RP_NAME` | text | the product name and ID | Name shown by the device. |
| `UNIMAIL_ID_ORIGINS` | text | UNIMAIL_WEB_URL | Comma-separated site addresses that may use the passkeys. |
| `UNIMAIL_ID_STUDENT_IDLE_MINUTES` | number | 1440 | Members are signed out after this long without activity. |
| `UNIMAIL_ID_STAFF_IDLE_MINUTES` | number | 60 | Staff are signed out after this long without activity. |
| `UNIMAIL_ID_REAUTH_MINUTES` | number | 10 | Sensitive actions need a passkey check this recent. |

## Google sign-in

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_GOOGLE_ENABLED` | `true` / `false` | false | Offer Google Workspace sign-in. Personal Gmail accounts are refused. |
| `UNIMAIL_GOOGLE_CLIENT_ID` | text | — | From the Google Cloud console. |
| `UNIMAIL_GOOGLE_CLIENT_SECRET` | secret | — | From the Google Cloud console. |
| `UNIMAIL_GOOGLE_REDIRECT_URI` | web address | — | `<UNIMAIL_WEB_URL>/api/auth/google/callback` |
| `UNIMAIL_GOOGLE_STUDENT_DOMAIN` | text | first member domain | Workspace domain of members. |
| `UNIMAIL_GOOGLE_STAFF_DOMAIN` | text | first staff domain | Workspace domain of staff. |
| `UNIMAIL_GOOGLE_STUDENT_EMAIL_PATTERN` | regular expression | UNIMAIL_STUDENT_EMAIL_PATTERN | Member address rule for Google only. |
| `UNIMAIL_GOOGLE_ISSUER` | web address | https://accounts.google.com | Identity issuer. |
| `UNIMAIL_GOOGLE_LABEL` | text | Google | Button text. |
| `UNIMAIL_GOOGLE_SCOPE` | text | openid email profile | Requested scopes. |

## Single sign-on (OpenID Connect)

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_OIDC_ENABLED` | `true` / `false` | false | Offer single sign-on with Keycloak, Authentik, Entra ID, Okta or any OpenID Connect provider. |
| `UNIMAIL_OIDC_ISSUER` | web address | — | Issuer address. |
| `UNIMAIL_OIDC_CLIENT_ID` | text | — | Client id. |
| `UNIMAIL_OIDC_CLIENT_SECRET` | secret | — | Client secret. |
| `UNIMAIL_OIDC_REDIRECT_URI` | web address | — | `<UNIMAIL_WEB_URL>/api/auth/sso/callback` |
| `UNIMAIL_OIDC_LABEL` | text | university account | Name of the account people sign in with. |
| `UNIMAIL_OIDC_SCOPE` | text | openid email profile | Requested scopes. |
| `UNIMAIL_OIDC_TENANT_ID` | text | — | Microsoft Entra directory id. Required for Entra, so that other directories cannot sign in. |
| `UNIMAIL_OIDC_MAX_AUTH_AGE_SECONDS` | number | — | Require a provider sign-in this recent. |

## Collection

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_COURIERS` | text | all | Comma-separated couriers offered when registering a parcel, from the built-in list. `Other` is always offered. |
| `UNIMAIL_QR_TTL_MINUTES` | number | 60 on PostgreSQL, 1440 on SQLite | How long a pickup QR code works. The page renews it by itself. |
| `UNIMAIL_PROXY_CODE_KEY` | secret | — | Encrypts approval codes for collection by another person: 32 random bytes in base64 (`openssl rand -base64 32`). Required with PostgreSQL. |
| `UNIMAIL_REMINDERS_ENABLED` | `true` / `false` | false | PostgreSQL: email reminders for waiting parcels. |
| `UNIMAIL_REMINDER_HOURS` | text | — | Hours after a parcel is ready at which reminders go out, for example `48,120`. |
| `UNIMAIL_UNCLAIMED_SWEEP_MS` | number | 900000 | SQLite: how often unclaimed parcels are checked. 0 turns it off. |

## Database

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `POSTGRES_RUNTIME_URL` | secret | — | Connection used by the API and the worker. Use a role that cannot change the schema. |
| `POSTGRES_MIGRATION_URL` | secret | — | Connection that owns the schema. Only the migration command uses it. |
| `MIGRATIONS_DIR` | text | backend/prisma/migrations-postgres | Folder with the database migrations. |
| `UNIMAIL_POSTGRES_TRANSACTION_TIMEOUT_MS` | number | 30000 | Longest time one operation may take. |
| `UNIMAIL_POSTGRES_WORKER_INTERVAL_MS` | number | UNIMAIL_MAIL_INTERVAL_MS | How often the worker checks for email to send. |
| `UNIMAIL_REMINDER_SCAN_MS` | number | 60000 | How often the worker looks for due reminders. |
| `UNIMAIL_DB` | text | ./data/unimail.sqlite | SQLite database file. |

## Operations

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_RETENTION_DELETION` | `off`, `manual`, `automatic` | off | Permanent deletion of old records and of one person's data. `manual`: an administrator confirms each time. `automatic`: the worker also deletes hourly what is past its approved period. See docs/DATA_RETENTION.md. |
| `UNIMAIL_DATA_CLASSIFICATION` | `synthetic`, `operational` | synthetic | Set `operational` when the installation holds real records; it removes the demonstration-data notice. |
| `UNIMAIL_ALERT_TRANSPORT` | `log`, `memory`, `disabled` | log | Where operational alerts go. |
| `UNIMAIL_ALERT_INTERVAL_MS` | number | 60000 | How often alerts are evaluated. 0 turns them off. |
| `UNIMAIL_WORKER_MARKER` | text | — | File the worker writes its release id to when it starts, for deployment scripts. |

## Backups (SQLite)

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_BACKUP_DIR` | text | ./data/backups | Where backups are written. |
| `UNIMAIL_BACKUP_KEEP` | number | 14 | How many backups are kept. |
| `UNIMAIL_BACKUP_KEY` | secret | — | Encrypts backups. Required in production. |
| `UNIMAIL_BACKUP_REQUIRE_ENCRYPTION` | `true` / `false` | true in production | Refuse to write an unencrypted backup. |

## Demonstration and development

| Variable | Value | Default | What it does |
| --- | --- | --- | --- |
| `UNIMAIL_ALLOW_DEMO_DATA` | `true` / `false` | false | Allow an empty SQLite database to be filled with made-up people and parcels in production mode. |
| `UNIMAIL_SEED_PASSWORD` | secret | — | Password of the made-up SQLite accounts. Required in production mode, at least 12 characters. |
| `UNIMAIL_SEED_DEMO_GRANTS` | `true` / `false` | true | Give the made-up administrator accounts their permissions. Never applies in production mode. |
| `UNIMAIL_DEMO_DEPLOYMENT` | `true` / `false` | false | Show the /demo pages, which run on made-up data in the browser. |
| `UNIMAIL_DEMO_MODE` | `true` / `false` | false | PostgreSQL demonstration. Refused unless the database name ends in `_demo`. |
| `UNIMAIL_DEMO_GOOGLE_ENABLED` | `true` / `false` | false | Demonstration only: accept the listed personal Google accounts. |
| `UNIMAIL_DEMO_GOOGLE_STUDENT_EMAILS` | text | — | Demonstration only: exact member addresses. |
| `UNIMAIL_DEMO_GOOGLE_STAFF_EMAILS` | text | — | Demonstration only: exact staff addresses. |
| `UNIMAIL_POSTGRES_ALLOW_LOCAL` | `true` / `false` | false | Tests only: lets the test scripts use a local database. |
| `POSTGRES_STAGING_URL` | secret | — | Tests only: database for the read-only comparison API. |
| `POSTGRES_STAGING_PORT` | number | — | Tests only: its port. |
| `UNIMAIL_ALLOWED_DEV_ORIGIN` | text | — | Development server only: extra host names allowed to load it. |
| `NEXT_OUTPUT` | `standalone` | — | Set while building the Docker image: collects only the files the server needs. |
| `NEXT_DIST_DIR` | text | .next | Build folder of the web app. |
| `NEXT_PUBLIC_UNIMAIL_API_URL` | text | /api | Development only: API address the browser uses. |
