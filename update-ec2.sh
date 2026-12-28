#!/usr/bin/env bash
set -Eeuo pipefail

# Routine update for an already bootstrapped Medvoice EC2 instance.
# Default: refresh secret, fast-forward code, install/build, restart, and check health.
# Secret-only update: sudo bash update-ec2.sh --env-only

readonly APP_DIR="/var/www/medvoice-api"
readonly SERVICE_NAME="medvoice-api"
readonly SERVICE_USER="medvoice"
readonly SECRET_ID="${MEDVOICE_SECRET_ID:-medvoice/production}"
readonly AWS_REGION="${MEDVOICE_AWS_REGION:-eu-north-1}"
readonly MODE="${1:-app}"

log() { printf '\n[%s] %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[[ "${EUID}" -eq 0 ]] || die 'Run this script with sudo or as root.'
[[ -d "$APP_DIR/.git" ]] || die "API checkout not found at $APP_DIR. Run deploy-ec2.sh first."
id "$SERVICE_USER" >/dev/null 2>&1 || die "Service user $SERVICE_USER was not found. Run deploy-ec2.sh first."
systemctl cat "$SERVICE_NAME" >/dev/null 2>&1 || die "systemd service $SERVICE_NAME was not found. Run deploy-ec2.sh first."
[[ "$MODE" == "app" || "$MODE" == "--env-only" ]] || die 'Usage: update-ec2.sh [--env-only]'

secret_tmp="$(mktemp /run/medvoice-secret.XXXXXX)"
trap 'rm -f "$secret_tmp"' EXIT
chmod 600 "$secret_tmp"

log 'Fetching production settings from Secrets Manager without printing secret values.'
aws secretsmanager get-secret-value \
  --secret-id "$SECRET_ID" \
  --region "$AWS_REGION" \
  --query SecretString \
  --output text > "$secret_tmp"

log 'Writing the refreshed production environment file.'
python3 - "$secret_tmp" "$APP_DIR/.env.production" "$SERVICE_USER" <<'PY'
import grp
import json
import os
import pwd
import re
import sys

source, destination, username = sys.argv[1:]
with open(source, encoding="utf-8") as handle:
    values = json.load(handle)
if not isinstance(values, dict):
    raise SystemExit("The secret value must be a JSON object of environment variable names and values.")

required = {
    "NODE_ENV", "PORT", "MONGODB_URI", "JWT_SECRET", "CLIENT_ORIGIN",
    "COOKIE_SAME_SITE", "ADMIN_EMAIL", "ADMIN_PASSWORD", "STORAGE_PROVIDER",
}
missing = sorted(required - values.keys())
if missing:
    raise SystemExit("The production secret is missing required keys: " + ", ".join(missing))
if str(values["NODE_ENV"]) != "production":
    raise SystemExit("NODE_ENV in the production secret must be production.")

lines = []
for key, value in values.items():
    if not isinstance(key, str) or not re.fullmatch(r"[A-Z][A-Z0-9_]*", key):
        raise SystemExit("The production secret contains an invalid environment variable name.")
    if isinstance(value, (dict, list)) or value is None:
        raise SystemExit(f"Environment variable {key} must have a string or number value.")
    text = str(value)
    if key == "RTC_ICE_SERVERS":
        if "\n" in text or "\r" in text:
            raise SystemExit("RTC_ICE_SERVERS must be a single-line JSON string.")
        lines.append(f"{key}={text}\n")
        continue
    escaped = text.replace("\\", "\\\\").replace('"', '\\"').replace("\r", "\\r").replace("\n", "\\n")
    lines.append(f'{key}="{escaped}"\n')

account = pwd.getpwnam(username)
fd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640)
with os.fdopen(fd, "w", encoding="utf-8") as handle:
    handle.writelines(lines)
os.chown(destination, account.pw_uid, grp.getgrnam(username).gr_gid)
os.chmod(destination, 0o640)
PY

if [[ "$MODE" == "app" ]]; then
  log 'Fast-forwarding the repository and rebuilding the API. This does not run the seed script.'
  runuser -u "$SERVICE_USER" -- git -C "$APP_DIR" pull --ff-only
  runuser -u "$SERVICE_USER" -- bash -lc "cd '$APP_DIR' && npm ci && npm run build"
else
  log 'Environment-only update selected; skipping Git, npm install, build, and seed.'
fi

log "Restarting ${SERVICE_NAME} to load the refreshed environment."
systemctl restart "$SERVICE_NAME"

healthy=0
for _ in $(seq 1 30); do
  if curl --silent --fail http://127.0.0.1:4000/api/health >/dev/null; then healthy=1; break; fi
  sleep 2
done
[[ "$healthy" -eq 1 ]] || {
  journalctl -u "$SERVICE_NAME" -n 80 --no-pager >&2
  die 'The API did not become healthy. Review the service logs above.'
}

log 'Update complete; local API health check passed.'
