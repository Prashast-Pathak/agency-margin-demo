#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${MARGINBRIEF_ENV:-$APP_DIR/.env}"
if [[ ! -f "$ENV_FILE" ]]; then
  umask 077
  printf 'NODE_ENV=production\nPORT=8787\nBIND_HOST=127.0.0.1\nAPI_TOKEN=%s\nTOKEN_ENC_KEY=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > "$ENV_FILE"
fi
cd "$APP_DIR"
npm install --omit=dev
set -a
source "$ENV_FILE"
set +a
security add-generic-password -U -a "$USER" -s marginbrief-api-token -w "$API_TOKEN" >/dev/null
security add-generic-password -U -a "$USER" -s marginbrief-token-enc-key -w "$TOKEN_ENC_KEY" >/dev/null
LAUNCHER="$APP_DIR/scripts/run-macos.sh"
cat > "$LAUNCHER" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
set -a
source "$APP_DIR/.env"
set +a
export API_TOKEN="$(security find-generic-password -a "$USER" -s marginbrief-api-token -w)"
export TOKEN_ENC_KEY="$(security find-generic-password -a "$USER" -s marginbrief-token-enc-key -w)"
exec npm --prefix "$APP_DIR" start
EOF
chmod 700 "$LAUNCHER"
PLIST="$HOME/Library/LaunchAgents/com.marginbrief.local.plist"
mkdir -p "$(dirname "$PLIST")"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.marginbrief.local</string>
<key>WorkingDirectory</key><string>$APP_DIR</string>
<key>ProgramArguments</key><array><string>$LAUNCHER</string></array>
<key>EnvironmentVariables</key><dict><key>NODE_ENV</key><string>production</string><key>BIND_HOST</key><string>127.0.0.1</string><key>PORT</key><string>8787</string></dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>
EOF
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"
printf '%s\n' "MarginBrief installed. Open http://127.0.0.1:8787 and complete setup."
