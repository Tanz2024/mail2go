# Security

## Reporting a vulnerability

Please do not open a public issue. Use **Report a vulnerability** under the repository's Security tab, which reaches the maintainers privately.

Tell us what you did, what happened and which version you used. Test only on your own installation, with made-up data.

We will confirm that we received the report, keep you informed, and credit you when the fix is published if you wish. This is a volunteer project and there is no paid reward.

## Supported versions

Only the latest release receives fixes. The present one is a beta, and no independent security review has taken place.

## Checks

Every change is scanned for secrets (Gitleaks), known vulnerabilities in packages (npm audit) and in the container images (Grype), and by CodeQL. Releases include a software bill of materials.

## For people who run Mail2Go

- Serve the site over HTTPS and keep the API and database private. The Docker set-up does the second part.
- Update regularly, and keep the host and Docker up to date.
- Give each member of staff their own account with only the permissions they need.
- Keep an [encrypted copy of the backups](docs/BACKUPS.md) elsewhere.
- Delete what you no longer need: [docs/DATA_RETENTION.md](docs/DATA_RETENTION.md).
- If `.env` leaks, replace every secret in it and sign everyone out: `docker compose exec db psql -U mail2go_owner -d mail2go -c 'DELETE FROM legacy_auth_sessions'`.
