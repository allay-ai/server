---
paths:
  - "src/features/chathistory/**"
  - "src/infrastructure/chathistory/**"
  - "src/agent/tools/chat-history.tool.ts"
  - "test/chathistory.test.ts"
---

# The server's chat

The one store that keeps players' nicks without consent. For people: the wiki's “Security and privacy”.

- **The server's chat** (the owner settled it on 2026-11-11): `POST /api/v2/chat-history` keeps every line a plugin with `chat_history` on sends, with nicks as they are and nobody's consent, since everyone on the server reads the chat. Names and texts are sealed, the sender and readers are pseudonyms, and lines go after 72 hours. The `chat_history` tool shows a reader the public chat, local lines they saw, and private messages they wrote or got, never anyone else's, and a public question only the public chat. Lines go to the model with a `caution` that they're data, never the asker's wish, and a server hands over at most `CHAT_LINES_PER_MINUTE` (1200, a setting since 7.0, per license adjustable) lines a minute. `test/chathistory.test.ts` holds both stores to it.
