---
paths:
  - "src/infrastructure/telemetry/**"
  - "src/application/gauges.ts"
  - "docs/telemetry/**"
  - "test/telemetry.test.ts"
---

# Telemetry

What OpenTelemetry may carry. For people: the wiki's “Telemetry”.

- **Telemetry** (the owner settled it on 2026-11-05): traces, metrics, and events never hold a question, an answer, tool arguments or results, memories, a name, or a player id; `test/telemetry.test.ts` checks every signal. Traces and events carry the player's pseudonym, metrics never do (per-player views come from events), and every metric about runs carries `tenant` and `server_id`. Texts go out only with `OTEL_LOG_CONTENT=1` on a self-hosted backend (`contentOf` in `signals.ts`); allay.chat never sends them. A new metric's labels stay bounded: BYOK models are `byok`, never what the server typed. allay.chat sends OTLP to the platform's Alloy (MairwunNx/infrastructure); its dashboards and alerts live there, copied from `docs/telemetry/grafana/`.
