# Architecture

```
Browser ──► web (Next.js) ──/api──► api (NestJS) ──► PostgreSQL ◄── worker ──► SMTP server
```

- **web** renders the pages and forwards `/api`, so the browser talks to one address and session cookies stay first-party. It holds no secrets. It reads the organisation's name, colours and wording from the environment when it starts.
- **api** makes every decision: who someone is, what they may see, and whether a parcel may move to its next state. The browser is never trusted with a role or a status.
- **worker** sends email. Messages are written to an outbox table in the same transaction as the change they describe, so an email is not lost or sent for something that did not happen.

## Code

| Folder | Contents |
| --- | --- |
| `frontend/src/lib/domain/` | Parcel rules without any framework: states, shelf choice, matching, CSV import. Shared by both sides. |
| `frontend/src/lib/organization.ts` | Names, colours and wording |
| `frontend/src/app/`, `components/` | Pages and interface |
| `frontend/src/lib/demo/` | The in-browser demonstration under `/demo` |
| `backend/src/postgres/` | PostgreSQL runtime, including the `manage` command |
| `backend/src/` | Shared parts and the SQLite runtime |
| `backend/src/settings.ts` | Every setting, its check and its description |
| `backend/prisma/migrations-postgres/` | SQL migrations. Never edit one after release: its checksum is recorded. Prisma itself is not used. |

## Life of a parcel

`received → processing → ready → collected`, with `on hold` and `returned` on the side.

A parcel becomes `ready` only when staff confirm the recipient, the shelf and that they can see it. Only then is a pickup code issued and an email queued. A code works once, expires, and is withdrawn if the parcel goes on hold. PostgreSQL keeps only a hash of it.

A name on a label is never enough to match a parcel to a person. It takes an ID or address on the label, a delivery reference, or a check in person.

## Security

- Sessions are random tokens in `HttpOnly` cookies, stored as hashes. Changes also need a CSRF token.
- Passwords are hashed with scrypt. Reset links are single-use, expire, and end other sessions.
- Sign-in, codes, links and other sensitive requests are rate limited in the database, so limits hold across restarts and processes.
- Pages have a Content Security Policy with a new nonce for each request. Nothing loads from other sites.
- Important actions are written to an audit log with the person and time.

Names such as `student`, `university` and `campus` in the code and database are historical. They mean member, organisation and site.
