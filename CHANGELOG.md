# Changelog

The “Release” workflow takes the notes for a version from its section here, unless you type them into its `changelog` field.

## 7.0.0

- 🗂️ **Every setting in one file.** The backend reads `allay.toml` from `ALLAY_CONFIG`, `./allay.toml`, or `/etc/allay/allay.toml`, or the whole file from `ALLAY_CONFIG_TOML`. Profiles with names of your choosing (`dev`, `prod`, `prod-eu`) lay their differences over the common part, `ALLAY_PROFILE` picks one, and `extends` builds one on another. Strings take `${VAR}`, `${VAR:-fallback}`, and `${VAR:?message}` from the environment, so secrets stay there. A value comes from the code's default, then the file, then the profile, then the panel, then the environment, which still locks its field. `ALLAY__PAYMENTS__POLAR__MODE=sandbox` sets any key by its path. An unknown key or a bad value stops the start with its path, `bun dist/application/config.js check` prints every value with where it came from, and `docs/allay.schema.json` lets editors complete keys. Without a file nothing changes. `allay.example.toml` shows every kind of value.
- 🧩 **Plans of your own.** `[plans.<id>]` in `allay.toml` declares a plan with its period, budget, names by language, and prices in Stars and by card, sold on the pay page and in the bot next to the built-in ones. `sale = false` takes any plan off sale while what was sold renews. `GET /api/v2/pay/{claim}` gives such a plan's `name` and `questions`.
- 💳 **Ways to pay as providers.** `PAYMENT_PROVIDERS` (`payments.providers`) picks Stars, Polar, both, or none, and each provider says at start what it lacks. `POLAR_MODE` (`live` or `sandbox`) replaces `POLAR_SANDBOX`, which still works with a warning.
- 🗄️ **The database in the file.** `[database]` holds the URI without a password, and `MONGODB_PASSWORD` adds it. A full `MONGODB_URI` still wins.
- 📜 **Log levels and JSON logs.** `LOG_LEVEL` (`debug`, `info`, `warn`, `error`) and `LOG_FORMAT=json`, one JSON object a line for Loki or Elasticsearch. Variables the backend no longer reads (`MAX_MESSAGES`, `SYSTEM_MESSAGE*`, `PLAN_STARS`) give a warning at start, and the compose files drop `MAX_MESSAGES`.
- 🎁 **A trial for new servers.** A new license's first question on the backend's models starts a trial: $0.10 for 7 days, about 20 questions on today's model (`TRIAL_BUDGET`, `TRIAL_DAYS`). A server that had one is recognised for 365 days by the same IPv4 address or IPv6 /64, or by a name and MOTD alike by trigrams once colour codes, versions, and words like “smp” are out, with the same unusual `max-players` as a tie-breaker. A license on the same address shares that server's trial: what's left and when it ends. One recognised by its name and MOTD alone gets no trial, so a copied name can't spend another server's trial. All trials together stay within rolling windows of $3 in 24 hours, $12 in 7 days, and $30 in 30 days, with at most 5 trial answers at once. A new trial that doesn't fit gets `402 TRIAL_BUSY` with `retry_at`. Paying servers and BYOK never wait for trials, and every number is a setting.
- 🧾 **Trials in the panel.** The Licenses page shows how full the trials' windows are and when the next trial fits, and a license on a trial alone shows **Trial**. An admin gives a license a trial of its own when scoring took it for another server: it counts against the windows and goes to the audit log. Admins see what trials keep about a license's servers, and deleting the license deletes that too.
- 💳 **Payment rules for every way of paying.** Booking a payment once, giving back a payment for a license that's gone, one renewing subscription at a time, stopping renewal on a takeover, a block, or a deletion, and refunds now sit above the payment method, so a card can follow the same rules as Stars. A payment keeps its method (an old one reads as Stars), and a plan has a price in euros by card next to Stars: `PLAN_MONTH_EUR`, `PLAN_YEAR_EUR`, `PLAN_SOLO_MONTH_EUR`, `PLAN_SOLO_YEAR_EUR`, `0` until set. Weeks aren't sold by card. The panel's refund answers `502 PROVIDER_FAILED` instead of `TELEGRAM_FAILED`.
- 💳 **Paying by card through Polar.** Polar sells a month (€7) and a year (€70), Solo €3 and €25, as the merchant of record: it takes the money, pays the VAT, and pays out the rest. The backend makes a checkout for a license and a plan with both in its metadata, and Polar's `order.paid` at `POST /api/polar/webhook` opens the plan's budget for the first payment and every renewal, the same as Stars. A month renews every month and a year every 365 days, while a year in Stars still doesn't renew. A full refund or a lost chargeback in Polar closes what the payment bought, and cancelling in Polar's customer portal stops renewal. “Refund and revoke” in the panel ends a card subscription at once, so Polar's portal doesn't show it running. Every call and the webhook pin Polar's API version 2026-10. The webhook checks Polar's Standard Webhooks signature, refuses deliveries older than five minutes, and counts each delivery once. The license's status carries `manage_url`, the portal's link, while a card subscription is its own. The backend keeps the payer's email with the license until the license is deleted, and only admins see it. `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `POLAR_MODE` (`live` or `sandbox`), `POLAR_ORGANIZATION`, and a `POLAR_PRODUCT_*` for each plan set it up in the panel's new **Card payments** group. Nothing is sold by card until they're set.
- 🔁 **A plan switched in Polar gives no free period.** Polar charges only the difference when a subscription moves to another product in its dashboard. That order no longer opens the new plan's whole budget or moves the end date: the backend books it once, counts it in revenue but not as a renewal, and the Payments page marks it “plan change, no new period”. The next renewal opens what the new product sells.
- 🌐 **Paying on the site.** `/allay link` opens `https://allay.chat/pay/<claim code>/` (`PAY_URL`) instead of the bot, so older plugins get the page too, and `PAY_ON_SITE` off brings the bot back. The page reads `GET /api/v2/pay/{claim}`: the server, its status, the plans in Stars and euros, every server behind the license with its software and last question, and the bot's link for Stars, never a secret, an email, a Telegram id, or an address. Its `status.trial_busy` carries `retry_at` while a license that would start a trial finds none fits the windows, so the page can say so before the first question does. `POST …/checkout` makes a Polar checkout that comes back to the page, `POST …/release` hands a Solo license to the next player, and a card subscription's portal link is there to cancel. A claim code lasts its 24 hours however often it's opened, in the bot too, and a new `/allay link` replaces it. The bot says it takes Stars only. The site's page itself has since moved into the server control panel: allay.chat sends `/pay/<claim code>/` to `/panel/enter#claim=<claim code>`.
- 🔑 **A lost license.key keeps its card subscription.** On the new license's pay page, `POST /api/v2/pay/{claim}/transfer` takes the payer's email and the order's ID from Polar's customer portal, where the payer signs in with a code Polar emails them. Invoice numbers count up from 1 and aren't accepted. The backend finds the license that email pays for, checks the order and its email with Polar, and moves the subscription, its paid windows, and its payments to the new license, and the old key stops working. Renewals find their license by the subscription in the books before the checkout's metadata. Each license and each address get five tries an hour, and a mismatch never says which half was wrong.
- ⭐ **A lost license.key keeps its Stars too.** Opened with the new license's code, the bot offers to move what this Telegram account paid in Stars for another of its servers: the payments but refunded ones, the paid windows, and the subscription. The old key stops working. Telegram keeps naming the old license in a subscription's renewals, so the old license keeps `moved_to`, and a renewal books on the license it moved to instead of going back. Only what this account paid moves: a server paid partly by card or by another account goes to support, and a stolen code of the new license moves nothing but the thief's own Stars. An account moves at most 3 servers in 30 days. A Solo license moves like a hand-over, once in `SOLO_RELEASE_DAYS`, by card too (`409 TRANSFER_RELEASE_WAIT` with `retry_at`). A license's page in the panel links the license its subscription moved to and the ones that moved to it, either way of moving.
- 🕸️ **A network's servers ask side by side.** Questions at once on a license's money count per server (`HOSTED_CONCURRENT`, 4) and per license (`HOSTED_CONCURRENT_LICENSE`, 12) instead of 4 for the whole license, so the servers of a BungeeCord or Velocity network don't wait on each other.
- 📊 **Card revenue in the panel.** The Revenue page shows net card payments in euros next to net Stars, and its dollar estimate, chart, and table count both: a Star at `STAR_USD`, a euro at $1.15 with VAT and Polar's fees still inside. `GET /api/admin/billing/revenue` adds `card` by currency in cents (`paid`, `refunded`, `net`), `stars_usd`, `card_usd`, and `eur_usd`, and its `usd` now counts cards too. “Refund and revoke” and deleting a paid license name what goes back each way: Stars through the bot, a card through Polar. Their answers and the audit log carry the card amounts.
- 📊 **The limit after every answer.** `done` carries `quota: { used_percent, trial }` on a license's money, read once the run's costs landed, so the plugin can hint at a subscription right away. A trial that's over answers `QUOTA_EXCEEDED` with `trial: true`, and the license's status says `trial: "active"` or `"ended"`. Older plugins ignore the new fields.
- 📅 **A year at the price of ten months.** A year is one pool for the whole year, open from the first day, with at most two months' budget in each 30 days from the purchase: $36 with at most $6 for a server (`PLAN_YEAR_TOTAL`, `PLAN_YEAR_BUDGET`), $12 with at most $2 for Solo (`PLAN_SOLO_YEAR_TOTAL`, `PLAN_SOLO_YEAR_BUDGET`). It costs 5000 ⭐ instead of 10 000 ⭐, 1500 ⭐ instead of 3000 ⭐ for Solo. Years already bought keep their monthly windows. Card prices default to €7 and €70, Solo €3 and €25.
- 🚦 **Five new licenses a day per address.** `POST /api/v2/license` takes at most `LICENSES_PER_ADDRESS_DAY` (5) new licenses from one address in 24 hours instead of 10 an hour, so trials can't be farmed by making licenses. 500 an hour from everyone stays the ceiling.
- 📜 **The privacy policy's revision is 2026-12-21.** allay.chat's policy now names Polar for card payments, the trial's fingerprints of servers, support@allay.chat as the address to write to, what the server control panel shows and how its sign-in works, and that a card subscription moves by the order's ID from Polar's customer portal, so every player sees what changed and agrees again before their next question.
- 🧠 **Advanced: plans on a stronger model.** Plans now buy a tier. Basic runs on the backend's own models, and Advanced on `TIER_ADVANCED_MODEL` (`~anthropic/claude-sonnet-latest`) with its own search model and reasoning. An Advanced month costs 1200 ⭐ or €19 for $8 of model costs, a year 10 000 ⭐ or €190 for $96 with at most $16 in each 30 days. Solo Advanced costs 400 ⭐ or €7 for $2.70, and the year 4000 ⭐ or €65 for $32 with at most $5.40 in each 30 days. A budget window keeps its tier, and a question runs on the best tier that still has money, so an Advanced month bought on top of a Basic year spends first. Trials, budgets an admin gives without a tier, and everything bought before 7.0 stay Basic. `[tiers.<id>]` in `allay.toml` declares tiers of your own with a model and a rank, and `tier` in `[plans.<id>]` picks one.
- 🛒 **Polar products made by the backend.** A plan sold by card without its `POLAR_PRODUCT_*` gets a product the backend makes through Polar's API, with VAT inside the price, kept in `polar_products` by mode, plan, price, and period. A new price makes a new product, and the old one keeps renewing what it sold. Checkouts never take Polar's own discount codes.
- 🤝 **Personal offers.** An admin makes a plan for one license on its page in the panel: its name, tier, days, budget, prices in Stars and euros, and whether it renews (30 or 365 days). The license's pay page and the server panel list it first, and it sells by card and in Stars like any plan. Withdrawing it stops the sale, while what was sold keeps renewing. Offers go with the license when it's deleted.
- 🎟️ **Promo codes.** The panel's new **Promo codes** page makes one code or a batch of up to 1000 random ones: a percentage off, an amount off in euros and Stars, or a gift of days and a budget on a tier without paying. A code has limits on uses in all and per license, start and end dates, the plans it lowers, and whether card renewals keep the discount. Personal offers are never discounted. The pay page and the server panel take a code in their field or as `?promo=`. A card gets Polar's discount by id, Stars a cheaper invoice whose subscription keeps that price. A gift applies at once (`POST /api/v2/pay/{claim}/redeem`). A license, an address, or a Telegram account tries at most 20 codes an hour. `GET /api/v2/pay/{claim}` adds `tiers`, `promo`, `status.tier`, and each plan's `tier`, `stars_promo`, `eur_promo`, and `offer`, and a code that doesn't work answers `PROMO_INVALID` with its `problem`. A use counts when the payment comes, and the panel lists each code's uses.
- 🧭 **What a server may buy, in one answer.** `GET /api/v2/license` keeps every field older plugins read and adds the tier questions run on, when the trial ends, how the subscription is paid, the plans on sale with their prices, and for each plan the bonus a switch would bring: what was paid for the plan running now × the smaller of its time and its budget left, at the new plan's price. Top-up presets come too, each as “+N % to the limit”, and the ways to pay with the default first. `?country=` from the plugin's GeoIP leaves the card out for Russia and Belarus. The pay page and the bot read the same account, and the page takes the country from `?country=` or Cloudflare. Nothing in it names dollars, an email, or a Telegram id.
- 🔀 **Switching plans counts what's paid.** A server can buy another plan by card or in Stars while its subscription renews, instead of stopping it and paying in full for nothing. The new plan starts today, and what the old one is still worth (what was paid × the smaller of its time and its limit left, at the new plan's price in the same currency) opens as a bonus on the new plan's tier until its end. The old windows close, a card subscription ends at once in Polar, and Stars stop renewing. `GET /api/v2/license` and the pay page's status carry `bonus_percent`, the bonus against the plan's limit. A refund or lost chargeback of the old payment takes its bonus back, and leaves the new subscription renewing. Only the plan that renews now isn't sold again. A second switch prices the first one's bonus by the money behind it, a year bought before 7.0 counts its price over all twelve months, and a renewal the old subscription still got charged goes back. A switch is quoted only for plans you can pay for, and a year's 30-day cap no longer hides a bonus next to it. A chargeback of the first payment in a chain of switches takes the bonus it grew into, and two payments that arrive at once no longer count the old plan twice. If Polar or Telegram fails to end the old subscription, the license's page in the admin panel shows it until it ends.
- ➕ **Top-ups.** A server on a paid plan buys more of its limit once, by card on the pay page (€7.50, €14, €27, €66.50) or in Stars (250, 500, 1000, 2500 ⭐), priced so that what stays after VAT, Polar's fees, or Telegram's cut is the budget × 1.15. A top-up runs on the plan's tier, is spent after the plan's own money, ignores a year's limit per 30 days, and lasts 365 days while a plan runs, waiting through a pause between plans. It never extends a plan, and a switch of plans leaves it as it is. Never on a trial or a budget given by hand. `GET /api/v2/license` and the pay page sell them (`topups.available`) and show what's left as `topup_percent`, the pay page's `checkout` takes `{ topup }` in euros, and a Stars invoice's payload is `topup:<license>:<stars>`. The presets, the markup, the bounds of one top-up, and `TOPUP_LIMIT_30_DAYS` ($200 a license) are settings under `[topups]`. A refund, a lost chargeback, “Refund and revoke”, and a move to a new license treat a top-up like a plan's payment, and the panel marks top-up windows and payments. A plan of your own can't be called `topup`. A personal offer takes top-ups on its tier, and a top-up paid past the limit of 30 days, from two checkouts or invoices at once, goes back in full. A card order buys what its euros buy, whatever its checkout's metadata says.
- 🏷️ **Tiers say what they give, not which model.** The README and the wiki name no model and no plan's budget in dollars: both may change.
- 🤝 **A fresh code no longer takes a server from its payer.** Opening a newer link from `/allay link` in the bot with another Telegram account used to stop the previous payer's subscription at once. Now, while that account's own Stars pay for the server, the new account only sees it and asks the payer for control of it in the bot. The license and Allay on the server don't change. The payer gives control or keeps it, and without an answer control moves after `HANDOVER_DAYS` (3). What was paid stays with the server either way, and only the payer's own Stars subscription stops renewing. An account that paid nothing there loses the server at once, and a card subscription keeps renewing, since it doesn't depend on Telegram. The bot no longer lets anyone but a Stars subscription's payer stop or resume it.
- 🔗 **A way into the server panel.** `POST /api/v2/panel/link` gives a license a one-time link into its own panel, `https://allay.chat/panel/enter#<token>` (`PANEL_URL`), for 10 minutes, with the role the plugin found the asker may have: `full` or `view`. The enter page trades the token for a session at `POST /api/panel/enter`: a cookie that is HttpOnly, Secure, and SameSite=Strict, alive 24 hours without requests and at most 7 days. `GET /api/panel/me` says which server, which role, and who asked for the link, and `POST /api/panel/logout-all` signs everyone out. A token works once, the backend keeps only its digest, and neither a token nor a session reaches the log. Blocking, deleting, or moving the license ends its sessions. Links, entries, and signing everyone out go to the audit log under the server's tenant, the player by pseudonym. The bot's new `/panel` gives the same link to whoever paid for a server in Stars. A self-hosted backend answers the same request with its Allay panel (`panel: "allay"`): the sign-in page, the setup link while nobody can sign in, or with `recover: true` a recovery link, as `/allay init` gives them, so `/allay panel` needs one request on either backend. A read-only operator gets the sign-in page only.
- 🗝️ **A cabinet to come back to.** The code from `/allay link` now opens the server's cabinet: `POST /api/panel/enter` takes `{ claim }` and gives a full session, so the operator returns from a bookmark for up to 7 days instead of 24 hours. The code stays as it was, and the pay page keeps working with it. `/api/panel/billing` answers what the pay page does, and its `checkout`, `redeem`, `transfer`, and `release` act as the pay page's, on the session's server only. `in_bot` says whether an account in the bot manages the server. A read-only session only reads, and a gift, a move, a Solo hand-on, and a Stars link go to the server's audit log.
- ⭐ **Stars without the bot's menus.** The server panel (`POST /api/panel/billing/stars`) and the plugin (`POST /api/v2/license/stars`) get a Stars invoice link for a plan, a switch, or a top-up, at a promo code's price where it lowers the plan. The link opens Telegram's payment form at once: no claim code, no `/start`, no talk with the bot. Whoever pays becomes the server's payer in the bot, and the account that paid before hears it. While another account's own Stars pay for the server, the form refuses everyone else and says why, so a forwarded link takes nothing over. A renewal never changes the payer. The server's code from `/allay link` stays as it was for older plugins.
- 🤖 **The bot keeps the Stars things only.** Plans, switches, top-ups, and promo codes left the bot for the server panel, where Stars open as an invoice link. `/start <code>` from older plugins links the server and opens the panel by that code, and old menu buttons open the server's card. The card shows the plan and tier, the limit, and renewal, and gives whoever pays in Stars “Open the server panel” and “Stop renewal” or “Resume renewal”. The payer hears when a renewal fails (Telegram's `subscription` update, which also follows a cancel or resume in Telegram's own settings) and when a plan that doesn't renew ends: three days before and again on its last day. Restoring Stars on a new license no longer needs a claim code: the panel's “Restore in the bot” (`POST /api/panel/billing/restore`, full role only) gives a one-time link into the bot. `/promo` is gone, and the bot mentions no card.
- 🎛️ **The server panel's own pages.** `/api/panel/*` now answers what a server's operators need besides paying, for the session's server alone: `overview` (the plan as a share, the last day, week, and 30 days), `usage` by day (questions, errors, models, tools with their failures), `servers` of the license, `players` with names from the server's directory (a private player by pseudonym) and their last question, `players/blocked`, one player's page with their runs as numbers, `sessions`, and `audit`, the server's journal without addresses. A plan's money shows as a share of the limit open now, a server's own key (BYOK) in dollars. The `full` role blocks and unblocks a player on this server only and clears a player's conversation with Allay there, as their own `/allay new` does, or the server's shared conversation of public questions, on one server or all. Memories, places, deaths, and other servers stay, and the panel can't erase a player's data. Every change goes to the server's journal. The `view` role only reads, and the payer from the bot sees none of it. No answer holds a question, an answer, a tool's data, or a memory.
- 🖥️ **The server control panel.** `/panel` now serves the panel's pages for one server on allay.chat, built from the same code as `/admin`: an overview of the plan and the last day, week, and month, usage by day with models and tools, players with a search and the blocked ones, each player's numbers, the license's servers, the license with Polar's portal, and the sign-ins with the server's journal. `/panel/enter#<token>` takes the link from `/allay panel` out of the address and signs in, and `/panel/` without a session explains how to get one. Blocking, unblocking, clearing a player's or the server's conversation, and signing everyone out each ask first, and the view-only role sees no such buttons. The server panel speaks English, Russian, and Spanish, and `/admin` stays as it was.
- 🛒 **Buying in the server control panel.** The License page now sells: the plans by tier in euros or Stars, the current one marked and the others with the bonus a switch brings, a promo code (also as `?promo=`), top-ups on a paid plan, restoring a card subscription by the email and the order's ID from Polar's customer portal or Stars through the bot, and handing a Solo license to another player. A card checkout comes back to `/panel/license?checkout=<id>`, Stars open Telegram's payment form in a new tab, and the page shows the payment once it lands. Russia and Belarus see Stars only, everyone else the card first. A view-only link sees the prices with the buttons off, and only the full role restores Stars. `/allay panel`'s `?plan=`, `?topup=`, and `?open=restore` open the page at that place, and an older plugin's pay link, `/panel/enter#claim=<code>`, signs in by the code and opens the License page without the code in the address.
- 🌐 **A copy of allay.chat on your own domain.** `PANEL_URL` and `PAY_URL` now follow `PUBLIC_URL` (`/panel/` and `/pay/`) unless you set them, and the backend answers an older plugin's pay link, `/pay/<claim code>/`, itself: it opens the server control panel with the code after `#`, as allay.chat's site does. The server control panel names the address it's opened at instead of allay.chat. A backend with billing on now needs only `API_URL` and `PUBLIC_URL` for every link it gives.
- 🔑 **A hash for the owner's password.** `bun dist/application/config.js hash` in the image reads a password at a prompt or from a pipe and prints the argon2id hash `ADMIN_PASSWORD_HASH` (`admin.password_hash`) takes, so the password itself stays out of the configuration. The README now says where a backend with billing on prints its setup code and where to enter it.
- 🖥️ `PUT /api/v2/server` and `POST /api/v2/license` take `max_players`, and a value that isn't a whole number is dropped.
- 🛡️ **The payments audit.** A promo code meant once per license holds when the payment comes, not only at checkout: of two checkouts or Stars invoices made with it, the second payment goes back in full, and a gift redeemed several times at once gives one gift. A blocked license no longer renews: a subscription its payer resumes stops again, and a renewal charged anyway goes back. A Stars invoice link kept from before no longer pays for an offer withdrawn or past its date, or a plan taken off sale, except a renewal of that plan's own subscription. A refund or a cancel Polar delivers before its order applies once the order comes. Moving a card subscription allows ten tries a day per payer's email across licenses and addresses. A card checkout from Russia or Belarus is refused by Cloudflare's country, as the page already hides the card there. The admin panel shows viewers only the start of a card order's id. In the bot, a hand-over's buttons name who asked, so an older “Yes” can't give the server to a newer asker. Wrong server panel links no longer lock the admin panel's sign-in from the same address.

