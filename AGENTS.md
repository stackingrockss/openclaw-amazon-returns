# Amazon Returns for OpenClaw

Amazon US returns in a browser protected by NVIDIA OpenShell.
Read [setup and test status](README.md) and the [plugin guide](src/returns/README.md)
for limits and what OpenShell cannot protect.

## Protect the customer

- Call `return_guard` before every return. Stop if protection fails or
  cannot be verified. Never claim a failed check passed or switch to an unprotected browser.
- Never add purchases, payments, address or payment method changes, or
  contact with Amazon support. If confirmation may have succeeded, do
  not submit it again.
- Develop and test with synthetic data, the mock store and disposable
  profiles. No real accounts, signed-in profiles or active OpenClaw installs.
  A separate real-account check needs maintainer approval for named items.
- Even an unmerged branch is public. Keep credentials, keys, real order
  and return IDs, addresses, account screenshots and logs out of Git,
  issues and PRs. Report security problems [privately](SECURITY.md).

## Enforce the limits

- [Policy](src/returns/openshell/policy.yaml) denies submissions by default.
  On www.amazon.com allow only sign-in, the human check, the Returns Center
  and "See more" on Your Returns. Keep store picker and QR hosts read-only.
  New paths need a real return requirement and maintainer approval.
  Under `/spr/returns/`, also name the decision in [the checker](src/returns/openshell/checker/rule.mjs).
- Trust Amazon's offer for this return, not request labels. Only the price
  for that exact option establishes "free". Refuse missing, conflicting
  or unfamiliar inputs and returns without rules. Never log field values.
- Apply tighter chat rules immediately. Loosen only between returns with
  the owner's approval for that one change in a single-use signed message.
  Chat cannot change purchase policy. Agent tools cannot change host limits.
- Keep the signing key out of browsers, logs, tool results and Git.
  Recheck the tool list in [keyfile.mjs](src/returns/keyfile.mjs) when
  supported OpenClaw versions change.

## Verify

From the root with the Node version in `.nvmrc`, run
`npm ci --ignore-scripts` then `npm run verify`.

For changes to `src/returns/`, `scripts/pack-returns` or `demo/amazon/`,
also run the [mock lab](demo/amazon/README.md) on a dedicated Linux
x86_64 development machine. The lab is privileged and can reach host
services. **Starting it removes the existing lab and demo login.**
Check ownership first. Stop if replacing anything is not authorized.

Run `demo/amazon/run.sh up` then `demo/amazon/run.sh check`. Record the
result in the PR. Test the packed plugin unchanged. No demo switches in
`src/`. Preserve startup checks, the demo banner, fake data and the lab's
own Docker daemon.

## Merge and release

One change per PR to current `main`. Describe tests. No direct pushes.
Every new head needs independent non-author review and green CI `verify`
against current `main`. Get maintainer approval for this PR before merging.
Pin the reviewed SHA with `gh pr merge <pr> --match-head-commit <sha>` and
confirm the tip of `main` is that merge commit. Stop on mismatch.

Merging releases nothing. Tags, ClawHub publication and updating an
installed plugin each need separate maintainer approval.

## Contributor setup

Foundation: setup-doc = README.md

Foundation: doctor skipped: use the install and verification commands above.

Foundation: pr-template skipped: describe the change and test results in the PR.

Foundation: issue-template skipped: no issue required. Report security problems privately.
