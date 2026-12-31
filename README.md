<div align="center">

<img src="frontend/public/icon.svg" width="88" alt="">

# Mail2Go

**Parcel management for front desks, mail rooms and parcel centres.**
Open source, and hosted by you.

[Quick start](#quick-start) · [Documentation](#documentation) · [Known limitations](docs/KNOWN_LIMITATIONS.md) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md)

![A member sees a parcel that is ready, and the staff work queue](docs/images/overview.png)

</div>

> [!IMPORTANT]
> **Mail2Go 0.1.0-beta.1 is a beta.** It has been tested with made-up data only, is not yet proven in daily use, and has not been independently reviewed for security. Read the [known limitations](docs/KNOWN_LIMITATIONS.md) before you use it with real people's data.

## Why Mail2Go

A courier's "delivered" message does not mean that a parcel can be collected. It may still be in an unsorted pile, so people come too early, queue, and leave without it.

With Mail2Go, people are asked to come **only after staff confirm that the parcel is on the shelf**. They then collect it with a one-time QR code. It suits universities, student accommodation, apartments, condominiums and offices.

```mermaid
flowchart LR
  A[Register] --> B[Match to a person] --> C[Put on a shelf] --> D[Staff confirm it is ready] --> E[Person is notified] --> F[Collect with a QR code]
```

## Features

| For | What they can do |
| --- | --- |
| **People who receive parcels** | See what has arrived, get an email when it is ready, show a QR code, let someone else collect, claim a parcel with an unclear label |
| **Staff** | Register parcels by typing, scanning a barcode, photographing the label or importing a CSV file; get a shelf suggestion; hold, hand over and return parcels |
| **Administrators** | Manage collection points, shelves and permissions; set how long records are kept; search and export the audit log |
| **Operators** | Install with one guided command; use their own name, logo, colours and wording; keep encrypted off-site backups; erase a person's data on request |

- **Private by design.** Label photos are read in the browser and never uploaded. Pages load nothing from other sites, and there is no tracking.
- **No required paid service.** Any SMTP server can send the email, and Mail2Go also works without one.
- **English and Malay.** The administration pages are in English only.

## Quick start

You need [Docker](https://docs.docker.com/get-docker/) with Compose and about 2 GB of memory. In a copy of this repository:

```bash
./scripts/install.sh
```

The installer asks for your organisation, a first building and an administrator. It then builds and starts everything, and prints a one-time link for choosing the administrator's password. The first time takes a few minutes. Press Enter at the web address to try it on your own computer.

To let other people use it you also need a domain with HTTPS: see [Self-hosting](docs/SELF_HOSTING.md).

### Just looking?

This starts a separate trial with made-up people and parcels:

```bash
./scripts/create-env.sh
docker compose -f docker-compose.sqlite.yml up -d --build
grep SEED_PASSWORD .env        # password of the made-up accounts
```

Open <http://localhost:3000> and sign in as `rahman@campus.example` (staff) or `2023456789@student.campus.example` (member).

## Documentation

| Running Mail2Go | |
| --- | --- |
| [Self-hosting](docs/SELF_HOSTING.md) | Installation, HTTPS, email, updates and problems |
| [Settings](docs/ENVIRONMENT.md) | Every setting, with its default |
| [Buildings and collection points](docs/BUILDINGS.md) | Working with several buildings |
| [Backups](docs/BACKUPS.md) | Encrypted copies in another place, and restoring |
| [Operations](docs/OPERATIONS.md) | Health checks, logs, PostgreSQL and measured limits |
| [Keeping and deleting records](docs/DATA_RETENTION.md) | Periods, legal holds and erasing one person |
| [Passkeys](docs/MAIL2GO_ID.md) | Optional sign-in without passwords |
| [Known limitations](docs/KNOWN_LIMITATIONS.md) | What is untested, missing or unresolved |

| About the project | |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | How the parts fit together |
| [SQLite](docs/SQLITE.md) | The trial database and its limits |
| [Roadmap](ROADMAP.md) | What is planned, and where help is welcome |
| [Changelog](CHANGELOG.md) | What changed in each version |

**Built with** Next.js, React, NestJS, PostgreSQL, Tailwind CSS and Tesseract.js.

## Contributing

Bug reports, translations, documentation and code are all welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the issues labelled `good first issue`. Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Security

Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md), and not in a public issue.

## Licence

Copyright 2026 Tanzim Bin Zahir. Released under the [Apache License 2.0](LICENSE): you may use, change and share Mail2Go, also commercially, if you keep the notices. The packages it includes have their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Much of the code was written with AI coding tools (OpenAI Codex and Anthropic's Claude), directed by the maintainer. Names of couriers and other products belong to their owners. Mail2Go is not connected with them, nor with other products of a similar name.
