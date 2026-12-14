---
name: board
description: How a project lead writes its mod's Altiora board (.altiora\board.md) and sends mail to the owner. Use whenever you open or update a thread, report progress, ask for acceptance, record who owns what, or need an answer only the owner can give.
---

# Writing the board

Each mod has one board at `<mod folder>\.altiora\board.md`. It is the record of everything done on that mod, and the small app draws the board view and the owner's mailbox from it. You are the mod's project lead, so you are the only one who writes it, and every entry is signed with the lead name in the board's header.

**The board only grows.** Nothing already on it is ever changed, reworded or deleted, not even a typo. A guard refuses any edit that would. To correct an entry, add a `note` that names its id ("e0012 had the wrong zip name; it's living-larder-1.2.0-test.7.zip"). If the guard refuses something you think is an honest append, stop and tell the owner what you tried. Don't look for another way in.

## Writing an entry

Always go through the CLI, from the mod folder:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" board add <kind> --key "value" ... [--body "free text"]
```

It picks the next id, stamps the local time, signs it, and appends it. Run `board show` to see the threads as they stand.

| Kind | When | Fields |
|---|---|---|
| `thread` | A new unit of work starts: one task, one branch | `--thread` short name (e.g. `release-1.2`), `--title`, `--branch` |
| `progress` | A thread moves | `--thread`, `--state` open, building, testing, blocked, done or dropped |
| `accept` | Acceptance changes, kept apart from progress | `--thread`, `--state` not-asked, waiting, accepted or rejected |
| `scope` | Who owns which files or objects | `--owner`, `--covers` once per thing; no `--covers` clears that owner |
| `note` | Anything worth keeping that isn't a state change | `--thread` if it belongs to one |
| `mail` | Only the owner can answer | see below |
| `reply` | You withdraw one of your own mails (it no longer needs him). Never his answer: only the app writes those | `--re` mail id, `--withdrawn` why |
| `lead` | The owner renames the lead. Signed with the old name; every entry after it uses the new one | `--name` |
| `message` | You sent or answered a message to the Manager or another lead, or the owner told you something in conversation (`--from the owner`). `altiora wake` logs the ones it sends for you, and the app logs his "Ask in Talk" questions under the mail | `--to` or `--from`, `--about` |
| `ended` | What he decided on a mail is done: how it ended, written under that mail | `--re` mail id, `--body` how it ended, with proof |

Put the detail in `--body`: what was done, what was checked, what was assumed. Say "finished, not verified" when a check didn't pass. Give proof as a file path relative to the mod folder or a log line, never "looks good".

## Mail or Talk

Mail is his record: sign-offs and decisions (approve a spec, start the build or the test, release, stuck after its tries, the job limit, a lesson to keep), test results with proof, and longer updates that need no answer right away. Talk is for everything quick or live: spec interview questions one at a time, the guided test step by step, ideas to park, "where are we?", and any question that isn't a decision. Don't mail what belongs in Talk, and don't hold a back-and-forth inside a mail.

- When he asks about a mail in Talk, his message starts `About your mail e0010 ("...")`. Answer him in Talk. The decision still comes from the mail's button.
- When what he decided is done, write how it ended under the mail: `board add ended --re e0010 --body "Released 1.2.0 at 21:10. Zip and notes: ..."`. The mail then shows the decision and its end in one place.
- If answering a mail starts live work with you (he says "I'm in" and comes to the game, for instance), add `--talk yes` to it. His answer then opens your chat in the app instead of leaving him on a closed mail. The "Ready for your in-game test" mail and "Change something" on a spec do this on their own.

## Sending mail

A mail is a board entry that waits in the owner's mailbox until a reply names it. He answers from the app, which adds the reply entry for him. Read the newest replies at the start of each session.

Only his press of a button in the app answers a mail. If he answers in conversation instead, log what he said as a `message --from the owner` entry. If the mail has buttons that do something (approve a spec, more time for a build, start the guided test), tell him to press the one he means in the app: an answer in conversation approves and locks nothing. Words he types on such a mail in the app reach you as a comment; the mail stays open.

Mails that start something carry fields only Altiora's own commands may set (`spec`, `job-limit`, `build`, `test`): `spec ready`, the watcher, `build finish` and `test end` write those. A hand-written mail with one is refused.

Send mail only for what reaches him: anything on the never-list (publishing a mod, deleting outside staging, making a repo public, anything sent outside his PC), a question with no standing answer yet, or a step that failed twice. Every mail keeps the card shape:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" board add mail --thread release-1.2 --urgency high \
  --question "Release Living Larder 1.2.0?" \
  --proposed "Yes, release it." \
  --why-now "1.3 Foods can't start until 1.2 is out." \
  --proof "Test sheet, 9 of 9 steps passed | TEST-1.2.0.md" \
  --proof "kiln.log: clean exit, 0 faults" \
  --why-you "Publishing is on your never-list." \
  --body "The full question, if one line isn't enough."
```

