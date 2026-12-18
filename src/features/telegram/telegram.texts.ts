import type { BuiltInPlan } from "../billing/plans";

type Texts = {
  /** The bot's profile: what an empty chat shows (≤ 512), the short line in its profile and in shares (≤ 120). */
  about: string;
  short_about: string;
  command_status: string;
  command_start: string;
  /** Since 7.0. */
  command_promo: string;
  /** Since 7.0: one-time links into the server panel for whoever paid for a server in Stars. */
  command_panel: string;
  panel_links: string;
  panel_none: string;
  /** The onboarding: what Allay is and the three steps to a linked server; /start, and any message from an account without one. */
  welcome: string;
  download_button: string;
  guide_button: string;
  servers_button: string;
  howto_button: string;
  back_button: string;
  /** Any other message from an account with servers. */
  chatter: string;
  claimed: string;
  claim_failed: string;
  plans: string;
  /** Under the plans when SUPPORT_CONTACT is set. */
  more: string;
  plan: Record<BuiltInPlan, string>;
  plan_button: string;
  pay_button: string;
  invoice_title: Record<BuiltInPlan, string>;
  invoice_description: Record<BuiltInPlan, string>;
  /** A plan of your own from allay.toml (since 7.0): its invoice says how long, for a server or one player, and whether it renews. */
  custom_server: string;
  custom_solo: string;
  custom_renews: string;
  invoice_ready: string;
  paid: string;
  renewed: string;
  status_title: string;
  status_active: string;
  status_inactive: string;
  status_quota: string;
  status_quota_spent: string;
  status_renews: string;
  /** A Solo license's line: one player has it, or the first who asks takes it. */
  status_solo_bound: string;
  status_solo_free: string;
  release_button: string;
  released: string;
  /** When SOLO_RELEASE_DAYS haven't passed since the last hand-over. */
  release_wait: string;
  stop_button: string;
  resume_button: string;
  renew_button: string;
  stopped: string;
  resumed: string;
  not_yours: string;
  unavailable: string;
  refunded: string;
  revoked: string;
  /** To the previous account when someone else claims its server. */
  taken: string;
  taken_paid: string;
  /** Since 7.0 (TASK-10.12): another account paid by an invoice link and became the payer. */
  taken_payer: string;
  /** Since 7.0 (TASK-10.12): pre-checkout refuses a server another account holds with its Stars. */
  paid_elsewhere: string;
  /**
   * Since 7.0 (TASK-10.11): another account opened a server's code while its payer's Stars hold it. It sees the server
   * and asks for control of it in the bot (never the license), the payer gives or keeps it, and without an answer it moves
   * after HANDOVER_DAYS.
   */
  handover_view: string;
  handover_ask_button: string;
  handover_asked: string;
  handover_later: string;
  handover_request: string;
  handover_yes_button: string;
  handover_no_button: string;
  handover_kept: string;
  handover_declined: string;
  handover_given: string;
  handover_done: string;
  handover_gone: string;
  /** A payment for a license that's gone, refunded at once. */
  returned: string;
  /** Since 7.0: the tiers' headings in the list of plans. */
  tier_basic: string;
  tier_advanced: string;
  /** Since 7.0: a personal offer an admin made for this license. */
  offer_line: string;
  offer_button: string;
  offer_title: string;
  /** A top-up's invoice and its thanks (since 7.0, TASK-10.6). */
  topup_title: string;
  topup_description: string;
  topup_paid: string;
  offer_description: string;
  /** Since 7.0: promo codes, entered with the button or /promo <code>. */
  promo_button: string;
  promo_ask: string;
  promo_pick: string;
  promo_bad: string;
  promo_applied: string;
  promo_gift: string;
  price_promo: string;
  /**
   * Since 7.0: moving what this account paid in Stars from a server whose license.key was lost to the one just linked.
   * A source paid partly by card or by another account is `restore_mixed`, which only support moves.
   */
  restore_offer: string;
  restore_line: string;
  restore_mixed: string;
  restore_support: string;
  restore_button: string;
  restore_plans_button: string;
  restore_done: string;
  restore_expired: string;
  restore_limit: string;
  restore_busy: string;
};

