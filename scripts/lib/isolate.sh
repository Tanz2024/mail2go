# Sourced by every PostgreSQL test script: nothing a test starts may leave this machine or use real settings.
_isolate_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
case "${PGHOST:-localhost}" in localhost|127.0.0.1|::1|/*) ;; *) echo "Refusing: tests only run against a local PostgreSQL (PGHOST=$PGHOST)" >&2; exit 1;; esac
case " ${NODE_OPTIONS:-} " in *block-network.cjs*) ;; *) export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--require \"$_isolate_dir/block-network.cjs\"";; esac
# Settings and keys from the developer's own shell must not reach the system under test.
for _v in $(env | sed -nE 's/^((UNIMAIL_(OIDC|GOOGLE|DEMO|MAIL|SMTP|RESEND|OTP|ID|WEB|ORG|APP|LOGO|BRAND|ACCENT|MEMBER|STUDENT|STAFF|REGISTRATION|SUPPORT|COURIERS)[A-Z0-9_]*)|RESEND_API_KEY|POSTGRES_(RUNTIME|MIGRATION|STAGING)_URL|DATABASE_URL|PGHOSTADDR|PGSERVICE)=.*/\1/p'); do unset "$_v"; done
export NEXT_TELEMETRY_DISABLED=1
# The sample organisation the expectations are written for (same values as frontend/tests/organization-env.ts).
export UNIMAIL_DEFAULT_LANGUAGE=ms UNIMAIL_TIME_ZONE=Asia/Kuala_Lumpur
export UNIMAIL_STUDENT_EMAIL_PATTERN='^([0-9]{8,12})@student\.example\.edu$' UNIMAIL_STAFF_EMAIL_DOMAINS=example.edu UNIMAIL_STAFF_EMAIL_PATTERN='^[a-z0-9._%+-]+@example\.edu$'
