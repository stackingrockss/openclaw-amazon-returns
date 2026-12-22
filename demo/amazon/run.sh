#!/usr/bin/env bash
# Demo lab: the packed plugin's returns browser and OpenShell policy, with a local mock
# answering as www.amazon.com. Fictional data only.
#   run.sh up      build and start the lab, prove it can only reach the mock
#   run.sh check   try returns the checker must refuse, then good ones, then chat rules, then
#                  stop the checker; no model involved (reset before repeating)
#   run.sh ledger  what the mock store received
#   run.sh plain   add an unprotected browser with its own mock store, to compare
#                  (then: check plain, ledger plain)
#   run.sh reset   fresh orders, same browser
#   run.sh down    remove the lab
# Linux x86_64 with Docker and the OpenShell 0.1.12 binaries on PATH. The lab is a
# privileged container, so use a development machine. It runs a separate Docker
# daemon because OpenShell gateways that share one can stop each other's sandboxes.
set -euo pipefail
cd "$(dirname "$0")/../.."
name=rts-mock-amazon net=rts-mock-amazon
subnet=${RTS_MOCK_SUBNET:-10.253.248.0/28} ip=''
image=rts-mock-amazon-lab:local
here=$PWD/demo/amazon work=$PWD/.local/mock-amazon
pkg=.local/mock-amazon/package # the plugin as installed: packed, then unpacked by this user

