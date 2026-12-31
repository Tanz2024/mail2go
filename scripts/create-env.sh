#!/bin/sh
# Writes .env from .env.example with fresh random secrets. Never overwrites an existing file.
set -eu
cd "$(dirname "$0")/.."
if [ -e .env ]; then echo ".env already exists; nothing changed." >&2; exit 1; fi
random_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
key="$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
umask 077
sed -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(random_hex 24)|" \
    -e "s|^POSTGRES_APP_PASSWORD=.*|POSTGRES_APP_PASSWORD=$(random_hex 24)|" \
    -e "s|^UNIMAIL_PROXY_CODE_KEY=.*|UNIMAIL_PROXY_CODE_KEY=$key|" \
    -e "s|^UNIMAIL_OTP_SECRET=.*|UNIMAIL_OTP_SECRET=$(random_hex 32)|" \
    -e "s|^OFFSITE_PASSWORD=.*|OFFSITE_PASSWORD=$(random_hex 24)|" \
    -e "s|^# UNIMAIL_SEED_PASSWORD=.*|UNIMAIL_SEED_PASSWORD=$(random_hex 10)|" .env.example > .env
echo "Wrote .env with new secrets. Set your organisation's name in it, then: docker compose up -d --build"
