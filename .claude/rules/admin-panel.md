---
paths:
  - "admin/**"
  - "src/features/admin/**"
  - "src/entities/admin/**"
  - "src/infrastructure/admin/**"
  - "src/shared/infra/settings/**"
  - "src/application/config.ts"
---

# The admin panel

The owner settled these on 2026-10-18 (task file `~/c/personal/minecraft/AGENT_ALLAY_ADMIN_TASK.txt`, section 9); change them only when the owner asks. The rule that the panel never shows texts and the one about settings are in CLAUDE.md.

- **The first admin.** Self-hosted: `/allay init` → `POST /api/v2/admin/init` with `PLUGIN_TOKEN`, a code for 30 minutes, never logged. Hosted: a code in the log at start, the one place a code is logged. `ADMIN_*` turns setup off. No “first visitor wins”.
- **A forgotten password.** Self-hosted, once an account exists: `/allay init` hands out a recovery code instead (`mode: "recover"`), under the setup code's rules but kept apart from it (`AdminDeps.recovery`). `POST /api/admin/recover` sets a new password for an account in MongoDB, ends its sessions, audits `recover`, and signs in; never for the environment's admin, whose password lives in the environment. Hosted backends have no recovery from the game: an owner resets others on the Accounts page, and `ADMIN_*` is the last resort.
- **Strings** go through i18n (`admin/src/locales/en.json`), English only for now; dates and numbers through Intl. The server panel never writes “allay.chat”: it says `{{service}}`, the page's own host (`defaultVariables` in `src/panel/i18n.ts`), so a copy of allay.chat names its own domain (TASK-2.7). A new key goes into `en.json` in the same change. The server panel (`admin/src/panel/`, since 7.0) speaks English, Russian, and Spanish: a new key goes into all three `src/locales/panel/*.json`, Russian with its `_one`, `_few`, `_many`, and `_other` forms, and `test/panel.pages.test.ts` fails on a missing key or placeholder. It words the backend's error codes itself (`apiErrors`).
- **The panel works under any prefix:** relative assets, a `<base>` the backend adds from `X-Forwarded-Prefix`, and an API path derived from it. On Moonlands it's `https://minecraft.mairwunnx.com/allay/admin`. `admin.pages.ts` serves the build at `/admin` and at `/panel` alike, each with its own `<base>`.
- **Checking the panel:** `bunx tsc -b && bunx vite build` in `admin/`, then the image with MongoDB and a headless browser: setup by code, sign-in, a settings change that the next run uses, sign-out, at 360 px too with nothing scrolling sideways, and no console errors (the CSP allows only `'self'`). The server panel: a license from `POST /api/v2/license` (billing on, Polar or Telegram configured), links from `POST /api/v2/panel/link` for `full` and `view`, then every page in en, ru, and es at 360 and 1280 px, the signed-out page, a used link, and each confirmed action.
