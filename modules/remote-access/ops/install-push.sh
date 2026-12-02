#!/bin/bash
# Installs Workbench's own push server (ntfy) on the remote-access relay and prints the code to paste into Home:
# Settings -> Basic Settings -> Phone notifications. Run as root on the relay: sudo bash install-push.sh
#
# - ntfy listens on 127.0.0.1 only; the existing remote-access nginx site forwards https://<relay>/wb-push/ to it.
# - Nobody can read or write without a token: Home gets a publish-only token, phones a read-only one, for one random topic.
# - Messages are kept 12 hours so a phone that was offline catches up. No web app, no sign-up.
# - Safe to run again: the topic and tokens are kept in /etc/ntfy/workbench-push.env and printed again.
# - sudo bash install-push.sh --rotate revokes every old token and makes a new topic and tokens (paste the new code into Home
#   and turn notifications on again on each phone).
set -euo pipefail
ROTATE=0; [ "${1:-}" = "--rotate" ] && ROTATE=1
VERSION=2.38.3
PORT=2586
STATE=/etc/ntfy/workbench-push.env
SNIPPET=/etc/nginx/snippets/workbench-push.conf

[ "$(id -u)" = 0 ] || { echo "Run as root: sudo bash $0"; exit 1; }
for tool in curl nginx systemctl sha256sum tar base64; do command -v "$tool" >/dev/null || { echo "Missing: $tool"; exit 1; }; done

# 1. The remote-access site: the nginx server block whose TLS session cache is WorkbenchAccessTLS.
SITE=$(grep -rlE 'shared:WorkbenchAccessTLS' /etc/nginx/ 2>/dev/null | grep -v '\.before-push$' | head -1 || true)
[ -n "$SITE" ] || { echo "The remote-access nginx site was not found under /etc/nginx."; exit 1; }
SITE=$(readlink -f "$SITE")
HOST=$(awk '/listen[^;]*ssl/{tls=1} tls && /server_name/{gsub(/;/,"",$2); print $2; exit}' "$SITE")
HTTPS_PORT=$(grep -oE 'listen +[0-9]+ +ssl' "$SITE" | head -1 | grep -oE '[0-9]+' || echo 443)
[ -n "$HOST" ] || { echo "No server_name in $SITE."; exit 1; }
ORIGIN="https://$HOST"; [ "$HTTPS_PORT" = 443 ] || ORIGIN="$ORIGIN:$HTTPS_PORT"
echo "Remote-access site: $SITE ($ORIGIN)"

# 2. ntfy from the official release, checked against the release's checksums.
case "$(uname -m)" in x86_64) ARCH=amd64 ;; aarch64|arm64) ARCH=arm64 ;; armv7l) ARCH=armv7 ;; *) echo "Unsupported CPU: $(uname -m)"; exit 1 ;; esac
if ! /usr/local/bin/ntfy --help 2>/dev/null | grep -q . || [ "$(/usr/local/bin/ntfy --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)" != "$VERSION" ]; then
  WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
  NAME="ntfy_${VERSION}_linux_${ARCH}"
  curl -fsSL -o "$WORK/$NAME.tar.gz" "https://github.com/binwiederhier/ntfy/releases/download/v$VERSION/$NAME.tar.gz"
  curl -fsSL -o "$WORK/checksums.txt" "https://github.com/binwiederhier/ntfy/releases/download/v$VERSION/checksums.txt"
  (cd "$WORK" && grep " $NAME.tar.gz\$" checksums.txt | sha256sum -c --quiet -) || { echo "Checksum mismatch for $NAME.tar.gz"; exit 1; }
  tar -xzf "$WORK/$NAME.tar.gz" -C "$WORK"
  install -m 0755 "$WORK/$NAME/ntfy" /usr/local/bin/ntfy
  echo "Installed ntfy $VERSION"
fi
id ntfy >/dev/null 2>&1 || useradd --system --home-dir /var/lib/ntfy --shell /usr/sbin/nologin ntfy
mkdir -p /etc/ntfy /var/lib/ntfy /var/cache/ntfy
cat > /etc/ntfy/server.yml <<EOF
# Workbench push server, written by install-push.sh. Reachable only through nginx at $ORIGIN/wb-push/.
listen-http: "127.0.0.1:$PORT"
behind-proxy: true
cache-file: "/var/cache/ntfy/cache.db"
cache-duration: "12h"
auth-file: "/var/lib/ntfy/user.db"
auth-default-access: "deny-all"
enable-signup: false
enable-login: false
web-root: "disable"
keepalive-interval: "45s"
EOF
cat > /etc/systemd/system/ntfy.service <<'EOF'
[Unit]
Description=ntfy server (Workbench phone notifications)
After=network.target

[Service]
User=ntfy
Group=ntfy
RuntimeDirectory=ntfy
ExecStart=/usr/local/bin/ntfy serve --no-log-dates
ExecReload=/bin/kill --signal HUP $MAINPID
Restart=on-failure
LimitNOFILE=10000
NoNewPrivileges=true
PrivateDevices=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true

[Install]
WantedBy=multi-user.target
EOF