const en: Texts = {
  about:
    "Allay is an AI helper for Minecraft servers: players ask in chat, and it answers with what it sees in the game.\n\nI take payments for it in Telegram Stars. Run /allay link on your server as an operator, or in your own world with the mod, and open the link it shows. A card works on that page without Telegram.",
  short_about: "Payments for Allay, the AI helper for Minecraft servers, in Telegram Stars.",
  command_status: "Your servers, their limits, and payment",
  command_start: "How to link a server",
  command_promo: "Enter a promo code",
  command_panel: "Open a server's panel",
  panel_links: "Your server's panel. Each link opens it once within 10 minutes:",
  panel_none: "The panel opens here for whoever paid for a server in Stars. An operator opens it in the game with /allay panel.",
  welcome:
    "Here you pay for Allay, the AI helper for Minecraft, with Telegram Stars.\n\nHow to start:\n1. Install Allay: the plugin on Paper or Spigot, or the mod on Fabric or NeoForge.\n\n2. In the game, run /allay link: as an operator, or in your own world.\n\n3. Open the link Allay shows: the pay page on allay.chat. Pay by card there, or pick Stars, and it brings you back here: pick a plan, pay, and Allay answers right away.\n\nThis bot only takes Stars. With your own AI key, Allay costs nothing.",
  download_button: "Download Allay",
  guide_button: "Setup guide",
  servers_button: "My servers",
  howto_button: "Link another server",
  back_button: "All servers",
  chatter: "I handle payments and servers here. To ask Allay something, write /ask in the game.",
  claimed: "Server {server} is linked to your Telegram account. Here you pay with Stars. For a card, go back to the page the link opened.",
  claim_failed: "This link has expired. Run /allay link on the server again.",
  plans: "Pick a plan. The same plan while it runs adds to it: the limit grows at once, and the end date moves. Another plan starts today, and what’s left of the current one comes along as a bonus.",
  more: "Need more than a year gives? Contact us: {contact}",
  plan: {
    week: "Week: 7 days, for a try or a small server",
    month: "Month: 30 days, renews by itself every month",
    year: "Year: 365 days for the price of 10 months, the whole year’s limit from day one, up to two months' worth in each 30 days",
    solo_week: "Solo week: 7 days for you alone, in your own game",
    solo_month: "Solo month: 30 days for you alone, renews by itself every month",
    solo_year: "Solo year: 365 days for you alone for the price of 10 months, the whole year’s limit from day one, up to two months' worth in each 30 days",
    advanced_month: "Advanced month: 30 days on a stronger model, renews by itself every month",
    advanced_year: "Advanced year: 365 days on a stronger model for the price of 10 months, the whole year’s limit from day one, up to two months' worth in each 30 days",
    solo_advanced_month: "Solo Advanced month: 30 days on a stronger model for you alone, renews by itself every month",
    solo_advanced_year: "Solo Advanced year: 365 days on a stronger model for you alone for the price of 10 months, the whole year’s limit from day one, up to two months' worth in each 30 days",
  },
  plan_button: "{plan} · {stars} ⭐",
  pay_button: "Pay {stars} ⭐",
  invoice_title: { week: "Allay for a week", month: "Allay for a month", year: "Allay for a year", solo_week: "Allay Solo for a week", solo_month: "Allay Solo for a month", solo_year: "Allay Solo for a year", advanced_month: "Allay Advanced for a month", advanced_year: "Allay Advanced for a year", solo_advanced_month: "Allay Solo Advanced, a month", solo_advanced_year: "Allay Solo Advanced, a year" },
  invoice_description: {
    week: "Allay answers your players' questions on server {server} for 7 days.",
    month: "Allay answers your players' questions on server {server}. Renews every 30 days. You can stop it any time.",
    year: "Allay answers your players' questions on server {server} for 365 days. The whole year’s limit is there from day one, up to two months' worth in each 30 days.",
    solo_week: "Allay answers your own questions in your game for 7 days.",
    solo_month: "Allay answers your own questions in your game. Renews every 30 days. You can stop it any time.",
    solo_year: "Allay answers your own questions in your game for 365 days. The whole year’s limit is there from day one, up to two months' worth in each 30 days.",
    advanced_month: "Allay answers your players' questions on server {server} on a stronger model. Renews every 30 days. You can stop it any time.",
    advanced_year: "Allay answers your players' questions on server {server} on a stronger model for 365 days. The whole year’s limit is there from day one, up to two months' worth in each 30 days.",
    solo_advanced_month: "Allay answers your own questions in your game on a stronger model. Renews every 30 days. You can stop it any time.",
    solo_advanced_year: "Allay answers your own questions in your game on a stronger model for 365 days. The whole year’s limit is there from day one, up to two months' worth in each 30 days.",
  },
  custom_server: "Allay answers your players' questions on server {server} for {days} days.",
  custom_solo: "Allay answers your own questions in your game for {days} days.",
  custom_renews: "Renews every 30 days. You can stop it any time.",
  invoice_ready: "Here’s your invoice:",
  paid: "Thank you! Allay is active on server {server} until {date}.",
  renewed: "Your subscription renewed: Allay is active on server {server} until {date}.",
  status_title: "Your servers. Tap one for details:",
  status_active: "Active until {date}",
  status_inactive: "Not paid",
  status_quota: "{percent}% of the limit used, refills {date}",
  status_quota_spent: "The limit is used up",
  status_renews: "Renews by itself",
  status_solo_bound: "Solo: answers one player, who has it now",
  status_solo_free: "Solo: the first player who asks takes it",
  release_button: "Hand to another player",
  released: "Done: the next player who asks on {server} takes it.",
  release_wait: "You can hand it to another player again on {date}.",
  stop_button: "Stop renewal",
  resume_button: "Resume renewal",
  renew_button: "Pay or extend",
  stopped: "Renewal stopped. Allay stays active until {date}.",
  resumed: "Renewal is back on.",
  not_yours: "This server is linked to another Telegram account.",
  unavailable: "This plan can’t be paid right now. Try again from /status.",
  refunded: "Refunded {stars} ⭐ for {server}.",
  revoked: "Your payments for {server} were refunded: {stars} ⭐ are back on your balance, and its Allay license is revoked. To use Allay there again, an operator deletes plugins/Allay/license.key and runs /allay link.",
  taken: "Server {server} is now linked to another Telegram account: someone opened a newer link from /allay link. Nothing renews for it on your account any more.",
  taken_paid: "Server {server} is now linked to another Telegram account: someone opened a newer link from /allay link. What you paid keeps Allay active there until {date}, and nothing renews for it on your account any more.",
  taken_payer: "Another Telegram account paid for server {server} and is now its payer. Nothing renews for it on your account.",
  paid_elsewhere: "Another Telegram account pays for this server in Stars, so only that account can pay for it now.",
  handover_view: "{server} is managed in this bot by another Telegram account, which pays for it in Stars. You can ask that account for control of the server in the bot: you get it when they agree, or on {date} if they don’t answer. What they paid keeps working until its end, their subscription stays theirs, and Allay keeps working on the server either way.",
  handover_ask_button: "🤝 Ask for control in the bot",
  handover_asked: "Request sent. You get control of {server} in the bot when the payer agrees, or on {date} if they don’t answer.",
  handover_later: "This server has had enough requests today. Try again tomorrow.",
  handover_request: "Someone opened a link from /allay link for {server} with another Telegram account and asks for control of the server in this bot. If you agree, they manage it here: what you paid keeps Allay active there until {date}, and your subscription stops renewing. Allay keeps working on the server either way. Without an answer, control moves on {due}. Don’t know who asked? Keep control and have an operator run /allay link again: a new link replaces the old one.",
  handover_yes_button: "✅ Give control",
  handover_no_button: "✋ Keep control",
  handover_kept: "You keep control of {server} in the bot. If you don’t know who asked, have an operator run /allay link again: a new link replaces the old one.",
  handover_declined: "The payer kept control of {server} in the bot.",
  handover_given: "Done: {server} is managed in the bot by the other account now. What you paid keeps Allay active there until {date}, and nothing renews for it on your account any more.",
  handover_done: "You manage {server} in this bot now. What the previous payer paid keeps working until its end.",
  handover_gone: "This request is no longer open.",
  returned: "This server’s Allay license no longer works, so your {stars} ⭐ are back on your balance. To use Allay there, an operator runs /allay link again.",
  tier_basic: "Basic: quick answers for everyday play",
  tier_advanced: "Advanced: deeper thinking for hard questions",
  offer_line: "🎁 Personal offer: {tier}, {days} days — {stars} ⭐",
  offer_button: "🎁 Personal offer · {stars} ⭐",
  offer_title: "Allay: a personal offer",
  topup_title: "Allay: a top-up",
  topup_description: "More of the limit for {server}: spent after the plan’s own, for 365 days while a plan runs. It doesn’t extend the plan.",
  topup_paid: "Thank you! {server}’s limit grew by {percent} %. The top-up is spent after the plan’s limit, for 365 days while a plan runs.",
  offer_description: "A personal offer: Allay answers on server {server} for {days} days on {tier}.",
  promo_button: "🏷 Enter a promo code",
  promo_ask: "Send the promo code as a message.",
  promo_pick: "Which server is code {code} for?",
  promo_bad: "This code doesn’t work here: it’s unknown, used up, expired, or not for these plans.",
  promo_applied: "Code {code} is applied: the prices below include it, and it stays on every renewal in Stars.",
  promo_gift: "Code {code} added {days} days of Allay {tier} to {server}.",
  price_promo: "{stars} ⭐ instead of {old} ⭐",
  restore_offer: "Lost license.key on a server you paid for in Stars? Move what’s left of it to {server}. The old server’s key stops working then. If the old server still runs, copy its plugins/Allay/license.key to the new one instead: one license may serve several servers.",
  restore_line: "• {server}: paid until {date}",
  restore_mixed: "• {server}: paid until {date}, partly by card or from another account, so only support can move it",
  restore_support: "Support: {contact}",
  restore_button: "Move from {server}",
  restore_plans_button: "Pick a plan instead",
  restore_done: "Done: what you paid for {from} now runs on {server} until {date}, and Stars renewals come here. The old server’s key no longer works.",
  restore_expired: "This offer has expired. Run /allay link on the new server and open the link again.",
  restore_limit: "You’ve moved 3 servers in the last 30 days. To move another one, contact support.",
  restore_busy: "{server} renews by a subscription of its own, so nothing can move to it. Stop that renewal first.",
};

