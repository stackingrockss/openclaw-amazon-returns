# Amazon Returns for OpenClaw

An OpenClaw plugin that does Amazon US returns in a browser confined by NVIDIA
OpenShell. Setup and test status: [README.md](README.md). Rules, limits and what
OpenShell doesn't cover: [plugin guide](src/returns/README.md). Mock store:
[demo lab](demo/amazon/README.md).

## Never

- Use a real Amazon account, a signed-in browser profile or an OpenClaw in real use
  for development or tests. Use made-up data and the mock store. Only the maintainer
  can approve a check on a real account, for the items they name.
- Let the agent fall back to a browser without OpenShell, or report protection as on
  when a check failed.
- Add a way to buy, pay, change an address or payment method, contact Amazon support,
  or confirm a return again when the first confirm may have gone through.
- Put credentials, keys, order or return IDs, addresses, or screenshots or logs from
  a real account in Git, issues or pull requests.

## Protection rules

- **Policy** (`src/returns/openshell/policy.yaml`): submissions stay denied unless
  listed. On www.amazon.com, allow only sign-in, the human check, the Returns Center
  and "See more" on Your Returns. Add a path only when a real return needs it and the
  maintainer approves. A new path under `/spr/returns/` also needs a named decision in
  `checker/rule.mjs`. The store picker and QR code hosts stay read-only.
- **Checker** (`src/returns/openshell/checker`): trust what Amazon offered for that
  return, never the labels in a request. Refuse anything missing, conflicting or
  unfamiliar. Refuse returns when no rules are loaded. Decide "free" only from
  Amazon's price for that exact option. Never log field values.
- **Chat rules:** stricter applies at once. Looser applies only between returns, with
  the owner's approval of that one change, in a signed message that works once. No
  chat rule reaches the purchase policy, and no agent tool changes the host's limits.
- **Signing key:** keep it out of the browser, logs, tool results and Git. When the
  supported OpenClaw version changes, recheck the tool list in `src/returns/keyfile.mjs`.
- **Mock store:** keep `src/` free of demo switches; the lab runs the packed plugin
  unchanged. Keep its startup checks, demo banner, made-up data and own Docker daemon.

## Commands

Run from the repo root with the Node version in `.nvmrc`.

- Setup: `npm ci --ignore-scripts`
- Checks, same as CI: `npm run verify`
- After changing code in `src/returns/`, `scripts/pack-returns` or `demo/amazon/`,
  also run `demo/amazon/run.sh up` and `demo/amazon/run.sh check` on a Linux x86_64
  development machine, and put the result in the pull request.

## Changes and releases

- One change per pull request to main, saying what was tested. No direct pushes.
- Before merging: an independent review of the exact head commit by someone, or an
  agent, that didn't write it, and a green CI `verify` run on that head with current
  main as its base. A new commit needs a new review.
- Merge only the reviewed commit (`gh pr merge --match-head-commit <sha>`), then
  confirm main is that merge.
- Anything pushed here is public at once, even on an unmerged branch. Merging releases
  nothing: a version tag, a ClawHub publish and an update to an installed plugin each
  need the maintainer's approval.
