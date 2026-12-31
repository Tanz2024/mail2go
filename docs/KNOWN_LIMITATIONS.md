# Known limitations

For version 0.1.0-beta.1, checked on 31 December 2026.

**This is a beta.** It has been tested with made-up data on one developer's computer. No organisation is known to have run this version with real parcels, and nobody independent has reviewed its security. Try it beside your present way of working before you depend on it.

## Size

- Staff browsers receive every parcel of their collection points: about 5 MB for 10,000 parcels and 27 MB for 50,000. Expect slow staff pages above 10,000. See the [measurements](OPERATIONS.md#limits-to-know-about).
- Those measurements were made with one person signed in, at one collection point. **Many people working at the same time has not been tested**, so we make no claim about it.
- One database and one API, without failover. If the computer stops, so does Mail2Go.
- Backups are daily, so up to a day of work can be lost.

## Not tested

| Area | Tested | Not tested |
| --- | --- | --- |
| Computers | Docker on macOS with an ARM processor. On GitHub's Linux computers with an Intel/AMD processor: a new installation, one backup with its encrypted copy, and the automatic tests | A Linux server in daily use, Windows with WSL, a small device such as a Raspberry Pi |
| Browsers | Chromium, in desktop and phone sizes | Firefox and Safari, including every browser on iPhone and iPad |
| Phones and scanners | A simulated camera | Real cameras, barcode scanners and printed labels of this version |
| Accessibility | Automatic checks on the main pages | Screen readers |
| Email | A local test mailbox | Real mail providers, and whether messages land in spam |
| Single sign-on and passkeys | Simulated providers and a virtual passkey | Real Google, Microsoft or other accounts, and real devices |
| Off-site backups | A folder | S3-compatible storage and a restic REST server |
| PostgreSQL | Version 18 | Other versions, and database services run by others |
| GitHub workflows | The test and security workflows. CodeQL was run by hand | CodeQL on GitHub, which needs a public repository, and the release workflow |
| Updating | New installations only | Moving from one version to the next; this is the first |

## Missing or incomplete

- The administration pages are in English only.
- One organisation per installation. [More about several buildings](BUILDINGS.md#what-does-not).
- The label reader reads English letters. It makes mistakes with poor photos and handwriting, so staff must check what it found. Guessing the courier from a tracking number follows formats common in Malaysia.
- No metrics endpoint. `manage status` and the health checks are what there is.
- Erasing a person does not reach older backups. [What it cannot reach](DATA_RETENTION.md#erasing-one-person).
- The [SQLite trial](SQLITE.md) is for looking around, not for real parcels.

## Vulnerabilities in the container images

Scanned with Grype 0.124.0 and Trivy 0.76.0. The npm packages had no known vulnerability. New ones are found all the time, so scan again yourself.

| Image | Unresolved, high or critical | What it means |
| --- | --- | --- |
| `mail2go-api`, `mail2go-web` | CVE-2026-157324 (BusyBox), CVE-2026-120664 (OpenSSL) | High. No corrected Alpine package was available. Mail2Go does not call these tools; Node.js has its own OpenSSL |
| `postgres:18-alpine` (`db`, `backup`) | The two above, and older BusyBox findings; CVE-2026-155441 (Kerberos, critical); findings in `gosu`, a small start-up helper | Corrections exist, but the published image does not have them yet. The database has no route to the internet, and Kerberos sign-in is not used |
| `restic/restic:0.20.0` (optional) | About 40 high and 1 critical, mostly OpenSSL, BusyBox and Go | Corrections exist, but not in the published image. It connects only to the storage you name |
| `axllent/mailpit:v1.35.1` (optional, for testing) | The two above, and older BusyBox findings | Do not use it with real email. It is reachable only from the same computer |

`docker compose build --pull`, then `docker compose pull db backup` and `docker compose up -d` fetch newer base images. Do this regularly: a fix often arrives there without a new version of Mail2Go.

## Legal

You run Mail2Go yourself, so you are responsible for the personal data in it. Nobody has checked it against the privacy law of any country.