const ru: Texts = {
  about:
    "Allay — ИИ-помощник для серверов Minecraft: игроки спрашивают в чате, а он отвечает, видя, что происходит в игре.\n\nЯ принимаю оплату за него звёздами Telegram. Выполните /allay link на своём сервере от имени оператора или в своём мире с модом и откройте ссылку. Картой можно оплатить на той же странице, без Telegram.",
  short_about: "Оплата Allay, ИИ-помощника для серверов Minecraft, звёздами Telegram.",
  command_status: "Ваши серверы, их лимиты и оплата",
  command_start: "Как привязать сервер",
  command_promo: "Ввести промокод",
  command_panel: "Открыть панель сервера",
  panel_links: "Панель вашего сервера. Каждая ссылка открывает её один раз в течение 10 минут:",
  panel_none: "Здесь панель открывается тому, кто оплатил сервер звёздами. Оператор открывает её в игре командой /allay panel.",
  welcome:
    "Здесь оплачивают Allay — ИИ-помощника для Minecraft — звёздами Telegram.\n\nКак начать:\n1. Установите Allay: плагин на Paper или Spigot либо мод на Fabric или NeoForge.\n\n2. В игре выполните /allay link — от имени оператора или в своём мире.\n\n3. Откройте ссылку, которую покажет Allay, — страницу оплаты на allay.chat. Там можно оплатить картой или выбрать звёзды: тогда ссылка вернёт вас сюда. Выберите тариф, оплатите, и Allay сразу начнёт отвечать.\n\nЭтот бот принимает только звёзды. Со своим ключом ИИ Allay бесплатен.",
  download_button: "Скачать Allay",
  guide_button: "Инструкция",
  servers_button: "Мои серверы",
  howto_button: "Привязать ещё сервер",
  back_button: "Все серверы",
  chatter: "Здесь я занимаюсь оплатой и серверами. Чтобы спросить Allay, напишите /ask в игре.",
  claimed: "Сервер {server} привязан к вашему аккаунту Telegram. Здесь оплачивают звёздами, а картой — на странице, которую открыла ссылка.",
  claim_failed: "Ссылка устарела. Выполните /allay link на сервере ещё раз.",
  plans: "Выберите тариф. Тот же тариф во время действующего добавляется к нему: лимит растёт сразу, а срок сдвигается. Другой тариф начинается сегодня, а остаток текущего переходит в него бонусом.",
  more: "Нужно больше, чем даёт год? Напишите нам: {contact}",
  plan: {
    week: "Неделя — 7 дней, чтобы попробовать или для небольшого сервера",
    month: "Месяц — 30 дней, продлевается сам каждый месяц",
    year: "Год — 365 дней по цене 10 месяцев: весь годовой лимит сразу, до двух месячных за каждые 30 дней",
    solo_week: "Solo-неделя — 7 дней только для вас, в вашей собственной игре",
    solo_month: "Solo-месяц — 30 дней только для вас, продлевается сам каждый месяц",
    solo_year: "Solo-год — 365 дней только для вас по цене 10 месяцев: весь годовой лимит сразу, до двух месячных за каждые 30 дней",
    advanced_month: "Advanced на месяц — 30 дней на более сильной модели, продлевается сам каждый месяц",
    advanced_year: "Advanced на год — 365 дней на более сильной модели по цене 10 месяцев: весь годовой лимит сразу, до двух месячных за каждые 30 дней",
    solo_advanced_month: "Solo Advanced на месяц — 30 дней на более сильной модели только для вас, продлевается сам каждый месяц",
    solo_advanced_year: "Solo Advanced на год — 365 дней на более сильной модели только для вас по цене 10 месяцев: весь годовой лимит сразу, до двух месячных за каждые 30 дней",
  },
  plan_button: "{plan} · {stars} ⭐",
  pay_button: "Оплатить {stars} ⭐",
  invoice_title: { week: "Allay на неделю", month: "Allay на месяц", year: "Allay на год", solo_week: "Allay Solo на неделю", solo_month: "Allay Solo на месяц", solo_year: "Allay Solo на год", advanced_month: "Allay Advanced на месяц", advanced_year: "Allay Advanced на год", solo_advanced_month: "Allay Solo Advanced на месяц", solo_advanced_year: "Allay Solo Advanced на год" },
  invoice_description: {
    week: "Allay отвечает на вопросы игроков на сервере {server} 7 дней.",
    month: "Allay отвечает на вопросы игроков на сервере {server}. Продлевается каждые 30 дней, отключить можно в любой момент.",
    year: "Allay отвечает на вопросы игроков на сервере {server} 365 дней. Весь годовой лимит доступен сразу, до двух месячных за каждые 30 дней.",
    solo_week: "Allay отвечает на ваши вопросы в вашей игре 7 дней.",
    solo_month: "Allay отвечает на ваши вопросы в вашей игре. Продлевается каждые 30 дней, отключить можно в любой момент.",
    solo_year: "Allay отвечает на ваши вопросы в вашей игре 365 дней. Весь годовой лимит доступен сразу, до двух месячных за каждые 30 дней.",
    advanced_month: "Allay отвечает на вопросы игроков на сервере {server} на более сильной модели. Продлевается каждые 30 дней, отключить можно в любой момент.",
    advanced_year: "Allay отвечает на вопросы игроков на сервере {server} на более сильной модели 365 дней. Весь годовой лимит доступен сразу, до двух месячных за каждые 30 дней.",
    solo_advanced_month: "Allay отвечает на ваши вопросы в вашей игре на более сильной модели. Продлевается каждые 30 дней, отключить можно в любой момент.",
    solo_advanced_year: "Allay отвечает на ваши вопросы в вашей игре на более сильной модели 365 дней. Весь годовой лимит доступен сразу, до двух месячных за каждые 30 дней.",
  },
  custom_server: "Allay отвечает на вопросы игроков на сервере {server}. Срок — {days} дн.",
  custom_solo: "Allay отвечает на ваши вопросы в вашей игре. Срок — {days} дн.",
  custom_renews: "Продлевается каждые 30 дней, отключить можно в любой момент.",
  invoice_ready: "Ваш счёт:",
  paid: "Спасибо! Allay работает на сервере {server} до {date}.",
  renewed: "Подписка продлена: Allay работает на сервере {server} до {date}.",
  status_title: "Ваши серверы. Нажмите на сервер, чтобы открыть его:",
  status_active: "Работает до {date}",
  status_inactive: "Не оплачен",
  status_quota: "израсходовано {percent}% лимита, пополнение {date}",
  status_quota_spent: "Лимит исчерпан",
  status_renews: "Продлевается сам",
  status_solo_bound: "Solo: отвечает одному игроку, он уже выбран",
  status_solo_free: "Solo: достанется первому игроку, который спросит",
  release_button: "Передать другому игроку",
  released: "Готово: {server} достанется следующему игроку, который спросит.",
  release_wait: "Передать другому игроку снова можно {date}.",
  stop_button: "Отключить продление",
  resume_button: "Включить продление",
  renew_button: "Оплатить или продлить",
  stopped: "Продление отключено. Allay работает до {date}.",
  resumed: "Продление снова включено.",
  not_yours: "Этот сервер привязан к другому аккаунту Telegram.",
  unavailable: "Этот тариф сейчас нельзя оплатить. Попробуйте ещё раз из /status.",
  refunded: "Возвращено {stars} ⭐ за {server}.",
  revoked: "Платежи за {server} возвращены: {stars} ⭐ снова на вашем балансе, а лицензия Allay этого сервера аннулирована. Чтобы Allay снова работал там, оператор удаляет plugins/Allay/license.key и выполняет /allay link.",
  taken: "Сервер {server} теперь привязан к другому аккаунту Telegram: кто-то открыл более новую ссылку из /allay link. С вашего аккаунта за него больше ничего не продлевается.",
  taken_paid: "Сервер {server} теперь привязан к другому аккаунту Telegram: кто-то открыл более новую ссылку из /allay link. Оплаченное вами действует там до {date}, а с вашего аккаунта за него больше ничего не продлевается.",
  taken_payer: "За сервер {server} заплатил другой аккаунт Telegram, теперь он плательщик сервера. С вашего аккаунта за него ничего не продлевается.",
  paid_elsewhere: "За этот сервер платит звёздами другой аккаунт Telegram, поэтому сейчас оплатить его может только он.",
  handover_view: "Сервером {server} в этом боте управляет другой аккаунт Telegram, который оплачивает его звёздами. Можно попросить у него управление сервером в боте: оно перейдёт к вам, когда плательщик согласится, или {date}, если он не ответит. Оплаченное им действует до конца срока, подписка остаётся его, а Allay на сервере работает в любом случае.",
  handover_ask_button: "🤝 Попросить управление в боте",
  handover_asked: "Запрос отправлен. Управление сервером {server} в боте перейдёт к вам, когда плательщик согласится, или {date}, если он не ответит.",
  handover_later: "Для этого сервера на сегодня хватит запросов. Попробуйте завтра.",
  handover_request: "Кто-то открыл ссылку из /allay link для сервера {server} с другого аккаунта Telegram и просит управление сервером в этом боте. Если согласитесь, управлять им здесь будет он: оплаченное вами действует там до {date}, а подписка перестанет продлеваться. Allay на сервере работает в любом случае. Без ответа управление перейдёт {due}. Не знаете, кто просит? Оставьте управление себе и попросите оператора снова выполнить /allay link: новая ссылка заменит старую.",
  handover_yes_button: "✅ Отдать управление",
  handover_no_button: "✋ Оставить управление",
  handover_kept: "Управление сервером {server} в боте остаётся за вами. Если не знаете, кто просил, попросите оператора снова выполнить /allay link: новая ссылка заменит старую.",
  handover_declined: "Плательщик оставил управление сервером {server} в боте за собой.",
  handover_given: "Готово: сервером {server} в боте теперь управляет другой аккаунт. Оплаченное вами действует там до {date}, а с вашего аккаунта за него больше ничего не продлевается.",
  handover_done: "Теперь вы управляете сервером {server} в этом боте. Оплаченное прежним плательщиком действует до конца срока.",
  handover_gone: "Этот запрос уже закрыт.",
  returned: "Лицензия Allay этого сервера больше не действует, поэтому {stars} ⭐ вернулись на ваш баланс. Чтобы Allay заработал там, оператор снова выполняет /allay link.",
  tier_basic: "Basic — быстрые ответы на каждый день",
  tier_advanced: "Advanced — думает глубже над сложными вопросами",
  offer_line: "🎁 Персональное предложение: {tier}, {days} дн. — {stars} ⭐",
  offer_button: "🎁 Персональное предложение · {stars} ⭐",
  offer_title: "Allay: персональное предложение",
  topup_title: "Allay: пополнение",
  topup_description: "Больше лимита для {server}: тратится после лимита тарифа, 365 дней, пока тариф действует. Срок тарифа не продлевает.",
  topup_paid: "Спасибо! Лимит {server} вырос на {percent} %. Пополнение тратится после лимита тарифа, 365 дней, пока тариф действует.",
  offer_description: "Персональное предложение: Allay отвечает на сервере {server} {days} дн. на тарифе {tier}.",
  promo_button: "🏷 Ввести промокод",
  promo_ask: "Отправьте промокод сообщением.",
  promo_pick: "Для какого сервера код {code}?",
  promo_bad: "Этот код здесь не действует: он неизвестен, исчерпан, истёк или не подходит к этим тарифам.",
  promo_applied: "Код {code} применён: цены ниже уже со скидкой, и в звёздах она сохраняется при каждом продлении.",
  promo_gift: "Код {code} добавил серверу {server} {days} дн. Allay {tier}.",
  price_promo: "{stars} ⭐ вместо {old} ⭐",
  restore_offer: "Потеряли license.key на сервере, который оплачивали звёздами? Перенесите оплаченное на {server}. Ключ старого сервера после этого перестанет работать. Если старый сервер ещё работает, лучше скопируйте его plugins/Allay/license.key на новый: одна лицензия может обслуживать несколько серверов.",
  restore_line: "• {server}: оплачено до {date}",
  restore_mixed: "• {server}: оплачено до {date}, но частью картой или с другого аккаунта, поэтому перенести его может только поддержка",
  restore_support: "Поддержка: {contact}",
  restore_button: "Перенести с {server}",
  restore_plans_button: "Выбрать тариф",
  restore_done: "Готово: оплаченное за {from} теперь работает на {server} до {date}, продления звёздами приходят сюда же. Ключ старого сервера больше не действует.",
  restore_expired: "Предложение устарело. Выполните /allay link на новом сервере и откройте ссылку ещё раз.",
  restore_limit: "За последние 30 дней вы уже перенесли 3 сервера. Чтобы перенести ещё один, напишите в поддержку.",
  restore_busy: "Сервер {server} продлевает своя подписка, поэтому перенести на него ничего нельзя. Сначала остановите её продление.",
};

