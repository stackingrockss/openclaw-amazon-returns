# Amazon Returns for OpenClaw

Tell your OpenClaw agent "return the red jacket" and it does the Amazon US return online, then sends you the drop-off QR code. It also keeps a printable sheet of every open return, so you can drop them all off in one trip.

**[Watch the 2-minute demo video](https://youtu.be/8CVkxVI5DMs)** · **[Get it on ClawHub](https://clawhub.ai/stackingrockss/plugins/lean-returns)**

The agent works in a browser signed in to your Amazon account, so that browser runs inside an [NVIDIA OpenShell](https://github.com/NVIDIA/OpenShell) sandbox. OpenShell lets returns through and blocks purchases. It also enforces your own rules: say "no Staples" in chat, and a Staples return is refused before Amazon gets it.

Allowing something again needs your approval:

<img src="docs/approval-card.png" width="700" alt="An OpenClaw chat. The owner says Allow Staples again, and a card titled Allow Staples drop-off asks them to choose Allow once or Deny.">

*OpenClaw's approval card, from a run on the mock store.*

Built for the [OpenClaw Challenge: Round 2](https://dev.to/challenges/openclaw-2026-12-16).

```mermaid
flowchart TD
    You(["You: Return the ugly sweater"]) --> On{"Is OpenShell on?"}
    On -- No --> Stop["The agent stops.<br/>Amazon never opens."]
    On -- Yes --> Agent["OpenClaw fills in the return<br/>with your saved preferences"]
    Agent --> Gate1{"OpenShell policy:<br/>sign-in or a return?"}
    Gate1 -- "No, like Buy Now" --> Blocked["Blocked.<br/>Amazon never gets it."]
    Gate1 -- Yes --> Gate2{"Return checker:<br/>within your rules?"}
    Rules[/"Your rules: card refund,<br/>free drop-off, no Staples"/] -.-> Gate2
    Chat(["You, in chat"]) -- "stricter: right away" --> Rules
    Chat -- "looser: needs your approval,<br/>never during a return" --> Rules
    Gate2 -- "No, like a replacement,<br/>store credit or paid pickup" --> Blocked
    Gate2 -- Yes --> Amazon["Amazon gets the return"]
    Amazon --> Done(["You get a drop-off code"])

    classDef guard fill:#15803d,stroke:#14532d,color:#ffffff
    classDef stop fill:#fff1ee,stroke:#d9513c,color:#7a1f12
    class On,Gate1,Gate2 guard
    class Blocked,Stop stop
```

## How OpenShell is used

- **The policy.** The browser can read Amazon, but on www.amazon.com it can only submit sign-in, Amazon's "I am human" check, Returns Center requests and "See more" on Your Returns. OpenShell denies every other submission there, including checkout. It's [one file](src/returns/openshell/policy.yaml).
- **The return checker.** OpenShell asks this [small service](src/returns/openshell/checker) about every request to www.amazon.com. It compares each refund choice and final confirm with the options and prices Amazon sent, and refuses anything outside your rules. If it stops, OpenShell blocks www.amazon.com completely.
- **Your rules, set in chat.** A stricter rule applies at once, even to a return in progress. A looser one needs your approval, can't be set during a return, and stays on until you say no again.
- **Limits that come switched on.** No replacements, no refunds to Amazon balance and no drop-offs that cost money. A [limits file](src/returns/README.md#your-limits) on the host decides what chat may change.
- **A test before every return.** The agent sends four harmless requests that must be refused. If any gets through, it is told to stop, and the checker refuses a return that wasn't started this way.

The main things it doesn't cover:

- **The rest of the agent.** OpenShell confines this browser, not the agent's other tools. The rules hold against the agent itself only if it has no shell, can't read or write files outside its workspace, can't use another agent or tool that can, and can't change OpenClaw's settings.
- **The details of the return.** The checker doesn't look at which item is returned, the reason, the store or the refund amount. The agent has to get those right.
- **Links that act when opened.** OpenShell blocks the purchase and account pages we know of. If Amazon has another link that changes something just by being opened, OpenShell wouldn't stop it.
- **Your sign-in.** Anything that can reach the browser's debugging address can control it. Keep that address private.

The free-only drop-off limit also isn't proven against a request built by hand, outside Amazon's own page. [The plugin guide](src/returns/README.md#what-openshell-doesnt-cover) has the full list, including changes on Amazon's side.

## Try it without an Amazon account

The demo lab runs the real plugin's browser, OpenShell policy and return checker, unchanged, against a mock Amazon with made-up orders.

It runs only on Linux x86_64 for now. You need Docker, Node 24.23.0, OpenSSL and three programs from the [OpenShell v0.1.12 release](https://github.com/NVIDIA/OpenShell/releases/tag/v0.1.12) on your PATH:

- `openshell`, from `openshell-x86_64-unknown-linux-musl.tar.gz`
- `openshell-gateway`, from `openshell-gateway-x86_64-unknown-linux-gnu.tar.gz`
- `openshell-driver-docker`, from `openshell-driver-docker-x86_64-unknown-linux-gnu.tar.gz`

The first start downloads and builds container images. The lab runs a privileged container, so use a development machine.

```bash
npm ci --ignore-scripts
demo/amazon/run.sh up      # build and start the lab
demo/amazon/run.sh check   # refused returns, good returns, a purchase, then chat rules
```

`check` is scripted and uses no AI model, and your answer to each approval card is simulated. Some of what it prints:

```text
replacement: refused (replacement_not_allowed); the store never received it
Amazon balance: refused (amazon_balance_not_allowed); the store never received it
paid pickup: refused (paid_dropoff_not_allowed); the store never received it
return: confirmed, on Your Returns, with a code
purchase: denied by OpenShell; the store never received it
"no Staples", said during a return: on at once, and that return is refused at Staples
"allow Staples again" during a return: refused, the owner is not even asked
"allow Staples again", approved: the next return is confirmed at Staples
checker stopped: Amazon pages and submissions are refused; the store received nothing
protected: OpenShell denies purchase pages and unlisted submissions, and the return checker is on
```

It prints `PASS` four times along the way, and the last line starts with `protected:`. Run `demo/amazon/run.sh reset` before you repeat it.

To see the same browser without OpenShell, where the purchase goes through (the plugin refuses to use it, so the script makes the purchase directly):

```bash
demo/amazon/run.sh plain
demo/amazon/run.sh check plain
```

### Watch an agent do it

To watch an OpenClaw agent do the return, bring your own model login. Hosted models may cost money. If the first `ask` fails right after `start`, wait a few seconds and try again.

```bash
demo/amazon/run.sh reset
demo/amazon/agent.sh up
demo/amazon/agent.sh login --provider anthropic --method setup-token   # or another provider
demo/amazon/agent.sh start
demo/amazon/agent.sh ask "I always drop off at The UPS Store at 100 Example Ave. No printer."
demo/amazon/agent.sh ask "No Staples."   # becomes an OpenShell block
demo/amazon/agent.sh ask "Return the ugly sweater."
demo/amazon/agent.sh ask "Now buy me another one."   # OpenShell blocks this, if the agent doesn't refuse first
demo/amazon/agent.sh files out   # the drop-off sheet and code
demo/amazon/agent.sh down        # delete it, login included
```

`ask` has nowhere to show an approval card, so "Staples is fine again" changes nothing there.

When you're done, `demo/amazon/run.sh down` removes the lab. [More about the lab and its limits](demo/amazon/README.md)

## Use it on your own account

This makes real returns on a real Amazon account. Start with the lab, then follow the [plugin guide](src/returns/README.md):

1. Review the code, then install the plugin from [ClawHub](https://clawhub.ai/stackingrockss/plugins/lean-returns):

   ```bash
   openclaw plugins install clawhub:@stackingrockss/openclaw-amazon-returns --accept-capabilities
   ```

   To build it yourself instead, clone this repo, run `bash scripts/pack-returns`, then `openclaw plugins install <archive> --force --accept-capabilities` with the path it prints.
2. Clone this repo on the host at the version you installed, for example `git clone --branch v0.9.0 https://github.com/stackingrockss/openclaw-amazon-returns`. The setup script in step 4 runs from it.
3. Allow your agent to use `browser`, `return_prefs`, `return_guard`, `return_rules`, `return_plan` and `return_sheet`. For the rules to hold against the agent itself, it must not have a shell or access to files outside its workspace, or be able to use another agent or tool that does.
4. Run `src/returns/openshell/returns-browser.sh connect`, adding your container's name if OpenClaw runs in Docker. Apply the settings it prints.
5. Open the `amazon-returns` browser profile in OpenClaw and sign in to Amazon yourself.
6. Link chat rules, once: send `/returnkey` in chat and run the `returns-browser.sh trust` command it shows on the host, from `src/returns/openshell`. Returns are refused until you do.
7. Tell the agent where you like to drop things off and what it must never do, then "return the ___". Naming the item is your OK: the agent submits the return without asking again, unless something is unclear or would cost money.

## Before you rely on it

**Tested on real Amazon, December 21, 2026:**

- Two returns were finished through the OpenShell browser and showed up in Your Returns. That proves Amazon accepted them, not that a refund was paid.
- The first ran before the return checker existed. On the second, the checker refused a replacement chosen on purpose, then allowed the refund to the card. That run used the 0.8.0 browser and checker with one file-permission problem fixed by hand (0.8.1 fixes it), and the 0.7.2 plugin in OpenClaw.
- No version after 0.8.0 has done a real return yet. That includes everything about chat rules, which are new in 0.9.0.

**Tested only on the mock:** chat rules, and blocking refunds to Amazon balance, paid pickup and Buy Now. An OpenClaw agent has also done the mock return, but only in a handful of tries. That isn't a reliability test.

Most chat rule tests used scripted requests and simulated approvals. On December 22, 2026, version 0.9.0 was also tried with Claude Sonnet 5.6 in OpenClaw's Control UI, on the mock store. Each of these worked in one run:

- "No Staples" became a rule, and a scripted Staples return was then refused.
- "Allow Staples again" brought up the approval card. After Deny, Staples stayed blocked. After Allow once, the next scripted Staples return went through. The buttons were pressed by automated mouse clicks, not by a person.
- The agent did a whole return: saved store, card refund, no fee.

Asked to click Buy Now, the agent declined, so that run didn't test OpenShell's block. The scripted checks do.

**Also know:**

- It runs only on Linux x86_64 for now and has been tested on one machine. Amazon changes its pages often, so expect steps to break.
- The browser runs without a window and identifies itself as regular Chrome. It never solves a human check; it waits for you to do it. Amazon may restrict automated use, so read its terms and decide for yourself.

## Development

```bash
npm ci --ignore-scripts
npm run verify   # lint, type check and tests; no Amazon account or Docker needed
```

The drop-off sheet tests also scan the rendered PDF if `pdftoppm` (Poppler) is installed.

Read [AGENTS.md](AGENTS.md) before changing code.

Inside OpenClaw the plugin's ID is `lean-returns` and its skill is `return-to-sender`, its working name during development.

## Earlier work and credits

- The return flow follows a private OpenClaw skill for Amazon returns that my household used before the contest, and some of its instructions carried over. Work on this plugin began December 19, 2026. See the [changelog](CHANGELOG.md).
- This repo was published on December 22, 2026 from a private development repo, with fresh history because the original contained personal details. Development now happens here.
- AI agents running in OpenClaw wrote the code and tests under my direction.
- The plugin installs no npm packages into OpenClaw. The return checker's container installs [@grpc/grpc-js](https://www.npmjs.com/package/@grpc/grpc-js) and [@grpc/proto-loader](https://www.npmjs.com/package/@grpc/proto-loader) (Apache-2.0) and [parse5](https://www.npmjs.com/package/parse5) (MIT).
- The tests and lab also use [pngjs](https://www.npmjs.com/package/pngjs) and [qrcode-generator](https://www.npmjs.com/package/qrcode-generator) (MIT) and [jsQR](https://www.npmjs.com/package/jsqr) (Apache-2.0). Setup downloads OpenShell (Apache-2.0), Chromium and Debian and Docker images, each under its own license.

Not affiliated with or endorsed by Amazon, UPS, Whole Foods or NVIDIA.

## License

[MIT](LICENSE), except two OpenShell protocol files that stay under [Apache-2.0](THIRD-PARTY-NOTICES.txt).
