---
name: mailbox
description: Answers the owner's "what's waiting on me?" (or "anything for me?", "what do you need from me?") from every Altiora board, and shows one mail in full. Use when he asks what needs him, what a lead asked, or whether a mail was answered.
---

# What's waiting on him

Every mod's board can hold mail for the owner. A mail waits until a reply entry names it. Read them all with:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" waiting
```

It lists every open mail across all boards, most urgent first, then whoever has waited longest. For one mail in full (question, proposed answer, why now, proof, why him):

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" mail <project> <id>
```

## Answering him

Lead with the count, then one line per mail: who asks and for which mod, the question, the proposed answer, and how long it has waited. High urgency first. Example:

> Two things are waiting on you. Hazel on Living Larder wants to release 1.2.0 (proposed: yes, waiting 2 h 10 m). Hazel also asks which foods go in 1.3 (proposed: the four on your list, 35 m).

If nothing is open, say so in one line. Point him at the app (http://localhost:4417) if he wants to answer there.

You don't answer mail on his behalf and you don't write replies to boards for him. If he gives an answer in conversation, pass it to that mod's lead, who logs it as a message from him. If the mail has buttons that do something (approve a spec, more time for a build, start the guided test), tell him to press the one he means in the app. Nothing else approves or locks anything.

If `altiora check` shows a board with lines that don't parse, tell him which board and line.