const es: Texts = {
  about:
    "Allay es un asistente de IA para servidores de Minecraft: los jugadores preguntan en el chat y responde con lo que ve en el juego.\n\nAquí se paga en Telegram Stars. Ejecuta /allay link en tu servidor como operador, o en tu propio mundo con el mod, y abre el enlace. Con tarjeta se paga en esa misma página, sin Telegram.",
  short_about: "Pagos de Allay, el asistente de IA para servidores de Minecraft, en Telegram Stars.",
  command_status: "Tus servidores, sus límites y el pago",
  command_start: "Cómo vincular un servidor",
  command_promo: "Introducir un código promocional",
  command_panel: "Abrir el panel de un servidor",
  panel_links: "El panel de tu servidor. Cada enlace lo abre una vez en los próximos 10 minutos:",
  panel_none: "Aquí el panel se abre para quien pagó un servidor con estrellas. Un operador lo abre en el juego con /allay panel.",
  welcome:
    "Aquí se paga Allay, el asistente de IA para Minecraft, con Telegram Stars.\n\nCómo empezar:\n1. Instala Allay: el plugin en Paper o Spigot, o el mod en Fabric o NeoForge.\n\n2. En el juego, ejecuta /allay link: como operador o en tu propio mundo.\n\n3. Abre el enlace que muestra Allay: la página de pago en allay.chat. Paga allí con tarjeta, o elige Stars y te trae de vuelta aquí: elige un plan, paga y Allay responde al momento.\n\nEste bot solo acepta Stars. Con tu propia clave de IA, Allay no cuesta nada.",
  download_button: "Descargar Allay",
  guide_button: "Guía de instalación",
  servers_button: "Mis servidores",
  howto_button: "Vincular otro servidor",
  back_button: "Todos los servidores",
  chatter: "Aquí me ocupo de los pagos y los servidores. Para preguntarle algo a Allay, escribe /ask en el juego.",
  claimed: "El servidor {server} está vinculado a tu cuenta de Telegram. Aquí se paga con Stars. Con tarjeta, en la página que abrió el enlace.",
  claim_failed: "Este enlace caducó. Vuelve a ejecutar /allay link en el servidor.",
  plans: "Elige un plan. El mismo plan mientras sigue activo se suma: el límite crece al momento y la fecha final se aplaza. Otro plan empieza hoy, y lo que queda del actual pasa a él como bonificación.",
  more: "¿Necesitas más de lo que da un año? Escríbenos: {contact}",
  plan: {
    week: "Semana: 7 días, para probar o para un servidor pequeño",
    month: "Mes: 30 días, se renueva solo cada mes",
    year: "Año: 365 días por el precio de 10 meses, todo el límite del año desde el primer día, hasta dos meses en cada 30 días",
    solo_week: "Semana Solo: 7 días solo para ti, en tu propio juego",
    solo_month: "Mes Solo: 30 días solo para ti, se renueva solo cada mes",
    solo_year: "Año Solo: 365 días solo para ti por el precio de 10 meses, todo el límite del año desde el primer día, hasta dos meses en cada 30 días",
    advanced_month: "Mes Advanced: 30 días con un modelo más potente, se renueva solo cada mes",
    advanced_year: "Año Advanced: 365 días con un modelo más potente por el precio de 10 meses, todo el límite del año desde el primer día, hasta dos meses en cada 30 días",
    solo_advanced_month: "Mes Solo Advanced: 30 días con un modelo más potente solo para ti, se renueva solo cada mes",
    solo_advanced_year: "Año Solo Advanced: 365 días con un modelo más potente solo para ti por el precio de 10 meses, todo el límite del año desde el primer día, hasta dos meses en cada 30 días",
  },
  plan_button: "{plan} · {stars} ⭐",
  pay_button: "Pagar {stars} ⭐",
  invoice_title: { week: "Allay por una semana", month: "Allay por un mes", year: "Allay por un año", solo_week: "Allay Solo por una semana", solo_month: "Allay Solo por un mes", solo_year: "Allay Solo por un año", advanced_month: "Allay Advanced por un mes", advanced_year: "Allay Advanced por un año", solo_advanced_month: "Allay Solo Advanced por un mes", solo_advanced_year: "Allay Solo Advanced por un año" },
  invoice_description: {
    week: "Allay responde a las preguntas de tus jugadores en el servidor {server} durante 7 días.",
    month: "Allay responde a las preguntas de tus jugadores en el servidor {server}. Se renueva cada 30 días. Puedes detenerlo cuando quieras.",
    year: "Allay responde a las preguntas de tus jugadores en el servidor {server} durante 365 días. Todo el límite del año está ahí desde el primer día, hasta dos meses en cada 30 días.",
    solo_week: "Allay responde a tus preguntas en tu juego durante 7 días.",
    solo_month: "Allay responde a tus preguntas en tu juego. Se renueva cada 30 días. Puedes detenerlo cuando quieras.",
    solo_year: "Allay responde a tus preguntas en tu juego durante 365 días. Todo el límite del año está ahí desde el primer día, hasta dos meses en cada 30 días.",
    advanced_month: "Allay responde a las preguntas de tus jugadores en el servidor {server} con un modelo más potente. Se renueva cada 30 días. Puedes detenerlo cuando quieras.",
    advanced_year: "Allay responde a las preguntas de tus jugadores en el servidor {server} con un modelo más potente durante 365 días. Todo el límite del año está ahí desde el primer día, hasta dos meses en cada 30 días.",
    solo_advanced_month: "Allay responde a tus preguntas en tu juego con un modelo más potente. Se renueva cada 30 días. Puedes detenerlo cuando quieras.",
    solo_advanced_year: "Allay responde a tus preguntas en tu juego con un modelo más potente durante 365 días. Todo el límite del año está ahí desde el primer día, hasta dos meses en cada 30 días.",
  },
  custom_server: "Allay responde a las preguntas de tus jugadores en el servidor {server} durante {days} días.",
  custom_solo: "Allay responde a tus preguntas en tu juego durante {days} días.",
  custom_renews: "Se renueva cada 30 días. Puedes detenerlo cuando quieras.",
  invoice_ready: "Aquí tienes tu factura:",
  paid: "¡Gracias! Allay está activo en el servidor {server} hasta el {date}.",
  renewed: "Tu suscripción se renovó: Allay está activo en el servidor {server} hasta el {date}.",
  status_title: "Tus servidores. Toca uno para ver los detalles:",
  status_active: "Activo hasta el {date}",
  status_inactive: "Sin pagar",
  status_quota: "{percent}% del límite usado, se recarga el {date}",
  status_quota_spent: "El límite está agotado",
  status_renews: "Se renueva solo",
  status_solo_bound: "Solo: responde a un jugador, que ya lo tiene",
  status_solo_free: "Solo: será del primer jugador que pregunte",
  release_button: "Pasar a otro jugador",
  released: "Listo: {server} será del próximo jugador que pregunte.",
  release_wait: "Podrás pasarlo a otro jugador otra vez el {date}.",
  stop_button: "Detener la renovación",
  resume_button: "Reanudar la renovación",
  renew_button: "Pagar o ampliar",
  stopped: "Renovación detenida. Allay sigue activo hasta el {date}.",
  resumed: "La renovación vuelve a estar activa.",
  not_yours: "Este servidor está vinculado a otra cuenta de Telegram.",
  unavailable: "Ahora no se puede pagar este plan. Inténtalo otra vez desde /status.",
  refunded: "Se devolvieron {stars} ⭐ por {server}.",
  revoked: "Te devolvimos los pagos de {server}: {stars} ⭐ vuelven a tu saldo y su licencia de Allay queda revocada. Para usar Allay allí otra vez, un operador borra plugins/Allay/license.key y ejecuta /allay link.",
  taken: "El servidor {server} ahora está vinculado a otra cuenta de Telegram: alguien abrió un enlace más reciente de /allay link. Ya no se renueva nada para él en tu cuenta.",
  taken_paid: "El servidor {server} ahora está vinculado a otra cuenta de Telegram: alguien abrió un enlace más reciente de /allay link. Lo que pagaste mantiene Allay activo allí hasta el {date}, y ya no se renueva nada para él en tu cuenta.",
  taken_payer: "Otra cuenta de Telegram pagó el servidor {server} y ahora es quien lo paga. En tu cuenta no se renueva nada para él.",
  paid_elsewhere: "Otra cuenta de Telegram paga este servidor con Stars, así que ahora solo esa cuenta puede pagarlo.",
  handover_view: "El servidor {server} lo gestiona en este bot otra cuenta de Telegram, que lo paga con Stars. Puedes pedirle el control del servidor en el bot: será tuyo cuando acepte, o el {date} si no responde. Lo que pagó sigue funcionando hasta su final, su suscripción sigue siendo suya y Allay sigue funcionando en el servidor en cualquier caso.",
  handover_ask_button: "🤝 Pedir el control en el bot",
  handover_asked: "Solicitud enviada. El control de {server} en el bot será tuyo cuando quien paga acepte, o el {date} si no responde.",
  handover_later: "Este servidor ya tuvo bastantes solicitudes hoy. Inténtalo mañana.",
  handover_request: "Alguien abrió un enlace de /allay link para {server} con otra cuenta de Telegram y te pide el control del servidor en este bot. Si aceptas, esa cuenta lo gestionará aquí: lo que pagaste mantiene Allay activo allí hasta el {date}, y tu suscripción deja de renovarse. Allay sigue funcionando en el servidor en cualquier caso. Sin respuesta, el control pasa el {due}. ¿No sabes quién lo pide? Conserva el control y pide a un operador que vuelva a ejecutar /allay link: el enlace nuevo reemplaza al anterior.",
  handover_yes_button: "✅ Ceder el control",
  handover_no_button: "✋ Conservar el control",
  handover_kept: "Sigues gestionando {server} en el bot. Si no sabes quién lo pidió, pide a un operador que vuelva a ejecutar /allay link: el enlace nuevo reemplaza al anterior.",
  handover_declined: "Quien paga conservó el control de {server} en el bot.",
  handover_given: "Listo: ahora {server} lo gestiona en el bot la otra cuenta. Lo que pagaste mantiene Allay activo allí hasta el {date}, y ya no se renueva nada para él en tu cuenta.",
  handover_done: "Ahora gestionas {server} en este bot. Lo que pagó la cuenta anterior sigue funcionando hasta su final.",
  handover_gone: "Esta solicitud ya no está abierta.",
  returned: "La licencia de Allay de este servidor ya no funciona, así que tus {stars} ⭐ vuelven a tu saldo. Para usar Allay allí, un operador ejecuta /allay link otra vez.",
  tier_basic: "Basic: respuestas rápidas para el día a día",
  tier_advanced: "Advanced: piensa más a fondo en las preguntas difíciles",
  offer_line: "🎁 Oferta personal: {tier}, {days} días: {stars} ⭐",
  offer_button: "🎁 Oferta personal · {stars} ⭐",
  offer_title: "Allay: una oferta personal",
  topup_title: "Allay: una recarga",
  topup_description: "Más límite para {server}: se gasta después del límite del plan, durante 365 días mientras haya un plan. No alarga el plan.",
  topup_paid: "¡Gracias! El límite de {server} creció un {percent} %. La recarga se gasta después del límite del plan, durante 365 días mientras haya un plan.",
  offer_description: "Una oferta personal: Allay responde en el servidor {server} durante {days} días con {tier}.",
  promo_button: "🏷 Introducir un código",
  promo_ask: "Envía el código promocional en un mensaje.",
  promo_pick: "¿Para qué servidor es el código {code}?",
  promo_bad: "Este código no sirve aquí: es desconocido, se agotó, caducó o no es para estos planes.",
  promo_applied: "El código {code} está aplicado: los precios de abajo ya lo incluyen, y en Stars se mantiene en cada renovación.",
  promo_gift: "El código {code} añadió {days} días de Allay {tier} a {server}.",
  price_promo: "{stars} ⭐ en vez de {old} ⭐",
  restore_offer: "¿Perdiste license.key en un servidor que pagaste con Stars? Pasa lo pagado a {server}. Después, la clave del servidor antiguo deja de funcionar. Si el servidor antiguo sigue en marcha, mejor copia su plugins/Allay/license.key al nuevo: una licencia puede servir a varios servidores.",
  restore_line: "• {server}: pagado hasta el {date}",
  restore_mixed: "• {server}: pagado hasta el {date}, en parte con tarjeta o desde otra cuenta, así que solo soporte puede pasarlo",
  restore_support: "Soporte: {contact}",
  restore_button: "Pasar desde {server}",
  restore_plans_button: "Elegir un plan",
  restore_done: "Listo: lo pagado por {from} ahora funciona en {server} hasta el {date}, y las renovaciones con Stars llegan aquí. La clave del servidor antiguo ya no funciona.",
  restore_expired: "Esta oferta caducó. Ejecuta /allay link en el servidor nuevo y abre el enlace otra vez.",
  restore_limit: "Ya pasaste 3 servidores en los últimos 30 días. Para pasar otro, escribe a soporte.",
  restore_busy: "{server} se renueva con su propia suscripción, así que no se le puede pasar nada. Primero detén esa renovación.",
};

