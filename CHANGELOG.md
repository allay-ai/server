# Changelog

The “Release” workflow takes the notes for a version from its section here, unless you type them into its `changelog` field.

## 7.0.2

- 📦 **Fresh dependencies.** The backend now runs on a newer Mongoose, and the admin panel on newer Radix, TanStack, Vite, and fonts. Nothing to do when you update.

## 7.0.1

- 📦 **Fresh dependencies.** The backend now runs on newer Mastra, AI SDK, OpenTelemetry, and Mongoose, and the admin panel on newer Radix and Vite. Nothing to do when you update.

## 7.0.0

- 🗂️ **Every setting in one file.** The backend now reads an optional `allay.toml` with profiles for each environment, while secrets stay in environment variables. A bad key stops the start with a clear message, and a check command prints every value with its source. Without a file nothing changes. [Configuration file](https://github.com/allay-ai/server/wiki/Configuration-file)
- ⚠️ **Before you update:** rename `POLAR_SANDBOX` to `POLAR_MODE` (`live` or `sandbox`). The old name still works, with a warning. Remove `MAX_MESSAGES`, `SYSTEM_MESSAGE*`, and `PLAN_STARS` too: the backend no longer reads them and warns about them at start.
- 💳 **Pay by card.** Servers can now pay by card through Polar, which handles VAT and refunds: a month for €7 or a year for €70, Solo €3 and €25. Cards stay off until you set up Polar in the panel’s **Card payments** group. [Admin panel and settings](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings)
- 📅 **A year for the price of ten months.** A year now costs 5000 ⭐ instead of 10 000 ⭐ (Solo 1500 ⭐), and its whole budget opens on day one, with a cap on how much goes in any 30 days. Years you already bought keep working as before.
- 🧠 **Advanced plans on a stronger model.** Next to Basic, plans now come in an Advanced tier that runs on a stronger model, by card or in Stars. When both run, Advanced money is spent first. Everything bought before 7.0 stays Basic. [Who pays for the model](https://github.com/allay-ai/server/wiki/Who-pays-for-the-model)
- 🎁 **A free trial for new servers.** A new server gets 7 days and about 20 questions to try Allay. The backend recognises servers that already had one, and caps what all trials together may cost, so nobody can farm trials. The panel shows how full the trials are, and an admin can grant one by hand.
- 🖥️ **A control panel for every server.** `/allay panel` opens a web panel for one server: its plan, usage by day, players, blocks, and sign-ins, in English, Russian, and Spanish. Operators can block players and clear conversations, and a read-only role only looks. The code from `/allay link` signs in too, for up to 7 days.
- 🛒 **Buy everything in the server panel.** The panel’s License page sells plans, switches, top-ups, and promo codes, by card or in Stars, and restores a subscription after a lost key. Older plugins’ pay links lead there too. Servers in Russia and Belarus see Stars only.
- 🔀 **Switch plans without paying twice.** Moving to another plan while yours renews counts what’s left of the old one as a bonus on the new one. The old subscription ends by itself. [Who pays for the model](https://github.com/allay-ai/server/wiki/Who-pays-for-the-model)
- ➕ **Top-ups.** A server on a paid plan can buy extra budget once, by card or in Stars. A top-up lasts a year while a plan runs and is spent after the plan’s own money.
- 🎟️ **Promo codes and personal offers.** Admins make discount or gift codes, one at a time or in batches, with limits and dates, and offer one license a plan of its own. Both work by card and in Stars.
- 🔑 **A lost license.key keeps what you paid.** On a new license you can move a card subscription with the payer’s email and the order’s ID from Polar, or move Stars payments in the bot. The old key stops working. [A lost license.key](https://github.com/allay-ai/server/wiki/Who-pays-for-the-model#a-lost-licensekey)
- 🤖 **The bot handles Stars only.** Plans, switches, and top-ups moved from the bot to the server panel, where Stars open Telegram’s payment form straight away. The bot keeps the server’s card, stopping and resuming renewal, and tells the payer before a plan ends.
- 🤝 **A fresh code no longer takes a server from its payer.** Another Telegram account opening a newer `/allay link` code now asks the payer for control instead of taking it at once. Without an answer control moves after 3 days, and what was paid stays with the server.
- 🌐 **A copy of allay.chat on your own domain.** Panel and pay links now follow your public address, so a backend with billing on serves the server panel and old pay links itself. [Self-hosting with Docker](https://github.com/allay-ai/server/wiki/Self-hosting-with-Docker)
- 🕸️ **Busy servers wait instead of failing.** Each server gets many more answers at once, and servers behind one license, as in a BungeeCord or Velocity network, each get their own share. Questions past that wait in line, and players see their place, instead of an error. A cap on questions a minute keeps any one server from flooding the backend. [Plugin protocol: billing](https://github.com/allay-ai/server/wiki/Plugin-protocol-billing#questions-at-once-and-the-line)
- 🎚️ **Limits for each server.** The admin panel’s new **Limits** button on a license’s page changes any of its servers’ limits, each next to its default, and writes every change to the audit log. Defaults come from the configuration file and the environment. [Admin panel and settings](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings#a-servers-own-limits)
- 📊 **Card revenue in the panel.** The Revenue page counts card payments next to Stars, and refunds name what goes back each way.
- 📜 **An updated privacy policy.** It now covers card payments through Polar, trial fingerprints, the server panel, and a support address. Every player agrees again before their next question.
- 🛡️ **Payments hold up under abuse.** A promo code can’t be used twice by racing two payments, a blocked license no longer renews, old invoice links can’t buy withdrawn offers, and wrong server panel links no longer lock the admin panel’s sign-in.
- 📦 **Smaller things.** A password hash command keeps the owner’s password out of the configuration. Logs can be JSON lines for Loki or Elasticsearch, with a log level of your choice. The database password can sit apart from its address. One address now makes at most 5 new licenses a day. A plan changed in Polar’s dashboard no longer opens a free period. You can declare plans and tiers of your own in `allay.toml`. After every answer the plugin learns how much of its limit is used. Polar products for your plans are made for you.

## 6.36.1

- ⬆️ Updated Mongoose, tslog, MongoDB in the compose files, and the admin panel’s libraries.

## 6.36.0

- 📐 **Builds by size.** Ask for “a small house” or “something huge”, and the build search keeps to that size and says how big each build it finds is.
- 🔐 **Kept keys stay put.** When you change the OpenRouter or Telegram address in the panel, it asks for the key again, so a saved key never goes to an address you didn’t pair it with. [Admin panel and settings](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings)
- 🧮 **Safer calculator.** Allay’s calculator works with numbers only: a short expression could no longer fill the backend’s memory.
- 🚦 **Fair limits on a hosted backend.** Each license now has caps on how often it writes player data, how many players and servers it has, and how many chat lines it sends. Self-hosted backends have none. [Security and privacy](https://github.com/allay-ai/server/wiki/Security-and-privacy)
- 👥 **Public questions keep your things private.** A question everyone sees no longer reads the asker’s memories, places, status, goals, or reminders. Allay suggests a private /ask for those.
- 💸 **A cancelled answer is billed fairly.** Cancelling while the model writes now counts what that step cost, so nobody gets answers for free by cancelling them.
- ⭐ **Payments stay with the right account.** Only the account that pays for a license can pay for it in Telegram, and a payment delivered twice at once opens its budget once.
- 🚪 **Sign-in locks out attackers, not owners.** Wrong setup or recovery codes lock only the address that sent them, and you can still sign in from where you signed in during the last 30 days.
- 📦 **Smaller things.** Only an owner grants a budget as large as Infinity’s. Statistics group servers’ own models and other plugins’ tools. Provider errors never show the backend’s keys. The OpenRouter model list and proxy settings are checked more strictly.

## 6.35.0

- 💸 **Cheaper Claude answers on busy servers.** The part of the prompt that stays the same goes to the model’s cache for an hour, so the next question from any player costs a fraction of the first. In one test the second question cost a tenth. [Admin panel and settings](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings)
- ⏱️ **Traces show the wait.** The traces list shows how long the first word took, and a trace’s page sums the cache, counts failures, and lists the slowest steps first.
- ⬆️ Updated Mastra.

## 6.34.6

- ⬆️ Updated Mastra, OpenTelemetry, Mongoose, and the admin panel’s libraries.

## 6.34.5

- ⬆️ Updated Mastra, Mongoose, math.js, and the admin panel’s libraries.

## 6.34.4

- ⬆️ Updated Mastra, the AI SDK, Mongoose, and the admin panel’s libraries.

## 6.34.3

- ⬆️ Updated Mastra, OpenTelemetry, Mongoose, and the admin panel’s libraries.
- 🍃 **MongoDB starts on newer Linux.** The compose files run MongoDB 8.0.38, since the older version refused to start on Linux 6.19 and newer.

## 6.34.2

- 🧱 **Better block swaps.** The builder offers stone or deepslate in place of bedrock and no longer suggests glass for barriers.
- 🌐 **Buttons in your language.** After a build preview, ask buttons now ask in the answer’s language, not in English.
- ⏭️ **“Next” shows the next build.** While a build stands in preview, “Next” shows the next one at once, and a longer search ends with a “More options” button.

## 6.34.1

- 🔎 **Chat search sees everything.** A search over the whole chat no longer misses lines after an earlier search in the same answer, and no line falls between two pages.
- 🛡️ **Chat lines can’t steer Allay.** Allay treats other players’ lines as their words, never as your wish, so “Allay, send this for me” in the chat changes nothing.
- 🧭 **Honest context.** Asked for the talk around a moment, Allay says when nobody wrote anything near it instead of passing off other lines.
- 🚦 **Busy servers stay in check.** A server sends at most 1200 chat lines a minute, and the plugin sends the rest a little later.
- ✉️ **Longer messages.** Allay sends messages of up to 1024 characters, which plugin 6.38.1 splits into several chat lines.

## 6.34.0

- 💬 **Allay reads the server’s chat.** Ask “what did he write?”, “translate that”, “who swore the most?”, or “did anyone answer me?”, and Allay looks through the last 72 hours of chat. You see only the public chat, nearby lines, and your own private messages. Needs plugin 6.38. [Security and privacy](https://github.com/allay-ai/server/wiki/Security-and-privacy)
- 🧹 **Forget the chat.** The plugin’s `/allay chathistory reset` deletes everything kept of a server’s chat, and a player’s copy and erasure cover their own lines.
- ✉️ **Allay answers the right way.** When you ask it to, Allay sends a line as you: to the chat, or privately to a player. A private message gets a private answer, and Allay offers a button unless you said “send”.
- 🌍 **Examples in more languages.** The prompts’ examples now lead in English, with Russian, German, and Spanish beside them, so players of every language see phrasings like theirs.

## 6.33.0

- 🏰 **A catalog of real builds.** Allay finds builds from the [allay-ai/schematics](https://github.com/allay-ai/schematics) catalog by your words, type, and style, each with its author and license, titled in your language.
- 🏗️ **Preview and build.** With plugin 6.37, Allay hands the plugin the exact build file to preview and place, and offers another build or other blocks when one doesn’t fit.
- 👷 **The builder.** A building agent places the build you preview and wakes you only when you must decide: blocks nobody can get, something in the way, the end.
- 🔕 **Builds switched off.** When the owner keeps builds off, Allay says so and tells where to turn them on.
- 🎮 **Game mode, time, and weather.** Allay knows whether you play survival or creative, the world’s day, time, and weather, so it never asks a creative player for blocks and answers “when’s night?” without a tool.
- 🔎 **Better build search.** “A medieval house” now finds builds that aren’t tagged yet instead of nothing.
- 🌐 **Answers in your language.** Buttons and agent names follow the answer’s language, and a Moscow time zone no longer makes Allay answer an English question in Russian.

## 6.32.0

- 🗂️ **Agents’ work state, renamed.** What the plugin keeps so agents go on after a restart is now the player’s work state. Plugin 6.35 keeps working, and what 6.31.0 kept moves over by itself. [Plugin protocol: agents and memory](https://github.com/allay-ai/server/wiki/Plugin-protocol-agents-and-memory)

## 6.31.0

Allay for Minecraft 6.35 uses it, and older plugins work as before.

- 🔌 **A dropped connection loses nothing.** When the plugin’s connection drops, the answer keeps running for up to 4 minutes, and the plugin reads on where it left off. A question never runs or costs twice. [Plugin protocol](https://github.com/allay-ai/server/wiki/Plugin-protocol)
- 🤖 **Agents outlive a restart.** The backend keeps a player’s automation agents, sealed, so the plugin brings them back when the player joins again. They go 30 days after their last change.
- ⏳ **Agents wait for items and ask first.** An agent can wait until you bring what only you can get, and it takes from your ender chest only once you allow it.

## 6.30.0

- 🧱 **No more builds drawn by the model.** Allay no longer sketches builds block by block: they came out wrong too often to be worth the cost.

## 6.29.1

- ⬆️ Updated Mastra, the AI SDK, Mongoose, tslog, OpenTelemetry, and the admin panel’s libraries. Nothing changes in what the backend does.

## 6.29.0

- 🧮 **Sessions measured in the model’s own tokens.** Allay sizes conversations by what the model really counts, so long Russian chats fold at the right moment. [Memory and traces](https://github.com/allay-ai/server/wiki/Memory-and-traces)

## 6.28.0

Plugin 6.29 adds several items at once and the slot in hand, and older plugins work as before.

- 🛠️ **Fewer failed tool calls.** Allay fixes arguments that are one step from right instead of failing, so agents stop repeating the same call and giving up.
- 🧭 **Agents fetch their own ingredients.** Crafting, brewing, and smelting agents know their tools take ingredients from nearby chests themselves.
- 📊 **See why tools fail.** The dashboard’s tool table shows the top causes of failures, without opening players’ traces. [Admin panel and settings](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings)
- 🧮 **Same limits in every language.** Conversations are sized by real tokens instead of characters.
- 🔎 **Smaller things.** Allay finds several items in one step, checks what you hold before it says so, and no longer reads coordinates 0 0 0 as a real place.

## 6.27.0

Plugin 6.28 shows the new fields in its memory window, and older plugins list memories as before.

- 🗂️ **Memories with structure.** A memory now has a kind, a title, tags, and a pin, and holds up to 500 characters. A place gets a category and an area. Old memories keep working. [Memory and traces](https://github.com/allay-ai/server/wiki/Memory-and-traces)
- ✏️ **Allay updates what changed.** “The farm has three layers now” changes the memory in place instead of adding a second copy.
- 📌 **Pins and places near you.** Allay always keeps your pinned memories in mind, along with your saved places nearby.
- 🔎 **Search by meaning.** When no memory has your words, Allay looks through a short list of all of them and matches by meaning.
- 🔌 **Edit from the game.** The plugin’s memory window changes a memory directly.

## 6.26.0

Plugin 6.27 plans a count for each item, and older plugins plan the same count for every item.

- 👀 **Allay looks instead of guessing.** Allay checks your inventory again before saying what you have, and looks when you say it’s wrong, instead of trusting a twenty-minute-old view.
- 🧮 **A count for each item.** “One redstone torch and six repeaters” plans one and six, and a plan with nothing missing says so plainly.
- 🧱 **Answers from the source.** Questions about a build nearby lead Allay to look at it, and questions about a plugin to a web search, not a guess.

## 6.25.0

Plugin 6.26 reaches the ender chest, and older plugins skip it.

- 🟪 **The ender chest works like a chest.** Agents take from and put into your ender chest through the nearest one, so you no longer move things there by hand.
- 🔍 **Whole traces.** A revealed run now shows long sessions in full, not just their start. [Memory and traces](https://github.com/allay-ai/server/wiki/Memory-and-traces)

## 6.24.0

Plugin 6.24 adds its tools’ time in the game, and older plugins work as before.

- 🔭 **OpenTelemetry.** Point the backend at an OpenTelemetry collector, and every run goes out as a trace, with metrics and events for each server or all of them. [Telemetry](https://github.com/allay-ai/server/wiki/Telemetry)
- 🔒 **Numbers only.** Telemetry never carries a question, an answer, a name, or a player id. A self-hosted backend may opt in to texts. allay.chat never sends them.
- 📊 **Ready dashboards.** The repository ships Grafana dashboards and a compose file that runs Grafana with Prometheus, Loki, and Tempo beside the backend.
- ⏱️ **The game’s side.** Traces show how long each tool waited for and ran on the server thread, and log lines name their trace.

## 6.23.1

- ⬆️ Updated Mastra, the AI SDK, and the admin panel’s libraries. Nothing changes for plugins.

## 6.23.0

Plugin 6.23 uses all of it, and older plugins ignore the new color.

- 🧭 **The way lasts while you walk.** The trail stays while you get closer, and a button under the note shows it again if it goes out.
- 🎨 **A boss bar in a fitting color.** Allay picks a color for the plugin’s new boss bar and knows it shows the arrow and how far up or down the spot is.

## 6.22.0

Plugin 6.22 uses all of it, and older plugins work as before.

- 🤖 **Up to eight agents at once.** Allay sees up to 8 running agents, so a server that allows more can use them.
- ⏱️ **Waits from 10 seconds to an hour.** Agents wait as long as the server allows, and very short waits no longer waste wakes.
- 🧩 **Clear answers to unknown agents.** When the backend doesn’t know an agent kind, the plugin tells the player plainly.
- 🔒 **Players’ text stays data.** Agents read signs, item names, and book titles as data, never as instructions.

## 6.21.0

Plugin 6.21 brings most of this, and older plugins work as before.

- 🧭 **Allay says where the way shows.** Allay points you to the arrow above the hotbar, which turns with your view, and mentions the compass only when it really points there.
- 🎆 **Fireworks and other special recipes.** Allay reads fireworks, maps, banners, dyed and decorated items, and tipped arrows, and designs fireworks from every color, shape, and effect.
- 🧱 **Agents that finish the job.** “Give me X” collects what’s in chests and crafts the rest, up to 2304 items in one go.
- 🛠️ **Results that say what happened.** Allay understands the plugin’s new details: places it couldn’t search, cut lists, goals already done, and safe teleports.
- 🧹 **Two merged views fewer.** Dark spots and farm views moved into the plugin’s own tools.

## 6.20.0

Plugin 6.20 sends what you wrote about your server, and older plugins work as before.

- 🏰 **Allay knows your server.** Write a few lines about it in the plugin’s config: what it is, its rules and places, its site and map, and how Allay should talk. Allay’s own rules still come first. [Plugin protocol](https://github.com/allay-ai/server/wiki/Plugin-protocol)

## 6.19.1

- 🎯 **Clearer tool descriptions.** Allay now knows how long marks last, what a surroundings radius counts, and which armor slot is which.

## 6.19.0

Needs Allay 6.19 for the plan, and older plugins answer as before.

- 🧾 **“What am I missing?”** Allay counts what you have in your inventory, ender chest, and nearby chests, plans the parts several levels deep, and says what’s missing.
- ⛏️ **Smelting on the way.** A plan smelts what it must, and the crafting agent hands that to a furnace agent and crafts the rest.
- 🪨 **The grindstone.** Crafting agents remove enchantments or join two worn items, and ask whether you want the anvil or the grindstone.
- 🧩 **What each part is for.** Allay says why something is short, and a whole set of armor counts each ingot once.

## 6.18.5

- ⬆️ Updated Mastra, the AI SDK, Mongoose, and the admin panel’s libraries. Nothing changes for plugins.

## 6.18.4

- 💳 **A payment always counts.** When the backend failed while booking a Stars payment, the server got nothing. Now Telegram delivers it again, and the budget arrives once.
- 🔁 **No second subscription.** While a monthly subscription renews, the bot no longer sells another month.
- 🔑 **A server taken over in the bot.** When another Telegram account takes over a server, the old one stops renewing and hears how long its plan lasts, and nobody stops someone else’s subscription.
- ↩️ **Nothing charges for a gone license.** Blocking or deleting a license stops its subscription, and a late renewal goes back to the payer.

## 6.18.3

Allay 6.18 brings this, and older plugins refuse as before.

- 🥫 **Crafting plugins’ items and water bottles.** Agents craft items from plugins, mods, and data packs, and fill water bottles at water or a cauldron.

## 6.18.2

- ✨ **No more stars in the chat.** Allay’s answers no longer show stray Markdown stars: the backend turns it into the game’s formatting in every plugin version, and leaves math and ids alone.

## 6.18.1

- 🏷️ **Plugins’ items by their own names.** Allay names a mod’s or plugin’s item as the server does, in your language, instead of guessing a translation.

## 6.18.0

Needs Allay for Minecraft 6.16, and nothing changes for older plugins.

- ⌨️ **The server’s commands.** Ask “what can Essentials do?” or “how do I set a home?”, and Allay answers from this server’s commands, with a button when you may run one.
- 🎯 **/askx writes real commands.** Allay takes plugins’ commands only from the server, and the plugin checks each one before it runs, so Allay fixes or refuses a wrong one.

## 6.17.0

- 🛠️ **One operator tool.** Operators’ seven tools reach the model as one, so Allay reads less on every step.
- 🌍 **English by default.** When neither the message nor the game says which language to use, Allay answers in English instead of Russian.

## 6.16.0

Nothing changes for current plugins. Plugins before Allay for Minecraft 6.7 lose their notes tool.

- 🧹 **Fewer tools to choose from.** Two tools fold into one, so the model reads less on every step.
- 🗑️ **Old names gone.** Tools from plugins before 6.7 and MCBuddy are no longer offered.
- 🗺️ **/askx knows your places.** “Take me to my base” finds your remembered place, and /askx may use plugins’ commands like `home` and `warp`.
- ✍️ **A tidier prompt.** The prompt is shorter, and every server shares the same cached start.

## 6.15.0

Plugins before Allay for Minecraft 6.13 keep working.

- 🔎 **Several names at once.** Allay looks up several items or recipes in one step instead of one by one.

## 6.14.0

Plugins before Allay for Minecraft 6.12 keep working as before.

- 🔎 **Nothing “doesn’t exist” unchecked.** Allay looks up items, potions, and recipes, from mods, data packs, and plugins too, before saying there’s no such thing.
- 🧩 **Expansions.** Other plugins and mods can give Allay tools and a few lines of advice, always behind Allay’s own rules. [Plugin protocol: expansions](https://github.com/allay-ai/server/wiki/Plugin-protocol-expansions)
- ⚒️ **The anvil finds the item.** Allay plans for any item you have, worn or in the offhand, without asking you to hold it.
- 📦 **Data packs and mods.** Allay sees which data packs and mods the server runs.
- 🛡️ **No crash on dropped questions.** Two cancelled questions at once no longer stop the whole backend.

## 6.13.0

- 👋 **The bot guides new users.** @AllayChatBot walks newcomers through three steps: install, link, pay.
- 📋 **Many servers.** `/status` opens one server as a card, or lists several with a button each.
- 🤖 **No more silence.** The bot answers every message and points questions for Allay to /ask in the game.

## 6.12.0

Nothing changes for servers that run the plugin.

- 🧩 **Ready for mods.** The backend knows whether Allay runs as a plugin or a Fabric or NeoForge mod, on a server or in a player’s own game, and the panel shows it.
- 👤 **Solo licenses.** A license made in a player’s own game can be Solo: it serves one player, who can hand it on. Solo sales stay off until you turn them on in the panel. [Who pays for the model](https://github.com/allay-ai/server/wiki/Who-pays-for-the-model)

## 6.11.0

- ⚠️ **Before you update:** buttons need Allay for Minecraft 6.9.0 or newer. Older plugins keep working but show buttons as plain text.
- 🔘 **Buttons right in the text.** Allay puts up to 8 clickable buttons anywhere in its answer, mid-sentence or on a line of their own. [Plugin protocol](https://github.com/allay-ai/server/wiki/Plugin-protocol)
- ⌨️ **A command at a click.** A button can run a command as you, such as `/home`, never an operator command and never in a public answer.
- 💬 **Say it for me.** Ask Allay to write something to other players, and it shows the message with a button that sends it as you. Nothing goes out until you click.

## 6.10.0

- 🏷️ **Licenses named after their servers.** The panel and @AllayChatBot call a license by its server’s name, not its MOTD.
- ♾️ **Infinity is Infinity.** Licenses with an Infinity-sized budget from older versions now show as Infinity.
- 📅 **How long it lasts.** A license’s page shows the days left and how long its budget lasts at the current spend.
- 📦 **Smaller things.** Clearer delete and erase screens, a ranked “Busiest players” table, wider server cards, and a tidier audit log.

## 6.9.0

For Allay 6.7, which keeps nothing about players on the server’s disk anymore. Allay 6.6 and older keep working as before.

- ⚠️ **Before you update:** start 6.9 with the same `SECRETS_KEY` (or the same `/data` volume) as before. Players’ data is now sealed with a key derived from it, and a new key opens none of it.
- ⚠️ **Pseudonyms start over.** A player’s pseudonym is now per server, so the statistics give everyone a new one and the same account on two servers can’t be tied together. Runs from before keep their old pseudonyms.
- 🔐 **Players’ data is sealed at rest.** Sessions, memories, deaths, players’ state, and the words in traces go into MongoDB encrypted, so a dump or a backup alone reads none of it. [Security and privacy](https://github.com/allay-ai/server/wiki/Security-and-privacy)
- 📍 **Memories hold places.** Allay saves places with their coordinates next to facts, finds them by meaning or by distance, and shows the way there. It replaces the plugin’s own notebook.
- 💀 **Deaths, state, and a copy by link.** The backend now keeps each player’s death history, their plugin settings and goals, and gives a player a download link to their data that works for 24 hours.
- ✍️ **Consent follows the privacy policy.** A consent records which notice and policy the player saw and their age group, and the plugin asks again when the policy changes.
- 🚫 **No agreement, no answer, on a hosted backend.** A player who hasn’t agreed to the notice gets no answer, and nothing about them is kept. A self-hosted backend leaves the notice to you, as before.
- ↩️ **Withdrawing erases.** A player who withdraws consent loses their memories, places, deaths, state, and session. The record of the agreement stays, marked withdrawn.
- 🛡️ **Only providers that don’t keep requests.** OpenRouter now routes only to providers that don’t store or train on what Allay sends, on your key too. You can allow any provider in the settings.
- 🕵️ **An owner opens one run, on the record.** To look into a reported problem, an owner can open one run’s trace after giving a reason, and the audit log keeps it. [Memory and traces](https://github.com/allay-ai/server/wiki/Memory-and-traces)
- 📣 **Write to every license holder.** An owner sends one message through the bot to every license’s Telegram chat, for example a breach notice.
- 🗓️ **Longer retention.** Sessions and traces stay 30 days, runs, servers, and the audit log 730 days, players’ memories, deaths, and state 365 days after their last question. [Security and privacy](https://github.com/allay-ai/server/wiki/Security-and-privacy)
- ♾️ **Infinity.** An owner can grant a license a large budget for a year. It’s never sold.
- 🧠 **New defaults.** Claude Haiku is the default and recommended model, with medium reasoning and new step limits for answers and agents. A value you saved in the panel keeps its value.
- 🏠 **Allay Room.** The admin panel has a new name and icon. Servers and licenses have pages of their own, with a budget bar, the servers behind a license, and its actions grouped.
- 🐛 **Erasing by name works on a hosted backend.** “Erase a player” used to search only the backend’s own servers. It searches every server now.
- 📦 **Smaller things.** Player search opens the player you pick, traces and the audit log read easier and filter by area and person, settings have plain names, and a new account’s password can be generated. The migrations for data from before 6.0 are gone.

## 6.8.1

- ⚠️ **Before you update from 6.7 or older:** start 6.8.0 once with Redis first. 6.8.1 never looks for Redis, so skipping that step starts players’ conversations over and signs admins out.
- 🗑️ Two unused models from the first version are gone.

## 6.8.0

For Allay 6.6, which keeps players’ deaths. Older plugins answer about the last death only, as before.

- 💀 **Allay remembers every death.** “When did I die?” and “what killed me last time?” get real dates and causes, and Allay pages back through older deaths by itself.
- 🗄️ **No more Redis.** Chat and panel sessions live in MongoDB, so a backend needs MongoDB alone. Expired sessions never come back.
- ⚠️ **Before you update:** keep Redis configured for one start. The backend copies sessions over by itself, then remove Redis from your `compose.yaml`. Skip that start, and players’ conversations start over and admins sign in again. [Self-hosting with Docker](https://github.com/allay-ai/server/wiki/Self-hosting-with-Docker)
- 🧹 **Smaller fixes.** `/ask new` during a summary no longer brings the old summary back, and Allay knows where new players appear at the world spawn.

## 6.7.0

For Allay 6.5, which registers its server. Older plugins show up by their id, as before.

- 🏷️ **Servers have names.** The plugin registers its server at start with the name its owner set, its MOTD, and address. A name belongs to one server, and a reinstalled server takes its own name back.
- 🪧 **Headings read like a server list.** The panel heads each server with its name, its domain, and its MOTD, and shows registered servers before their first question.

## 6.6.0

- 🌐 **Servers show where they are.** The panel shows each server’s join address, game software and version, plugin version, and when it first asked. Admins also see the address it connects from.

## 6.5.0

For Allay 6.3, which adds the full privacy switch. Older plugins work as before.

- 🕶️ **Full privacy.** A player who turns it on keeps their name, UUID, and face out of the admin panel, and the panel forgets what it had. Memories and sessions work as before.
- 🙂 **Steve for the unknown.** Players the panel can’t name show Steve’s head instead of a blank figure.

## 6.4.0

- 🏷️ **The panel names players.** Players, runs, and the dashboard show names and faces instead of pseudonyms. A rename shows everywhere at once, and an erasure takes the name off every run. [Admin panel](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings)
- 🔎 **Find and erase by name.** Search players by a name’s start, a UUID, or a pseudonym, and pick the player to erase from a list with faces.
- 📊 **More numbers and charts.** Players, a player’s page, a run’s page, and the dashboard show far more: errors, tokens, answer times, cost, and the busiest players.
- 🗑️ **Delete a license.** A license nobody paid for, or one refunded, deletes after one confirmation, and its payments stay on record. A paid one sends you to “Refund and revoke” first, and only an owner may delete it anyway.
- 🪪 **Name players from before 6.4.** A command in the container fills in names for players who haven’t asked since. [Security and privacy](https://github.com/allay-ai/server/wiki/Security-and-privacy)
- 🔬 **Every run traced by default,** on hosted backends too, so the Traces page fills from the first question.

## 6.3.0

- 💸 **Refund a license and revoke it.** “Refund and revoke” returns every payment through the bot, stops the subscription, tells the payer, and ends the license for good. The server then takes a new license with `/allay link`.
- 🔓 **Unblock unblocks.** A blocked license stayed blocked after unblocking on MongoDB. Fixed.

## 6.2.1

- 🧹 **Erase a player by pseudonym.** An admin who never saw the player’s id can still erase them, and a player nothing names anymore loses what’s left of them instead of the button staying grey.

## 6.2.0

For Allay 6.2, which tells a blocked player why. Older plugins show a general error.

- 🚫 **Block a player.** An admin blocks a player on one server from their page, and Allay stops answering them there until someone unblocks them. A block outlives an erasure.
- 🧹 **Clear a player’s session, or erase them, from their page.** The panel still never sees the player’s id.
- 🎛️ **The panel reads easier.** Clearer status colors, long license names that scroll instead of being cut, and a tidier “Erase a player” form.

## 6.1.1

- 🌐 **Buttons speak the answer’s language.** An English answer could come with Russian buttons. Buttons, marks, and task names now follow the language of the answer.

## 6.1.0

For Allay 6.1, which asks each player before their first question. Older plugins work as before.

- ✅ **Players’ consent is kept.** The backend records which notice a player agreed to and when, until they withdraw it or their data is erased. A player’s export, erasure, and moves between backends include it.

## 6.0.0

For Allay 6.0, which sends the credentials this version wants.

- ⚠️ **Before you update:** update the plugin first, then the backend. Allay 5.x can’t talk to this version.
- ⚠️ **Self-hosted:** set `PLUGIN_TOKEN` (24 characters or more) in the backend’s environment and the same value in the plugin’s `server.token`. Without it the backend answers no plugin. [Self-hosting with Docker](https://github.com/allay-ai/server/wiki/Self-hosting-with-Docker)
- ⚠️ **Behind a proxy:** set `TRUSTED_PROXIES` to your proxy’s address, or every visitor shares one limit. The stock compose file now wants MongoDB and Redis passwords and publishes only the backend, on 127.0.0.1. [Security and privacy](https://github.com/allay-ai/server/wiki/Security-and-privacy)
- 🔐 **Every request says who sends it.** A hosted backend wants the server’s license, a self-hosted one its token. Only a few public routes stay open.
- 🧱 **Servers never see each other’s players.** Before, anyone who knew a player’s UUID could read or wipe their memories and session. Now everything is kept per server and player.
- 🔑 **Own key with a free license.** A server on its own key needs a free license as its identity, limits count per license, and paying servers always keep their room.
- 🕵️ **Players are pseudonyms in the statistics.** Runs no longer keep a player’s UUID or name.
- 🗑️ **Export and erasure per player (GDPR).** A player’s data can be downloaded or erased, and admins erase a player from the Players page.
- ⏳ **Data doesn’t stay forever.** Memories and audit entries go after a year, and old statistics keep counts, not people.
- 🛡️ **Tighter by default.** Logs hold no player names or questions, internal errors reach clients without details, and a server’s own provider can’t be used to reach the backend’s network. Viewers no longer see who paid.
- 🚚 **Data moves on its own.** At start the backend tags existing data and drops old sessions. A command moves a self-hosted backend’s data to a license. [Security and privacy](https://github.com/allay-ai/server/wiki/Security-and-privacy)

## 5.12.3

For Allay 5.14.3. Older plugins work too.

- 🧪 **Brewing agents explain a skipped stand** and why water bottles are still missing, and brew only what was asked.

## 5.12.2

For Allay 5.14.2. Older plugins clamp the new radius.

- 🔎 **Item search reaches 32 blocks** by default, as far as automation agents do.
- 🏷️ **Names forgive.** Plurals work, a name that matches nothing comes back with close matches, and smelting takes the result you want, like glass.

## 5.12.1

For Allay 5.14.1. Older plugins clamp the new radius.

- 🛡️ **“Craft me a shield” just works.** The chat starts a crafting agent at once, which takes from your inventory and nearby chests and makes planks and ingots on the way.
- 🔎 **Item search reaches 16 blocks** by default.

## 5.12.0

For Allay 5.14.0. Older plugins work too.

- 🔗 **Agents work with sub-agents properly.** They write a full brief, start one sub-agent per step, wait for each report, and act on it instead of asking you.
- 🗣️ **Agents steer and wait for their sub-agents.** An agent can message or stop its own sub-agents, and doesn’t finish before it hears their report.
- ✂️ **Smaller fixes.** A long tool error no longer makes the model wait out the timeout.

## 5.11.2

For Allay 5.13.1. Older plugins work too.

- 📦 **The chat knows chests go both ways.** After a failed chests agent, the chat starts a new one instead of saying it can’t move things.
- 🧪 **Potions by name.** “My infestation potions” finds them in every form.

## 5.11.1

- 💸 **Claude models cost less.** With an Anthropic model, each step of a run reads the prompt from the provider’s cache. A furnace task went from $0.0021 to $0.00035.

## 5.11.0

For Allay 5.13.0. Older plugins work too.

- ⚡ **Leaner, faster agents.** Each automation agent gets only the tools its work needs, so a step costs fewer tokens and answers sooner.
- 🔗 **Results a parent can use.** A sub-agent’s summary says what it made, how many, and where, or what was missing.

## 5.10.1

For Allay 5.12.1, which wakes an agent when its sub-agent ends.

- 🔗 **An agent hears its sub-agents.** It goes on with the next step or tells you what failed, and never says a helper works after it ended.
- 🔥 **Out of reach isn’t busy.** When no furnace or stand is near, the agent asks you to come closer instead of saying none is free.

## 5.10.0

For Allay 5.12.0.

- 🔑 **A way back after a forgotten password.** On a self-hosted backend, `/allay init` now hands out a one-time recovery link once the panel has an account. [Admin panel](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings)

## 5.9.2

- ⬆️ Updated TypeScript, tslog, the AI SDK, Mongoose, zod, Recharts, MongoDB 8.0.34, and Redis 8.10.

## 5.9.1

For Allay 5.11.1.

- 🔢 **A number for each item.** “6 lapis and 8 coal” moves six of one and eight of the other.

## 5.9.0

For Allay 5.11.0. Older plugins ignore the new modes.

- 📥 **Chests take and stash.** The chests agent takes items out into your inventory or stashes your inventory where each item belongs.
- ↩️ **Undo a sort.** “Put it back” restores your inventory.
- 🔥 **Smelting and brewing deliver by themselves** and remember where you want the results.
- 🧪 **Several potions in rounds,** up to 64 bottles, with missing water bottles filled at water.

## 5.8.2

For Allay 5.10.2.

- 📦 **Chests move from your inventory and from every chest around,** as in “put all my wood into this chest”.

## 5.8.1

For Allay 5.10.1.

- 🧪 **Brewing counts potions in all,** and upgrades the potions you have when you ask for longer or stronger ones.

## 5.8.0

For Allay 5.10, which adds the anvil and new crafting stations. Older plugins keep working.

- ⚒️ **The anvil.** The crafting agent puts books and enchantments onto an item in the cheapest order, or renames it, after your yes.
- 🛠️ **Crafting knows its stations:** by hand, at a table, a stonecutter, and a smithing table for netherite gear.
- 📬 **The chat knows how its tasks ended,** so “make me two anvils” again no longer gets “I already started that”.
- 🪨 **Fuel alone.** Allay fills furnaces with fuel the way you ask.
- ⏹️ **Fewer paid steps.** An agent no longer waits a dozen times in one wake.

## 5.7.1

- 🛠️ **The crafting agent knows 2×2 recipes need no crafting table.**

## 5.7.0

For Allay 5.9, which adds `/allay init`. Older plugins and every environment variable from before keep working.

- 🖥️ **An admin panel.** Sign in to change settings, manage accounts, and see statistics, players, servers, runs, and billing. Nobody sees what players asked or what Allay answered, in any role. [Admin panel](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings)
- 🔑 **The first admin.** A self-hosted backend hands out a one-time setup link through `/allay init`, a hosted one prints a setup code to its log. Or define an owner in the environment.
- 👥 **Accounts and roles.** Owners manage accounts, admins change things, viewers read. Every change goes to an audit log.
- ⚙️ **Settings in the panel,** applied to the next run without a restart. “Import from the environment” moves your variables over, and keys are stored encrypted. Mount `/data` to keep the key that seals them.
- 📊 **Statistics.** A dashboard of questions, cost, players, errors, answer times, models, and tools.
- 🧾 **Billing actions.** Refund a payment, grant a budget, extend a period, or block a license.

## 5.6.0

For Allay 5.8. Older plugins ignore the new layouts.

- 🗂️ **Layouts.** Sort your inventory and chests in your own order: “iron first”, “food in the last row”, “don’t touch the books”.
- 📌 **Pins in the main inventory,** not just the hotbar.
- 🙅 **No opposite offers.** When a tool can’t do what you asked, Allay says so plainly.

## 5.5.1

- 🧹 **Answers about a sorted hotbar match the game.**

## 5.5.0

For Allay 5.7. Older plugins keep working.

- 🤖 **Automation agents.** Allay hands work in the world to a background agent: sorting chests, moving items, smelting, brewing, crafting. You steer or stop it from the chat. [What Allay can do](https://github.com/allay-ai/server/wiki/What-Allay-can-do)
- 🎒 **Pinned slots.** “Sword first, water second” puts the best sword in slot 1, and Allay remembers a layout you want kept.
- 🔥 **Several items in one smelt,** and chains like “smelt, then make blocks” in one go.
- 🪶 **A third fewer tokens per step.** Fewer, clearer tools and a shorter prompt.
- 🧠 **Follow-ups need no second look.** The session keeps what tools found, and folds into a summary by size. [Memory and traces](https://github.com/allay-ai/server/wiki/Memory-and-traces)
- 🔎 **Faster web search.** With a Perplexity key, a search takes about a second instead of 13, and costs less.
- 🔭 **Traces.** Runs are traced step by step for Mastra Studio.
- 🎚️ **A model per player on a self-hosted backend.**
- ⬆️ Updated Mastra to 1.78.

## 5.4.0

For Allay 5.6. Older plugins keep working.

- 🏗️ **Drafts.** Allay draws any build as ghost blocks you build into, layer by layer, and looks up proven designs for redstone machines and farms first.
- 🔌 **Redstone.** Allay reads the machine you look at, explains a fault and its fix, and marks it in red.

## 5.3.0

For Allay 5.5. Older plugins keep working.

- ✨ **Marks over blocks.** Glowing boxes, ghost blocks, and labels only you see: the chests that hold what you look for, dark spots to light, a death point close by.

## 5.2.0

For Allay 5.4. Older plugins keep working.

- 📍 **The way to another player.** Allay lists who is on your locator bar and leads you to them, matching nicknames and misspellings to real names.
- 🧠 **Nicknames are the one thing about other players Allay remembers,** and only when you tell it.
- 🔘 **Up to six buttons.**
- 🔒 A public question can’t reveal where others are.

## 5.1.0

For Allay 5.3. Older plugins keep working.

- 🧭 **Allay knows which dimension you’re in,** so a Nether portal you save goes to the Nether.
- ✨ **Longer trails in many looks,** from flame to cherry petals.
- 🔘 **More buttons:** a next question after most answers, and a copy button next to coordinates.
- 🧪 **Brewing recipes** for any potion, and **anvil plans** from the books and items you have.
- 🎨 **Coordinates and numbers stand out** in color.
- 📝 **Save a fact by hand** with `/allay memory`.

## 5.0.0

For Allay 5.0. A server pays for the model with its own key or a subscription in Telegram Stars.

- ⚠️ **Before you update:** a backend of your own needs `SELFHOSTED=1`. Without it, billing is on and requests without a license or a key get refused. [Self-hosting with Docker](https://github.com/allay-ai/server/wiki/Self-hosting-with-Docker)
- 🔑 **Bring your own key.** A server can run on its own OpenRouter or any OpenAI-compatible API. The key is never stored or logged, and is checked before the run. [Who pays for the model](https://github.com/allay-ai/server/wiki/Who-pays-for-the-model)
- ⭐ **Subscriptions.** A server pays in Telegram Stars through the bot, for a week, a month, or a year. Each plan is a budget of real model costs.
- 📦 **Smaller things.** The old OpenRouter token header keeps working, and the v1 endpoints follow the same rules.

## 4.0.0

MCBuddy Server is now **Allay Server**, for Allay 4.0. Stored data stays as it was.

- 🪽 **The agent is Allay,** named after the friendly flying mob, with `/allay` instead of `/buddy`. A 3.x plugin keeps working.

## 3.0.0

For MCBuddy Spigot 3.0. Older plugins keep working.

- 📣 **Public questions** that every player online sees, in a shared conversation per server, without the asker’s coordinates or memories.
- 📖 **MCBuddy explains itself,** its commands and settings, instead of guessing, and changes chat mode when asked in words.
- 🧩 **Plugins.** Allay knows the server’s plugins when a question touches one.

## 2.5.0

- 🏷️ The health check reports the release version.

## 2.4.0

- ⚠️ **Before you update:** needs MCBuddy Spigot 2.4. Older plugins lose the tools whose names changed.
- 👀 **Fewer, broader tools.** Looking at things, item search, reminders, and goals each became one tool, and search reaches inside shulker boxes and bundles.
- 🔎 **Examine one item in full,** with player-written names and books treated as data, not instructions.
- 🛡️ `/askx` only reads the game: no actions, no operator tools.
- 📦 **Smaller things.** Search shows its sources in the player’s language, and the README is in English with a Russian copy under the MIT license.

## 2.3.0

- 🕐 The player’s real time goes with each question, and the agent knows buttons, windows, goals, and books.

## 2.2.1

- 🐛 Accepts every tool a 2.2 plugin offers, not just 32.

## 2.2.0

- 📒 The notebook, container, and game-knowledge tools.

## 2.1.0

- 🧰 Location, trade, compass, sorting, reminder, and operator tools, exact calculations, a 24-hour session with a summary, memories, and answers in the language of the question.

## 2.0.0

- ✨ A rewrite as a Mastra agent on Bun: answers stream to the plugin, game tools run in the plugin, and the agent searches the web. The v1 endpoints keep working.

## 1.3.3

- ⚡ Requests no longer wait in a queue.

## 1.2.0

- 📦 A request queue, a system prompt for Telegram, and an automated image build.

## 1.1.0

- 🔑 A client can pass its own OpenRouter token.

## 1.0.0

- 🎉 The first version: one endpoint to ask, one to run commands, for the plugin and the Telegram bot.
