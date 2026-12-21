# Allay Server

[![GitHub Release](https://img.shields.io/github/v/release/allay-ai/server?style=flat&logo=github&color=blue)](https://github.com/allay-ai/server/releases) [![Build](https://img.shields.io/github/actions/workflow/status/allay-ai/server/build.yml?branch=master&style=flat&logo=githubactions&logoColor=white&label=build)](https://github.com/allay-ai/server/actions/workflows/build.yml) [![License](https://img.shields.io/github/license/allay-ai/server?style=flat)](LICENSE)

[Русская версия](https://github.com/allay-ai/server/blob/master/README.RU.md)

**Allay Server** is the backend for [Allay](https://github.com/allay-ai/minecraft), the AI helper for Minecraft players. It answers every `/ask` from your server: it reads the player’s game, searches the web, and remembers each player. Run it yourself with one Docker Compose file, or use the hosted one at `allay.chat`.

## What you get

- **Answers about your world.** The agent reads the asker’s inventory, surroundings, recipes, and the server’s plugins before it answers.
- **Help in the world.** Trails to a spot, ghost blocks to build into, glowing chests that hold what you need, buttons right in every answer.
- **Automation agents.** Sorting chests, smelting, brewing, and crafting run as agents that report back.
- **Fresh facts and exact math.** Web search when a question needs it, and calculations at 64 significant digits.
- **A memory per player.** A session for follow-ups, plus up to 200 lasting facts and places the player controls, with tags and pins. Allay changes a fact when it changes and knows the places near the player.
- **Privacy.** Every request says which server sends it, and a server reaches only its own players. Game tools see only the asker, the admin panel names players but never shows what anyone asked, and each player can get a copy of their data or have it erased.
- **An admin panel.** Every setting, accounts with roles, and statistics on questions, cost, models, and tools.
- **A panel for each server.** On allay.chat, `/allay panel` opens your server's own control panel in English, Russian, or Spanish: usage, players and bans, your servers, and the license, where you buy, switch, top up, and restore a plan. No account or password: the link from the game signs you in ([The server control panel](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings#the-server-control-panel)).
- **One settings file.** `allay.toml` holds every setting, with a profile for each machine, `${VAR}` for secrets, and plans of your own ([Configuration file](https://github.com/allay-ai/server/wiki/Configuration-file)).
- **OpenTelemetry.** Traces of every run, metrics per server, and events go to any OTLP collector, with ready Grafana dashboards. Numbers only: no question or answer leaves.
- **Your key or a subscription.** Bring any OpenAI-compatible key, subscribe by card or in Telegram Stars from the server panel, or self-host with no limits. A subscription outlives a lost `license.key`: the server panel moves a card subscription by Polar's receipt and sends Stars through the bot. The bot also tells a Stars payer when a renewal fails and before the paid time runs out.
- **Two tiers of plans.** Basic gives quick answers for everyday play, Advanced thinks deeper over hard questions, and `allay.toml` adds tiers of your own. Switching plans carries what's left of the old one over as a bonus, and a top-up adds to the limit once, near cost. The admin panel makes promo codes and personal offers ([Who pays for the model](https://github.com/allay-ai/server/wiki/Who-pays-for-the-model)).

## Get started

1. Save this as `compose.yaml` with the [newest version](https://github.com/allay-ai/server/releases), and replace every `change-me` with its own random value (`openssl rand -hex 24`). Then run `docker compose up -d`:

   ```yaml
   services:
     allay:
       image: ghcr.io/allay-ai/server:7.0.0
       restart: unless-stopped
       depends_on: [allay-mongo]
       ports: ["127.0.0.1:3000:3000"]
       environment:
         MONGODB_URI: mongodb://allay:change-me-mongo@allay-mongo:27017/?authSource=admin
         MONGODB_DATABASE: allay
         SELFHOSTED: "1"
         PLUGIN_TOKEN: change-me-to-24-random-characters
         SECRETS_KEY: change-me
         PUBLIC_URL: http://localhost:3000
     allay-mongo:
       image: mongo:8.0
       restart: unless-stopped
       environment:
         MONGO_INITDB_ROOT_USERNAME: allay
         MONGO_INITDB_ROOT_PASSWORD: change-me-mongo
       volumes: [mongo:/data/db]
   volumes:
     mongo:
   ```

2. Set `server.url` in the plugin’s `config.yml` to `http://localhost:3000` and `server.token` to your `PLUGIN_TOKEN`, then run `/allay reload`. Then run `/allay panel` and click **Open the Allay panel**: create your account there and paste your OpenRouter key. The backend listens on this machine only: a Minecraft server elsewhere reaches it through a reverse proxy with TLS.
3. [Self-hosting with Docker](https://github.com/allay-ai/server/wiki/Self-hosting-with-Docker) goes further: proxies, passwords, and upgrades.

Running a backend that sells subscriptions, as allay.chat does (no `SELFHOSTED`)? The game can’t set up its panel. It prints a setup code to its log at start: open `<PUBLIC_URL>/admin/setup` and enter it to become the panel's owner. Or name the owner in `ADMIN_USERNAME` and `ADMIN_PASSWORD_HASH`, and make the hash with `docker compose run --rm allay bun dist/application/config.js hash`, typing the password at its prompt. Set `API_URL` and `PUBLIC_URL` to your domain: the server control panel at `/panel/` and old pay links at `/pay/` follow them, so no link leads to allay.chat ([A copy of allay.chat on your own domain](https://github.com/allay-ai/server/wiki/Self-hosting-with-Docker#a-copy-of-allaychat-on-your-own-domain)).

## Documentation

The [wiki](https://github.com/allay-ai/server/wiki) holds the full manual.

**For server owners:** [Self-hosting with Docker](https://github.com/allay-ai/server/wiki/Self-hosting-with-Docker) · [Configuration file](https://github.com/allay-ai/server/wiki/Configuration-file) · [Environment variables](https://github.com/allay-ai/server/wiki/Environment-variables) · [Admin panel and settings](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings) · [Who pays for the model](https://github.com/allay-ai/server/wiki/Who-pays-for-the-model) · [What Allay can do](https://github.com/allay-ai/server/wiki/What-Allay-can-do) · [Memory and traces](https://github.com/allay-ai/server/wiki/Memory-and-traces) · [Telemetry](https://github.com/allay-ai/server/wiki/Telemetry) · [Troubleshooting](https://github.com/allay-ai/server/wiki/Troubleshooting)

**For developers:** [HTTP API](https://github.com/allay-ai/server/wiki/HTTP-API) · [Architecture](https://github.com/allay-ai/server/wiki/Architecture) · [Building from source](https://github.com/allay-ai/server/wiki/Building-from-source) · [Releasing](https://github.com/allay-ai/server/wiki/Releasing) · [Development](https://github.com/allay-ai/server/wiki/Development) · [Plugin protocol](https://github.com/allay-ai/server/wiki/Plugin-protocol)

## Related projects

- **[Moonlands](https://minecraft.mairwunnx.com)** – the hard-survival server where all of these run.
- **[WorldAPI](https://github.com/MairwunNx/minecraft-worldapi)** – REST and WebSocket API to the world, players, and stats of a Paper, Fabric, or NeoForge server.
- **[Minecraft MCP](https://github.com/MairwunNx/minecraft-mcp)** – lets an AI client read and run a server through WorldAPI.
- **[Allay](https://github.com/allay-ai/minecraft)** – an AI helper in the game: ask with `/ask`, right in the chat.
- **[Mo’Joins](https://github.com/MairwunNx/mojoins)** – join and quit messages in each player’s language.
- **[Mo’Afks](https://github.com/MairwunNx/moafks)** – a safe AFK mode that doesn’t block the night.
- **[Mo’Bosses](https://github.com/MairwunNx/mobosses)** – monsters that spawn as bosses with classes, abilities, and loot.
- **[minecraft-exporter](https://github.com/MairwunNx/minecraft-exporter)** – Prometheus metrics from WorldAPI.
- **[minecraft-grafana](https://github.com/MairwunNx/minecraft-grafana)** – the Grafana dashboard for WorldAPI.

> Made by Pavel Erokhin (Павел Ерохин), aka mairwunnx.