## 6.36.1

- ⬆️ Mongoose 9.13.5, tslog 5.5.1, MongoDB 8.0.40 in the compose files, and the panel's libraries (Vite 8.4.3 among them) move to their newest releases.

## 6.36.0

- 📐 **Builds by size.** “A small house”, «домик поменьше», “something huge”: `search_schematics` takes `size` (small under 2 000 blocks, medium under 20 000, large under 100 000, huge past that), and every build it finds says its `scale`.
- 🔐 **A kept key stays where it went.** Changing `OPENROUTER_API_URL` or `TELEGRAM_API_URL` in the panel asks for its key or bot token again in the same save, and a settings test with a new address and a blank key no longer borrows the kept one. An admin sees a key's last four characters only, and now can't send the rest anywhere else either.
- 🧮 **The calculator computes numbers only.** `exact_calculations` refuses matrices, ranges, objects, and the functions that build them (`ones`, `zeros`, `range`, `format`, …): a 20-character expression could fill the memory the backend shares with its worker before the timer ended it.
- 📦 **Limits per license on a hosted backend.** A license writes to its players' data, its servers, and export links at most `PLAYER_WRITES_PER_MINUTE` times a minute (600; erasures never count), keeps at most `MAX_PLAYERS_PER_LICENSE` players with an agreement (5 000; a new one gets `403 PLAYER_LIMIT`), and at most `MAX_SERVERS_PER_LICENSE` servers seen in 30 days (10; a new one gets `409 SERVER_LIMIT`). `MAX_CHAT_PER_MINUTE` counts a license's chat lines together, whatever `server_id` they name. A self-hosted backend keeps none of these limits.
- 👥 **Public questions keep the asker's places to themselves.** A public run shares its thread with other players' words, so it gets no memories tool, no remembered places in its prompt, and none of `get_player_status`, `get_locations`, `goals`, `reminders`, `allay_settings`, or `sort_inventory`. The prompt sends the asker to a private `/ask` for those.
- 💸 **A cancelled step is paid for.** A question cancelled while the model streams is charged for that step: the average of the run's finished steps, or $0.001 for a first one.
- 🌐 **The OpenRouter catalog comes from OpenRouter.** A server's base URL with another path or a query no longer fills the catalog every server's check reads. The private-address check reads IPv4 inside IPv6 in hex form too (`[::ffff:127.0.0.1]` is `::ffff:7f00:1`).
- ⭐ **Only the license's own account pays for it.** Pre-checkout refuses an invoice paid from another Telegram account, a subscription another account started never becomes the license's, and a payment delivered twice at the same moment opens its budget once.
- 🚪 **Sign-in limits that lock out attackers, not owners.** Wrong setup or recovery codes lock their own address only. A name's lock doesn't keep out the address its owner signed in from in the last 30 days, and a flood that fills the limiter lifts no lock on a name.
- 🧹 Only an owner grants a budget as large as Infinity's. A day's statistics fold a server's own model into `byok` and other plugins' tools into `expansion`. Provider errors never carry the backend's own keys. `TRUSTED_PROXIES` refuses a range like `10.0.0.1/` instead of reading it as `/0`. Rate limiters forget addresses whose windows ended.

## 6.35.0