# ntfy creates its user database on first start; the user and token commands below need it.
chown -R ntfy:ntfy /var/lib/ntfy /var/cache/ntfy
systemctl daemon-reload
systemctl enable ntfy >/dev/null 2>&1
systemctl restart ntfy
wait_ntfy() { for _ in $(seq 1 20); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/v1/health" 2>/dev/null && return 0; sleep 1; done; echo "ntfy did not start: journalctl -u ntfy"; exit 1; }
wait_ntfy

# 3. One topic and two tokens, created once (or again with --rotate, revoking every old token first).
if [ "$ROTATE" = 1 ] && [ -f "$STATE" ]; then
  # shellcheck disable=SC1090
  . "$STATE"
  for user in wb-home wb-phone; do
    for token in $(ntfy token list "$user" 2>/dev/null | grep -oE 'tk_[A-Za-z0-9]{29}'); do ntfy token remove "$user" "$token" >/dev/null; done
    ntfy access --reset "$user" "$TOPIC" >/dev/null 2>&1 || true
  done
  rm -f "$STATE"
  echo "Old topic and tokens revoked."
fi
if [ -f "$STATE" ]; then
  # shellcheck disable=SC1090
  . "$STATE"
else
  TOPIC="wb-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  for user in wb-home wb-phone; do
    ntfy user list 2>/dev/null | grep -q "^user $user " || NTFY_PASSWORD="$(head -c 24 /dev/urandom | base64 | tr -d '/+=')" ntfy user add "$user" >/dev/null
  done
  ntfy access wb-home "$TOPIC" wo >/dev/null
  ntfy access wb-phone "$TOPIC" ro >/dev/null
  SEND=$(ntfy token add --label=workbench-home wb-home 2>&1 | grep -oE 'tk_[A-Za-z0-9]{29}' | head -1)
  READ=$(ntfy token add --label=workbench-phone wb-phone 2>&1 | grep -oE 'tk_[A-Za-z0-9]{29}' | head -1)
  [ -n "$SEND" ] && [ -n "$READ" ] || { echo "Could not create the tokens."; exit 1; }
  (umask 077; printf 'TOPIC=%s\nSEND=%s\nREAD=%s\n' "$TOPIC" "$SEND" "$READ" > "$STATE")
fi
# Tokens are stored in the user database and messages in the cache: readable by ntfy only.
chown -R ntfy:ntfy /var/lib/ntfy /var/cache/ntfy
chmod 750 /var/lib/ntfy /var/cache/ntfy
find /var/lib/ntfy /var/cache/ntfy -type f -exec chmod 640 {} +
systemctl restart ntfy
wait_ntfy

# 4. nginx: forward /wb-push/ to ntfy inside the remote-access site; roll back if nginx rejects it.
mkdir -p "$(dirname "$SNIPPET")"
cat > "$SNIPPET" <<EOF
# Workbench push server (ntfy), written by install-push.sh. The prefix is stripped: ntfy sees /<topic>/json and POST /.
location ^~ /wb-push/ {
    # Only publishing and topic streams are needed; the account API (which could mint more tokens) stays closed.
    location ^~ /wb-push/v1/ { return 403; }
    proxy_pass http://127.0.0.1:$PORT/;
    proxy_http_version 1.1;
    proxy_set_header Host \$http_host;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_set_header Upgrade \$http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_redirect off;
    proxy_read_timeout 3m;
    proxy_send_timeout 3m;
    client_max_body_size 64k;
}
EOF
CHANGED=0
if ! grep -q 'workbench-push.conf' "$SITE"; then
  CHANGED=1
  cp -a "$SITE" "$SITE.before-push"
  awk -v line="    include $SNIPPET;" '/shared:WorkbenchAccessTLS/{tls=1} tls && !done && /^[[:space:]]*location \/ \{/{print line; done=1} {print}' "$SITE.before-push" > "$SITE"
  grep -q 'workbench-push.conf' "$SITE" || { cp -a "$SITE.before-push" "$SITE"; echo "Could not find 'location / {' in the TLS server block of $SITE."; exit 1; }
fi
if ! nginx -t >/dev/null 2>&1; then
  # Only this run's own edit is undone; an older backup could revert later changes to the site.
  if [ "$CHANGED" = 1 ]; then cp -a "$SITE.before-push" "$SITE"; nginx -t || true; echo "nginx rejected the change; the site was restored."
  else nginx -t || true; echo "nginx -t fails (the site already had the push include); nothing was changed."; fi
  exit 1
fi
systemctl reload nginx

# 5. Check it end to end: through nginx with the public name, and that a request without a token is refused.
RESOLVE="$HOST:$HTTPS_PORT:127.0.0.1"
curl -fsS --resolve "$RESOLVE" -o /dev/null -H "Authorization: Bearer $SEND" -H 'content-type: application/json' \
  -d "{\"topic\":\"$TOPIC\",\"title\":\"Workbench\",\"message\":\"push server installed\",\"tags\":[\"install\"]}" "$ORIGIN/wb-push/" \
  || { echo "Publishing through nginx failed."; exit 1; }
curl -fsS --resolve "$RESOLVE" -H "Authorization: Bearer $READ" "$ORIGIN/wb-push/$TOPIC/json?poll=1&since=5m" | grep -q '"event":"message"' \
  || { echo "Reading through nginx failed."; exit 1; }
ANON=$(curl -s --resolve "$RESOLVE" -o /dev/null -w '%{http_code}' "$ORIGIN/wb-push/$TOPIC/json?poll=1")
[ "$ANON" = 403 ] || [ "$ANON" = 401 ] || { echo "Warning: a request without a token got HTTP $ANON."; }
ACCOUNT=$(curl -s --resolve "$RESOLVE" -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $READ" "$ORIGIN/wb-push/v1/account")
[ "$ACCOUNT" = 403 ] || { echo "Warning: the account API answered HTTP $ACCOUNT through nginx."; }

CODE=$(printf '{"url":"%s/wb-push","topic":"%s","send":"%s","read":"%s"}' "$ORIGIN" "$TOPIC" "$SEND" "$READ" | base64 | tr -d '\n=' | tr '+/' '-_')
echo
echo "Push server is running. Paste this whole line into Home: Settings -> Basic Settings -> Phone notifications"
echo
echo "wbpush:$CODE"
echo