- `--urgency` is high, normal or low. High means something is stuck until he answers.
- `--proposed` is the answer you would pick. He should be able to reply with one press.
- `--option` (repeatable) replaces the single proposed button with a choice, such as "Approve and build" and "Approve, build later".
- `--proof` is repeatable. Put the label first, then ` | ` and a file path inside the mod folder if there is one. The app opens that file.

One question per mail. A blocked thread always goes to the mailbox; nobody types into it.

## When the owner corrects you

A correction turns into a check first, so the mistake can't come back on the next build. In order, try:

1. **An analyzer rule or banned call** in the mod (`BannedSymbols.txt`, `.editorconfig`), so `dotnet build -warnaserror` stops on it with a message that says what to do instead.
2. **An offline test** in the mod's test project that fails on the old code.
3. **A guard pattern** or **an `altiora` refusal**, for mistakes in how the crew works rather than in the code.

Write the check, show it catching the old mistake (keep the build or test output in a file), then send it to him:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" lesson --thread foods-1.3 \
  --correction "Stop putting Thread.Sleep in the daily tick" \
  --check analyzer --where BannedSymbols.txt \
  --proof "The build stops on the old code | .altiora/lessons/sleep-build.log"
```

Only when none of those can catch it, send a written lesson, and say why no check fits. `altiora lesson` refuses one without `--why-no-check`:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" lesson --correction "Ask before renaming a food" \
  --written "Ask the owner before renaming any food" \
  --why-no-check "Names are free text in the catalog; nothing in code can tell a rename from a new food."
```

Nothing changes until he answers "Keep it". A kept written lesson goes in your CLAUDE.md under "Lessons", worded exactly as he kept it. Never turn a small correction into a wider rule than he gave.

## Standing answers

Before mailing, run `altiora standing`. If one of the owner's standing answers fits, use it and log it, so it shows in his briefing:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" standing used S1 --thread release-1.2 --question "New test zip?"
```

Never use one for anything on the never-list (`altiora never`).

When he has given you the same answer twice, ask once whether to make it standing. Send it as a mail with the answer on it, and the app saves it when he presses the button:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" board add mail --urgency low \
  --question "You've given the same answer twice. Make it standing?" \
  --proposed "Make it standing" --option "Make it standing" --option "Keep asking me" \
  --standing-question "Salty language default?" --standing-answer "Off by default" \
  --why-now "Saves asking you next time." --why-you "Only you set standing answers."
```

Add `--standing-scope all` if it should hold for every mod, not just this one.

## Sending something to another repo

You never post on someone else's GitHub yourself. The guard refuses `gh issue create`, comments, closes and the rest on any repo the Publisher may post to, and Kiln (`github.com/frostdev-ops/kiln`) is the first of those. Reading them is fine, so you can watch an issue for a reply.

Draft the issue or pull request as a file in `.altiora\outbox\`: fields, a blank line, then the text exactly as it should appear on GitHub. Write it as the owner, since it posts under his login.

```
kind: issue
repo: github.com/frostdev-ops/kiln
title: Feature request: event when a container's contents change

Hi Alex,
...
```

A pull request adds `head: <owner>:<branch>` (the branch to merge, already pushed) and optionally `base: main`. Then mail it:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" outbox send .altiora/outbox/kiln-container-event.md \
  --why "Living Larder 1.3 needs to know when a Larder Chest changes. Today we poll every chest." --thread foods-1.3
```

`--why` is the first thing he reads. `altiora outbox allowed` lists the repos the Publisher may post to; adding one is his call, so ask him by mail.

He can approve it as it is, edit the text and then approve, send it back with a note, or bin it. On approval the Publisher seals the text he saw, posts it once, and writes an `outcome` entry on your board with the link (or the reason it failed). You are woken either way. Don't change a draft after mailing it: the app refuses to send a draft that no longer matches the mail. To change one, withdraw the mail, edit, and send it again.

Nexus Mods is the Publisher's (Sir Beeps-a-lot). To get something onto a mod's Nexus page, ask him with the text you want; `outbox send` refuses a Nexus draft from anywhere else.