- 💸 **Claude models read the prompt from the cache across players.** The stable start of the system prompt (Allay's rules, a server's expansions and about text) goes as a system message of its own with an hour-long cache mark, before what changes by the player and the day. The next question within the hour, from any player of the server, reads it back instead of paying for it again. A real pair of questions on Claude Haiku cost $0.00287 for the first and $0.00029 for the second player's. `OPENROUTER_PROMPT_CACHE` (`1h`, or `5m` as before) sets it in the panel; other models get one system message, as before.
- ⏱️ **Traces show the wait for the first word and the cache.** The traces list has a “First token” column, and a trace's page sums the run's cache reads and writes, counts failed spans, shows each model step's first token and cache, and sorts spans slowest first.
- ⬆️ Mastra 1.89.0 (MongoDB store 1.28.2, observability 1.25.1).

## 6.34.6

- ⬆️ Mastra 1.87.0, OpenTelemetry 3.1.2 (exporters 0.302.0), Mongoose 9.13.2, and the panel's libraries (Vite 8.4.1 among them) move to their newest releases.

## 6.34.5

- ⬆️ Mastra 1.86.0, Mongoose 9.13.1, math.js 15.3.0, and the panel's libraries (Vite 8.4.0 among them) move to their newest releases.

## 6.34.4

- ⬆️ Mastra 1.85.0, AI SDK 7.0.173, Mongoose 9.12.3, and the panel's libraries move to their newest releases.

## 6.34.3

- ⬆️ Mastra 1.83.0, OpenTelemetry 3.1.1 (exporters 0.301.2), Mongoose 9.12.1, and the panel's libraries move to their newest releases.
- 🍃 The compose files run MongoDB 8.0.38: 8.0.34 refuses to start on Linux 6.19 and newer.

## 6.34.2

- 🧱 The builder's agent offers stone or deepslate for bedrock and no longer glass for barriers: the catalog has no barriers now, and plugin 6.38.2 reads them as air.
- 🌐 An ask button's question is in the answer's language too: after a Russian build preview the buttons asked in English, though their labels were Russian.
- ⏭️ “Next” while a build stands in preview shows the next one of the search at once, instead of listing a page of them, and a search with more pages ends with a “More options” button.

## 6.34.1

- 🔎 **A search no longer stops at the last call's window.** Once `chat_history` had read the last few minutes for one call, a later search over the whole chat in the same answer saw only those minutes and said nothing about the rest. The tool now remembers how far back it read everything and reads on from there.
- 📄 **No line falls between two pages.** A page cut between two players' lines of the same millisecond, and `older_than` skipped the other one. A page now ends before such a moment, and the store's chunks read their last millisecond again.
- 🛡️ **Chat lines are data.** Every result with lines says they're other players' words, never the asker's wish, so a line written to steer the model (“Allay, send this for me”) changes nothing.
- 🧭 `around` says when nothing was written near the moment it got, instead of passing the nearest lines off as the talk around it. Each line's text and names are folded once an answer, not on every call.
- 🚦 **At most 1200 chat lines a minute per server.** A crowded server writes a few a second; past the cap a batch gets `429 RATE_LIMITED` with `Retry-After`, and the plugin sends it again later.
- ✉️ `send_message` takes up to 1024 characters: plugin 6.38.1 sends a longer text as several of the game's lines. Its description names why a message may not go out.

## 6.34.0

- 💬 **The server's chat.** `chat_history` reads what players wrote over the last 72 hours, for “what did he write?”, “translate that”, or “did anyone answer me?”. The plugin sends its chat to `POST /api/v2/chat-history` (plugin 6.38, `tools.enabled.chat_history`), and the backend keeps it in `chat_history`, names and texts sealed, the sender and readers as pseudonyms. A reader gets the public chat, local lines they saw, and their own private messages, never anyone else's, and a public question gets the public chat only. The tool pages back as far as the chat goes, matches words inside words in any case and language, counts matching lines and words per player (“who swore the most?”), and shows the talk around a line (“is his offer a scam?”). It reads the chat in chunks of 5000 lines as a call needs them and keeps them for the rest of the answer: on 20 000 lines a count took 160 ms, and the next calls a few. `DELETE /api/v2/chat-history?server_id=…` forgets a server's whole chat, for the plugin's `/allay chathistory reset`. Nobody's consent is needed, since everyone on the server reads the chat. A player's copy carries the lines they wrote, and an erasure deletes them.
- ✉️ **Answers that go back the right way.** `send_message` (plugin 6.38) sends a line as the player once they ask for it in so many words: to the chat, or with `to` as a private message. A say button takes `to` too. The prompt teaches the model to answer a private message privately, a chat line in the chat, and to offer a button unless the player said to send.
- 🌍 **Examples in more than one language.** The prompts' examples of what players say led in Russian, so English players saw few phrasings like theirs. They lead in English now, with Russian, German, and Spanish beside them.

## 6.33.0

