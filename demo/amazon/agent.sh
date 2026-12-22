#!/usr/bin/env bash
# A disposable OpenClaw with this plugin installed, connected to the mock lab.
#   agent.sh up [MODEL]   start it (default anthropic/claude-sonnet-5-6)
#   agent.sh login ...    add a model login, e.g. login --provider anthropic --method setup-token
#   agent.sh start        start its Gateway once a login is in place
#   agent.sh ask "..."    send the agent a message and print its reply
#   agent.sh use plain|protected   switch its browser (plain needs run.sh plain)
#   agent.sh files DIR    copy the drop-off sheet and screenshots out
#   agent.sh down         delete it, including the login
# Run "run.sh up" first. Its settings, login, cache and files are on in-memory mounts,
# not the container's disk (the host can still swap memory out). It can reach its model
# provider, but the Amazon names in hosts.txt are the mock and it has no shell or web tools.
set -euo pipefail
cd "$(dirname "$0")/../.."
name=rts-mock-claw lab=rts-mock-amazon
# OpenClaw 2026.12.8
image=${RTS_OPENCLAW_IMAGE:-ghcr.io/openclaw/openclaw@sha256:2c0a647bae370462135c9a81ec0f98bc40aab8158468255e2b504981410baf31}
claw(){ docker exec "$name" node dist/index.js "$@"; }
set_to(){ claw config set "$1" "$2" --strict-json >/dev/null; }

down(){
  docker rm -f -v "$name" >/dev/null 2>&1 || true
  local left; left=$(docker ps -aq --filter "name=^$name\$") || { echo "Docker did not answer, so $name and its login may still exist." >&2; exit 1; }
  [[ -z "$left" ]] || { echo "Could not delete $name. Its login is still there." >&2; exit 1; }
}
up(){
  local ip archive
  docker exec "$lab" test -f /lab/ready 2>/dev/null || { echo 'Start the lab first: demo/amazon/run.sh up' >&2; exit 3; }
  ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$lab\").IPAddress}}" "$lab")
  down
  local hosts=() host; while read -r host; do hosts+=(--add-host "$host:$ip"); done <demo/amazon/hosts.txt
  docker run -d --name "$name" --network bridge "${hosts[@]}" \
    --tmpfs /home/node/.openclaw:uid=1000,gid=1000,mode=700 --tmpfs /home/node/.cache:uid=1000,gid=1000,mode=700 \
    --tmpfs /tmp:uid=1000,gid=1000 --entrypoint sleep "$image" infinity >/dev/null
  docker network connect "$lab" "$name"
  [[ "$(docker exec "$name" getent ahostsv4 www.amazon.com | awk 'NR==1{print $1}')" = "$ip" ]] || { down; echo 'STOP: www.amazon.com is not the mock' >&2; exit 9; }
  archive=$(bash scripts/pack-returns | awk '{print $2}')
  docker exec -i "$name" sh -c 'cat > /tmp/lean-returns.tgz' <"$archive"
  claw plugins install /tmp/lean-returns.tgz --force --accept-capabilities >/dev/null
  set_to gateway.mode '"local"'
  set_to browser.profiles.amazon-returns "{\"cdpUrl\":\"http://$ip:19222\",\"attachOnly\":true}"
  set_to browser.ssrfPolicy.allowedHostnames "[\"$ip\",\"${ip%.5}.6\",\"www.amazon.com\"]"
  set_to plugins.entries.lean-returns.config '{"browserProfile":"amazon-returns"}'
  set_to tools.profile '"minimal"'
  set_to tools.alsoAllow '["read","browser","return_prefs","return_guard","return_rules","return_plan","return_sheet"]'
  set_to agents.defaults.model "\"${1:-anthropic/claude-sonnet-5-6}\""
  claw config validate >/dev/null
  # Link its chat rules, as the owner does once with /returnkey.
  docker exec "$lab" env HOME=/lab RTS_BROWSER_HOME=/lab/browser "RTS_BROWSER_BIND=$ip:19222" /repo/.local/mock-amazon/package/openshell/returns-browser.sh trust "$(docker exec "$name" node --input-type=module -e '
    const {book}=await import("/home/node/.openclaw/extensions/lean-returns/rules.mjs");
    console.log(book({runtime:{state:{resolveStateDir:()=>"/home/node/.openclaw"}}}).publicKey());')" >/dev/null
  echo 'Installed. Next: agent.sh login, then agent.sh start.'
}
use(){
  local ip; ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$lab\").IPAddress}}" "$lab")
  case "$1" in plain) ip=${ip%.5}.6 ;; protected) ;; *) echo 'Say plain or protected' >&2; exit 64 ;; esac
  set_to browser.profiles.amazon-returns "{\"cdpUrl\":\"http://$ip:19222\",\"attachOnly\":true}"
  docker exec "$name" pkill -f 'gateway --bind' || true
  for _ in $(seq 30); do docker exec "$name" pgrep -f 'gateway --bind' >/dev/null || break; sleep 1; done
  start
}
start(){
  docker exec -d "$name" sh -c 'node dist/index.js gateway --bind loopback --port 18789 >/tmp/gateway.log 2>&1'
  # Wait for its port before using the CLI, which can stop a Gateway that is still starting.
  for _ in $(seq 60); do docker exec "$name" node -e 'fetch("http://127.0.0.1:18789/").then(()=>process.exit(0),()=>process.exit(1))' && break; sleep 1; done
  for _ in $(seq 60); do claw browser --browser-profile amazon-returns tabs >/dev/null 2>&1 && { echo ready; return; }; sleep 1; done
  docker exec "$name" tail -20 /tmp/gateway.log >&2; exit 1
}
files(){ mkdir -p "$1"; docker exec "$name" tar -C /home/node/.openclaw/media -cf - . | tar -C "$1" -xf -; }

case "${1:-}" in
  up) up "${2:-}" ;;
  login) shift; docker exec -it "$name" node dist/index.js models auth login "$@" ;;
  ask) claw agent --session-id "${RTS_SESSION:-demo}" --timeout 600 -m "${2:?Say what to ask}" ;;
  use) use "${2:-}" ;;
  files) files "${2:?Name a folder}" ;;
  start|down) "$1" ;;
  *) sed -n '2,12p' "$0"; exit 64 ;;
esac