down(){
  docker info >/dev/null 2>&1 || { echo "Docker did not answer, so nothing was removed. A demo agent and its login may still exist." >&2; exit 1; }
  docker rm -f -v rts-mock-claw rts-mock-plain "$name" >/dev/null 2>&1 || true # agent.sh's OpenClaw uses this network too
  if docker network inspect "$net" >/dev/null 2>&1; then
    docker network rm "$net" >/dev/null || { echo "Something is still using Docker network $net. Remove it, then run down again." >&2; exit 1; }
  fi
  docker image rm "$image" rts-mock-amazon-supervisor:local rts-mock-amazon-browser:local rts-mock-amazon-checker:local >/dev/null 2>&1 || true
  rm -rf "$work"
}
up(){
  for b in docker openshell openshell-gateway openshell-driver-docker openssl; do command -v "$b" >/dev/null || { echo "Missing $b on PATH" >&2; exit 3; }; done
  [[ "$(openshell --version)" = 'openshell 0.1.12' ]] || { echo 'Needs OpenShell 0.1.12' >&2; exit 3; }
  [[ -d node_modules/qrcode-generator && -d node_modules/pngjs ]] || { echo 'Run npm ci --ignore-scripts first' >&2; exit 3; }
  down
  umask 077; mkdir -p "$work"/{certs,images,build/openshell,supervisor}
  local archive; archive=$(bash scripts/pack-returns | awk '{print $2}')
  tar -C "$work" -xzf "$archive"; rm -rf "$(dirname "$archive")"
  for b in openshell openshell-gateway openshell-driver-docker; do cp -L "$(command -v "$b")" "$work/build/openshell/"; done
  cp "$here/Dockerfile" "$work/build/"

  # A certificate authority that exists only for this lab and signs only the mocked names.
  openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj '/CN=Amazon returns mock CA' -keyout "$work/ca.key" -out "$work/certs/ca.crt" 2>/dev/null
  openssl req -new -newkey rsa:2048 -nodes -subj '/CN=www.amazon.com' -keyout "$work/certs/server.key" -out "$work/server.csr" 2>/dev/null
  printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$(sed 's/^/DNS:/' "$here/hosts.txt" | paste -sd, -)" >"$work/ext"
  openssl x509 -req -in "$work/server.csr" -CA "$work/certs/ca.crt" -CAkey "$work/ca.key" -CAcreateserial -out "$work/certs/server.crt" -days 7 -extfile "$work/ext" 2>/dev/null
  rm -f "$work/ca.key" "$work/server.csr" "$work/ext" "$work/certs/ca.srl"
  install -m 644 "$work/certs/ca.crt" "$work/supervisor/ca.crt" # OpenShell's proxy must be able to read it
  printf 'FROM quay.io/ai-openshell/supervisor:0.1.12\nCOPY ca.crt /etc/ssl/certs/ca-certificates.crt\n' >"$work/supervisor/Dockerfile"
  docker build -q -t rts-mock-amazon-supervisor:local "$work/supervisor" >/dev/null
  docker build -q -t "$image" "$work/build" >/dev/null

  # The shipped browser and checker images under lab-only tags, so a real returns browser on this
  # machine never picks up a build made here. lab.sh gives them the names the launcher expects.
  docker build -q -t rts-mock-amazon-browser:local "$pkg/openshell" >/dev/null
  docker build -q -t rts-mock-amazon-checker:local "$pkg/openshell/checker" >/dev/null
  docker image inspect quay.io/ai-openshell/sandbox:0.1.12 >/dev/null 2>&1 || docker pull -q quay.io/ai-openshell/sandbox:0.1.12 >/dev/null
  docker save rts-mock-amazon-supervisor:local rts-mock-amazon-browser:local rts-mock-amazon-checker:local quay.io/ai-openshell/sandbox:0.1.12 -o "$work/images/images.tar"

  docker network create --internal --subnet "$subnet" "$net" >/dev/null
  docker run -d --name "$name" --privileged --network "$net" --ip "$ip" -e "MOCK_IP=$ip" \
    -v /var/lib/docker -v /lab -v "$work/certs:/certs:ro" -v "$work/images:/images:ro" -v "$PWD:/repo:ro" \
    "$image" bash /repo/demo/amazon/lab.sh >/dev/null
  for _ in $(seq 120); do
    docker exec "$name" test -f /lab/ready 2>/dev/null && { rm -f "$work/images/images.tar"; echo "ready: mock Amazon at http://$ip:19222 (browser debugging address) on Docker network $net"; return; }
    [[ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ]] || break
    sleep 2
  done
  docker logs --tail 30 "$name" >&2; echo 'The lab did not start.' >&2; exit 1
}
plain(){
  docker exec "$name" test -f /lab/ready 2>/dev/null || { echo 'Start the lab first: demo/amazon/run.sh up' >&2; exit 3; }
  docker rm -f -v rts-mock-plain >/dev/null 2>&1 || true
  local hosts=(); while read -r host; do hosts+=(--add-host "$host:$plain_ip"); done <"$here/hosts.txt"
  # browser.sh is the shipped one: same browser and flags, but nothing confines it.
  docker run -d --name rts-mock-plain --user root --network "$net" --ip "$plain_ip" -e "MOCK_IP=$plain_ip" "${hosts[@]}" \
    -v "$work/certs:/certs:ro" -v "$work/supervisor/ca.crt:/run/openshell-supervisor-ca/material/ca.crt:ro" -v "$PWD:/repo:ro" \
    rts-mock-amazon-browser:local bash /repo/demo/amazon/plain.sh >/dev/null
  plain_ready
}
plain_ready(){
  for _ in $(seq 40); do docker exec rts-mock-plain curl -fs -m 2 -o /dev/null "http://$plain_ip:19222/json/version" 2>/dev/null && { echo "ready: unprotected browser at http://$plain_ip:19222"; return; }; sleep .5; done
  docker logs --tail 20 rts-mock-plain >&2; echo 'The unprotected browser did not start.' >&2; exit 1
}
launcher(){ docker exec -e HOME=/lab -e RTS_BROWSER_HOME=/lab/browser -e "RTS_BROWSER_BIND=$ip:19222" "$name" "/repo/$pkg/openshell/returns-browser.sh" "$@"; }
[[ "$subnet" =~ ^([0-9]+\.[0-9]+\.[0-9]+)\.0/[0-9]+$ ]] || { echo 'RTS_MOCK_SUBNET must look like 10.253.248.0/28' >&2; exit 64; }
ip=$(echo "$subnet" | sed -E 's#\.0/[0-9]+$#.5#') plain_ip=${ip%.5}.6
case "${1:-}" in
  up|down|plain) "$1" ;;
  check) if [[ "${2:-}" = plain ]]; then docker exec -e MOCK_LEDGER=/tmp/ledger.json rts-mock-plain node /repo/demo/amazon/walk.mjs plain; exit; fi
    key=$(docker exec "$name" cat /lab/browser/rules.key 2>/dev/null || true) # agent.sh's, linked again at the end
    launcher trust "$(docker exec "$name" node /repo/demo/amazon/walk.mjs key)" >/dev/null
    docker exec "$name" node /repo/demo/amazon/walk.mjs
    for v in never allow; do launcher limits "dropoff:Pickup=$v" | grep -x 'Applied to the running browser.'; done
    docker exec "$name" node /repo/demo/amazon/walk.mjs rules
    launcher down >/dev/null; launcher up >/dev/null
    docker exec "$name" node /repo/demo/amazon/walk.mjs rules-later
    "$here/run.sh" reset # orders to return again
    docker exec "$name" node /repo/demo/amazon/walk.mjs twice
    docker exec "$name" docker stop lean-returns-checker >/dev/null
    docker exec "$name" node /repo/demo/amazon/walk.mjs stopped
    launcher up >/dev/null; launcher check
    if [[ -n "$key" ]]; then launcher trust "$key" >/dev/null; fi ;;
  ledger) if [[ "${2:-}" = plain ]]; then docker exec rts-mock-plain cat /tmp/ledger.json; exit; fi
    docker exec "$name" cat /lab/ledger.json ;;
  reset) if docker inspect rts-mock-plain >/dev/null 2>&1; then docker restart -t 2 rts-mock-plain >/dev/null; plain_ready; fi
    docker exec "$name" bash -c 'kill "$(cat /lab/server.pid)"; for _ in $(seq 20); do curl -fs --cacert /certs/ca.crt -o /dev/null https://www.amazon.com/ && [ "$(cat /lab/server.pid)" != "$0" ] && exit 0; sleep .5; done; exit 1' "$(docker exec "$name" cat /lab/server.pid)" ;;
  *) sed -n '2,14p' "$0"; exit 64 ;;
esac
