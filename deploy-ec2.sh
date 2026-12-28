#!/usr/bin/env bash
set -Eeuo pipefail

# One-time bootstrap and repeatable deployment for the Medvoice API on Ubuntu EC2.
# Run as root: sudo bash deploy-ec2.sh

readonly REPO_URL="https://github.com/ChrisOwuor/medvoice-api.git"
readonly APP_DIR="/var/www/medvoice-api"
readonly SERVICE_NAME="medvoice-api"
readonly SERVICE_USER="medvoice"
readonly SECRET_ID="${MEDVOICE_SECRET_ID:-medvoice/production}"
readonly AWS_REGION="${MEDVOICE_AWS_REGION:-eu-north-1}"
readonly API_DOMAIN="${MEDVOICE_API_DOMAIN:-api.cosavo.co.ke}"
readonly NODE_MAJOR="26"

log() { printf '\n[%s] %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[[ "${EUID}" -eq 0 ]] || die 'Run this script with sudo or as root.'
[[ -r /etc/os-release ]] || die 'Cannot identify the operating system.'
# shellcheck disable=SC1091
source /etc/os-release
[[ "${ID:-}" == "ubuntu" ]] || die "This script targets Ubuntu; detected ${ID:-unknown}."
[[ "$(dpkg --print-architecture)" == "amd64" ]] || die 'This script currently targets x86_64/amd64 EC2 instances.'

if ! getent ahostsv4 "$API_DOMAIN" >/dev/null; then
  die "$API_DOMAIN does not resolve yet. Point its DNS A record at this EC2 instance, then rerun."
fi

log 'Installing system packages.'
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git awscli nginx certbot python3-certbot-nginx

log "Installing Node.js ${NODE_MAJOR}.x LTS."
curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
apt-get install -y nodejs
node --version
npm --version

log 'Checking that the EC2 instance role can read the production secret.'
command -v aws >/dev/null 2>&1 || die 'AWS CLI installation failed.'
secret_tmp="$(mktemp /run/medvoice-secret.XXXXXX)"
trap 'rm -f "$secret_tmp"' EXIT
chmod 600 "$secret_tmp"
aws secretsmanager get-secret-value \
  --secret-id "$SECRET_ID" \
  --region "$AWS_REGION" \
  --query SecretString \
  --output text > "$secret_tmp"

id "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --home-dir /var/lib/medvoice --create-home --shell /usr/sbin/nologin "$SERVICE_USER"
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 "$APP_DIR"

if [[ -d "$APP_DIR/.git" ]]; then
  log 'Updating the existing checkout.'
  chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"
  runuser -u "$SERVICE_USER" -- git -C "$APP_DIR" pull --ff-only
elif [[ -z "$(find "$APP_DIR" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
  log 'Cloning the public GitHub repository.'
  runuser -u "$SERVICE_USER" -- git clone "$REPO_URL" "$APP_DIR"
else
  die "$APP_DIR exists but is not a Git checkout. Move it aside or inspect it before rerunning."
fi

log 'Writing the production environment file from Secrets Manager without printing its contents.'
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
        # Its value is itself JSON. Keep inner double quotes intact for dotenv,
        # otherwise dotenv preserves the backslashes and JSON.parse rejects it.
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

log 'Installing dependencies, building the API, and ensuring the admin account exists.'
runuser -u "$SERVICE_USER" -- bash -lc "cd '$APP_DIR' && npm ci && npm run build && NODE_ENV=production npm run seed"
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 "$APP_DIR/uploads" "$APP_DIR/uploads/tmp"

log 'Configuring the API as a systemd service.'
cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=Medvoice API
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_USER}
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
ExecStart=/usr/bin/node dist/index.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=${APP_DIR}/uploads

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "$SERVICE_NAME"
systemctl restart "$SERVICE_NAME"

log 'Configuring Nginx for the API hostname only.'
cat > /etc/nginx/sites-available/medvoice-api <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${API_DOMAIN};
    client_max_body_size 512m;

    location / {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_request_buffering off;
        proxy_buffering off;
    }
}
EOF
ln -sfn /etc/nginx/sites-available/medvoice-api /etc/nginx/sites-enabled/medvoice-api
nginx -t
systemctl enable --now nginx
systemctl reload nginx

log 'Checking local API health.'
healthy=0
for _ in $(seq 1 30); do
  if curl --silent --fail http://127.0.0.1:4000/api/health >/dev/null; then healthy=1; break; fi
  sleep 2
done
[[ "$healthy" -eq 1 ]] || {
  journalctl -u "$SERVICE_NAME" -n 80 --no-pager >&2
  die 'The API did not become healthy. Review the service logs above.'
}

if [[ -z "${CERTBOT_EMAIL:-}" ]]; then
  read -r -p 'Email address for Let’s Encrypt certificate notices: ' CERTBOT_EMAIL </dev/tty
fi
[[ "$CERTBOT_EMAIL" == *@*.* ]] || die 'A valid certificate contact email is required.'

log "Requesting HTTPS for ${API_DOMAIN}. Ensure EC2 security-group inbound TCP 80 and 443 are allowed."
certbot --nginx --non-interactive --agree-tos --redirect --email "$CERTBOT_EMAIL" -d "$API_DOMAIN"

log "Deployment complete. Check: https://${API_DOMAIN}/api/health"
log "Service status: systemctl status ${SERVICE_NAME} --no-pager"
log "Logs: journalctl -u ${SERVICE_NAME} -n 100 --no-pager"
