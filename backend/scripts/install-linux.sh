#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE_USER="${MARGINBRIEF_USER:-$USER}"
ENV_FILE="${MARGINBRIEF_ENV:-$APP_DIR/.env}"
if [[ ! -f "$ENV_FILE" ]]; then
  umask 077
  printf 'NODE_ENV=production\nPORT=8787\nBIND_HOST=127.0.0.1\nAPI_TOKEN=%s\nTOKEN_ENC_KEY=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > "$ENV_FILE"
fi
cd "$APP_DIR"
npm install --omit=dev
cat > "/tmp/marginbrief.service" <<EOF
[Unit]
Description=MarginBrief local agency intelligence
After=network.target
[Service]
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$(command -v npm) start
Restart=on-failure
User=$SERVICE_USER
[Install]
WantedBy=default.target
EOF
mkdir -p "$HOME/.config/systemd/user"
cp "/tmp/marginbrief.service" "$HOME/.config/systemd/user/marginbrief.service"
systemctl --user daemon-reload
systemctl --user enable --now marginbrief.service
printf '%s\n' "MarginBrief installed. Open http://127.0.0.1:8787 and complete setup."
