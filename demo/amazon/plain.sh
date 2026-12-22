#!/usr/bin/env bash
# The same browser with no OpenShell around it, and its own copy of the mock store.
# Lab only: it exists to show the plugin refusing it and a purchase going through.
set -euo pipefail
stop(){ echo "STOP: $*" >&2; exit 9; }
export MOCK_CERTS=/certs MOCK_LEDGER=/tmp/ledger.json HOME=/tmp/home
if curl -s -m 4 -o /dev/null https://1.1.1.1; then stop 'this container can reach the internet'; fi
while read -r host; do
  [[ "$(getent ahostsv4 "$host" | awk 'NR==1{print $1}')" = "$MOCK_IP" ]] || stop "$host is not the mock"
done </repo/demo/amazon/hosts.txt
node /repo/demo/amazon/server.mjs >>/tmp/site.log 2>&1 &
for _ in $(seq 30); do curl -fs -m 2 --cacert /certs/ca.crt -o /dev/null https://www.amazon.com/ && break; sleep .5; done
curl -s -m 5 --cacert /certs/ca.crt -D - -o /dev/null https://www.amazon.com/ | grep -qi '^x-mock-amazon: 1' || stop 'www.amazon.com did not answer as the mock'
mkdir -p "$HOME"; rm -f "$HOME"/profile/Singleton*
/opt/rts/browser.sh >/tmp/browser.log 2>&1 &
exec node -e '
  const net=require("node:net");
  net.createServer(a=>{ const b=net.connect(9222,"127.0.0.1"); a.pipe(b).pipe(a); a.on("error",()=>b.destroy()); b.on("error",()=>a.destroy()); }).listen(19222,process.env.MOCK_IP);'
