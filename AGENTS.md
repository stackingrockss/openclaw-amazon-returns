# Amazon Returns for OpenClaw

An OpenClaw plugin that does Amazon US returns in a browser confined by NVIDIA OpenShell.
This repo is public. Start with the [README](README.md) and the [plugin guide](src/returns/README.md).

## Where things are

- `src/returns/`: the plugin, its agent skill and unit tests
- `src/returns/openshell/`: the browser's OpenShell policy, limits and the return checker
- `demo/amazon/`: a mock Amazon that runs the real browser, policy and checker
- `scripts/pack-returns`: builds the plugin archive

## Rules

- Keep the OpenShell protections. Never add a way to do a return in an unprotected browser.
- A change to the policy, checker, limits or rules needs a test showing what is still refused.
- Tests and the demo use made-up orders only. Never use a real Amazon account.
- Never commit credentials, order data, screenshots of real accounts or details of a private setup.
- Keep the README and plugin guide true, including what the protections don't cover.

## Checks

From the repo root, with the Node version in `.nvmrc`. Install `pdftoppm`
(`poppler-utils`) too, or the drop-off sheet test skips its rendered-scan check:

    npm ci --ignore-scripts
    npm run verify

That runs lint, types and unit tests, as CI does. For browser, policy or checker changes, also run
`demo/amazon/run.sh up` and `demo/amazon/run.sh check`. The lab needs Docker and runs a privileged
container, so use a development machine. See the [README](README.md) for its requirements.

## Changes

Open a pull request. It needs an independent review of the exact commit and green CI. Merging
doesn't publish the plugin; a release is a separate decision by the maintainer.
