# Allay Server

[![GitHub Release](https://img.shields.io/github/v/release/allay-ai/server?style=flat&logo=github&color=blue)](https://github.com/allay-ai/server/releases) [![Build](https://img.shields.io/github/actions/workflow/status/allay-ai/server/build.yml?branch=master&style=flat&logo=githubactions&logoColor=white&label=build)](https://github.com/allay-ai/server/actions/workflows/build.yml) [![License](https://img.shields.io/github/license/allay-ai/server?style=flat)](LICENSE)

[English version](https://github.com/allay-ai/server/blob/master/README.md)

**Allay Server** — бэкенд [Allay](https://github.com/allay-ai/minecraft), ИИ-помощника для игроков Minecraft. Он отвечает на каждый `/ask` с вашего сервера: заглядывает в игру игрока, ищет в интернете и помнит каждого. Запустите его сами одним файлом Docker Compose или пользуйтесь готовым на `allay.chat`.

## Что вы получаете

- **Ответы про ваш мир.** Прежде чем ответить, агент смотрит инвентарь спросившего, что вокруг, рецепты и плагины сервера.
- **Помощь прямо в мире.** Тропа к месту, призрачные блоки для постройки, подсвеченные сундуки с нужным, кнопки прямо в каждом ответе.
- **Автоматизация.** Сортировку сундуков, переплавку, зельеварение и крафт ведут агенты и сами отчитываются.
- **Свежие факты и точный счёт.** Поиск в интернете, когда вопрос того требует, и вычисления с 64 значащими цифрами.
- **Память для каждого игрока.** Сессия для уточняющих вопросов и до 200 долгих фактов и мест с тегами и закреплением, которыми игрок управляет сам. Allay правит факт, когда тот меняется, и знает сохранённые места рядом с игроком.
- **Приватность.** Каждый запрос называет свой сервер, и сервер видит только своих игроков. Инструменты игры видят только спросившего, панель администратора называет игроков по нику, но никогда не показывает вопросы, а каждый игрок может получить копию своих данных или стереть их.
- **Панель администратора.** Все настройки, учётные записи с ролями и статистика по вопросам, расходам, моделям и инструментам.
- **Панель для каждого сервера.** На allay.chat команда `/allay panel` открывает панель управления вашим сервером на русском, английском или испанском: использование, игроки и блокировки, ваши серверы и лицензия, где тариф покупают, меняют, пополняют и восстанавливают. Без аккаунта и пароля: вход по ссылке из игры ([The server control panel](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings#the-server-control-panel)).
- **Один файл настроек.** В `allay.toml` помещаются все настройки, профиль для каждой машины, `${VAR}` для секретов и собственные тарифы ([Configuration file](https://github.com/allay-ai/server/wiki/Configuration-file)).
- **OpenTelemetry.** Трейсы каждого запуска, метрики по серверам и события уходят в любой OTLP-коллектор, к ним есть готовые дашборды Grafana. Только числа: ни вопрос, ни ответ не уходят.
- **Свой ключ или подписка.** Подойдёт любой ключ OpenAI-совместимого API, можно подписаться картой или за Telegram Stars в панели управления сервером или развернуть свой бэкенд без лимитов. Подписка переживает потерю `license.key`: панель сервера переносит подписку по карте по чеку Polar, а звёзды — через бота. Ещё бот сообщает тому, кто платит звёздами, что продление не прошло, и заранее предупреждает о конце оплаченного срока.
- **Два уровня тарифов.** Basic даёт быстрые ответы на каждый день, Advanced думает глубже над сложными вопросами, а в `allay.toml` можно добавить свои уровни. При смене тарифа остаток прежнего переходит бонусом, а пополнение разово добавляет лимит почти по себестоимости. В панели администратора создаются промокоды и персональные предложения ([Who pays for the model](https://github.com/allay-ai/server/wiki/Who-pays-for-the-model)).

## С чего начать

1. Сохраните это как `compose.yaml`, подставьте [свежую версию](https://github.com/allay-ai/server/releases) и замените каждое `change-me` своим случайным значением (`openssl rand -hex 24`). Затем выполните `docker compose up -d`:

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

2. Укажите в `config.yml` плагина `server.url` как `http://localhost:3000` и `server.token` — ваш `PLUGIN_TOKEN`, затем выполните `/allay reload`. Затем выполните `/allay panel` и нажмите «Открыть Панель Allay»: там вы создадите учётную запись и вставите ключ OpenRouter. Бэкенд слушает только эту машину, а сервер Minecraft на другой машине достучится до него через обратный прокси с TLS.
3. Дальше — [Self-hosting with Docker](https://github.com/allay-ai/server/wiki/Self-hosting-with-Docker) в вики: прокси, пароли и обновления.

Бэкенд, который продаёт подписки, как allay.chat (без `SELFHOSTED`), не настраивается из игры. При старте он пишет код настройки в лог: откройте `<PUBLIC_URL>/admin/setup` и введите его — вы станете владельцем панели. Или задайте владельца в `ADMIN_USERNAME` и `ADMIN_PASSWORD_HASH`, а хеш получите командой `docker compose run --rm allay bun dist/application/config.js hash`, введя пароль в её запросе. Укажите свой домен в `API_URL` и `PUBLIC_URL`: панель управления сервером на `/panel/` и старые ссылки оплаты на `/pay/` возьмут адрес оттуда, и ни одна ссылка не поведёт на allay.chat ([A copy of allay.chat on your own domain](https://github.com/allay-ai/server/wiki/Self-hosting-with-Docker#a-copy-of-allaychat-on-your-own-domain)).

## Документация

Полное руководство — в [вики](https://github.com/allay-ai/server/wiki), на английском.

**Владельцам серверов:** [Self-hosting with Docker](https://github.com/allay-ai/server/wiki/Self-hosting-with-Docker) · [Configuration file](https://github.com/allay-ai/server/wiki/Configuration-file) · [Environment variables](https://github.com/allay-ai/server/wiki/Environment-variables) · [Admin panel and settings](https://github.com/allay-ai/server/wiki/Admin-panel-and-settings) · [Who pays for the model](https://github.com/allay-ai/server/wiki/Who-pays-for-the-model) · [What Allay can do](https://github.com/allay-ai/server/wiki/What-Allay-can-do) · [Memory and traces](https://github.com/allay-ai/server/wiki/Memory-and-traces) · [Telemetry](https://github.com/allay-ai/server/wiki/Telemetry) · [Troubleshooting](https://github.com/allay-ai/server/wiki/Troubleshooting)

**Разработчикам:** [HTTP API](https://github.com/allay-ai/server/wiki/HTTP-API) · [Architecture](https://github.com/allay-ai/server/wiki/Architecture) · [Building from source](https://github.com/allay-ai/server/wiki/Building-from-source) · [Releasing](https://github.com/allay-ai/server/wiki/Releasing) · [Development](https://github.com/allay-ai/server/wiki/Development) · [Plugin protocol](https://github.com/allay-ai/server/wiki/Plugin-protocol)

## Связанные проекты

- **[Moonlands](https://minecraft.mairwunnx.com)** — сервер хардкорного выживания, где всё это работает.
- **[WorldAPI](https://github.com/MairwunNx/minecraft-worldapi)** — REST и WebSocket API к миру, игрокам и статистике сервера на Paper, Fabric или NeoForge.
- **[Minecraft MCP](https://github.com/MairwunNx/minecraft-mcp)** — даёт ИИ-клиенту читать сервер и управлять им через WorldAPI.
- **[Allay](https://github.com/allay-ai/minecraft)** — ИИ-помощник в игре: спрашивайте через `/ask` прямо в чате.
- **[Mo’Joins](https://github.com/MairwunNx/mojoins)** — сообщения о входе и выходе на языке каждого игрока.
- **[Mo’Afks](https://github.com/MairwunNx/moafks)** — безопасный AFK-режим, который не мешает пропустить ночь.
- **[Mo’Bosses](https://github.com/MairwunNx/mobosses)** — мобы, которые появляются боссами с классами, способностями и добычей.
- **[minecraft-exporter](https://github.com/MairwunNx/minecraft-exporter)** — метрики Prometheus из WorldAPI.
- **[minecraft-grafana](https://github.com/MairwunNx/minecraft-grafana)** — дашборд Grafana для WorldAPI.

> Сделано Павлом Ерохиным (Pavel Erokhin), aka mairwunnx.
