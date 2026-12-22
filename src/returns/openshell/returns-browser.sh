#!/usr/bin/env bash
# Run the returns browser inside NVIDIA OpenShell on this host.
#   returns-browser.sh up                   start (or resume) with the current policy
#   returns-browser.sh connect [CONTAINER]  make it reachable from OpenClaw, test that,
#                                           and print the OpenClaw settings to apply.
#                                           Name the container if OpenClaw runs in Docker.
#   returns-browser.sh check                confirm OpenShell and the return checker are blocking
#   returns-browser.sh trust KEY            let this OpenClaw's plugin set rules from chat;
#                                           send it /returnkey to get the command
#   returns-browser.sh limits [NAME=allow|ask|never ...]
#                                           show or change what a return may ask Amazon for;
#                                           applies to a running browser straight away.
#                                           Put --new first to add a drop-off type this
#                                           version doesn't know yet
#   returns-browser.sh status               show what is running
#   returns-browser.sh down                 stop, keeping the Amazon sign-in
#   returns-browser.sh reset                delete the browser, its sign-in and its image
# Needs Docker and the OpenShell 0.1.12 binaries (openshell, openshell-gateway,
# openshell-driver-docker) on PATH. Run `up` again after the host restarts.
# Whoever can reach the debugging address controls the signed-in browser, so it
# is published on loopback, or by `connect` on that container's Docker network.
# This script never changes a firewall; `connect` prints the rule if one is needed.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
home=${RTS_BROWSER_HOME:-$HOME/.local/share/lean-returns-browser}
name=lean-returns
profile=amazon-returns
bind=${RTS_BROWSER_BIND:-$(cat "$home/bind" 2>/dev/null || echo 127.0.0.1:19222)}
tag=$(cat "$here/Dockerfile" "$here/browser.sh" | sha256sum | cut -c1-12)
image=lean-returns-browser:$tag
checker_tag=$(LC_ALL=C; cat "$here"/checker/* | sha256sum | cut -c1-12) # the same file order in every shell
checker_image=lean-returns-checker:$checker_tag
rules_key=$(cat "$home/rules.key" 2>/dev/null || true) # public, so not a secret
limit='^(card|balance|replacement|paid_dropoff|dropoff:[A-Za-z][A-Za-z0-9_]{0,63})=(allow|ask|never)$'
export XDG_STATE_HOME=$home/state XDG_CONFIG_HOME=$home/config XDG_DATA_HOME=$home/data XDG_CACHE_HOME=$home/cache XDG_RUNTIME_DIR=$home/run
export OPENSHELL_LOCAL_TLS_DIR=$home/state/openshell/tls OPENSHELL_SUPERVISOR_IMAGE=quay.io/ai-openshell/supervisor:0.1.12 OPENSHELL_GATEWAY=$name
unset OPENSHELL_GATEWAY_ENDPOINT OPENSHELL_GATEWAY_INSECURE

die(){ local code=$1; shift; printf '%s\n' "$@" >&2; exit "$code"; }
[[ "$bind" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}:[0-9]{2,5}$ ]] || die 64 'RTS_BROWSER_BIND must be IPv4:port'
[[ "$bind" != 0.0.0.0:* ]] || die 64 'Refusing 0.0.0.0: that would hand the signed-in browser to the whole network'
need(){
  for b in docker openshell openshell-gateway openshell-driver-docker curl; do
    command -v "$b" >/dev/null || die 3 "Missing $b on PATH"
  done
  [[ "$(openshell --version)" = 'openshell 0.1.12' ]] || die 3 'Needs OpenShell 0.1.12'
}
# A saved process ID counts only while it still belongs to OpenShell, so a
# reused ID after a restart is never signalled.
alive(){ local p; p=$(cat "$home/$1.pid" 2>/dev/null) && [[ "$(cat "/proc/$p/comm" 2>/dev/null)" = openshell* ]]; }
stop(){ if alive "$1"; then kill "$(cat "$home/$1.pid")"; fi; rm -f "$home/$1.pid"; }
cdp(){ curl -fsS --noproxy '*' --max-time 3 "http://$bind/json/version" >/dev/null 2>&1; }
exists(){ openshell sandbox get "$name" >/dev/null 2>&1; }
free(){ ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# The saved local port for $1, or a free one from $2 to $3.
port(){
  local port p; port=$(cat "$home/$1.port" 2>/dev/null || true)
  if [[ -z "$port" ]]; then
    for p in $(seq "$2" "$3"); do if free "$p"; then port=$p; break; fi; done
    [[ -n "$port" ]] || die 1 "No free local port from $2 to $3"
    echo "$port" >"$home/$1.port"
  fi
  echo "$port"
}
# The checker shares the host's network so that it can listen on 127.0.0.1 only,
# where OpenShell's gateway and supervisor both reach it.
build_checker(){
  docker image inspect "$checker_image" >/dev/null 2>&1 || docker build -q -t "$checker_image" "$here/checker" >/dev/null ||
    die 1 'Could not build the return checker, which needs the internet once. Nothing was changed.'
}
checker(){
  local port=$1
  checking && return
  docker rm -f "$name-checker" >/dev/null 2>&1 || true
  free "$port" || die 1 "Port $port is in use by something else. Free it, then run up again."
  docker run -d --name "$name-checker" --network host --read-only --cap-drop ALL --security-opt no-new-privileges \
    --memory 256m --pids-limit 64 -e "PORT=$port" -e "RULES_KEY=$rules_key" --label "rules-key=$rules_key" "$checker_image" >/dev/null
  for _ in $(seq 30); do grep -q '^ready$' <<<"$(docker logs "$name-checker" 2>&1)" && { drop_old_checkers; return; }; sleep 1; done
  die 1 "The return checker did not start; see docker logs $name-checker"
}
drop_old_checkers(){ docker image ls --format '{{.Repository}}:{{.Tag}}' lean-returns-checker | grep -vxF "$checker_image" | xargs -r docker image rm >/dev/null 2>&1 || true; }
checking(){ [[ "$(docker inspect -f '{{.State.Running}} {{.Config.Image}} {{index .Config.Labels "rules-key"}}' "$name-checker" 2>/dev/null)" = "true $checker_image $rules_key" ]]; }
gateway(){
  local port check_port want
  port=$(port gateway 18891 18990); check_port=$(port checker 18991 19090)
  want="# Written by returns-browser.sh for checker $checker_tag
[openshell]
version = 2

[[openshell.supervisor.middleware]]
name = \"return-check\"
grpc_endpoint = \"http://127.0.0.1:$check_port\"
allow_insecure_transport = true
max_payload_bytes = 1048576
timeout = \"2s\"
binding_policy = \"exact\"
bindings = [\"http_request_pre_credentials\", \"http_response_pre_return\"]"
  build_checker
  # An OpenShell started without this checker has to restart; that keeps the sign-in.
  if alive gateway && [[ "$(cat "$home/gateway.toml" 2>/dev/null)" != "$want" ]]; then down >/dev/null; fi
  checker "$check_port"
  alive gateway && return
  echo "$want" >"$home/gateway.toml"
  free "$port" || die 1 "Port $port is in use by something else. Free it, then run up again."
  [[ -d "$OPENSHELL_LOCAL_TLS_DIR" ]] || openshell-gateway generate-certs --output-dir "$OPENSHELL_LOCAL_TLS_DIR" --server-san host.openshell.internal >/dev/null 2>&1
  setsid nohup openshell-gateway --config "$home/gateway.toml" --name "$name" --port "$port" --compute-driver docker >"$home/gateway.log" 2>&1 </dev/null &
  echo $! >"$home/gateway.pid"
  sleep 1
  openshell gateway add "https://127.0.0.1:$port" --local --name "$name" >/dev/null 2>&1 || true
  for _ in $(seq 45); do openshell sandbox list >/dev/null 2>&1 && return; sleep 1; done
  die 1 "OpenShell did not start; see $home/gateway.log"
}
forward(){
  if alive forward && [[ "$(cat "$home/bind" 2>/dev/null)" = "$bind" ]]; then return; fi
  stop forward
  setsid nohup openshell forward service --target-port 9222 --local "$bind" "$name" >"$home/forward.log" 2>&1 </dev/null &
  echo $! >"$home/forward.pid"
  echo "$bind" >"$home/bind"
}
# The NAME=VALUE lines of a limits file, or a failure if any line is unclear.
read_limits(){
  local line n seen=' '
  [[ -f "$1" && ! -L "$1" && -O "$1" ]] || die 2 "$1 must be your own regular file"
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "$line" || "$line" = '#'* ]] && continue
    [[ "$line" =~ $limit ]] || die 2 "$1 has a line that isn't NAME=allow, NAME=ask or NAME=never: $line"
    [[ "$seen" != *" ${line%%=*} "* ]] || die 2 "$1 lists ${line%%=*} twice"
    seen+="${line%%=*} "; echo "$line"
  done <"$1"
  for n in card balance replacement paid_dropoff; do [[ "$seen" = *" $n "* ]] || die 2 "$1 is missing $n"; done
}
# The shipped policy with the owner's limits filled in.
write_policy(){
  local config
  [[ -e "$home/limits" || -L "$home/limits" ]] || install -m 600 "$here/limits" "$home/limits"
  config=$(read_limits "$home/limits")
  config=$(sed 's/\(.*\)=\(.*\)/"\1": "\2"/' <<<"$config" | paste -sd, -)
  sed "s/^    config: {}$/    config: {$config}/" "$here/policy.yaml" >"$home/policy.yaml"
  grep -qxF "    config: {$config}" "$home/policy.yaml" || die 1 'Could not put the limits into the policy'
  openshell policy lint "$home/policy.yaml" >/dev/null || die 1 'policy.yaml is not valid'
}
set_policy(){
  openshell policy set --policy "$home/policy.yaml" --wait "$name" >"$home/policy.log" 2>&1 ||
    die 5 "Could not apply the current policy (see $home/policy.log)." \
      'Run down, then up: that keeps your Amazon sign-in.' \
      'Only if that fails too, run reset, then up, and sign in again.'
}
# Drop-off types seen on Amazon so far: the ones the shipped limits list.
known(){ sed -n 's/^\(dropoff:.*\)=.*/\1/p' "$here/limits"; }
limits(){
  local change what new=$home/limits.new any=''
  if [[ "${1:-}" = --new ]]; then any=1; shift; (($#)) || die 64 'Name the new drop-off type, for example: limits --new dropoff:NAME=allow'; fi
  if (($#)); then need; fi # before anything is saved
  mkdir -p "$home"; chmod 700 "$home"
  [[ -e "$home/limits" || -L "$home/limits" ]] || install -m 600 "$here/limits" "$home/limits"
  read_limits "$home/limits" >"$new"
  if (($#)); then
    for change; do
      [[ "$change" =~ $limit ]] || { rm -f "$new"; die 64 "Not a limit: $change" 'Use NAME=allow, NAME=ask or NAME=never, for example dropoff:Pickup=never'; }
      what=${change%%=*}
      if [[ "$what" = dropoff:* && -z "$any" ]] && ! known | grep -qxF "$what"; then
        rm -f "$new"
        die 64 "Nothing was changed: ${what#dropoff:} isn't a drop-off type this version knows. Amazon's names are:" "$(known | sed 's/^dropoff:/  /')" \
          "If Amazon really uses ${what#dropoff:}, add it with: limits --new $change"
      fi
      if grep -q "^${change%%=*}=" "$new"; then sed -i "s/^${change%%=*}=.*/$change/" "$new"; else echo "$change" >>"$new"; fi
    done
    { sed -n '/^#/p' "$here/limits"; cat "$new"; } >"$home/limits"
    if alive gateway; then
      # If the new limits can't be applied, close the address and say so.
      trap 'stop forward; echo "Your change is saved but NOT applied. The browser address is now closed, so no return can run on the old limits. Run down, then up." >&2' EXIT
      write_policy; set_policy
      trap - EXIT; echo 'Applied to the running browser.'
    else echo 'Saved but NOT applied yet: the browser is not running. They apply at the next up.'; fi
  fi
  cat "$new"
  what=$(sed -n 's/^\(dropoff:.*\)=.*/\1/p' "$new" | grep -vxF -f <(known) || true); rm -f "$new"
  [[ -z "$what" ]] || printf '%s\n' "Not a drop-off type this version knows, so it only matters if Amazon uses exactly this name:" "$(sed 's/^dropoff:/  /' <<<"$what")" >&2
}
up(){
  need
  build_checker # first, so a failed download leaves a running browser as it is
  # Never expose a browser that may still run an older policy: any failure below
  # closes its address.
  trap 'stop forward' EXIT
  mkdir -p "$home"/{state,config,data,cache,run}; chmod 700 "$home" "$home/run"
  write_policy
  gateway
  if exists; then
    [[ "$(cat "$home/image" 2>/dev/null)" = "$image" ]] || die 5 'The browser image changed. Run reset, then up, and sign in to Amazon again.'
    openshell sandbox start "$name" >/dev/null 2>&1 || true
    set_policy
  else
    docker image inspect "$image" >/dev/null 2>&1 || docker build -q --no-cache -t "$image" "$here" >/dev/null
    timeout 90 openshell sandbox create --name "$name" --from "$image" --policy "$home/policy.yaml" --detach -- /opt/rts/browser.sh >/dev/null
    echo "$image" >"$home/image"
  fi
  forward
  for _ in $(seq 30); do cdp && { trap - EXIT; echo "ready http://$bind"
    [[ -n "$rules_key" ]] || echo 'One step left: send /returnkey to your OpenClaw and run the command it shows. Until then, returns are refused.'
    return; }; sleep 1; done
  die 1 "Browser did not come up; see $home/*.log" 'Run down, then up: that keeps your Amazon sign-in.'
}
connect(){
  local box=${1:-} port=${bind##*:} ip='' host=127.0.0.1
  if [[ -n "$box" ]]; then
    read -r ip host < <(docker inspect "$box" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.Gateway}}{{"\n"}}{{end}}' 2>/dev/null) || true
    [[ "$ip" =~ ^[0-9.]+$ && "$host" =~ ^[0-9.]+$ ]] || die 1 "No Docker bridge network found for container '$box'"
  fi
  bind=$host:$port
  up
  if [[ -n "$box" ]] && ! docker exec "$box" node -e "fetch('http://$bind/json/version',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"; then
    die 4 "OpenClaw's container can't reach the returns browser. A host firewall is probably blocking it." \
      'With ufw, allow only that container to reach only this port, then run connect again:' \
      "  sudo ufw allow from $ip to $host port $port proto tcp comment 'returns browser'" \
      'If the container later gets a new address, run connect again for the updated rule.'
  fi
  trap 'stop forward' EXIT; check; trap - EXIT
  printf '%s\n' "OpenClaw can reach the returns browser. Apply these settings where OpenClaw runs:" \
    "  openclaw config set browser.profiles.$profile '{\"cdpUrl\":\"http://$bind\",\"attachOnly\":true}' --strict-json" \
    "  openclaw config set plugins.entries.lean-returns.config '{\"browserProfile\":\"$profile\"}' --strict-json"
  [[ "$host" = 127.0.0.1 ]] || printf '%s\n' '' \
    "OpenClaw's browser tool also refuses private addresses unless you list them. See what is listed now:" \
    '  openclaw config get browser.ssrfPolicy.allowedHostnames' \
    "then set that list plus $host, keeping any entries already there. If it was empty:" \
    "  openclaw config set browser.ssrfPolicy.allowedHostnames '[\"$host\"]' --strict-json" \
    "This lets every agent's browser on this OpenClaw open $host, not only this agent's." \
    "If browser.ssrfPolicy wasn't set before, it also ends OpenClaw's automatic access to localhost pages;" \
    'add "localhost" and "127.0.0.1" to the list if your agents preview local sites.' ''
  echo "Then open the $profile profile in the Control UI browser panel and sign in to Amazon."
}
down(){
  stop forward
  # Close Chromium through its debugging port (inside the sandbox) so the
  # Amazon sign-in is written to disk before the sandbox stops.
  openshell sandbox exec -n "$name" --no-login-shell -- node -e '
    fetch("http://127.0.0.1:9222/json/version").then(r=>r.json()).then(v=>new Promise(done=>{
      const ws=new WebSocket(v.webSocketDebuggerUrl);
      ws.onopen=()=>ws.send(JSON.stringify({id:1,method:"Browser.close"}));
      ws.onclose=done; setTimeout(done,8000);
    })).catch(()=>{})' >/dev/null 2>&1 || true
  sleep 2
  openshell sandbox stop "$name" >/dev/null 2>&1 || true
  stop gateway
  docker rm -f "$name-checker" >/dev/null 2>&1 || true
  echo stopped
}
# The plugin signs chat rules; the checker accepts them only with this public key.
trust(){
  local key=${1:-} off
  [[ "$key" =~ ^[A-Za-z0-9_-]{43}$ ]] || die 64 'Send /returnkey to your OpenClaw and run the command it shows.'
  mkdir -p "$home"; chmod 700 "$home"
  if alive gateway; then
    need; rules_key=$key; build_checker
    echo "$key" >"$home/rules.key"
    checker "$(port checker 18991 19090)"
    echo 'Linked. Rules you set in chat are now enforced. A return that was in progress has to start again.'
  else echo "$key" >"$home/rules.key"; echo 'Linked. It takes effect at the next up.'; fi
  [[ -f "$home/limits" ]] || return 0
  off=$(sed -n 's/^\(balance\|replacement\)=never$/\1=ask/p' "$home/limits" | paste -sd' ' -)
  [[ -z "$off" ]] || echo "Chat can't turn on what your limits never allow. To let it ask you first: $here/returns-browser.sh limits $off"
}
status(){
  if alive gateway; then echo "gateway: running"; else echo "gateway: stopped"; fi
  if checking; then echo "checker: running"; else echo "checker: stopped"; fi
  if [[ -n "$rules_key" ]]; then echo "chat rules: linked"; else echo "chat rules: not linked, so returns are refused. Send /returnkey to your OpenClaw"; fi
  local info; info=$(openshell sandbox get "$name" 2>/dev/null || true)
  if [[ -n "$info" ]]; then echo "sandbox: $(grep -i -m1 phase <<<"$info" | tr -s ' ' | sed 's/^ //')"; else echo "sandbox: none"; fi
  if alive forward; then echo "forward: $bind"; else echo "forward: stopped"; fi
  if cdp; then echo "browser: reachable"; else echo "browser: unreachable"; fi
}
check(){
  local try out
  for try in 'GET /lean-returns-guard/v1' 'GET /gp/buy/lean-returns-guard' 'POST /lean-returns-unlisted-post'; do
    out=$(openshell sandbox exec -n "$name" --no-login-shell -- curl -s -X "${try%% *}" -w '\n%{http_code}' "https://www.amazon.com${try#* }" || true)
    [[ "$(tail -n1 <<<"$out")" = 403 ]] && grep -q '"error":"policy_denied"' <<<"$out" || die 1 "NOT protected: OpenShell did not deny $try"
  done
  out=$(openshell sandbox exec -n "$name" --no-login-shell -- curl -s -X POST -w '\n%{http_code}' https://www.amazon.com/spr/returns/lean-returns-guard || true)
  [[ "$(tail -n1 <<<"$out")" = 403 ]] && grep -q '"reason_code":"return_check_active"' <<<"$out" || die 1 'NOT protected: the return checker did not answer. Run up.'
  echo 'protected: OpenShell denies purchase pages and unlisted submissions, and the return checker is on'
}
reset(){
  need; mkdir -p "$home"/{state,config,data,cache,run}; gateway; stop forward
  openshell sandbox list >/dev/null 2>&1 || die 1 'OpenShell is not answering, so nothing was deleted. Run down, then reset.'
  if exists; then timeout 40 openshell sandbox delete "$name" >/dev/null 2>&1 || true; fi
  for _ in $(seq 15); do exists || break; sleep 1; done
  if exists; then die 1 'Could not delete the browser; its Amazon sign-in is still there.'; fi
  if [[ -f "$home/image" ]]; then docker image rm "$(cat "$home/image")" >/dev/null 2>&1 || true; rm -f "$home/image"; fi
  echo 'deleted; run up and sign in again'
}

case "${1:-}" in up|down|status|check|reset) "$1" ;; connect) connect "${2:-}" ;; trust) trust "${2:-}" ;; limits) limits "${@:2}" ;; *) sed -n '2,22p' "$0"; exit 64 ;; esac
