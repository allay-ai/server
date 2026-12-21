---
paths:
  - "src/agent/**"
  - "src/prompts/**"
  - "test/expansions.test.ts"
---

# Other plugins' tools and words

What expansions may put in front of the model. For people: the wiki's “Plugin protocol: expansions”.

- **Other plugins' tools and words** (since 6.14, `src/agent/tools/expansion.tools.ts`): a request's `expansion_tools` and `expansions` come from someone else's code on the server. The model gets them as `x_<expansion>_<tool>` after Allay's own tools, each description framed as the plugin's, each schema cut to the keywords that describe arguments; the prompt frames their lines as advice under Allay's rules. Operator tools only for operators, only reading ones in askx, none and no prompt lines for automation agents. The plugin checks the asker's rights again before running one.