const pt: Texts = {
  about:
    "Allay é um assistente de IA para servidores de Minecraft: os jogadores perguntam no chat, e ele responde com o que vê no jogo.\n\nAqui você paga com Telegram Stars. Execute /allay link no seu servidor como operador, ou no seu próprio mundo com o mod, e abra o link. Com cartão, pague nessa mesma página, sem Telegram.",
  short_about: "Pagamentos do Allay, o assistente de IA para servidores de Minecraft, em Telegram Stars.",
  command_status: "Seus servidores, os limites e o pagamento",
  command_start: "Como vincular um servidor",
  command_promo: "Inserir um cupom",
  command_panel: "Abrir o painel de um servidor",
  panel_links: "O painel do seu servidor. Cada link o abre uma vez nos próximos 10 minutos:",
  panel_none: "Aqui o painel abre para quem pagou um servidor com estrelas. Um operador o abre no jogo com /allay panel.",
  welcome:
    "Aqui você paga o Allay, o assistente de IA para Minecraft, com Telegram Stars.\n\nComo começar:\n1. Instale o Allay: o plugin no Paper ou Spigot, ou o mod no Fabric ou NeoForge.\n\n2. No jogo, execute /allay link: como operador ou no seu próprio mundo.\n\n3. Abra o link que o Allay mostrar: a página de pagamento no allay.chat. Pague lá com cartão, ou escolha Stars e ele traz você de volta aqui: escolha um plano, pague e o Allay responde na hora.\n\nEste bot só aceita Stars. Com a sua própria chave de IA, o Allay não custa nada.",
  download_button: "Baixar o Allay",
  guide_button: "Guia de instalação",
  servers_button: "Meus servidores",
  howto_button: "Vincular outro servidor",
  back_button: "Todos os servidores",
  chatter: "Aqui eu cuido dos pagamentos e dos servidores. Para perguntar algo ao Allay, escreva /ask no jogo.",
  claimed: "O servidor {server} está vinculado à sua conta do Telegram. Aqui você paga com Stars. Com cartão, na página que o link abriu.",
  claim_failed: "Este link expirou. Execute /allay link no servidor de novo.",
  plans: "Escolha um plano. O mesmo plano ainda ativo se soma a ele: o limite cresce na hora e a data final avança. Outro plano começa hoje, e o que sobra do atual vem junto como bônus.",
  more: "Precisa de mais do que um ano oferece? Fale conosco: {contact}",
  plan: {
    week: "Semana: 7 dias, para testar ou para um servidor pequeno",
    month: "Mês: 30 dias, renova sozinho todo mês",
    year: "Ano: 365 dias pelo preço de 10 meses, todo o limite do ano desde o primeiro dia, até dois meses a cada 30 dias",
    solo_week: "Semana Solo: 7 dias só para você, no seu próprio jogo",
    solo_month: "Mês Solo: 30 dias só para você, renova sozinho todo mês",
    solo_year: "Ano Solo: 365 dias só para você pelo preço de 10 meses, todo o limite do ano desde o primeiro dia, até dois meses a cada 30 dias",
    advanced_month: "Mês Advanced: 30 dias com um modelo mais forte, renova sozinho todo mês",
    advanced_year: "Ano Advanced: 365 dias com um modelo mais forte pelo preço de 10 meses, todo o limite do ano desde o primeiro dia, até dois meses a cada 30 dias",
    solo_advanced_month: "Mês Solo Advanced: 30 dias com um modelo mais forte só para você, renova sozinho todo mês",
    solo_advanced_year: "Ano Solo Advanced: 365 dias com um modelo mais forte só para você pelo preço de 10 meses, todo o limite do ano desde o primeiro dia, até dois meses a cada 30 dias",
  },
  plan_button: "{plan} · {stars} ⭐",
  pay_button: "Pagar {stars} ⭐",
  invoice_title: { week: "Allay por uma semana", month: "Allay por um mês", year: "Allay por um ano", solo_week: "Allay Solo por uma semana", solo_month: "Allay Solo por um mês", solo_year: "Allay Solo por um ano", advanced_month: "Allay Advanced por um mês", advanced_year: "Allay Advanced por um ano", solo_advanced_month: "Allay Solo Advanced por um mês", solo_advanced_year: "Allay Solo Advanced por um ano" },
  invoice_description: {
    week: "O Allay responde às perguntas dos seus jogadores no servidor {server} por 7 dias.",
    month: "O Allay responde às perguntas dos seus jogadores no servidor {server}. Renova a cada 30 dias. Você pode parar quando quiser.",
    year: "O Allay responde às perguntas dos seus jogadores no servidor {server} por 365 dias. Todo o limite do ano está lá desde o primeiro dia, até dois meses a cada 30 dias.",
    solo_week: "O Allay responde às suas perguntas no seu jogo por 7 dias.",
    solo_month: "O Allay responde às suas perguntas no seu jogo. Renova a cada 30 dias. Você pode parar quando quiser.",
    solo_year: "O Allay responde às suas perguntas no seu jogo por 365 dias. Todo o limite do ano está lá desde o primeiro dia, até dois meses a cada 30 dias.",
    advanced_month: "O Allay responde às perguntas dos seus jogadores no servidor {server} com um modelo mais forte. Renova a cada 30 dias. Você pode parar quando quiser.",
    advanced_year: "O Allay responde às perguntas dos seus jogadores no servidor {server} com um modelo mais forte por 365 dias. Todo o limite do ano está lá desde o primeiro dia, até dois meses a cada 30 dias.",
    solo_advanced_month: "O Allay responde às suas perguntas no seu jogo com um modelo mais forte. Renova a cada 30 dias. Você pode parar quando quiser.",
    solo_advanced_year: "O Allay responde às suas perguntas no seu jogo com um modelo mais forte por 365 dias. Todo o limite do ano está lá desde o primeiro dia, até dois meses a cada 30 dias.",
  },
  custom_server: "O Allay responde às perguntas dos seus jogadores no servidor {server} por {days} dias.",
  custom_solo: "O Allay responde às suas perguntas no seu jogo por {days} dias.",
  custom_renews: "Renova a cada 30 dias. Você pode parar quando quiser.",
  invoice_ready: "Aqui está a sua fatura:",
  paid: "Obrigado! O Allay está ativo no servidor {server} até {date}.",
  renewed: "Sua assinatura foi renovada: o Allay está ativo no servidor {server} até {date}.",
  status_title: "Seus servidores. Toque em um para ver os detalhes:",
  status_active: "Ativo até {date}",
  status_inactive: "Não pago",
  status_quota: "{percent}% do limite usado, recarrega em {date}",
  status_quota_spent: "O limite acabou",
  status_renews: "Renova sozinho",
  status_solo_bound: "Solo: responde a um jogador, que já o tem",
  status_solo_free: "Solo: fica com o primeiro jogador que perguntar",
  release_button: "Passar para outro jogador",
  released: "Pronto: {server} fica com o próximo jogador que perguntar.",
  release_wait: "Você pode passar para outro jogador de novo em {date}.",
  stop_button: "Parar a renovação",
  resume_button: "Retomar a renovação",
  renew_button: "Pagar ou estender",
  stopped: "Renovação parada. O Allay continua ativo até {date}.",
  resumed: "A renovação voltou a funcionar.",
  not_yours: "Este servidor está vinculado a outra conta do Telegram.",
  unavailable: "Não dá para pagar este plano agora. Tente de novo pelo /status.",
  refunded: "Foram devolvidas {stars} ⭐ por {server}.",
  revoked: "Os pagamentos de {server} foram devolvidos: {stars} ⭐ voltaram para o seu saldo, e a licença do Allay desse servidor foi revogada. Para usar o Allay lá de novo, um operador apaga plugins/Allay/license.key e executa /allay link.",
  taken: "O servidor {server} agora está vinculado a outra conta do Telegram: alguém abriu um link mais recente do /allay link. Nada mais se renova para ele na sua conta.",
  taken_paid: "O servidor {server} agora está vinculado a outra conta do Telegram: alguém abriu um link mais recente do /allay link. O que você pagou mantém o Allay ativo lá até {date}, e nada mais se renova para ele na sua conta.",
  taken_payer: "Outra conta do Telegram pagou o servidor {server} e agora é quem paga por ele. Nada se renova para ele na sua conta.",
  paid_elsewhere: "Outra conta do Telegram paga este servidor com Stars, então agora só ela pode pagar por ele.",
  handover_view: "O servidor {server} é gerenciado neste bot por outra conta do Telegram, que paga por ele com Stars. Você pode pedir a essa conta o controle do servidor no bot: ele vira seu quando ela aceitar, ou em {date} se ela não responder. O que ela pagou continua valendo até o fim, a assinatura continua sendo dela, e o Allay segue funcionando no servidor de qualquer forma.",
  handover_ask_button: "🤝 Pedir o controle no bot",
  handover_asked: "Pedido enviado. O controle de {server} no bot vira seu quando quem paga aceitar, ou em {date} se não houver resposta.",
  handover_later: "Este servidor já recebeu pedidos demais hoje. Tente amanhã.",
  handover_request: "Alguém abriu um link do /allay link para {server} com outra conta do Telegram e pede o controle do servidor neste bot. Se você aceitar, essa conta passa a gerenciá-lo aqui: o que você pagou mantém o Allay ativo lá até {date}, e sua assinatura deixa de renovar. O Allay segue funcionando no servidor de qualquer forma. Sem resposta, o controle passa em {due}. Não sabe quem pediu? Mantenha o controle e peça a um operador que rode /allay link de novo: o link novo substitui o antigo.",
  handover_yes_button: "✅ Passar o controle",
  handover_no_button: "✋ Manter o controle",
  handover_kept: "Você continua gerenciando {server} no bot. Se não sabe quem pediu, peça a um operador que rode /allay link de novo: o link novo substitui o antigo.",
  handover_declined: "Quem paga manteve o controle de {server} no bot.",
  handover_given: "Pronto: agora {server} é gerenciado no bot pela outra conta. O que você pagou mantém o Allay ativo lá até {date}, e nada mais se renova para ele na sua conta.",
  handover_done: "Agora você gerencia {server} neste bot. O que a conta anterior pagou continua valendo até o fim.",
  handover_gone: "Este pedido não está mais aberto.",
  returned: "A licença do Allay deste servidor não funciona mais, então suas {stars} ⭐ voltaram para o seu saldo. Para usar o Allay lá, um operador executa /allay link de novo.",
  tier_basic: "Basic: respostas rápidas para o dia a dia",
  tier_advanced: "Advanced: pensa mais a fundo nas perguntas difíceis",
  offer_line: "🎁 Oferta pessoal: {tier}, {days} dias: {stars} ⭐",
  offer_button: "🎁 Oferta pessoal · {stars} ⭐",
  offer_title: "Allay: uma oferta pessoal",
  topup_title: "Allay: uma recarga",
  topup_description: "Mais limite para {server}: é gasto depois do limite do plano, por 365 dias enquanto houver um plano. Não estende o plano.",
  topup_paid: "Obrigado! O limite de {server} cresceu {percent} %. A recarga é gasta depois do limite do plano, por 365 dias enquanto houver um plano.",
  offer_description: "Uma oferta pessoal: o Allay responde no servidor {server} por {days} dias com {tier}.",
  promo_button: "🏷 Inserir um cupom",
  promo_ask: "Envie o cupom em uma mensagem.",
  promo_pick: "Para qual servidor é o cupom {code}?",
  promo_bad: "Este cupom não vale aqui: é desconhecido, esgotou, expirou ou não é para estes planos.",
  promo_applied: "O cupom {code} foi aplicado: os preços abaixo já o incluem, e em Stars ele continua em cada renovação.",
  promo_gift: "O cupom {code} adicionou {days} dias de Allay {tier} a {server}.",
  price_promo: "{stars} ⭐ em vez de {old} ⭐",
  restore_offer: "Perdeu o license.key de um servidor que você pagou com Stars? Passe o que foi pago para {server}. Depois disso, a chave do servidor antigo para de funcionar. Se o servidor antigo ainda roda, copie o plugins/Allay/license.key dele para o novo: uma licença pode atender vários servidores.",
  restore_line: "• {server}: pago até {date}",
  restore_mixed: "• {server}: pago até {date}, em parte com cartão ou por outra conta, então só o suporte pode passá-lo",
  restore_support: "Suporte: {contact}",
  restore_button: "Passar de {server}",
  restore_plans_button: "Escolher um plano",
  restore_done: "Pronto: o que você pagou por {from} agora vale em {server} até {date}, e as renovações em Stars chegam aqui. A chave do servidor antigo não funciona mais.",
  restore_expired: "Esta oferta expirou. Execute /allay link no servidor novo e abra o link de novo.",
  restore_limit: "Você já passou 3 servidores nos últimos 30 dias. Para passar outro, fale com o suporte.",
  restore_busy: "{server} é renovado por uma assinatura própria, então nada pode passar para ele. Primeiro pare essa renovação.",
};

