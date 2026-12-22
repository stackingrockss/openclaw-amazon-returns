#!/bin/sh
# Returns browser inside OpenShell: trust OpenShell's inspection CA, then run
# Chromium. Chromium's own sandbox can't start here, so OpenShell confines the
# whole browser instead; that does not isolate one web page from another. The
# debugging port is loopback-only inside the sandbox.
set -eu
db="$HOME/.pki/nssdb"
mkdir -p "$db" "$HOME/profile"
[ -f "$db/cert9.db" ] || certutil -d "sql:$db" -N --empty-password
certutil -d "sql:$db" -D -n openshell 2>/dev/null || true
certutil -d "sql:$db" -A -t C,, -n openshell -i /run/openshell-supervisor-ca/material/ca.crt
major=$(/usr/lib/chromium/chromium --version | sed -n 's/^Chromium \([0-9]*\)\..*/\1/p')
exec /usr/lib/chromium/chromium --headless=new --no-sandbox --disable-gpu --no-zygote --disable-dev-shm-usage --disable-quic \
  --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --user-data-dir="$HOME/profile" \
  --no-first-run --no-default-browser-check --window-size=1280,1600 --lang=en-US \
  --user-agent="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$major.0.0.0 Safari/537.36" about:blank
