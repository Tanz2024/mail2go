#!/bin/sh
# Daily database backup into the "backups" volume. `once` makes one backup and stops.
# These files hold personal data and stay on this computer: copy them, encrypted, somewhere else as well.
set -eu
keep="${BACKUP_KEEP:-14}"
umask 077
backup() {
  out="/backups/mail2go-$(date -u +%Y%m%dT%H%M%SZ).dump"
  pg_dump --format=custom --no-owner --no-acl --file="$out.partial"
  pg_restore --list "$out.partial" > /dev/null   # readable, or the script stops here
  mv "$out.partial" "$out"
  echo "backup ok: $(basename "$out") $(wc -c < "$out") bytes"
  ls -1t /backups/mail2go-*.dump | tail -n +"$((keep + 1))" | while IFS= read -r old; do rm -f "$old"; done
}
if [ "${1:-}" = once ]; then backup; exit; fi
while :; do backup || echo "backup FAILED" >&2; sleep 86400; done
