#!/usr/bin/env bash
# Runs inside the lab container. Every check fails closed: the browser starts only
# after the lab has no internet and www.amazon.com is the mock.
set -euo pipefail
stop(){ echo "STOP: $*" >&2; exit 9; }
printf 'nameserver %s\noptions ndots:0\n' "$MOCK_IP" >/etc/resolv.conf
export MOCK_CERTS=/certs MOCK_LEDGER=/lab/ledger.json
( while :; do node /repo/demo/amazon/server.mjs >>/lab/site.log 2>&1 & echo $! >/lab/server.pid; wait $! || true; sleep .3; done ) &
for _ in $(seq 30); do curl -fs -m 2 --cacert /certs/ca.crt -o /dev/null https://www.amazon.com/ && break; sleep .5; done

if curl -s -m 4 -o /dev/null https://1.1.1.1; then stop 'the lab can reach the internet'; fi
while read -r host; do
  [[ "$(getent ahostsv4 "$host" | awk 'NR==1{print $1}')" = "$MOCK_IP" ]] || stop "$host is not the mock"
done </repo/demo/amazon/hosts.txt
mock(){ grep -qi '^x-mock-amazon: 1' <<<"$1"; }
mock "$(curl -s -m 5 --cacert /certs/ca.crt -D - -o /dev/null https://www.amazon.com/)" || stop 'www.amazon.com did not answer as the mock'

# As Docker's own dind image does: without this, containers here can't have a memory limit.
mkdir -p /sys/fs/cgroup/init
xargs -rn1 </sys/fs/cgroup/cgroup.procs >/sys/fs/cgroup/init/cgroup.procs 2>/dev/null || true
sed 's/ / +/g; s/^/+/' /sys/fs/cgroup/cgroup.controllers >/sys/fs/cgroup/cgroup.subtree_control
export DOCKER_HOST=unix:///var/run/docker.sock
dockerd --host "$DOCKER_HOST" >/lab/dockerd.log 2>&1 &
for _ in $(seq 40); do docker info >/dev/null 2>&1 && break; sleep 1; done
docker info >/dev/null 2>&1 || stop "Docker did not start in the lab: $(tail -3 /lab/dockerd.log)"
docker load -q -i /images/images.tar
docker tag rts-mock-amazon-supervisor:local quay.io/ai-openshell/supervisor:0.1.12
dir=/repo/.local/mock-amazon/package/openshell
docker tag rts-mock-amazon-browser:local "lean-returns-browser:$(cat "$dir/Dockerfile" "$dir/browser.sh" | sha256sum | cut -c1-12)"

docker tag rts-mock-amazon-checker:local "lean-returns-checker:$(LC_ALL=C; cat "$dir"/checker/* | sha256sum | cut -c1-12)"

# The packed launcher, policy, limits and return checker, unchanged.
export HOME=/lab RTS_BROWSER_HOME=/lab/browser RTS_BROWSER_BIND=$MOCK_IP:19222
"$dir/returns-browser.sh" up
"$dir/returns-browser.sh" check
export XDG_STATE_HOME=/lab/browser/state XDG_CONFIG_HOME=/lab/browser/config OPENSHELL_GATEWAY=lean-returns
mock "$(openshell sandbox exec -n lean-returns --no-login-shell -- curl -s -m 10 -D - -o /dev/null https://www.amazon.com/ </dev/null)" || stop 'the sandbox does not reach the mock'
touch /lab/ready
echo ready
exec sleep infinity