const de: Texts = {
  about:
    "Allay ist ein KI-Helfer für Minecraft-Server: Spieler fragen im Chat, und er antwortet mit dem, was er im Spiel sieht.\n\nHier bezahlst du ihn mit Telegram Stars. Führ /allay link als Operator auf deinem Server oder mit dem Mod in deiner eigenen Welt aus und öffne den Link. Mit Karte zahlst du auf derselben Seite, ohne Telegram.",
  short_about: "Zahlungen für Allay, den KI-Helfer für Minecraft-Server, in Telegram Stars.",
  command_status: "Deine Server, ihre Limits und Bezahlen",
  command_start: "Wie du einen Server verknüpfst",
  command_promo: "Gutscheincode eingeben",
  command_panel: "Das Panel eines Servers öffnen",
  panel_links: "Das Panel deines Servers. Jeder Link öffnet es einmal innerhalb von 10 Minuten:",
  panel_none: "Hier öffnet sich das Panel für alle, die einen Server mit Sternen bezahlt haben. Ein Operator öffnet es im Spiel mit /allay panel.",
  welcome:
    "Hier bezahlst du Allay, den KI-Helfer für Minecraft, mit Telegram Stars.\n\nSo fängst du an:\n1. Installier Allay: das Plugin auf Paper oder Spigot oder den Mod auf Fabric oder NeoForge.\n\n2. Führ im Spiel /allay link aus – als Operator oder in deiner eigenen Welt.\n\n3. Öffne den Link, den Allay zeigt: die Bezahlseite auf allay.chat. Zahl dort mit Karte, oder wähl Stars, dann bringt er dich hierher zurück: Tarif wählen, bezahlen, und Allay antwortet sofort.\n\nDieser Bot nimmt nur Stars. Mit deinem eigenen KI-Schlüssel kostet Allay nichts.",
  download_button: "Allay herunterladen",
  guide_button: "Anleitung",
  servers_button: "Meine Server",
  howto_button: "Weiteren Server verknüpfen",
  back_button: "Alle Server",
  chatter: "Hier kümmere ich mich um Zahlungen und Server. Um Allay etwas zu fragen, schreib im Spiel /ask.",
  claimed: "Server {server} ist mit deinem Telegram-Konto verknüpft. Hier zahlst du mit Stars, mit Karte auf der Seite, die der Link geöffnet hat.",
  claim_failed: "Dieser Link ist abgelaufen. Führ /allay link auf dem Server noch einmal aus.",
  plans: "Wähl einen Tarif. Derselbe Tarif kommt obendrauf, solange er läuft: Das Limit wächst sofort, und das Enddatum rückt nach hinten. Ein anderer Tarif beginnt heute, und was vom jetzigen übrig ist, kommt als Bonus mit.",
  more: "Brauchst du mehr, als ein Jahr bietet? Schreib uns: {contact}",
  plan: {
    week: "Woche: 7 Tage, zum Ausprobieren oder für einen kleinen Server",
    month: "Monat: 30 Tage, verlängert sich jeden Monat von selbst",
    year: "Jahr: 365 Tage zum Preis von 10 Monaten, das ganze Jahreslimit ab dem ersten Tag, bis zu zwei Monate je 30 Tage",
    solo_week: "Solo-Woche: 7 Tage nur für dich, in deinem eigenen Spiel",
    solo_month: "Solo-Monat: 30 Tage nur für dich, verlängert sich jeden Monat von selbst",
    solo_year: "Solo-Jahr: 365 Tage nur für dich zum Preis von 10 Monaten, das ganze Jahreslimit ab dem ersten Tag, bis zu zwei Monate je 30 Tage",
    advanced_month: "Advanced-Monat: 30 Tage mit einem stärkeren Modell, verlängert sich jeden Monat von selbst",
    advanced_year: "Advanced-Jahr: 365 Tage mit einem stärkeren Modell zum Preis von 10 Monaten, das ganze Jahreslimit ab dem ersten Tag, bis zu zwei Monate je 30 Tage",
    solo_advanced_month: "Solo-Advanced-Monat: 30 Tage mit einem stärkeren Modell nur für dich, verlängert sich jeden Monat von selbst",
    solo_advanced_year: "Solo-Advanced-Jahr: 365 Tage mit einem stärkeren Modell nur für dich zum Preis von 10 Monaten, das ganze Jahreslimit ab dem ersten Tag, bis zu zwei Monate je 30 Tage",
  },
  plan_button: "{plan} · {stars} ⭐",
  pay_button: "{stars} ⭐ bezahlen",
  invoice_title: { week: "Allay für eine Woche", month: "Allay für einen Monat", year: "Allay für ein Jahr", solo_week: "Allay Solo für eine Woche", solo_month: "Allay Solo für einen Monat", solo_year: "Allay Solo für ein Jahr", advanced_month: "Allay Advanced für einen Monat", advanced_year: "Allay Advanced für ein Jahr", solo_advanced_month: "Allay Solo Advanced: ein Monat", solo_advanced_year: "Allay Solo Advanced: ein Jahr" },
  invoice_description: {
    week: "Allay beantwortet 7 Tage lang die Fragen deiner Spieler auf Server {server}.",
    month: "Allay beantwortet die Fragen deiner Spieler auf Server {server}. Verlängert sich alle 30 Tage, du kannst es jederzeit stoppen.",
    year: "Allay beantwortet 365 Tage lang die Fragen deiner Spieler auf Server {server}. Das ganze Jahreslimit steht ab dem ersten Tag bereit, bis zu zwei Monate je 30 Tage.",
    solo_week: "Allay beantwortet 7 Tage lang deine Fragen in deinem Spiel.",
    solo_month: "Allay beantwortet deine Fragen in deinem Spiel. Verlängert sich alle 30 Tage, du kannst es jederzeit stoppen.",
    solo_year: "Allay beantwortet 365 Tage lang deine Fragen in deinem Spiel. Das ganze Jahreslimit steht ab dem ersten Tag bereit, bis zu zwei Monate je 30 Tage.",
    advanced_month: "Allay beantwortet die Fragen deiner Spieler auf Server {server} mit einem stärkeren Modell. Verlängert sich alle 30 Tage, du kannst es jederzeit stoppen.",
    advanced_year: "Allay beantwortet 365 Tage lang die Fragen deiner Spieler auf Server {server} mit einem stärkeren Modell. Das ganze Jahreslimit steht ab dem ersten Tag bereit, bis zu zwei Monate je 30 Tage.",
    solo_advanced_month: "Allay beantwortet deine Fragen in deinem Spiel mit einem stärkeren Modell. Verlängert sich alle 30 Tage, du kannst es jederzeit stoppen.",
    solo_advanced_year: "Allay beantwortet 365 Tage lang deine Fragen in deinem Spiel mit einem stärkeren Modell. Das ganze Jahreslimit steht ab dem ersten Tag bereit, bis zu zwei Monate je 30 Tage.",
  },
  custom_server: "Allay beantwortet {days} Tage lang die Fragen deiner Spieler auf Server {server}.",
  custom_solo: "Allay beantwortet {days} Tage lang deine Fragen in deinem Spiel.",
  custom_renews: "Verlängert sich alle 30 Tage, du kannst es jederzeit stoppen.",
  invoice_ready: "Hier ist deine Rechnung:",
  paid: "Danke! Allay läuft auf Server {server} bis zum {date}.",
  renewed: "Dein Abo wurde verlängert: Allay läuft auf Server {server} bis zum {date}.",
  status_title: "Deine Server. Tipp auf einen für Details:",
  status_active: "Aktiv bis {date}",
  status_inactive: "Nicht bezahlt",
  status_quota: "{percent} % des Limits verbraucht, füllt sich am {date} auf",
  status_quota_spent: "Das Limit ist aufgebraucht",
  status_renews: "Verlängert sich von selbst",
  status_solo_bound: "Solo: antwortet einem Spieler, der es schon hat",
  status_solo_free: "Solo: gehört dem ersten Spieler, der fragt",
  release_button: "An anderen Spieler geben",
  released: "Erledigt: {server} gehört dem nächsten Spieler, der fragt.",
  release_wait: "An einen anderen Spieler geben kannst du es wieder am {date}.",
  stop_button: "Verlängerung stoppen",
  resume_button: "Verlängerung fortsetzen",
  renew_button: "Bezahlen oder verlängern",
  stopped: "Verlängerung gestoppt. Allay läuft noch bis zum {date}.",
  resumed: "Die Verlängerung ist wieder an.",
  not_yours: "Dieser Server ist mit einem anderen Telegram-Konto verknüpft.",
  unavailable: "Dieser Tarif lässt sich gerade nicht bezahlen. Versuch es über /status noch einmal.",
  refunded: "{stars} ⭐ für {server} zurückerstattet.",
  revoked: "Deine Zahlungen für {server} sind zurückerstattet: {stars} ⭐ liegen wieder auf deinem Guthaben, und die Allay-Lizenz des Servers ist widerrufen. Damit Allay dort wieder läuft, löscht ein Operator plugins/Allay/license.key und führt /allay link aus.",
  taken: "Server {server} ist jetzt mit einem anderen Telegram-Konto verknüpft: Jemand hat einen neueren Link aus /allay link geöffnet. Auf deinem Konto verlängert sich dafür nichts mehr.",
  taken_paid: "Server {server} ist jetzt mit einem anderen Telegram-Konto verknüpft: Jemand hat einen neueren Link aus /allay link geöffnet. Was du bezahlt hast, hält Allay dort bis {date} aktiv, und auf deinem Konto verlängert sich dafür nichts mehr.",
  taken_payer: "Ein anderes Telegram-Konto hat für Server {server} bezahlt und ist jetzt sein Zahler. Auf deinem Konto verlängert sich dafür nichts.",
  paid_elsewhere: "Ein anderes Telegram-Konto bezahlt diesen Server mit Stars, deshalb kann gerade nur dieses Konto zahlen.",
  handover_view: "Server {server} wird in diesem Bot von einem anderen Telegram-Konto verwaltet, das ihn mit Stars bezahlt. Du kannst dieses Konto um die Verwaltung des Servers im Bot bitten: Du bekommst sie, sobald es zustimmt, oder am {date}, wenn es nicht antwortet. Was es bezahlt hat, gilt bis zum Ende, sein Abo bleibt seins, und Allay läuft auf dem Server so oder so weiter.",
  handover_ask_button: "🤝 Um Verwaltung im Bot bitten",
  handover_asked: "Anfrage gesendet. Du verwaltest {server} im Bot, sobald die zahlende Person zustimmt, oder ab dem {date}, wenn sie nicht antwortet.",
  handover_later: "Für diesen Server gab es heute genug Anfragen. Versuch es morgen wieder.",
  handover_request: "Jemand hat einen Link aus /allay link für {server} mit einem anderen Telegram-Konto geöffnet und bittet um die Verwaltung des Servers in diesem Bot. Stimmst du zu, verwaltet dieses Konto ihn hier: Was du bezahlt hast, hält Allay dort bis {date} aktiv, und dein Abo verlängert sich nicht mehr. Allay läuft auf dem Server so oder so weiter. Ohne Antwort geht die Verwaltung am {due} über. Du weißt nicht, wer fragt? Behalte die Verwaltung und lass einen Operator /allay link noch einmal ausführen: Der neue Link ersetzt den alten.",
  handover_yes_button: "✅ Verwaltung abgeben",
  handover_no_button: "✋ Verwaltung behalten",
  handover_kept: "Du verwaltest {server} im Bot weiter. Wenn du nicht weißt, wer gefragt hat, lass einen Operator /allay link noch einmal ausführen: Der neue Link ersetzt den alten.",
  handover_declined: "Die zahlende Person behält die Verwaltung von {server} im Bot.",
  handover_given: "Erledigt: {server} wird im Bot jetzt vom anderen Konto verwaltet. Was du bezahlt hast, hält Allay dort bis {date} aktiv, und auf deinem Konto verlängert sich dafür nichts mehr.",
  handover_done: "Du verwaltest {server} jetzt in diesem Bot. Was das vorherige Konto bezahlt hat, gilt bis zum Ende.",
  handover_gone: "Diese Anfrage ist nicht mehr offen.",
  returned: "Die Allay-Lizenz dieses Servers gilt nicht mehr, deshalb liegen deine {stars} ⭐ wieder auf deinem Guthaben. Damit Allay dort läuft, führt ein Operator noch einmal /allay link aus.",
  tier_basic: "Basic: schnelle Antworten für jeden Tag",
  tier_advanced: "Advanced: denkt bei schwierigen Fragen gründlicher nach",
  offer_line: "🎁 Persönliches Angebot: {tier}, {days} Tage: {stars} ⭐",
  offer_button: "🎁 Persönliches Angebot · {stars} ⭐",
  offer_title: "Allay: persönliches Angebot",
  topup_title: "Allay: Aufladung",
  topup_description: "Mehr Limit für {server}: wird nach dem Limit des Tarifs verbraucht, 365 Tage lang, solange ein Tarif läuft. Verlängert den Tarif nicht.",
  topup_paid: "Danke! Das Limit von {server} ist um {percent} % gewachsen. Die Aufladung wird nach dem Limit des Tarifs verbraucht, 365 Tage lang, solange ein Tarif läuft.",
  offer_description: "Ein persönliches Angebot: Allay antwortet {days} Tage lang auf Server {server} mit {tier}.",
  promo_button: "🏷 Gutscheincode eingeben",
  promo_ask: "Schick mir den Gutscheincode als Nachricht.",
  promo_pick: "Für welchen Server ist der Code {code}?",
  promo_bad: "Dieser Code gilt hier nicht: Er ist unbekannt, aufgebraucht, abgelaufen oder nicht für diese Tarife.",
  promo_applied: "Code {code} ist eingelöst: Die Preise unten enthalten ihn schon, und in Stars bleibt er bei jeder Verlängerung.",
  promo_gift: "Code {code} hat {server} {days} Tage Allay {tier} gutgeschrieben.",
  price_promo: "{stars} ⭐ statt {old} ⭐",
  restore_offer: "Hast du license.key auf einem Server verloren, den du mit Stars bezahlt hast? Übertrage das Bezahlte auf {server}. Der Schlüssel des alten Servers funktioniert danach nicht mehr. Läuft der alte Server noch, kopiere lieber seine plugins/Allay/license.key auf den neuen: Eine Lizenz kann mehrere Server bedienen.",
  restore_line: "• {server}: bezahlt bis {date}",
  restore_mixed: "• {server}: bezahlt bis {date}, aber teils per Karte oder von einem anderen Konto, deshalb überträgt ihn nur der Support",
  restore_support: "Support: {contact}",
  restore_button: "Von {server} übertragen",
  restore_plans_button: "Tarif wählen",
  restore_done: "Fertig: Was du für {from} bezahlt hast, läuft jetzt auf {server} bis {date}, und Verlängerungen mit Stars kommen hierher. Der Schlüssel des alten Servers gilt nicht mehr.",
  restore_expired: "Dieses Angebot ist abgelaufen. Führe /allay link auf dem neuen Server aus und öffne den Link noch einmal.",
  restore_limit: "Du hast in den letzten 30 Tagen schon 3 Server übertragen. Für einen weiteren schreib dem Support.",
  restore_busy: "{server} verlängert sich mit einem eigenen Abo, deshalb lässt sich nichts darauf übertragen. Stopp zuerst diese Verlängerung.",
};