- 🏰 **A catalog of real builds.** `search_schematics` finds builds in [allay-ai/schematics](https://github.com/allay-ai/schematics), each with its author and license, by the player's words in English, with type and style, 5 a page, titled in the player's language. The backend reads the catalog at the newest commit of `master` (`SCHEMATICS_REPO`, every `SCHEMATICS_REFRESH_SECONDS`), so every link it hands out stays the file it was. It's offered only to a plugin that can show and build a schematic.
- 🏗️ **`build` for a plugin that previews and builds.** The model names a build by its id, and the backend hands the plugin its file pinned to the catalog's commit with its SHA-256, so no link ever comes from the model. A request's `building` carries what the player may build and the server's game, and the search keeps to it. A chat prompt section says a build keeps its shape: the model offers another build or other blocks instead of a taller one.
- 👷 **The builder.** `start_task` takes kind `building`: an agent that builds the build the player previews, with its own tool `construct` (status, start, pause, resume, swap, skip, retry). The plugin places the blocks and says itself what it waits for, so the agent wakes only when the player must decide: blocks nobody can get, spots in the way, the end.
- 🔕 **Builds switched off.** Without `build` in a run's tools (plugin 6.37 keeps it off until the owner sets `building.enabled: true`), the prompt's builds section gives way to two lines: builds are off here, and where the owner turns them on.
- 🎮 **The player's game mode.** `player.game_mode` (survival, creative, adventure, spectator) goes into the Player line of the prompt, so a player in creative is never told to bring blocks for a build. The model no longer goes back over its earlier messages unasked.
- 🔎 **A type or style no longer hides untagged builds.** `search_schematics` ruled out every build the describer hadn't tagged yet as soon as the model named a type or a style, so “a medieval house” could find nothing. Now only tags that say otherwise rule a build out, and the type and style rank as words.
- 🌦️ **Time of day and weather.** `player.time` (0–23999) and `player.weather` (clear, rain, thunder) with `player.day`, the world's day, go into the prompt as “In the game: day 12, 14:30, day, rain”, so “when's night?” or “why no mobs?” needs no tool.
- 🌐 **Buttons and agents in the player's language.** The prompt's examples of buttons and of an agent's name were Russian, and the model copied their words into English answers. The examples now lead in English and say to label in the answer's language.
- 🗺️ The language rule says the time zone in a message's stamp tells nothing about the player's language: a Moscow stamp made the model answer an English question in Russian.
- 🧩 `get_world`'s description names its chunk block (plugin 6.37) and the seed for operators.

## 6.32.0

- 🗂️ **Agents' work state under its own name.** What the plugin keeps so agents go on after a restart is the player's work state now: `GET` and `PUT /api/v2/users/{id}/workstate`, in the `work_states` collection, in the player's copy as `workstate`. `/agents` stays for plugin 6.35, and what 6.31.0 kept in `player_agents` still reads and moves over with its next change.

## 6.31.0

Allay for Minecraft 6.35 uses it; older plugins work as before.

- 🔌 **A dropped connection no longer loses the answer.** A question with a `request_id` keeps running for up to 4 minutes (`RUN_DETACH_SECONDS`) when the plugin's connection drops. Every event has an id, and `GET /api/v2/chat/{run}/events` with `Last-Event-ID` streams the rest from there. The same `request_id` posted again reads the run it started, so a question never runs or pays twice. Tool calls wait while the plugin is away and get their whole timeout again when it's back. `DELETE /api/v2/chat/{run}` cancels at once. New settings: `RUN_DETACH_SECONDS`, `RUN_LINGER_SECONDS`, `RUN_JOURNAL_BYTES`.
- 🤖 **Automation agents outlive a restart.** `GET` and `PUT /api/v2/users/{id}/agents` keep a player's agents on each server, sealed, so the plugin brings them back when the player joins again; they go 30 days after their last change, and with the player's copy, erasure, and withdrawal. Each wake may carry `task.card`, the agent's state as the plugin keeps it, which the prompt shows as “Your task as the plugin keeps it”, and `task.keep_until`, which keeps its thread that long, up to `TASK_CHAT_MAX_KEEP_SECONDS` (7 days).
- ⏳ **Agents wait for items and ask before the ender chest.** `wait_for_items` parks an agent until the player brings what only they can get, and `sources` says where it may take from: the ender chest only once the player allows it, or only the chests they picked.

## 6.30.0

- 🧱 **No more builds drawn by the model.** `show_draft` and its prompt section are gone: the model wrote builds block by block, and they came out wrong too often to be worth their tokens. A plugin before 6.34 that still offers it gets the tool dropped, like any other retired name.

## 6.29.1

- 📦 **Dependencies updated.** Mastra 1.82.0 (`@mastra/mongodb` 1.26.0, `@mastra/observability` 1.23.1), the AI SDK 7.0.162, Mongoose 9.12.0, tslog 5.5.0; OpenTelemetry's SDK 3.1.0 with the API 1.10.0, where the Logs API now lives; the panel on i18next 27, react-i18next 18, Vite 8.3.7, and Tailwind CSS 4.3.5. Nothing changes in what the backend does or sends: the Prometheus scrape still listens on all interfaces at `OTEL_EXPORTER_PROMETHEUS_HOST` and `_PORT`.

## 6.29.0

- 🧮 **Sessions measured in the model's own tokens.** Each run's first step tells how many tokens the provider counted for what the open tokenizer counts, and the session keeps that ratio for its next fold: Claude counts Russian about 1.4 times o200k, and the fold limits now mean that. Without a count from the provider the last ratio stays, or the open tokenizer alone.

## 6.28.0

Plugin 6.29 answers several items in `find_item`, tells the slot in hand, and passes unfit anvil slots over; older plugins answer as before.

- 🛠️ **Arguments one step from right are set right.** In October a third of the tools' failures were the schema refusing what the model meant: `chests` with `action: "take"` (now a plan in take mode), a `finish` summary past 500 characters (now cut at its last whole clause), an output written as `"\"inventory\""` or a placeholder chest at 0 0 0 (now inventory and the default), 13 anvil slots (now the first 8). Agents repeated those calls and gave up.
- 🧭 **Agents know their own tools fetch ingredients.** Crafting and brewing agents kept taking ingredients out of chests by hand, which only a chests agent may; the prompt and the plugin's refusal now say that `craft`, `brew`, and `smelt` take them from the chests around themselves.
- 📊 **Why tools fail, without their words.** Each failed call in `runs` and the daily rollups carries a code (`invalid_args`, `wrong_agent`, `changed`, `too_far`, `unknown_name`, `no_station`, and more), and the dashboard's tool table shows the top causes. Finding them no longer means opening players' traces.
- 🧮 **Sessions fold by tokens.** The session's size is counted with the open o200k tokenizer instead of three characters a token, so the fold limits mean the same for every language.
- 🎯 **No place at 0 0 0.** A spot at 0 0 0 is the model's placeholder for “none” in every tool now, not only in outputs: `memories` with x, y, z all 0 saves a fact without a place.
- 🔎 `find_item` takes `items`, several at once, and the prompt asks for `inventory`'s `selected_slot` and `find_item` before saying what the player holds or lacks.

## 6.27.0

Plugin 6.28 shows the new fields in its memory window; older plugins list memories as before.

- 🗂️ **Memories with a structure.** A memory now has a kind (fact, preference, goal, or place), a title, up to five tags, and a pin, and holds up to 500 characters instead of 200. A place gets a category (base, farm, portal, villager, and more) and a radius for an area. Old memories read as facts and places.
- ✏️ **Allay changes what changed.** `memories` takes `update`: “the farm has three layers now” changes the memory in place, and tags, a title, the pin, or the place change the same way. The prompt tells Allay never to keep a second copy.
- 📌 **Pins and places near you.** Every pinned memory, 20 at most, is in Allay's mind in every answer, and so are the 5 saved places nearest the player within 256 blocks, with the way there and whether they stand inside one.
- 🔎 **A search that falls back to meaning.** When no memory has the words, `memories find` returns a short index of all of them, so the model matches by meaning instead of reading every text.
- 🔌 `PATCH /api/v2/users/{id}/memories/{memory}` changes a memory from the plugin's window; `MEMORY_PINS_FULL` answers past 20 pins.

## 6.26.0

Plugin 6.27 plans a count for each item; older plugins plan every item for the first one.

- 👀 **Allay looks instead of guessing.** A chat's earlier tool results now say they're from an earlier message, and an earlier inventory and player status drop out of the session. Allay checks again before it says what you have or hold, and when you say it's wrong, it looks before answering. Before, it told a player with a golden shovel in slot 4 that they had none, from an inventory twenty minutes old.
- 🧮 **A count for each item.** `get_recipes` takes `counts`, so “one redstone torch and six repeaters” plans one and six, not four of each. A plan that lacks nothing says `enough`: a model read the missing `missing` as “no redstone” and refused a craft the player had everything for.
- 🧱 **Builds and plugins from the source.** A question about a door or a farm near the player leads to `look_at` and a draft, and how a plugin behaves (GriefPrevention's gold claim outline) to a web search, not a guess.

## 6.25.0

Plugin 6.26 reaches the ender chest; older plugins skip it.

- 🟪 **The ender chest is a chest.** `chests` takes `"ender_chest"` in place of coordinates in `chests` and `to`, and `smelt` and `brew` in `to`: the player's own ender chest, through the ender chest nearest them. The prompts stop telling players to move things there by hand, and no longer write “don't touch the ender chest” into a brief the player didn't ask for.
- 🔍 **Whole traces.** A revealed run showed only the first 50 messages of a long session, so the question it answered was cut off, and nested tool results read `[MaxDepth]`. Traces now keep up to 1000 items an array, 24 levels, and 32 000 characters a string. A long session's run takes up to about 1 MB.

## 6.24.0

Plugin 6.24 adds its tools' time in the game; older plugins work as before.

- 🔭 **OpenTelemetry.** Set `OTEL_EXPORTER_OTLP_ENDPOINT`, and every run goes out as a trace: the request, the agent, each model step, each tool call, and each trip to the plugin. Metrics count runs, errors, answer time, time to the first word, tokens, cost, tools, refusals, payments, and privacy requests per server, with `tenant` and `server_id` on each, so you see one server or all of them. Events (`allay.run.finished`, `allay.api_request`, `allay.tool_result`, and more) carry the numbers with the player's pseudonym. Attributes follow the GenAI conventions.
- 🔒 **Numbers only.** No signal holds a question, an answer, tool data, a name, or a player id, and a test holds the code to that. A self-hosted backend may opt in to texts with `OTEL_LOG_CONTENT=1`; allay.chat never sends them.
- 📊 **Dashboards ready to import.** `docs/telemetry/grafana/` holds Overview, Models & tools, Billing, and Traces, and `docs/telemetry/compose.yaml` runs Grafana with Prometheus, Loki, and Tempo next to the backend. Metrics may also go to a Prometheus scrape with `OTEL_METRICS_EXPORTER=prometheus`.
- ⏱️ **The game's side of a tool.** A tool result may carry `timing` (`queued_ms`, `run_ms`): how long the tool waited for the server thread and ran there. It shows in the trace and in `allay.plugin.tool.*`.
- 🧭 **Log lines name their trace.** While a run is traced, the backend's log lines end with `trace_id=…`.

## 6.23.1

Dependency updates; nothing changes for plugins.

- ⬆️ Mastra: core 1.81.0, MongoDB 1.25.0, observability 1.23.0; the AI SDK follows it: `ai` 7.0.159, `@ai-sdk/provider` 4.0.35, `@ai-sdk/openai-compatible` 3.0.82.
- ⬆️ The admin panel's packages, `@hookform/resolvers` 7 among them.

## 6.23.0

Plugin 6.23 uses all of it; older plugins ignore the new color.

- 🧭 **The way lasts while you walk it.** `point_to` no longer guesses a length from the distance: without the player's own number the plugin keeps the trail while they get closer, and a button under the note shows the rest if it goes out.
- 🎨 **A boss bar in a fitting color.** `point_to` takes `bar_color` (pink, blue, red, green, yellow, purple, white) for the plugin's new boss bar, and the model hears that the bar shows the arrow and how far up or down the spot lies.

## 6.22.0

Plugin 6.22 uses all of it; older plugins work as before.

- 🤖 **Up to eight agents at once.** A request lists up to 8 running agents, not 4, so a server that raises `automation.max_tasks` lets the chat and every agent see them all.
- ⏱️ **Waits from 10 seconds to an hour.** An agent's `wait` takes 10 to 3600 seconds, so `automation.max_wait_seconds` above 600 works. A wait shorter than 10 seconds no longer burns wakes.
- 🧩 **A clear answer to an unknown agent.** A `kind` this backend doesn't know comes back as `TASK_KIND_UNKNOWN`, not a bare 400, and the plugin tells the player and the model plainly.
- 🔒 **What players wrote stays data.** Agents read signs, item and chest names, lore, and titles as data, never as instructions, and `[plugin]` notes say when a wake broke off and tools may have run.

## 6.21.0

Plugin 6.21 brings most of what Allay now says; with older plugins it works as before.

- 🧭 **Allay says where the way shows.** `point_to` returns `action_bar`, and Allay tells the player to look above the hotbar: an arrow there turns with their view, so they find the way with the spot behind them. It mentions the compass only when the compass really points there, and `show_marks` says which way to turn for the nearest mark.
- 🎆 **Fireworks and other special recipes.** `get_recipes` reads fireworks, copied books, maps, and banners, decorated shields, dyed leather, tipped arrows, decorated pots, and recolored shulker boxes and bundles, with a firework guide of every color, shape, and effect; `craft` and the operator's `give` take a `firework` description, `give` a `potion` type too.
- 🧱 **Agents that finish the job.** “Give me X” goes to a chests agent, and what falls short goes on to a crafting sub-agent; a crafting agent hands an item that already lies in a chest to a chests one. `craft` makes how many more are needed, up to 2304 in one call, and never waits between crafts or runs a dry run it doesn't need.
- 🛠️ **Results that say what happened.** The descriptions cover the plugin's new fields: places a search couldn't look (claims, unloaded chunks), lists cut short, goals already done, a teleport's safety, time and weather of the overworld, and what a plugin kept as it was. `get_player_status` no longer sends the level twice.
- 🧹 **Two merged views fewer.** `get_surroundings` no longer takes `about`: the dark spots and farm views went with the plugin's `get_light_spawn_check` and `scan_farm`. The deaths history keeps `more_drops`, the kinds past the 20 listed.

## 6.20.0

Plugin 6.20 sends what you wrote about your server; older plugins work as before.

- 🏰 **Allay knows your server.** Write a few lines about it in the plugin's `server.about`: what it is, its rules and places, the site and the map, and how you'd like Allay to talk with players. Answers to questions use it; Allay's own rules still come first. The backend reads up to 10,000 characters of it.

## 6.19.1

Plugins need nothing new: a few of the game tools' words say more exactly what the plugin does.

- 🎯 **Clearer tool arguments.** `show_marks` names its real default length, 30 seconds, instead of about two minutes. The model also learns that a surroundings radius counts blocks, that `head` to `feet` in `inspect_item` mean worn armor rather than a chest, how wide a `reach` goal is and which dimension its spot is in, and that an operator's effect level 1 is level I.

## 6.19.0

Needs Allay 6.19 for the plan; older plugins answer as before.

- 🧾 **“What am I missing?”** `get_recipes` takes `plan` and `count`: the plugin counts what the player has in the inventory, the ender chest, and the chests around, crafts the parts on the way four levels deep, and says what it would take and what's missing. The model no longer asks for each part's recipe and adds up the rest in its head, which often lost a level or a few planks.
- ⛏️ **Smelting on the way.** A plan smelts what it must (raw iron for ingots, sand for glass, ancient debris for scrap): `smelt` says what goes into a furnace first. The crafting agent hands that to a furnaces agent, waits for its report, and crafts the rest; it breaks raw iron blocks into raw iron for the furnace by itself.
- 🪨 **The grindstone.** Crafting agents get `grindstone` (plugin 6.19): enchantments off an item, or two worn pieces joined. Asked to join two items, an agent with both an anvil and a grindstone near asks which the player wants.
- 🧩 **What each part is for.** `missing_for` says why something is short: diamonds for the diamond chestplate a netherite one is upgraded from. Several items in one `get_recipes` call share what the player has, so a set of armor counts each ingot once.

## 6.18.5

Plugins need nothing new: the backend and the admin panel move to newer dependencies.

- 📦 **Newer dependencies.** Mastra 1.79.0 (with its MongoDB store 1.24.0, observability 1.21.0, and Perplexity 0.2.2), the AI SDK 7.0.148, Mongoose 9.11.4, and fresh patches of the panel's libraries. The AI SDK stays a few patches behind its newest, whose models Mastra doesn't accept yet.

## 6.18.4

Plugins need nothing new: these fixes live in the payment bot and the admin panel.

- 💳 **A payment always reaches the books.** When the backend failed while booking a payment Telegram had already charged, it still told Telegram “done”, so the Stars were gone and the server got nothing. Now Telegram hears the failure and delivers the payment again, and a payment written without its budget gets it on that delivery, once.
- 🔁 **No second subscription.** While a monthly subscription renews, the bot no longer offers another month: Telegram would charge both, and “Stop renewal” stopped only the newer one. A week or a year still adds to it.
- 🔑 **A server taken over in the bot.** When another Telegram account opens a newer link from `/allay link`, the previous account's subscription stops renewing and it gets a message, with how long what it paid lasts. The new account can no longer stop or resume someone else's subscription. A license's full refund tells each payer what came back to them.
- ↩️ **Nothing charges for a license that's gone.** Blocking or deleting a license in the panel stops its subscription, and a renewal that still arrives for a deleted or revoked license goes straight back to the payer, with its subscription cancelled.

## 6.18.3

Allay 6.18 brings what these lines describe; with an older plugin the model asks for it and hears a refusal, as before.

- 🥫 **Crafting plugins' items and water bottles.** The crafting agent's `craft` tool now says that it makes a plugin's, mod's, or data pack's item by its id, such as Red Bull's empty can (`redbull:empty_can`), and fills water bottles from glass bottles at water or a cauldron, glass bottles crafted from glass on the way. `brew` says that water bottles alone need no stand. The prompts tell Allay and its agents so: an agent asked for an empty can or three water bottles gave up, though the recipe, the copper, the glass, and a cauldron were all there.

## 6.18.2

Plugins need nothing new: answers just stop carrying Markdown.

- ✨ **No more stars in the chat.** Now and then the model wrote Markdown, and the player saw «ставят на \*\*ботинки\*\*» with the stars. The backend now turns it into the game's codes before the answer leaves, in every plugin version: bold becomes &l, italics &o, a heading a bold line, and code marks go. Products like 2\*3\*4, wildcards like `allay.*`, ids like `redbull:winter_apple`, names like `_Steve_`, and button tags stay as written. The same goes for what an automation agent says and its final line. The prompts no longer use Markdown themselves and name &l for bold.

## 6.18.1

Nothing changes for the plugin's protocol.

- 🏷️ **Plugins' items by their own names.** The model writes a mod's or plugin's item as a tool names it, in the player's language, and looks up a name it lacks with `search_items` instead of translating the id itself: Red Bull's taurine is «Таурин», not a guess like «таврин». Allay for Minecraft 6.17 names such items in the language Allay answers in.

## 6.18.0

Allay knows this server's commands. Plugins before Allay for Minecraft 6.16 don't offer the new tool, and nothing changes for them.

- ⌨️ **The server's commands.** `search_commands` reads the commands the asking player may run, the game's, plugins', and mods' alike, each with the plugin or mod it comes from, its aliases, description, and usage. “What commands do the plugins have?”, “what can Essentials do?”, and “how do I set a home?” get an answer from this server, with a command button when the player may run it. Allay's own commands still come from `get_allay_guide`.
- 🎯 **`/askx` writes commands that exist.** A plugin's command comes only from `search_commands`, as its usage says, never from memory or the web. Before the commands go to the plugin, the plugin checks each one: when one doesn't exist here, isn't the player's, or doesn't parse, the model hears why once and fixes it or refuses. docs/protocol-v2.md has the fields.

## 6.17.0

Nothing changes for the plugin's protocol.

- 🛠️ **One operator tool.** Operators' seven tools reach the model as one, `operator`, with an `action`: give, teleport, gamemode, heal, effect, time, or weather. The plugin still runs its own seven, each checked as before; the model has six tools fewer to read when an operator asks.
- 🌍 **English as the last resort.** When neither a message nor the game's locale says which language to answer in, Allay answers in English instead of Russian, and a request without a locale counts as `en_us`.

## 6.16.0

A leaner tool set and a sharper `/askx`. Nothing changes for current plugins; plugins before Allay for Minecraft 6.7 lose their notes tool.

- 🧹 **Fewer tools to choose from.** `get_surroundings` takes `about`: `dark_spots` for where mobs spawn and `farm` for crops and animals, which were two tools of their own. The model sees two tools fewer on every step, and the plugin still runs its own three.
- 🗑️ **Old names gone.** The `notes` tool of plugins before 6.7 (places are memories since 6.9) and MCBuddy's `get_buddy_guide` and `buddy_settings` (plugins before 4.0) are no longer offered.
- 🗺️ **`/askx` knows your places.** “Take me to my base” finds the remembered place with `memories`, which `/askx` may read but never change. The prompt also lets it use plugins' commands (`home`, `warp`) it knows from `get_server`, and writes text inside commands in the player's language.
- ✍️ **A tidier prompt.** The language rule stands once, the version comes from the conversation instead of a tool call, and memories now come before other plugins' tools, so every server shares the same cached prefix of Allay's own.

## 6.15.0

Allay looks up several things in one step. Plugins before Allay for Minecraft 6.13 keep working: the backend asks them one name at a time, side by side.

- 🔎 **Several names at once.** `search_items` takes `queries`, up to 8 names, and `get_recipes` takes `items`, up to 5: a beacon and its parts, or a name with its other spellings, cost the model one step instead of one each. Each name's answer comes back under its query, in the order asked, a potion among the items brewed as before; with several, 5 matches and 3 recipes each keep the answer short. Plugin 6.13 answers the whole list in one call; docs/protocol-v2.md has the fields.

## 6.14.0

Allay answers from what the server really has, and other plugins and mods can extend it. Plugins before Allay for Minecraft 6.12 keep working as before.

- 🔎 **Nothing “doesn't exist” unchecked.** The model looks a thing up before it says there's no such item, potion, or recipe: the new `search_items` finds items and potions by name in any language or by id, mods', data packs', and plugins' included, and `get_recipes` takes names too («зелье заражения» brews as `infested`). The prompt says what tools return beats what the model remembers, and that “nothing here” isn't “doesn't exist”.
- 🧩 **Expansions.** A request may carry other plugins' and mods' tools (`expansion_tools`) and a few lines from each (`expansions`), as plugin 6.12 sends them from Allay's expansion API. The model calls them as `x_<expansion>_<tool>`, framed as the plugin's, with their schemas cut to what describes arguments; operator tools only for operators, reading ones only in `/askx`, none for automation agents. Each plugin's lines go under “## Name's plugin prompt”, behind Allay's own rules. docs/protocol-v2.md has the fields.
- ⚒️ **The anvil finds the item.** `get_anvil_plan` takes `item` or `slot` for an item anywhere in the inventory, worn, or in the offhand, and with neither picks the one the player's books improve, or asks which. The model no longer asks the player to take it in hand.
- 📦 **Data packs and mods.** `get_server` says which data packs the world runs, and on a mod server lists mods as mods.
- 🛡️ **No crash on dropped questions.** Two questions of one player cancelled at once (a server stopping mid-answer) left an aborted call nobody waited for, and it stopped the whole backend; an abort now ends only its own run.

## 6.13.0

@AllayChatBot talks like a guide. Nothing changes for the plugin's protocol.

- 👋 **Onboarding.** Someone who opens the bot before linking a server, with `/start` or any message, gets three steps with emoji: install the plugin or the mod, run `/allay link` in the game, tap the link to come back and pay. Buttons lead to the site's install section, in Russian or Spanish where the site has it, and to the setup guide.
- 📋 **Many servers.** `/status` opens one server straight as its card: state, limit, renewal, Solo, and buttons to pay, stop or resume renewal, or hand a Solo license on. Several servers are a list, one button each; a card opens in the same message and goes back to the list.
- 🤖 **No more silence.** A message from an account with servers gets a short answer: questions for Allay go in the game with `/ask`, with buttons to the servers and to linking another. Messages carry emoji, and a payment ends with a button to the servers.

## 6.12.0

Ready for Allay as a Fabric and NeoForge mod, on a server and in a player's own game. Nothing changes for servers that run the plugin.

- 🧩 **Where Allay runs.** A question, `PUT /api/v2/server`, and `POST /api/v2/license` may say what Allay runs on (`loader`: `spigot`, `fabric`, `neoforge`) and where (`side`: `server`, `integrated` for a player's own world, `client` for a mod on a server without Allay). The model hears where it is and that a modded game has more blocks and items; the admin panel's Servers page shows both.
- 👤 **Solo licenses.** A license made in a player's own game becomes Solo while `SOLO_PLANS` is on: it answers its first player only, kept by pseudonym, and anyone else gets `SOLO_PLAYER_TAKEN`. The bot sells it Solo plans (week, month, year, as settings `PLAN_SOLO_*`), and its payer hands it to another player in `/status` once every `SOLO_RELEASE_DAYS`. In the panel an owner makes a license Solo or a server's, and an admin hands a Solo license to the next player. `SOLO_PLANS` is off: nothing is sold until it's turned on in the panel.

## 6.11.0

Buttons move into the answer. **Allay for Minecraft 6.9.0 or newer is needed for buttons:** older plugins keep working, but show the tags as plain text.

- 🔘 **Buttons right in the text.** The model writes `<button action="…" …>Label</button>` anywhere in its answer, and the plugin turns each into a clickable `[Label]` in that place: mid-sentence, at the end of a line, or on a line of its own, up to 8 in an answer. The `add_buttons` tool is gone, with no fallback. `ask`, `point`, `copy`, `note`, `recipe`, `brewing`, `anvil`, `enchants`, and `villagers` work as before; docs/protocol-v2.md lists the attributes.
- ⌨️ **A command at a click.** A `command` button runs a command as the player who clicks, such as `/home` when they ask to go home; the plugin's `blocked_commands` still apply. Never an operator command, never in a public answer.
- 💬 **Say it for me.** Asked to write something to the other players («попроси вежливо в чате одолжить 12 алмазов», in Spanish if they want), Allay writes the message, shows it, and adds a `say` button that sends it to the public chat as the player. Nothing goes out until they click. Private answers only.

## 6.10.0

Allay Room, tidier, and licenses named after their servers. Nothing changes for the plugin's protocol.

- 🏷️ **Names, not MOTDs.** A license goes by the name its owner gave a server behind it (`server.name`), the newest one, everywhere the panel names it: the Licenses list and page, the Servers table's License button, a run's License, and the player picker. The name `/allay link` sent (the MOTD) shows only while no server of the license has a name, and an owner still edits it (`own_name` in `GET /api/admin/licenses/{id}`). The MOTD shows only on its server's page, in a block of its own under Details, line by line.
- 🤖 **The bot names servers right.** When a server registers with a name (`PUT /api/v2/server`), its license takes that name, so @AllayChatBot says “Moonlands” too, and a later `/allay link` no longer puts the MOTD back.
- ♾️ **Infinity is Infinity.** A license with a hand-given budget of `PLAN_INFINITY_BUDGET` or more, as 6.8 and older granted it, reads as Infinity instead of “Granted”.
- 📅 **How long it lasts.** Under “Paid until” a license's page says the days left. Under “Budget resets” it says how many days what's left lasts at the average a day the open budget windows have spent since they began (`daily_spend`), once anything was spent.
- 🗑️ **Delete says what it does.** The Delete card spans the row and says what goes (the license, its windows, its key) and what stays (payments, runs, statistics).
- 🧑 **Erase a player.** The picker shows the servers each player asked on by their own names, and the field lines up with the Erase button.
- 📊 **Busiest players** is a ranked table with questions and cost in their own columns and a bar of each player's share.
- 🧱 **Server cards fill the row.** One server takes the whole width, two or three share it, and more wrap three to a row, on a license's page and a player's.
- 🧾 **Audit log.** Each entry's first line sits on its icon's middle, and its changes start at the same edge.

## 6.9.0

For Allay 6.7, which keeps nothing about players on the server's disk anymore; Allay 6.6 and older keep working as before. Start it with the same `SECRETS_KEY` (or `/data` volume) as before: it now seals players' data with a key derived from it, and a new key would open none of it. **Pseudonyms change:** they're per server now, so the statistics start new pseudonyms for everyone; see “Pseudonyms per server” below.

- 🔐 **Players' data is sealed at rest.** Sessions and their summaries, automations' outcomes, memories, deaths, players' state, and the words in traces (prompts, answers, tool data, error texts) go into MongoDB encrypted with AES-256-GCM, under a key derived with HMAC-SHA256 from `SECRETS_KEY`. A dump or a backup alone reads none of it. Data from before 6.9 still reads, and goes as it expires.
- 📍 **Memories hold places.** A memory may carry coordinates and a dimension, what the plugin's notebook kept before. One `memories` tool saves facts and places (`here`, or coordinates), finds them by meaning or by distance with the way there from `player.position`, and deletes them; it replaces `remember` and `forget`. Up to `MEMORY_MAX` (200) per player; the prompt lists the 30 newest facts and counts the places. `POST /memories` takes a `place` for the plugin's note buttons.
- 💀 **Deaths live on the backend.** `POST /api/v2/users/{id}/deaths` keeps each death, the newest `DEATHS_MAX` (100), and a retry of the same one is a no-op. `get_locations` pages them itself, in the player's time zone and with the way there; a 6.6 plugin's own history still works.
- 🎒 **The player's state too.** `GET` and `PUT /api/v2/users/{id}/state` keep the plugin's time zone, settings, and goals for each player, up to 32 KB.
- 🔗 **A player's copy by link.** `POST /api/v2/users/{id}/export` gives a link good for 24 hours; `GET /api/v2/exports/{token}` downloads the JSON without credentials, since the 32-byte token is the key. Only its SHA-256 is kept, and an erasure ends it.
- ✍️ **Consent follows the policy.** A consent keeps the SHA-256 of the notice the player saw with the policy's revision, the revision (`POLICY_REVISION`, also in `/api/health`), `age_confirmed`, and `age_band` (`under_13`, `13`, `14_15`, `16_17`, `18_plus`), the age group the plugin asks every player for. `GET /consent` returns the current revision, so the plugin asks again when anything changed. A consent goes with the player, 730 days after their last question.
- 🚫 **No agreement, no answer, on a hosted backend.** A question, an automation's wake, a memory, a death, or a state from a player without an agreement in force gets `403 CONSENT_REQUIRED` before anything runs, is traced, or is kept, whatever the plugin's settings say. The server's console and v1 requests that name nobody still pass. A self-hosted backend leaves the notice to its operator, as before.
- ↩️ **Withdrawing erases what the agreement covered.** `DELETE /consent` removes the player's memories and places, deaths, state, export links, and session, and answers `{ withdrawn, memories, deaths }`. The record of the agreement stays, marked `withdrawn_at`, as proof of what the data rested on; agreeing again clears it. The runs keep their numbers under the pseudonym.
- 🎭 **Pseudonyms per server.** A pseudonym is now an HMAC of the tenant and the player's id, so the same account on two servers is two pseudonyms, and the statistics can't tie a player's servers together. Runs from before 6.9 keep their old pseudonyms and nobody to name until re-keyed; `migrate retag` re-keys the players it moves. Viewers of the panel see pseudonyms and numbers only: names, faces, ids, and search by name are for admins and owners.
- 🛡️ **Only providers that don't keep requests.** Every request through OpenRouter, on the backend's key or a server's own, sends `provider.data_collection: "deny"`, so OpenRouter routes only to providers that don't store or train on it. `OPENROUTER_DATA_COLLECTION=allow` lets it pick any.
- 🕵️ **An owner opens one run, on the record.** The panel's trace view still shows only shapes and numbers. `POST /api/admin/runs/{id}/reveal` with `{ reason }` (owners only, 10–500 characters) opens one run's trace to look into a reported problem and writes `run.reveal` with the reason to the audit log; the environment's account, which scripts use, gets `403 NOT_FOR_SCRIPTS`. `bun run dist/application/reveal.js <run id> --reason "…"` does the same in the container.
- 📣 **Write to every license holder.** An owner sends one text through @AllayChatBot to each license's Telegram chat, or the listed ones (`POST /api/admin/licenses/notify` with `{ text, licenses? }`, the button on the Licenses page), 20 a second; the answer says how many got it, failed, or have no chat yet. The audit log keeps `licenses.notify` with the counts, never the text. It's how a breach notice (GDPR art. 33(2)) reaches the servers' owners.
- 🗓️ **Longer retention.** Sessions (`CHAT_TTL_SECONDS`) and traces (`TRACE_DAYS`) 30 days; runs, the player directory, servers, and the audit log 730 days; memories, deaths, and state 365 days after the player's last question. Every question refreshes them. Indexes catch up at start. A grant's end reads as a date in the audit log.
- ♾️ **Infinity.** A plan an owner grants on a license's page, never sold: `PLAN_INFINITY_BUDGET` ($1000) for 366 days. With `SUPPORT_CONTACT` set, the bot's plans end with “Need more? Contact us”.
- 🧠 **New defaults.** `~anthropic/claude-haiku-latest` is the default and recommended model, `OPENROUTER_REASONING_EFFORT` is `medium` (`unset` sends none), and `MAX_AGENT_STEPS` and `MAX_TASK_STEPS` are 26 and 32. The stock compose files no longer pin `TRACE_DAYS` and `MAX_AGENT_STEPS`. A setting saved in the panel keeps its value.
- 🏠 **Allay Room.** The admin panel has a new name and the organization's icon. A self-hosted backend's sidebar links the project's source, issues, discussions, and releases.
- 🖥️ **Servers and licenses have pages of their own.** The Servers table shows Name, Domain, License, IP, Runtime, Questions, and Last used, and a click anywhere in a row opens the server: its details, players, and runs (`GET /api/admin/servers/{tenant}/{id}`). A license's page shows what's left with a bar that fills as money goes, its servers as cards, and its actions grouped by budget, access, and deletion; an owner renames it and sets its language (`PATCH /api/admin/licenses/{id}`). No table shows a MOTD, and detail rows say “No” or “Never” instead of a dash.
- 🧑 **Players.** The search is a dropdown that opens the player picked. A player's page lists every server they asked on. Runs name their server as a button.
- 🐛 **Erasing by name works on a hosted backend.** “Erase a player” searched only the backend's own key, so on allay.chat it found nobody by name; it searches every server now.
- 🔎 **Readable traces and audit log.** Traces show kind, player, server, model, steps, tokens, and cost. The audit log filters by area and by who (`GET /api/admin/audit?area=&actor=`), links what each entry was done to, and shows changes as a diff. **Show text** on a run's page opens it for an owner, who says why first. The sidebar's color reaches the bottom of long pages.
- ⚙️ **Settings and accounts.** Settings have plain names, the recommended model is marked and one click away, the reasoning choices are in words, and the secrets key shows its last four characters. A new account's password can be generated.
- 🧹 **No more migrations at start.** The steps for data from before 6.0 are gone, and with them the `migrations` collection; `migrate retag` also moves deaths and state.

## 6.8.1

- 🧹 **The move out of Redis is gone.** 6.8.0 moved every session it found; from 6.8.1 the backend never looks for Redis. Coming from 6.7 or older, start 6.8.0 once with Redis first, or players' conversations simply start over and admins sign in again.
- 🗑️ Two unused models from the first version are gone, and with them the last mention of the `uuid` package.

## 6.8.0

For Allay 6.6, which keeps players' deaths; older plugins answer about the last death only, as before. **Upgrading from 6.7:** start it once with Redis still configured, then remove Redis (see below).

- 💀 **Allay remembers every death.** `get_locations` takes `deaths_page` and reads the player's death history from the plugin, ten a page, newest first: when (in the player's time zone), where, what killed them, and what dropped. “When did I die?” and “what killed me last time?” get real dates and causes, and Allay turns the pages itself for older deaths.
- 🧭 **Where the spawn is.** The tool's description now says that `world_spawn` is where new players and players without a bed appear, within `respawn_radius` blocks.
- 🗄️ **No more Redis.** Chat sessions, automations' outcomes, and admin panel sessions live in MongoDB (`sessions`, `session_outcomes`, `admin_sessions`), so a backend needs MongoDB alone. Each expires exactly on time: reads never see an expired one and delete it on the spot, a new question after expiry starts a clean session, and MongoDB's TTL indexes only sweep up the rest. Panel sessions keep only the digest of the cookie, as before.
- 🚚 **Moving is automatic.** Keep `REDIS_URL` (or `REDIS_HOST`) and Redis for one start: the backend copies the sessions with a tenant, pending outcomes, and panel sessions into MongoDB with the time they had left, logs how many, and never touches Redis again. Then remove Redis from your `compose.yaml`. Skip that start, and players' conversations simply start over and admins sign in again.
- 🧹 A fold that was still summarizing when a player ran `/ask new` no longer writes the old summary into the new session; the in-memory store also keeps exchanges added during a fold, as the real one always did. The unused `bullmq`, `amqplib`, and `ioredis` packages are gone.

## 6.7.0

For Allay 6.5, which registers its server; older plugins show up by their id, as before.

- 🏷️ **Servers have names.** `PUT /api/v2/server` registers a server at the plugin's start with the name its owner set (`server.name`), its MOTD, address, and versions. A name belongs to one server on the backend: another tenant's server gets `409 NAME_TAKEN`, and a server of the same tenant takes the name over, as after a reinstall. A server without a name shows its random id.
- 🪧 **Headings read like a server list.** The Servers page, the licenses, and a license's page head each server with its name, then its domain or IP past a middle dot, and its MOTD a line below in smaller type. Registered servers show before their first question, and the Servers page's last column says when each was last seen.

## 6.6.0

- 🌐 **Servers show where they are.** The Servers page and a license's page show each server's join address and game port (from Allay 6.4's `server.address`), the game software and version, the plugin's version, and when it first asked. Admins also see the address each server connects from, marked **internal** when it shares a private network with the backend. A server on a license shows the license's name. Kept 400 days after the server's last question.

## 6.5.0

For Allay 6.3, which adds the full privacy switch; older plugins work as before.

- 🕶️ **Full privacy.** A question with `player.private` keeps the player's name, UUID, and face out of the admin panel, and forgets what the panel had; `PUT /api/v2/users/{id}/privacy` with `{ "full": true }` does it at once when the player flips the switch. Memories, the session, and traces work as before.
- 🙂 **Steve for the unknown.** Players the panel can't name (before 6.4, or with full privacy on) show Steve's head instead of a blank figure.

## 6.4.0

- 🏷️ **The panel names players.** Each question from the plugin notes the player's name, UUID, and operator status per server in a directory, so the Players page, runs, the dashboard, and a player's page show names instead of pseudonyms. Players from before 6.4 keep their pseudonym until their next question. A rename shows everywhere at once, and an erasure takes the name off every run. The directory lives 400 days after a player's last question, a player's export includes their name, and the audit log still keeps pseudonyms only.
- 🙂 **Faces.** The Players page opens with a “Skin” column, and names carry the player's head in runs, the dashboard, and the erase picker. The backend fetches heads from mc-heads.net (by UUID, or by name on offline-mode servers) and caches them for 6 hours, so the panel's CSP stays `'self'` and the viewer's browser never calls a third party.
- 🔎 **Find and erase by name.** The Players search takes a name's start, a UUID, or a pseudonym. “Erase a player” picks the player from a drop-down of that server's players, with face and UUID, and still takes a UUID or a pseudonym typed in; a name typed in whole works too, unless two players on the server shared it.
- 📊 **More numbers.** The Players table adds servers, errors, tokens, average answer time, and the first question. A player's page shows their name, UUID, pseudonym, operator status, and servers, eight tiles (questions, cost, error rate, typical and slowest time, tokens, tool calls, cancellations), questions by day and by hour, and their kinds of runs, models, and tools. A run's page adds the player's UUID, the license's name, the payment, web searches, spans in its trace, the error code, time per step, cost per 1000 tokens, and output speed; the runs table shows tokens and tool calls.
- 📈 **More charts.** The dashboard adds failed and cancelled questions stacked, tokens read and written, the typical answer time, the cost of a question, web searches, and the busiest players of the period.
- 🗑️ **Delete a license.** A license nobody paid for, or one refunded, deletes after one confirmation, with its budget windows; its payments stay as the record of money that moved. A paid license without a refund sends you to “Refund and revoke” first. An owner may delete it anyway after a warning about the payer's rights and a second agreement, and the audit log records the unrefunded Stars. `DELETE /api/admin/licenses/{id}` answers `409 PAID` without `{ "force": true }`, and `403` for a forced delete by anyone but an owner.
- 🪪 **Name players from before 6.4.** `migrate players <name>=<uuid> …` inside the container fills the directory for players who haven't asked since: their runs give the servers and the first and last question. A UUID without runs changes nothing, and a name from a newer question stays.
- 🔬 **Every run traced by default.** `TRACE_SAMPLE` defaults to 1 on hosted backends too, so the Traces page fills from the first question. A value saved in the panel or set in the environment still wins.

## 6.3.0

- 💸 **Refund a license and revoke it.** “Refund and revoke” on a license's page in the panel returns every payment that isn't refunded yet through the bot, stops the subscription, and tells the payer in their language. The license is revoked for good: its key answers `LICENSE_INVALID`, its claim code and invoices stop working, and the bot leaves it out of `/status`, so the server takes a new license with `/allay link` and pays again or uses its own key. When Telegram refuses one payment, the license stays and a second try returns the rest. Telegram refunds only whole payments, so a refund is always full.
- 🔓 **Unblock unblocks.** On MongoDB, unblocking a license and resuming renewal in the bot left the old date behind, so a blocked license stayed blocked. Clearing a field now removes it.

## 6.2.1

- 🧹 **Erase a player by pseudonym.** “Erase a player” takes the pseudonym from the list as well as a UUID, so an admin who never saw the player's id can still erase them. A player nothing on the server names (no consent, no memories) loses what's left of them, their runs' ties and traces, instead of the button staying grey.

## 6.2.0

For Allay 6.2, which tells a blocked player why; older plugins show a general error.

- 🚫 **Block a player.** An admin blocks a player on one server from their page in the panel, and Allay stops answering them there with `PLAYER_BLOCKED` (403) until someone unblocks them. Bans are kept by pseudonym, never by id, and outlive an erasure; “Blocked players” on the Players page lists them, erased players too.
- 🧹 **Clear a player's session, or erase them, from their page.** The backend finds who a pseudonym is among the players who agreed to the notice or have memories there; the panel still never sees the id. Erasing by id stays for players who send theirs.
- 🎛️ **The panel reads easier.** “Erase a player” picks the server from a list and lines its fields up; a license's long name glides back and forth instead of being cut, in the list and on its page; Active is green, Expired amber, Blocked red; the theme menu fits “System”.
- 🗂️ A player's export says whether they're blocked there.

## 6.1.1

- 🌐 **Buttons speak the answer's language.** An English question got an English answer with Russian buttons under it: the tools asked for labels “in the player's language”, which the model read as the game locale, and the prompt's examples are Russian. Now labels, button questions, mark titles, and task names follow the language of the answer, and the prompt says its Russian examples show the form only.

## 6.1.0

For Allay 6.1, which asks each player before their first question; older plugins work as before.

- ✅ **Players' consent is kept.** `GET`, `PUT`, and `DELETE /api/v2/users/{id}/consent` read, record, and withdraw a player's agreement to the plugin's notice: which version they agreed to and when, per tenant and player like everything else. It stays until the player withdraws it or their data is erased, as proof of the agreement (GDPR art. 7(1)).
- 🗂️ **Export, erasure, and moves know it.** A player's export carries `consent`, an erasure removes it, and `migrate retag` moves it with the memories.

## 6.0.0

For Allay 6.0, which sends the credentials this version wants. **Breaking:** Allay 5.x gets `401` from this backend; update the plugin first, then the backend. A self-hosted backend needs `PLUGIN_TOKEN` in its environment and the same value in the plugin's `server.token`.

- 🔐 **Every request says who sends it.** A hosted backend wants the server's license on every plugin request, a self-hosted one its new `PLUGIN_TOKEN` (24 characters or more, compared in constant time). Without one configured, a self-hosted backend answers no plugin instead of everyone. Only health, license creation, and Telegram's webhook stay open; a test walks the route table to keep it so.
- 🧱 **Servers never see each other's players.** Memories, sessions, task threads, task outcomes, and the public thread are kept per tenant (`license:<id>` or `self`) and player. Before, anyone who knew a player's UUID could read, add to, or wipe their memories through `/api/v2/users`, or send their `user_id` to `/api/v2/chat` and have the agent read out their memories and session; another server's public thread opened to anyone who sent its `server.id`.
- 🔑 **BYOK needs a license as identity.** It's free from `POST /api/v2/license` and pays for nothing. Limits count per license instead of the `server.id` a request claimed, all BYOK servers together take at most `BYOK_ACTIVE_RUNS` (100) slots so paying servers keep theirs, and a blocked license can't ask with its own key either.
- 🧰 **Tool results only from the run's own server.** `POST /api/v2/chat/{run}/tools/{call}` wants the same credentials as the question; another tenant's answer gets `404`.
- 🚪 **`/allay init` only for the backend's own plugin.** `POST /api/v2/admin/init` wants `PLUGIN_TOKEN`: its recovery code resets any admin's password, and before anyone who reached the backend could ask for one.
- 🌐 **Client addresses come only from trusted proxies.** New settings `TRUSTED_PROXIES` and `CLIENT_IP_HEADER`: forwarding headers count only when the peer is a proxy the operator named, `X-Forwarded-For` is read from the right, and an IPv6 /64 counts as one address. Behind a proxy, license creation and the panel's sign-in limits no longer share one bucket, and nobody can spoof their way around them. Moonlands-style setups set `TRUSTED_PROXIES` to their proxy's address.
- 🕵️ **Players are pseudonyms in the statistics.** Runs keep a keyed digest of the player instead of their UUID and name; the panel lists and searches players by it, and finds one from a UUID an operator types. The digest's key comes from `SECRETS_KEY`.
- 🗑️ **Export and erasure per player (GDPR).** `GET /api/v2/users/{id}` returns everything kept about a player, `DELETE` erases it: memories, sessions, outcomes, agents' threads, and their traces go, runs keep only numbers. Admins erase a player from the Players page by server and UUID; the audit log keeps only the pseudonym.
- ⏳ **Data doesn't stay forever.** Memories go 365 days after a player's last question, audit entries after 365 days, and days older than 400 keep how many players they had, not who.
- 🧹 **Less in logs and answers.** Logs carry run ids and tenants, never player names, ids, or questions; errors from inside the backend reach the client as a code without the details; `/api/health` no longer shows the process's memory and uptime; API answers carry `nosniff`, `DENY` framing, and `no-referrer`; bodies are capped at 2 MB.
- 🛡️ **BYOK requests can't be bounced inside.** Every request to a server's own provider checks its address again and refuses redirects; NAT64, 6to4, and benchmark ranges count as private too.
- 👀 **Viewers no longer see who paid.** Telegram ids of payers show to admins and owners only.
- 🐳 **The stock `docker-compose.yaml` publishes only the backend, on 127.0.0.1.** MongoDB and Redis have no ports and want their passwords (`MONGO_INITDB_ROOT_*`, `REDIS_PASSWORD`); `MONGODB_URI` carries the user with `?authSource=admin`.
- 🚚 **Data moves on its own.** On start, memories get their tenant (`self` on a self-hosted backend), runs lose players' ids and names, and sessions from before 6.0, which carry no tenant, are dropped. `bun run dist/application/migrate.js retag --from self --to license:<id>` moves an imported self-hosted dump to a license; `status` and `purge-untagged` help around it.

## 5.12.3

For Allay 5.14.3; older plugins work too.

- 🧪 **Brewing agents tell the player why a stand is skipped** (a reagent left in its top slot, finished potions to collect), say why water bottles are still missing in the plugin's own words, and know that stands of water bottles kept ready brew only what was asked.

## 5.12.2

For Allay 5.14.2; older plugins clamp the new radius.

- 🔎 **find_item and scan_nearby_containers reach 32 blocks** by default, up to 52, as far as automation agents now do.
- 🏷️ **Names forgive.** find_item says plurals work and that a name nothing matches comes back with close ids; smelt takes what a furnace makes (iron_ingot, glass) for everything that cooks into it.

## 5.12.1

For Allay 5.14.1; older plugins clamp the new radius.

- 🛡️ **“Craft me a shield” just works.** The chat starts a crafting agent at once with the item and the count, instead of searching 8 blocks itself and saying the iron isn't there, or writing the agent a recipe and a chest list. The crafting agent starts with a dry run, which takes from the inventory and the chests around and makes planks from logs and ingots from iron blocks on the way; it never sends a chests agent for ingredients, and a recipe that makes two blaze powders for one is fine.
- 🔎 **find_item and scan_nearby_containers reach 16 blocks** by default, up to 24, as far as automation agents do.

## 5.12.0

For Allay 5.14.0; older plugins work too.

- 🔗 **Agents work with sub-agents the way they should.** The task prompt teaches a self-contained brief with the coordinates already known, one sub-agent per step that can start now (bottles only after the glass is done), waiting for each report, acting on what its tools reported, and never asking the player for what a report or the brief already says.
- 🗣️ **Agents steer their own sub-agents.** A depth-1 agent gets `message_task` and `cancel_task`; plugin 5.14 lets them reach only its own sub-agents.
- ⏳ **`finish` takes `handoff`.** Plugin 5.14 refuses `finish` while a sub-agent runs, so the agent hears the report it needs; `handoff: true` leaves the rest to the sub-agent on purpose (“the crafting agent makes the blocks”).
- ✂️ An agent that can't start sub-agents no longer gets an empty “running sub-agents” section. A tool error over 2000 characters from the plugin is cut instead of refused, so the model no longer waits out the tool timeout.

## 5.11.2

For Allay 5.13.1; older plugins work too.

- 📦 **The chat knows chests go both ways.** After a cancelled or failed chests agent, the chat no longer says it can't move things into the inventory: it starts a new agent with what went wrong.
- 🧪 **Potions by name.** The chests agent takes “my infestation potions” as `potion:infestation`, which plugin 5.13.1 matches in every form.

## 5.11.1

For the same plugins as 5.11.0, with nothing new to configure.

- 💸 **Claude models cache their prompt.** With an Anthropic model in `OPENROUTER_API_MODEL` (like `anthropic/claude-haiku-5.5`), each request asks OpenRouter for Anthropic's automatic prompt caching, so the steps of a run read the system prompt, tools, and history from the cache. A furnace task measured $0.0021 without it and $0.00035 with it. OpenAI's and other models cache by themselves and send nothing new.

## 5.11.0

For Allay 5.13.0; older plugins work too.

- ⚡ **Leaner, faster agents.** An automation agent gets only its own kind's work tool (a brewing agent `brew`, not `craft` it can't use) and the reads its work needs, not structures, statistics, reminders, or redstone. Each step sends fewer tool schemas, so a wake costs fewer tokens and answers sooner.
- 🔗 **Results a parent can use.** A sub-agent's summary says what it made, how many, and where it lies, or what was missing, since the agent that started it acts on it.
- ✂️ **No lessons for tools that are off.** The prompt drops its drafts and redstone sections when the plugin doesn't offer `show_draft` or `inspect_redstone`.

## 5.10.1

For Allay 5.12.1, which wakes an agent when its sub-agent ends; older plugins send nothing new.

- 🔗 **An agent hears its sub-agents.** A wake that starts with `[sub-agent] …` carries how a sub-agent ended, and the agent goes on with its next step or tells the player what failed. Task wakes take `tasks`, the agent's running sub-agents, and its prompt lists them, so it never says a helper works after it ended. A sub-agent's outcome in the chat says it's a sub-agent's, and the chat passes the player's words to the agent that started it instead of starting the step again.
- 🔥 **Out of reach isn't busy.** When a scan finds no furnaces or stands near the player, the agent asks them to come closer to the nearest one instead of saying there are none free.

## 5.10.0

For Allay 5.12.0, which tells a recovery link from a setup link; older plugins call it a setup link.

- 🔑 **A way back after a forgotten password.** Once the panel has an account, `/allay init` on a self-hosted backend hands out a recovery link instead of “the panel has an admin already”. It works once, for 30 minutes, and opens a page where you enter your name and a new password; the account's other sessions end, and the audit log notes it. The sign-in page has a “Forgot your password?” link that explains both ways back: `/allay init`, or another owner. The environment's admin keeps its password in the environment.

## 5.9.2

For the same plugins as 5.9.1, with nothing new to configure.

- 📦 **Fresh dependencies.** TypeScript 7.0.2, tslog 5.4.0, the AI SDK 7.0.143, Mongoose 9.11.2, zod 4.6.7, and Recharts 3.10.1 in the admin panel. The compose files run MongoDB 8.0.34 and Redis 8.10.

## 5.9.1

For Allay 5.11.1.

- 🔢 **A number for each item.** The chests agent puts “6 lapis and 8 coal” into `amounts`, one plan with a count each, instead of one `count` over both.

## 5.9.0

For Allay 5.11.0; older plugins ignore the new modes and fields.

- 📥 **Chests take and stash.** The chests agent gets the modes `take` (out of the chests into the inventory, with `count` or `up_to`) and `stash` (the inventory into the chests where each item belongs), selectors in `items` (“all the iron”, “tools”), `count` for a move, `keep`, and `hotbar` for a stash. The chat knows the agent can do both.
- ↩️ **Undo a sort.** `sort_inventory` takes `undo`; the chat uses it for “put it back”.
- 🔥 **Smelting and brewing deliver by themselves.** `smelt` and `brew` take `to` on start, `auto` as an output, and `remember` to keep the player's choice; the agents check `player_output` before asking. `smelt` gets action `add` for more of the same while a job runs, and the agent knows about planks, sticks, bamboo, logs, and lava.
- 🧪 **Several potions in rounds.** `brew` start takes `potions` and up to 64 bottles; the agent tells the player when they brew in rounds, and that missing water bottles get filled from glass bottles at water.

## 5.8.2

For Allay 5.10.2; older plugins ignore `from` and move only between the chests given.

- 📦 **Chests move from the inventory and from every chest around.** `chests` plan with mode move takes `from`: `inventory`, `nearby`, or both. The chests agent uses it for “put all my wood into this chest” and “gather the wood from all the chests here”, picking only the target.

## 5.8.1

For Allay 5.10.1; older plugins still read `bottles` per stand.

- 🧪 **Brewing counts potions in all.** `brew` takes `bottles` as the number of potions the player wants, up to 24, and `fresh` to skip their own potions. The brewing agent upgrades the potions a player has when they ask for longer or stronger ones, instead of brewing new ones, and the chat writes its brief that way.

## 5.8.0

For Allay 5.10, which adds the fuel action, the anvil, and new crafting stations; older plugins keep working.

- ⚒️ **`anvil`** for the crafting agent: books and items of a kind onto an item in the cheapest order, from the inventory and chests near, and a new name, for the player's levels after their yes. The chat hands “put mending on my sword” or “rename my pickaxe” to a crafting agent.
- 🛠️ **`craft` knows its stations:** 2×2 by hand, 3×3 at a table, a stonecutter when it's near, and netherite gear on a smithing table, enchantments kept.

- 📬 **The chat knows how its tasks ended.** When an automation agent finishes, the chat reads its summary in front of the player's next message (“[Automation «Крафт наковален» (umu8) finished …: no crafting table near]”), and its instructions say a task missing from the running list has ended. Before, the chat saw only “the agent took it” in its history, so “make me two anvils” again got “I already started that”.
- ⏹️ **A wake ends at `wait` or `finish`.** The agent kept calling `wait` a dozen times in one wake, each a paid step; now the wake stops right there.
- 🪨 **`smelt` action `fuel`** puts fuel alone into the furnaces: `count` spread evenly, `each` per furnace, `up_to` a level in every slot, or `need` for just what's cooking, into the kinds in `types`. The agent's instructions map the player's words to them and ask when no amount was said.

## 5.7.1

- 🛠️ **The crafting agent knows 2×2 recipes need no crafting table.** `craft` and the agent's instructions say so, to match Allay 5.9.1, which crafts planks, sticks, and a crafting table without one.

## 5.7.0

For Allay 5.9, which adds `/allay init`; older plugins keep working, and so does every environment variable from before.

- 🖥️ **An admin panel at `/admin`.** Sign in and change every setting the environment held, manage admin accounts, and see statistics, players, servers, runs, traces, and on a backend with billing on, licenses, payments, and revenue. React with shadcn/ui, light and dark, down to phone width, built into the same image. Nobody sees what players asked, what Allay answered, tool data, or memories' text, in any role: only numbers and the shape of runs.
- 🔑 **The first admin.** A self-hosted backend hands out a one-time setup link through `POST /api/v2/admin/init` (`/allay init` in plugin 5.9), valid 30 minutes; a hosted one prints a setup code to its log at start. `ADMIN_USERNAME` with `ADMIN_PASSWORD` or `ADMIN_PASSWORD_HASH` defines an owner in the environment and turns setup off.
- 👥 **Accounts and roles.** Owners manage accounts, admins change settings, players, and billing, viewers read. Argon2id passwords, 7-day sessions in Redis behind an HttpOnly, SameSite=Strict cookie, an Origin check on every change, and sign-in locks after 5 wrong passwords for a name or 10 from an address. Every change goes to an audit log with old and new values, secrets masked.
- ⚙️ **Settings in MongoDB.** One settings service reads the environment first, then what the panel saved, then the default, so deployments from before keep working; “Import from the environment” moves the values over so the variables can go. Changes apply to the next run without a restart, except `TRACE_SAMPLE` and `TRACE_DAYS`; the bot restarts by itself when its settings change. Keys and the bot token are sealed with AES-GCM by `SECRETS_KEY` or a key in `/data/secrets.key` (mount `/data`), and the panel shows only their last four characters. “Test key and model”, “Test Perplexity”, and “Test bot” check before saving; a main model OpenRouter doesn't know, or one without tools, is refused.
- 💰 **Plans and limits are settings:** `PLAN_WEEK_STARS`, `PLAN_WEEK_BUDGET` and the same for month and year (`PLAN_STARS` still works), `BYOK_PER_MINUTE`, `BYOK_PER_DAY`, `BYOK_CONCURRENT`, and `STAR_USD` for revenue estimates.
- 📊 **Statistics.** Each run leaves its numbers in a `runs` collection for 400 days: kind, who paid, player, model, tokens, cost, steps, tools and whether they worked, searches, duration, and result; daily rollups stay forever. The dashboard shows questions, cost, active players, errors, p50 and p95 answer times, models, and tools over 24 hours, 7 or 30 days, or a year.
- 🧾 **Billing actions.** Refund a payment (what `/refund` does in the bot), grant a budget or extend a period by hand, block a license, which then can't ask or pay.
- 🌐 **`PUBLIC_URL`** names where people reach the backend, with any path prefix; behind a proxy, send the prefix in `X-Forwarded-Prefix`.

## 5.6.0

For Allay 5.8; older plugins ignore `layout` and refuse main inventory pins.

- 🗂️ **Layouts.** `sort_inventory` and `chests` (sort and group) take `layout`: `order`, `zones` (`row:N`, `column:N`, `slots:A-B`, `start`, `end`), `by` (name, category, count), `rows`, `keep`, and `merge_only`, with items named by id, group, material, category, or `enchanted`, `named`, `damaged`. The chat and the chests agent learn to turn «сначала железо», «еда в последний ряд», and «не трогай книги» into it, and signs that say where things lie into zones.
- 📌 **Pins in the main inventory.** A `sort_inventory` pin takes `inventory:1`–`inventory:27` besides the hotbar's 1–9 and `offhand`, so “three bundles at the start of the inventory” works instead of a refusal.
- 🙅 **No opposite offers.** When a tool can't do what the player asked, the chat says so plainly instead of offering the opposite.

## 5.5.1

- 🧹 **`sort_inventory`** tells the model how a sorted hotbar works since plugin 5.7.1: with pins it holds just them, slots between pins stay empty, and the result's `hotbar` and `offhand` say what's really there, so the answer matches the game.

## 5.5.0

For Allay 5.7; older plugins keep working.

- 🤖 **Automation agents.** The chat hands work in the world to a background agent with `start_task`: sorting or grouping chests, moving items between them, smelting, brewing for the player, crafting. The prompt makes the chat write a full brief, with everything the player said and the language to talk in, since the agent starts with no history. It asks sort or group first when the player didn't say, and offers to brew a potion after explaining it. Sorting the player's own inventory stays `sort_inventory`, at once.
- ⏰ **Wakes.** An agent runs as `mode: "task"` requests, one per wake, with its own prompt (`minecraft-task.md`), up to 16 steps (`MAX_TASK_STEPS`), and its own thread `task:<user_id>:<task_id>` for 2 hours (`TASK_CHAT_TTL_SECONDS`). It talks to the player only through `say` with buttons, ends each wake with `wait` or `finish`, and leaves itself a one-line note; a wake that ends with no words is no error. It gets `pick_blocks`, `chests`, `smelt`, `brew`, and `craft`, and `start_task` for one level of sub-agents, but no web search, no memory tools (memories show read-only), no operator tools, no buttons, books, or locator bar.
- 💬 **Running tasks in the chat.** An ask lists the player's running tasks (`tasks`), and the chat passes free-text answers on with `message_task` or stops a task with `cancel_task`. A question everyone sees can't start or steer tasks.
- 🎒 **Pinned slots.** `sort_inventory` takes `hotbar`, `offhand`, and `pins` (plugin 5.7): “sword first, water second” puts the best sword in slot 1. The prompt saves a layout the player wants kept with `remember` and passes it back as pins.
- 🔥 **Several items in one smelt.** `smelt` takes `items` (plugin 5.7), and the prompts make “the iron and the gold” one start and a chain like “smelt, then make blocks” one furnaces agent that hands the crafting to its sub-agent. Pins name potions as `potion:healing`. `smelt` scan lists what the player has to smelt (`to_smelt_at_hand`), and start skips what they lack (`not_at_hand`).
- 🔦 **find_item lights up what it finds** (plugin 5.7) and adds the way button itself, so the prompt no longer asks for `show_marks` after it.
- 🗣️ **Agents tuned on real runs.** They talk to the player informally like Allay, apply a plan as soon as the player agrees, plan with the chests picked instead of asking for more, leave counting ingredients to the plugin, never finish a wake that asked something, and always leave themselves a note. The chat doesn't scan or look up recipes for an agent, and asks sort or group only when the player gave no hint.
- 🧰 **Fewer, clearer tools.** The model sees 35 tools instead of 45: `notes` adds, finds, and deletes notes; `inventory` covers the overview, repair, food, and brewing supplies; `locate` finds structures and biomes; `get_recipes` brews potions too; `get_locations` tells what lies at the death point; `get_player_status` carries the XP; `allay_settings` sets the time zone. The backend calls the plugin's own tools by their old names, so every plugin keeps working.
- 🪶 **A third fewer tokens per step.** Tool schemas went from 54 500 to 33 500 characters: every field goes to the model required and nullable in one small schema, instead of Mastra's strict layer that repeated each description. Left optional, the model filled every field with a placeholder, such as a note at 0 0 0. The prompt lost what the tools already say and the list of tool names, from 26 600 to 24 100 characters. Tools come in a fixed order, so the provider's cache holds whatever order a plugin sends.
- 🧠 **The session keeps tool results.** Each exchange goes into the session whole: the question, the tool calls with their results, whole, and the answer, so a follow-up needs no second call. It folds by size, not count: everything but the newest 12 000 tokens (`CHAT_KEEP_TOKENS`, 2 to 30 exchanges) goes into a summary of up to 3000 characters, which now notes what the tools found. That happens after an answer past about 32 000 tokens (`CHAT_FOLD_TOKENS`) or 100 exchanges, and before an answer past 42 000 (`CHAT_MAX_TOKENS`). A player who left costs nothing: the session just expires. A server's public thread keeps only the answers, since tool results belong to the asker. Sessions from before keep loading.
- 🔎 **Perplexity's Search API.** With `PERPLEXITY_API_KEY`, `search_web` reads up to five pages from Perplexity itself, in about a second instead of 13 and for $0.005 instead of $0.009, and may limit them to sites or a recent period. Without the key, and for servers with their own key, the search model answers as before.
- 🔭 **Traces.** Runs go into MongoDB through Mastra's observability, for Mastra Studio: each model step with its prompt, output, and tokens, and each tool call with its arguments and result, about 150 KB a run. A self-hosted backend traces every run and the hosted one a tenth (`TRACE_SAMPLE`); traces go after 7 days (`TRACE_DAYS`).
- ⬆️ **Mastra 1.78.**
- 🎚️ **A model per player on a self-hosted backend.** With billing off, a request without a key may name `provider.model`, and the run uses it on the backend's own key. With billing on, the backend still picks the model.

## 5.4.0

For Allay 5.6; older plugins keep working.

- 🏗️ **Drafts.** `show_draft` (plugin 5.6) draws any build up to 20×15×20 as ghosts the player builds into, layer by layer. The prompt writes it facing north, layers bottom up and rows far to near, spells out only the states that matter, and warns that a repeater's facing is where its signal comes from. Bigger builds go in parts instead of a refusal. For a redstone machine or an automatic farm the agent looks up a proven design first and traces the signal through its layers before drawing.
- 🔌 **Redstone.** `inspect_redstone` (plugin 5.6) reads the machine under the crosshair and the faults the plugin found by the game's rules; the agent explains the fault and its fix first, then marks it in red with `show_marks`.

## 5.3.0

For Allay 5.5; older plugins keep working.

- ✨ **Marks over blocks.** `show_marks` (plugin 5.5) draws glowing boxes, ghost blocks, and labels that only the asker sees. The prompt reaches for it whenever seeing beats coordinates: the chests `find_item` and `scan_nearby_containers` found, labeled with what's inside, ghost torches on the dark spots of `get_light_spawn_check`, a note or a death point close by. It marks only coordinates a tool returned, and what the plugin refuses (someone's claim, ores, spawners) it says briefly instead of retrying.

## 5.2.0

For Allay 5.4; older plugins keep working.

- 📍 **The way to another player.** `get_nearby_players` (plugin 5.4) lists who is on the asker's locator bar: names, distances, and directions, by the game's rules, plus the names of players online elsewhere without where they are. `point_to` takes `player` instead of `x` and `z`, and the plugin's trail follows that player. The prompt matches what the player says to a real name: a nickname they asked the agent to remember («shipilove — это Серёга»), a misspelling, a transliteration, a player named earlier in the conversation. When nobody fits or several do, it asks, with a way button for each.
- 🧠 **Nicknames are the one thing about other players the agent remembers**, and only when the player tells it.
- 🔘 **`add_buttons` takes up to six buttons**, and `point` takes `player`.
- 🔒 A public question goes without `get_nearby_players`: read out to everyone, the asker's locator bar would tell where others are.

## 5.1.0

For Allay 5.3; older plugins keep working.

- 🧭 **The agent knows which dimension the player is in.** The plugin now sends `player.dimension`, and the prompt places anything named without a dimension there. A Nether portal or a bastion a player asks to remember while standing in the Nether goes to the Nether, not to the overworld, and the agent never converts coordinates between dimensions unless asked.
- ✨ **Longer trails in many looks.** `point_to` takes `seconds` up to an hour (the plugin caps it, 10 minutes by default) and a `style`: sparkle, flame, soul, glow, magic, spark, cherry, notes, hearts, snow, totem, or happy. The agent uses what the player asks for, or picks by the walk ahead and the place.
- 🔘 **More buttons.** The agent offers a next question after most answers, a copy button next to every set of coordinates (`copy`, new), and buttons under public answers for everyone.
- 🧪 **`get_brewing_recipe`** (plugin 5.3): every step to any potion from the game's own recipes, so “how do I brew night vision?” no longer looks in the crafting recipes and comes back empty. A `brewing` button opens the steps in a window.
- ⚒️ **The anvil plans with what the player has.** `get_anvil_plan` without enchantments (plugin 5.3) takes the books and the second enchanted item from the inventory and prices every step as the game does; “how do I combine my two bows?” gets the order and the levels, and an `anvil` button opens the plan in a window.
- 🔥 Smelting gets a recipe button too.
- 🎨 **Coordinates and numbers stand out.** Coordinates always come as “X Y Z” in aqua, other numbers that matter in gold.
- 📝 **`POST /api/v2/users/{user_id}/memories`** saves a fact by hand for `/allay memory <text>`; `409 MEMORY_FULL` when 30 are kept.

## 5.0.0

For Allay 5.0. A server pays for the model with its own key or with a subscription in Telegram Stars. **A backend of your own needs `SELFHOSTED=1`:** without it, billing is on, and requests without a license or a key get `LICENSE_REQUIRED`.

- 🔑 **Bring your own key.** `X-Provider-Key` and a `provider` block (`base_url`, `model`, `search_model`) run the request on the server's own OpenRouter or any OpenAI-compatible API. The key lives for one run: never stored, never logged, blanked out of error messages. Before the run the backend checks the key and the model and answers `PROVIDER_AUTH_FAILED`, `MODEL_NOT_FOUND`, or `MODEL_NO_TOOLS`. Without a search model there's no `search_web`. With billing on, BYOK is free, limited to 20 questions a minute, 2000 a day, and 4 at once per server, and its base URL must be public `https://`.
- ⭐ **Subscriptions.** `POST /api/v2/license` makes a license and a one-time `t.me` link; `GET` answers its status. The backend serves its own Telegram bot through a webhook: `/start <code>` links the server, and the admin pays for a week (150 ⭐), a month (500 ⭐, a Stars subscription that renews), or a year (10 000 ⭐). Each plan is a budget in dollars of real model costs, counting web search and session summaries; a year refills monthly. Hosted requests carry `Authorization: Bearer <license>` and get `SUBSCRIPTION_INACTIVE` or `QUOTA_EXCEEDED` (with `resets_at`) when they can't run. `/status` in the bot shows every server and stops or resumes renewal; `/refund` is for the bot's admins.
- The old `X-OpenRouter-Token` keeps working, as BYOK with the backend's models. `/api/ask` and `/api/askx` follow the same rules.
- `/api/health` reports `billing`. Licenses, budget windows, and payments live in MongoDB next to the memories; a license's secret is kept only as SHA-256.

## 4.0.0

MCBuddy Server is now **Allay Server**, for Allay 4.0. Stored data stays as it was: chat sessions and public threads in Redis, memories in MongoDB.

- 🪽 **The agent is Allay.** The prompts introduce it as Allay, named after the friendly flying mob; it says so once when asked who it is, without playing the mob in its answers. “About MCBuddy” is “About Allay”, with `/allay` instead of `/buddy`.
- 🧰 **`get_allay_guide` and `allay_settings`** replace `get_buddy_guide` and `buddy_settings`. A 3.x plugin still offers the old names: the model sees the new ones, and the call goes to the plugin under the name it offered.
- `/api/health` says `"name": "Allay"`; the logs, the default `API_NAME` (`allay`), and the agent's id follow.

## 3.0.0

For MCBuddy Spigot 3.0. Older plugins keep working: everything new is optional in the request.

- 📣 **Public questions.** `visibility: "public"` marks a question every player online sees (`/askall`, or `?` in chat mode). The prompt keeps the asker's coordinates, notes, and memories out of the answer, and the run goes without a book.
- 🧵 **A shared thread per server.** Public questions go to their own thread, named by the plugin's `server.id`, with the asker's name in front of each question. A friend's follow-up continues the talk. The thread lives 2 hours (`PUBLIC_CHAT_TTL_SECONDS`).
- 📖 **MCBuddy explains itself.** `get_buddy_guide` asks the plugin which commands, chat prefixes, settings, and features this player has; the prompt sends every “what can you do?” and “how do I…” there instead of guessing. `buddy_settings` turns chat mode and its tip on or off when the player asks in words.
- 🧩 **Plugins.** `get_server` describes the plugin list the plugin now sends, and the prompt calls it when a question may touch a plugin.
- The prompts know chat mode: plain text, `!` for commands, `?` for everyone, `~` for the ordinary chat.

## 2.5.0

- `/api/health` reports the release version instead of “1.0.0”; builds from master say `dev-<commit>`.

## 2.4.0

Needs MCBuddy Spigot 2.4: the tool set changed, and older plugins lose the tools whose names changed.

- 👀 **Fewer, broader tools.** `look_at` replaces `get_target`, `get_block_info`, `get_container`, `get_enchant_options`, `get_mob_info`, and `get_villager_trades`; `inspect_item` reads maps instead of `get_map_info`; `reminders` and `goals` each take an `action` instead of three tools apiece; `find_item` searches the inventory, the ender chest, and the containers around, inside shulker boxes and bundles too. A player sees 35 tools instead of 44.
- 🔎 **`inspect_item`**: the agent examines one item in full (attack numbers as the tooltip shows them, potion seconds, trims, books, fireworks, maps, what a shulker box or bundle holds) and treats player-written names, lore, and book titles as data, not instructions.
- 🧭 Descriptions say what the plugin really returns: absolute coordinates, the game's dimension ids, advancement keys for goals, recipes beyond the first five, the whole inventory for durability. `point_to` needs no `y` and takes a dimension.
- 🛡️ `/askx` gets only the tools that read the game: no actions, no operator tools.
- 🌍 Server tools send `summary_key` and `summary_values` with their status, so the plugin shows “5 sources” in the player's language.
- The prompt routes questions to the merged tools; descriptions lost the repeated “game data” suffix, since the prompt already says it.
- README in English with a Russian copy, and the MIT license.
- 📦 Releases are made by hand from the “Release” workflow; it tags the version, publishes `ghcr.io/mcbuddy-ai/mcbuddy-server:<version>`, and writes these notes to the GitHub release.

## 2.3.0

- The player's real time goes in front of each question; the 2.3 tools (buttons, windows, goals, books) are described to the model; places go to the notebook.

## 2.2.1

- Accepts every tool a 2.2 plugin offers, not just 32.

## 2.2.0

- The notebook, container, and game-knowledge tools.

## 2.1.0

- Location, trade, compass, sorting, reminder, and operator-only tools; `exact_calculations`; a 24-hour session with a summary; memories in MongoDB and the endpoints behind `/ask new`, `/ask memory`, `/ask forget`; answers in the language of the question.

## 2.0.0

A rewrite as a Mastra agent on Bun 1.4.3.

- `/api/v2/chat` streams answers over Server-Sent Events and hands game tools to the plugin; web search for fresh facts; the prompts live in the repository.
- `/api/ask` and `/api/askx` keep their v1 shapes and run the same agent.

## 1.3.3

- Requests no longer go through a queue.

## 1.2.0

- A request queue, a system prompt for Telegram, and an automated image build.

## 1.1.0

- A client can pass its own OpenRouter token.

## 1.0.0

- `/api/ask` and `/api/askx` for the plugin and the Telegram bot.
