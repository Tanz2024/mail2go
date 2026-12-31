#!/bin/sh
# Encrypted copy of the newest database backup, daily, with restic. `once`, `list` and `restore` do one thing and stop.
set -eu
umask 077
if [ -z "${RESTIC_PASSWORD:-}" ]; then echo "Set OFFSITE_PASSWORD in .env first." >&2; exit 1; fi
copy() {
  newest="$(ls -1t /backups/mail2go-*.dump 2>/dev/null | head -1)"
  if [ -z "$newest" ]; then echo "There is no backup to copy yet." >&2; return 1; fi
  # Refuses to touch a place that already holds a repository it cannot open.
  restic cat config > /dev/null 2>&1 || restic init || return 1
  restic backup --quiet --host mail2go "$newest" || return 1
  restic forget --quiet --host mail2go --group-by host --keep-within "${OFFSITE_KEEP_DAYS:-30}d" --prune || return 1
  restic check --quiet --read-data-subset=10% || return 1
  touch /tmp/offsite-ok
  echo "off-site copy ok: $(basename "$newest")"
}
case "${1:-}" in
  once) copy; exit ;;
  list) exec restic snapshots --host mail2go ;;
  restore) restic restore "${2:-latest}" --host mail2go --target / --include /backups; ls -l /backups; exit ;;
  "") ;;
  *) echo "Use: once, list or restore [snapshot]" >&2; exit 2 ;;
esac
while :; do
  if copy; then sleep 86400; else echo "off-site copy FAILED; next try in an hour" >&2; sleep 3600; fi
done