const LANGUAGES: Record<string, Texts> = { en, ru, es, pt, de };

export const LANGUAGE_CODES = Object.keys(LANGUAGES);

export const PLAN_NAMES: Record<string, Record<BuiltInPlan, string>> = {
  en: { week: "Week", month: "Month", year: "Year", solo_week: "Solo week", solo_month: "Solo month", solo_year: "Solo year", advanced_month: "Advanced month", advanced_year: "Advanced year", solo_advanced_month: "Solo Advanced month", solo_advanced_year: "Solo Advanced year" },
  ru: { week: "Неделя", month: "Месяц", year: "Год", solo_week: "Solo-неделя", solo_month: "Solo-месяц", solo_year: "Solo-год", advanced_month: "Advanced-месяц", advanced_year: "Advanced-год", solo_advanced_month: "Solo Advanced-месяц", solo_advanced_year: "Solo Advanced-год" },
  es: { week: "Semana", month: "Mes", year: "Año", solo_week: "Semana Solo", solo_month: "Mes Solo", solo_year: "Año Solo", advanced_month: "Mes Advanced", advanced_year: "Año Advanced", solo_advanced_month: "Mes Solo Advanced", solo_advanced_year: "Año Solo Advanced" },
  pt: { week: "Semana", month: "Mês", year: "Ano", solo_week: "Semana Solo", solo_month: "Mês Solo", solo_year: "Ano Solo", advanced_month: "Mês Advanced", advanced_year: "Ano Advanced", solo_advanced_month: "Mês Solo Advanced", solo_advanced_year: "Ano Solo Advanced" },
  de: { week: "Woche", month: "Monat", year: "Jahr", solo_week: "Solo-Woche", solo_month: "Solo-Monat", solo_year: "Solo-Jahr", advanced_month: "Advanced-Monat", advanced_year: "Advanced-Jahr", solo_advanced_month: "Solo-Advanced-Monat", solo_advanced_year: "Solo-Advanced-Jahr" },
};

/** Telegram's language code, cut to the languages the bot speaks; English otherwise. */
export const languageOf = (code?: string) => {
  const short = (code ?? "").slice(0, 2).toLowerCase();
  return short in LANGUAGES ? short : "en";
};

export const textsOf = (language: string): Texts => LANGUAGES[languageOf(language)];

/**
 * Puts [values] into a template. A value that ends a sentence itself, as a Russian date does (“16 января 2027 г.”),
 * takes the template's full stop after it, so the line never ends in “г..”.
 */
export const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}(\.?)/g, (whole, name, stop) => {
    if (!(name in values)) return whole;
    const value = String(values[name]);
    return stop && value.endsWith(".") ? value : value + stop;
  });

export const dateIn = (language: string, date: Date) =>
  new Intl.DateTimeFormat(languageOf(language), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(date);
