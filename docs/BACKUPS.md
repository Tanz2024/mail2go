# Backups

The `backup` service writes a backup when it starts and then daily, and keeps the newest 14 (`UNIMAIL_BACKUP_KEEP`). A backup that cannot be read back counts as failed, and the service becomes `unhealthy` when the newest is more than 26 hours old.

```bash
docker compose exec backup sh /backup.sh once             # one now
docker compose exec backup ls -l /backups
docker compose cp backup:/backups ./backups-copy          # copy them out
```

**These files are not encrypted and are on the same computer.** They do not help if the computer is lost, so set up a second copy.

## Encrypted copy in another place

The optional `offsite` service encrypts the newest backup with [restic](https://restic.net) and sends it away daily. It is free, and works with a disk, a server of your own or any S3-compatible storage. In `.env`:

```
COMPOSE_PROFILES=offsite
OFFSITE_FOLDER=/mnt/backup-disk/mail2go
```

That folder should be a mounted disk or network drive, not a folder on the same computer. For storage elsewhere, name a repository instead:

```
OFFSITE_REPOSITORY=s3:https://s3.example.org/mail2go
OFFSITE_KEY_ID=…
OFFSITE_KEY_SECRET=…
```

or, for a [restic REST server](https://github.com/restic/rest-server) of your own, `OFFSITE_REPOSITORY=rest:https://user:password@backup.example.org/mail2go`.

```bash
docker compose up -d
docker compose run --rm offsite once                      # one now
docker compose run --rm offsite list
```

**Write down `OFFSITE_PASSWORD` and keep it away from this computer.** Without it nobody can read the copies. Keep a copy of the whole `.env` too, for example in a password manager: two of its keys are needed for pickup codes and sign-in codes and are not in the database.

Copies are kept for 30 days (`OFFSITE_KEEP_DAYS`). Each run also checks part of what is stored. The service becomes `unhealthy` when a day passes without a copy.

If you already use another tool, such as BorgBackup, Duplicity or `age` with `rclone`, point it at a copy of `/backups` instead. Check that it encrypts before sending.

## Restoring

If the computer was lost, install Mail2Go on the new one, put your old `.env` in place, start it, and fetch the newest copy:

```bash
docker compose run --rm offsite restore                   # or: restore SNAPSHOT, from the list
```

This puts the file back in `/backups`. Then:

```bash
docker compose exec backup sh /backup.sh once             # keep the current state first
docker compose stop web api worker
docker compose exec backup pg_restore --clean --if-exists --no-owner --exit-on-error \
  -d mail2go /backups/mail2go-DATE.dump
docker compose up -d
```

Everything entered after that backup is gone, including new accounts. Register those parcels again, and [erase again](DATA_RETENTION.md#erasing-one-person) anyone you had erased since.

Rehearse this once before you depend on it, and again every few months. A backup that was never restored is only a hope.
