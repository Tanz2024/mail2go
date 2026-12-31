#!/bin/sh
# Guided installation with Docker: asks a few questions, starts Mail2Go and prints the administrator's link.
# Safe to run again if it stops half-way: it keeps an existing .env.
set -eu
cd "$(dirname "$0")/.."
if ! docker compose version > /dev/null 2>&1; then echo "Install Docker with Compose first: https://docs.docker.com/get-docker/" >&2; exit 1; fi
if ! docker info > /dev/null 2>&1; then echo "Docker is installed but not running, or you may not use it." >&2; exit 1; fi

ask() { # question, default
  if [ -n "${2:-}" ]; then printf '%s [%s]: ' "$1" "$2" >&2; else printf '%s: ' "$1" >&2; fi
  IFS= read -r answer || { echo >&2; echo "Stopped: no answer." >&2; exit 1; }
  answer="${answer:-${2:-}}"
  if [ -z "$answer" ]; then echo "  This one is needed." >&2; ask "$1" "${2:-}"; else printf '%s' "$answer"; fi
}
put() { # setting, value
  NAME="$1" VALUE="$(printf '%s' "$2" | sed 's/[\\"$]/\\&/g')" awk '
    BEGIN { n = ENVIRON["NAME"]; line = n "=\"" ENVIRON["VALUE"] "\"" }
    index($0, n "=") == 1 || index($0, "# " n "=") == 1 { if (!done) print line; done = 1; next }
    { print }
    END { if (!done) print line }' .env > .env.new
  cat .env.new > .env; rm .env.new
}

umask 077
if [ -e .env ]; then
  echo "Using the settings already in .env."
  name="$(ask 'Name of your organisation')"
else
  name="$(ask 'Name of your organisation')"
  type="$(ask 'Type: university, student_accommodation, apartment, condominium, office or other' apartment)"
  case "$type" in university|student_accommodation|apartment|condominium|office|other) ;; *) echo "Not one of the types." >&2; exit 1 ;; esac
  url="$(ask 'Address people will use (keep the default to try it on this computer)' http://localhost:3000)"
  zone="$(ask 'Time zone, such as Europe/Berlin' UTC)"
  ./scripts/create-env.sh > /dev/null
  put UNIMAIL_ORG_NAME "$name"; put UNIMAIL_ORG_TYPE "$type"; put UNIMAIL_WEB_URL "$url"; put UNIMAIL_TIME_ZONE "$zone"
fi
site="$(ask 'First building' 'Main building')"
centre="$(ask 'Collection point' 'Front desk')"
admin="$(ask "Administrator's name")"
email="$(ask "Administrator's email address")"

echo "Building and starting. The first time takes a few minutes."
docker compose up -d --build --wait web worker backup
docker compose run --rm manage setup --name "$name" --site "$site" --centre "$centre" --admin-name "$admin" --admin-email "$email"
echo
echo "Open the link above to choose the administrator's password."
echo "Next: email, HTTPS and backups, in docs/SELF_HOSTING.md. Keep a copy of .env somewhere safe."
