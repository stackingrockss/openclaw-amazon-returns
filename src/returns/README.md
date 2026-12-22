# Amazon Returns for OpenClaw: plugin guide

Say "return the red jacket" and your OpenClaw agent does the Amazon US return in your signed-in browser: it finds the item, walks the return flow using your saved preferences, submits it and sends back the drop-off QR code. Naming the item is your OK: the agent doesn't ask again before it submits, unless something is unclear or would cost money. It also keeps a printable drop-off sheet of every open return on your account, so you can drop them all off in one trip.

## What it needs

- **The protected returns browser.** Amazon runs in a Chromium browser inside an NVIDIA OpenShell sandbox. OpenShell inspects each request to Amazon. The browser can read Amazon pages, but it can only *submit* sign-in, Amazon's "I am human" check and Returns Center requests, plus "See more" on Your Returns; every other submission to Amazon's site is denied before it reaches Amazon. That covers buying, payment methods, addresses, and changing your email, password or 2FA. The purchase and account pages we know of are denied too. The only other hosts it can reach are Amazon's image hosts, its drop-off store picker and return QR code hosts (reading only), two Amazon page-metrics hosts and the AWS service that runs Amazon's automatic browser check.
- **The return checker**, a small service that OpenShell asks about every request to Amazon. It holds each return to [your limits](#your-limits). It ships with this plugin and runs in its own container.
- **Linux x86_64 with Docker and the OpenShell 0.1.12 binaries** on the machine that runs OpenClaw. The first start builds two container images, which needs the internet.
- An agent allowed to use the `browser`, `return_prefs`, `return_guard`, `return_rules`, `return_plan` and `return_sheet` tools.

Before every return the agent calls `return_guard`. It sends four harmless test requests through the browser profile the agent will use. The return goes ahead only if OpenShell denies the first three and the return checker denies the fourth. Then it loads [your rules](#your-rules) into the checker, reports which are in force and any saved preference they block, and starts the return.

## Install

You need OpenClaw 2026.12.8 or later. It has only been tested on 2026.12.8. Review the code first: `--accept-capabilities` below accepts what the plugin is allowed to do.

Clone [the repo](https://github.com/stackingrockss/openclaw-amazon-returns), run `bash scripts/pack-returns`, then `openclaw plugins install <archive> --force --accept-capabilities` with the path it prints. `--force` confirms a source outside ClawHub.

Then follow [Set up the browser](#set-up-the-browser). `returns-browser.sh` is in this package's `openshell` folder and runs on the host. If OpenClaw runs in Docker, run it from a clone of the repo at the same version instead (`src/returns/openshell/returns-browser.sh`).

## Set up the browser

1. Run `openshell/returns-browser.sh connect`. If OpenClaw runs in Docker, add its container name: `connect my-openclaw`. It starts the browser, checks that OpenClaw can reach it and that OpenShell is blocking, and prints the `openclaw config set` commands to run.
2. If a host firewall is in the way, it prints the one rule to add instead, limited to that container and port. It never changes your firewall itself. Add the rule and run `connect` again.
3. Run the commands it printed where OpenClaw runs. If OpenClaw runs in Docker, one of them adds the browser's private address to `browser.ssrfPolicy.allowedHostnames`; without it `return_guard` passes but the agent can't open the browser. Keep any addresses already listed. It applies to every agent's browser on that OpenClaw. If `browser.ssrfPolicy` wasn't set before, setting it also ends OpenClaw's automatic access to localhost pages, so add `localhost` and `127.0.0.1` too if your agents preview local sites.
4. Open the `amazon-returns` profile in the Control UI browser panel and sign in to Amazon yourself, once. The sign-in stays until `returns-browser.sh reset`. Paste your password rather than typing it. "Forgot password" is blocked here; reset it in your normal browser.
5. Link chat rules, once: send `/returnkey` in chat and run the command it shows on the host. Until then the return checker refuses returns.

Run `returns-browser.sh up` after the host restarts, and after updating this plugin. `up` also applies the current policy and limits to a running browser; if the return checker is new or changed, it builds the new one first, then restarts the browser and keeps the sign-in. If `up` can't build the return checker, it changes nothing: a browser that was running stays reachable, and `return_guard` refuses it if it has no working checker. If `up` fails later than that, it closes the browser's address; run `down`, then `up`, which keeps the sign-in. Only a changed browser image, which `up` names, needs `reset`. `reset` deletes the browser and its sign-in, and the next `up` installs the current Chromium; do that now and then for security updates.

If Amazon asks for a password, a one-time code or an "I am human" check later, the agent tells you and waits. Once the page clears it continues on its own; you don't need to reply. That needs the agent's `exec` tool, and [your rules](#your-rules) don't hold against an agent that has it. Without `exec`, reply "done" when finished.

## Your rules

Tell the agent in your own words: "I hate Staples", "nothing I have to pay for", "replacements are OK". The agent works out which setting you mean. From there it isn't a hint: OpenShell's return checker enforces it, and the agent says a rule is on only after the checker confirms it. You don't need a terminal.

- **Stricter** changes apply at once, even to a return in progress.
- **Looser** changes need your approval. OpenClaw shows you the exact change, with allow once or deny. "Allow once" approves that one change, which then stays on until you say no again. If you deny it, don't answer within 5 minutes or have nowhere to approve it, nothing changes.
- **During a return, rules only get stricter.** Loosening one is refused until the return ends, and a loosened rule applies only to returns that start after it.
- **There is no "just this once" yet.** An approved change stays until you say no again. For one return, allow it, then tell the agent to block it again afterwards. That needs no approval.
- **What can be a rule:** The UPS Store, Staples, Rent-A-Center (Amazon only says RAC), FedEx, UPS drop-off in your own box, UPS Pickup, return options that cost money, refunds to Amazon balance, replacements and refunds to your card. Ask "what can I set?" to see them with their current values. The agent never chooses an option that costs money, even if you allow it. One exact store, a reason or an amount can only be a [preference](#preferences), and the agent says so.
- **A drop-off type Amazon adds later** is refused until you allow it. The agent gives you Amazon's name for it from the refused return, and you can approve that name in chat. A name Amazon hasn't shown the checker isn't saved.
- **Buying stays blocked.** That is OpenShell's fixed policy, and no rule or limit changes it.

**When a return starts and ends.** It starts when `return_guard` passes, before the agent opens Amazon. It ends when Amazon accepts the confirm, when you say "cancel that return", or when no return step happens for 30 minutes. Then everything the checker knew about it is gone, and the next return starts from choosing the items. Cancelling doesn't undo a return that was already confirmed.

**While Amazon hasn't answered a confirm,** the checker refuses every other step of that return, so two confirms can't go out at once. If Amazon accepts, the return ends. If Amazon refuses it, the return carries on. A server error or no answer could mean either, so the checker keeps waiting until the return is cancelled or 30 minutes pass. The agent looks on Your Returns instead of confirming again.

**How rules and [limits](#your-limits) combine.** The limits on the host are the fence, and chat works inside it:

| Limit on the host | In chat |
| --- | --- |
| `allow` | On, unless you say no |
| `ask` | Off, until you allow it and approve |
| `never` | Off. Chat can't change it |

A drop-off type the limits don't list counts as `ask`.

**What stops an agent from loosening a rule itself.** The plugin signs every rule message with a private key that it keeps in a file on the OpenClaw machine. The checker has only the public half, which you gave it with `trust`. The agent can send the checker anything through the browser, but it can't sign a message, change one or use one twice, because each carries a number that works once. The plugin signs a looser rule only after your approval, and the plugin refuses OpenClaw's file, image, document, browser and attachment tools any path that opens the key file, however it is spelled. That is a second lock, not the main one: see the limit below. If the checker restarts, it has no rules and refuses returns until `return_guard` sends them again. If the rules file is lost, a new key is made that the checker doesn't know, so returns stop until you link it again and repeat your rules.

**The limit of all this:** an agent that can run commands on the machine that runs OpenClaw or the returns browser can get around it. It could read the key, approve its own request or change the limits. The rules hold against the agent itself only if the agent that does returns has none of these:

- a shell (`exec`)
- a way to read or write files outside its workspace. OpenClaw's file tools can do both unless you set `tools.fs.workspaceOnly` to `true`. Keep OpenClaw's own state folder, usually `~/.openclaw`, outside that workspace
- a way to start or message another agent that has either one, or to change OpenClaw's settings

Without `exec`, reply "done" yourself after a sign-in or human check.

Rules belong to the returns browser, so every agent that uses it has the same ones. One OpenClaw at a time can set them.

## Your limits

The return checker reads the two submissions that decide a return, and refuses them before they reach Amazon unless your limits allow them. The default limits come switched on. It doesn't trust what a request says about itself: it compares each one with the options and prices Amazon sent for that same return. By default:

- **Refund choice:** every item must be a refund to the original payment method. Replacement and Amazon balance are refused. Apart from which option is chosen, every field about an item or option must be exactly as Amazon sent it, so a request can't pass a replacement off as a refund. The one exception is which card guarantees a replacement, and replacements are refused unless you allow them. A refund name the checker doesn't know is refused too.
- **Final confirm:** every package must use a drop-off type on your list, and Amazon must have shown that exact option, with the same type, option ID and name, as FREE for this return. The same type can be free on one return and cost $6.99 on another, so the type alone never counts as free. A price it couldn't read is refused.
- The confirm doesn't repeat the refund choice, so it passes only if the last choice submitted for that same return and session went through the checker and was allowed. The checker follows one return at a time: after the items change, the return has to be started again from the item step. After it restarts, or once a return has ended, it refuses every step until `return_guard` starts the next one.

`returns-browser.sh limits` shows the limits. To change them, run it on the host with one or more changes; a running browser picks them up without a restart:

```bash
returns-browser.sh limits dropoff:Pickup=never    # never UPS Pickup, even if it's free
returns-browser.sh limits replacement=never       # chat can't turn replacements on
```

A drop-off type has to be one of the names `limits` lists. Any other name changes nothing and shows you the real ones: `dropoff:Staples` is refused, because Amazon calls it `Staples_AMZL_PackageFree_Dropoff`. If the agent reports a type this version doesn't know, allow it in chat, or here with `limits --new dropoff:NAME=allow`. If a change is saved but can't be applied to the running browser, the command says so and closes the browser's address.

| Limit | Default | Meaning |
| --- | --- | --- |
| `card` | allow | Refund to the original payment method |
| `balance` | ask | Refund to Amazon balance |
| `replacement` | ask | Replacement or exchange |
| `paid_dropoff` | never | Drop-offs that cost money |
| `dropoff:TYPE` | the six types seen so far | Amazon's name for a drop-off type. A type that isn't listed counts as `ask`. |

**Who can change them:** only someone who can run commands as the host user that owns the returns browser. The limits are in that user's `~/.local/share/lean-returns-browser/limits`. There is no agent tool for them. A limit you loosen here also waits for the next return; one you tighten applies at once. An OpenClaw agent in its own container can't change them unless you gave it that folder, the Docker socket or a shell on the host. An agent with a shell on that machine as the same user, including over SSH, can.

If the checker stops, OpenShell refuses everything to www.amazon.com, including pages, until you run `returns-browser.sh up`. The checker listens on 127.0.0.1 only and logs steps, decisions and counts, never a field value, ID or address. What it learns about the return in progress stays in memory, with IDs and values hashed, until that return ends or the checker stops. To see why something was refused, run `docker logs --tail 20 lean-returns-checker` on the host.

## What OpenShell doesn't cover

- **Links that act when opened.** The browser may open any www.amazon.com page except the purchase and account addresses we know of, matched exactly, including capital letters. If Amazon has another link that changes something just by being opened, OpenShell wouldn't stop it.
- **Your email.** If you gave the agent access to it, the agent may read Amazon's return confirmation there when the QR code isn't on the page. It's told to only read it.
- **Free drop-off, against a hand-built request.** When you pick a store, Amazon's page adds that store's own IDs to the confirm (`planOptionId` and others), and the checker can't compare them with the price Amazon showed. Amazon's page doesn't mix them up. Whether a request built by hand, for example by an agent running code in the page, could use one to select a paid option isn't known, so the free-only limit isn't proven against that.
- **The rest of the return.** The checker doesn't look at which item is returned, the reason, the condition answer, the store (or the IDs Amazon's store picker adds), the refund amount or whether a printed label is needed. Those stay the agent's job, checked against the page before it confirms.
- **Changes on Amazon's side.** The checker knows the forms, refund names and price rows Amazon used on December 21, 2026, for returns of one item in one package. If Amazon changes them or uses others, returns are refused until the checker is updated.
- **Your sign-in.** Anyone or anything that can reach the browser's debugging address, including an agent with shell access on that network, can control the signed-in browser and could copy its sign-in for use elsewhere. Keep the address on loopback or a private Docker network, and give the returns tools only to agents you trust.
- **Chromium's own sandbox** is off, because it can't start inside OpenShell. OpenShell confines the whole browser, but doesn't separate one web page from another.

## Preferences

Tell the agent in plain words, for example "I always drop off at the UPS Store on Main St, Whole Foods second", "only ever use those two" or "I have a printer now". It saves lasting preferences with the `return_prefs` tool and tells you what changed. One-off instructions ("use Kohl's this time") apply only to that return.

| Preference | Default | Meaning |
| --- | --- | --- |
| `reason` | Changed Mind → My needs changed | Used when you don't give a reason. Always Changed Mind; any other reason comes from what you say about that return. |
| `originalPackaging` | yes | Default answer to "Is the item in its original packaging?" |
| `dropoffs` | any free option | Your drop-offs in order of preference, each with an optional exact store (name and address) to pick in Amazon's location list. The agent uses the first usable one: offered for free, fits your printer setting and, if you saved a store, that store is listed. A saved drop-off always beats one you didn't save. |
| `fallbackToAnyFree` | yes | If none of your saved drop-offs is usable, use another free option (keeping Amazon's suggested location if it asks) and tell you which, instead of stopping. Turn it off to make your list the only drop-offs allowed. |
| `printer` | no | Whether options that need a printed label are OK. |
| `preferBoxless` | yes | Prefer drop-offs that need no box or label. |
| `combine` | yes | Put several items in one return when they share a drop-off. |

Preferences are stored per agent in the Gateway's private state directory. They contain no account details, orders or chat history.

## Drop-off sheet

After every return, and whenever you ask ("send me my drop-off sheet", "what do I still need to drop off?"), the agent reads Amazon's Your Returns page and sends a PDF of every open return, including ones you started yourself. Each return gets a block with its photo, short name, QR code (or a print-label link), return-by date, drop-off place, packing and return ID. Returns are grouped by drop-off place, soonest first, six to a page. Returns already dropped off, in transit or refunded leave the sheet the next time it's built.

The agent only reads and screenshots Your Returns; it never edits, cancels or prints a return. The `return_sheet` tool stores the open returns' IDs, short names, dates, drop-off places, print-label links and their QR and photo screenshots per agent in the Gateway's private state directory, and writes the PDF under the Gateway's media folder. Screenshots are only accepted from the Gateway's `media/browser` and `media/outbound` folders, and only as PNG up to 1000 px a side. If the saved sheet is ever unreadable, the agent resets it and rebuilds it from Your Returns. Closed returns are forgotten after 30 days and their screenshots are deleted when they close.

## Always

- Refund to the original payment method. Never Amazon balance unless you ask for it on that return.
- No fees, paid drop-offs, replacements, purchases, address or payment changes, or contact with Amazon support. For Amazon balance and replacements, your [rules](#your-rules) have to allow it too. The agent never chooses a paid drop-off, even if your rules and limits allow it.
- The agent stops and asks when an item is ambiguous, a reason would need a claim you didn't make, the refund is short, the window has closed, or no free drop-off is offered (with `fallbackToAnyFree` off: none of your saved ones).
- It never confirms again when it isn't sure the first confirm went through: it checks Your Returns and tells you, to avoid a duplicate. Amazon may show an "I am human" check right after a confirm that did go through.

## Before you rely on it

- The returns browser runs without a window and identifies itself as regular Chrome. It never solves a human check; it waits for you to do it. Amazon may restrict automated use, so read its terms and decide for yourself.
- It makes real returns on your Amazon account. It runs only on Linux x86_64 for now and has been tested on one machine, and Amazon changes its pages often. The [repo's README](https://github.com/stackingrockss/openclaw-amazon-returns#before-you-rely-on-it) says what has been tested on real Amazon and what only on a mock store.

Not affiliated with or endorsed by Amazon, UPS, Whole Foods or NVIDIA. MIT license, except two OpenShell protocol files under Apache-2.0 (see `THIRD-PARTY-NOTICES.txt`).
