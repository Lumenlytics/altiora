# Altiora

> **Archived, not maintained.** Altiora was a personal tool for building Enshrouded mods with Claude Code. It is no longer used or updated, and issues and pull requests won't be answered. The code is here as a record under the MIT license (see `LICENSE`). What was planned but never built is in `docs/ROADMAP.md`, and how to run it is under "Running it" below.

A manager and staff for the owner's mods. Stage 1 is the board and the mailbox: each mod's project lead keeps an add-only board in the mod's folder, mail for the owner lives on those boards, and a small app in the Office look shows all of it in one place. Stage 2 makes the Manager and each project lead their own Claude Code session: they keep notes so a closed session picks up where it left off, they message each other live, and a small watcher wakes the right one when the owner writes. Stage 3 is the spec interview: one question at a time with a suggested answer, a spec with tests in three layers, and a gate that keeps any build from starting until the owner approves the spec and its offline tests exist and fail.

What was left of the plan is in `docs/ROADMAP.md`.

## What's here

| Path | What it is |
|---|---|
| `.claude-plugin/` | The Claude Code plugin manifest, plus a one-plugin marketplace so it can be installed from this folder |
| `hooks/board-guard.js` | The stage 1 gate. Refuses any tool call that would change or remove what's already on a board, or that would change the standing answers |
| `hooks/notes-gate.js` | The stage 2 gate. Sends a session back to update its notes before it stops, and refuses compaction while the notes are behind |
| `hooks/session-start.js` | Tells a new or resumed session who it is (Manager or which lead), its notes, recent board entries, open mail, the never-list and standing answers |
| `skills/manager/` | How the Manager wakes leads and starts a new project |
| `skills/board/` | How a project lead writes the board and sends mail |
| `skills/mailbox/` | How the Manager answers "what's waiting on me?" |
| `bin/altiora.js` | The CLI the skills use: `board new`, `board add`, `board show`, `waiting`, `mail`, `check`, and from stage 2 `project new`, `project adopt` (a lead for a mod that already exists), `wake`, `team`, `notes`, `standing`, `never`, `setup`, and `kiln` (runs a command in the game) |
| `lib/` | Board parsing, the views worked out from it, and the one function that appends |
| `app/` | The small app: a Node server with no dependencies and a plain HTML page |
| `ontology.json` | Objects, states, actions with their risk tier, and the rules. Stage 1 holds only the board's |
| `settings.json` | Which folders hold mods (`C:/Dev/Enshrouded`, `C:/Dev/WoW`), the Manager's home (`C:/Dev/_manager`), the Manager's name and the app's port |
| `test/` | Offline tests, including the gate fed real hook payloads |

Node 22 or later. Nothing to install.

## The board

One file per mod at `<mod folder>\.altiora\board.md`. Nothing commits it yet (an open question). A short header names the mod and its lead, then entries follow, each with an id, a local time stamp, the lead's name and a kind:

```
### e0004 · 2026-12-05 22:04 -05:00 · Hazel · mail
thread: release-1.2
urgency: high
question: Ready for your in-game test: Living Larder 1.2.0-test.7
proposed: I'll run it tonight.
proof: Test sheet, steps A to I | TEST-1.2.0-test.7.md

About 15 minutes.
```

Kinds: `thread`, `progress`, `accept`, `note`, `scope`, `mail`, `reply`, `comment`, `lead`, `message`, `outcome` (the Publisher's), `ended`. Progress and acceptance are separate, so a thread can be done and still waiting on the owner's OK. Every view (the thread table, who owns what, the mailbox) is rebuilt from the file each time, so the file is the only record.

A mail stays in the mailbox until a `reply` entry names it. When the owner presses one of a mail's buttons in the app, the app appends that reply signed "Owner", with the option's action code (`lib/answers.js`). His typed words on a mail with actions are a `comment`: the lead hears them and the mail stays open. Boards are written only through `altiora board add` and Altiora's own commands: the guard refuses Edit, Write and shell appends. A lead's `reply` only withdraws its own mail.

Mail and Talk follow the owner's rule (2026-12-08): Mail is the record (sign-offs, decisions, results with proof, longer updates), Talk is for anything quick or live (interview questions, the guided test, ideas, questions to a lead). So a mail never holds a chat. Its buttons and notes sit at the top. "Ask <lead> in Talk" opens the lead's chat about that mail, and the app logs the question as a `message` with `re`, which the mail shows as "Talked about in Talk". A mail written with `--talk yes`, the "Ready for your in-game test" mail and "Change something" on a spec start live work, so answering one opens the lead's chat. When the work is done the lead writes `board add ended --re <mail id> --body "..."`, shown under the decision as "How it ended". An answered mail that a newer mail on the same thread follows leaves the mailbox and shows under that mail as "Earlier on this thread".

## Sending to someone else's repo

A lead never posts outside this PC. It drafts a GitHub issue or pull request in `<mod>\.altiora\outbox\` and mails it with `altiora outbox send` (the board skill has the format). The mail shows the exact title and text, the repo and the gh account it posts as, with Approve and send, Edit text, Send back and Don't send. Approve and send seals the text on screen (his edits included) by sha256, then the Publisher (`lib/publish.js`) runs one `gh issue create` or `gh pr create` with that text, under his gh login, and writes an `outcome` entry with the link. It posts only to repos on the allow-list, `publish` in `rules.json`, which starts as `github.com/frostdev-ops/kiln`. It never comments, closes, labels or merges, and the guard refuses a session's own gh writes to those repos.

## Running a Kiln command in the game

`altiora kiln <command>` lets Bossbot 9000, a lead or a helper run a Kiln command in the owner's game and read the answer, for example `altiora kiln creative time dusk --then "creative cycle stopped"` during a guided test. It writes one `.cmd` file into `<game>\kiln\control\console\` (it runs as the host's character with the console's rights), waits up to 60 s (`--wait`) for Kiln's `.result.json`, prints each line's result and the kiln.log lines written since, and deletes both files. `altiora kiln control <command>` does the same through Kiln's loader folder (`mods`, `load`, `unload`, `reload`, `test`). The game folder comes from `kilnLog` in `settings.json`.

He can write to an agent from the game's chat too, with the Altiora Link mod (`C:\Dev\Enshrouded\AltioraLink`) loaded: `/<agent name> <text>` (`/Blunderbolt pass`, `/Bossbot9000 ...`), `/r <text>` for whoever he wrote to or heard from last, or `/to <name> <text>`. The mod logs each line to kiln.log, the app reads it from there every second (`lib/chatlink.js`) and passes it to that agent's Talk, and the agent answers in Talk, which he reads on his other screen. The mod can't see Altiora's agents, so when it logs "ready" (each world load) the live app sends it the names with the console-only `altiora names`, and it makes a command of each, never taking a word Kiln or another mod already uses. `altiora chat "<text>"` still puts an agent's line in his chat through the console-only `altiora say`, so nobody in the world can speak as an agent. Only the live app does any of this: a copy with `ALTIORA_POLL=0` (a preview, the tests) leaves the game alone.

Kiln only runs the file while the world ticks, so with a pausing menu open nothing comes back. Then it exits 3 and leaves the file queued (deleting it would drop a command that may still run); `altiora kiln result <name>` picks the answer up later and `altiora kiln pending` lists what's waiting. Exit 1 means Kiln answered and a line failed (unknown command, denied, bad arguments).

## Cutting a video (the Producer)

The Publisher's second job. One folder per video in `C:\Dev\Enshrouded\_video\inbox\<name>\`: the game clips (`.mp4`, `.mkv`, `.mov`, joined in file-name order), one voice recording (`.wav`, `.mp3`, `.m4a`, `.flac`) and one script (`.md` or `.txt`). The script's `# Heading` is the title card; `[square brackets]` are notes and never become captions. Open **Video** in the app and press **Make a draft**: a small 960x540 cut lands in `_video\drafts\` and plays in the app. **Make the final** (1920x1080, 60 fps, into `_video\final\`) is only offered while the files are the ones the draft was made from. Only the app starts a cut, and it posts nothing.

**Sir Beeps-a-lot** is the Publisher and Producer: his own session in Talk, home `C:\Dev\_publisher` (`publisher` in `settings.json`). He runs `altiora produce draft|final <video>` on the owner's word (only from his home; the final still needs a matching draft), writes the release hand-off sheet for Nexus and YouTube to `C:\Dev\_publisher\handoff\`, and tells Bossbot 9000 when it's posted. His step-by-step workflow, with what to tell the owner when a step sticks, is `skills/publish/SKILL.md`. He posts nothing himself.

**Johnny 5** is the Researcher and the owner's sounding board: his own session in Talk, home `C:\Dev\_researcher` (`researcher` in `settings.json`). He searches the web, thinks a question through with the owner, and gives a second opinion on any mod's build by reading its board, notes, spec, build record, test results and git history. He looks and never changes: the guard keeps his writes to his own folder and `made\Researcher` in the library, his shell to reads, and his altiora commands to board (his own), waiting, mail, check, notes, wake, team, doctor and need. His workflow is `skills/research/SKILL.md`.

Whisper (whisper.cpp) only times the words; the captions use the script's own spelling. HyperFrames renders the title card from `_video\library\title\index.html` if it's there, otherwise `lib/producer-title.html`. Tool paths are `producer` in `settings.json` (override in `settings.local.json`). Each video's working files are in its `.producer\` folder.

## Running it

```powershell
node C:\Dev\Tools\altiora\app\server.js
```

Then open http://localhost:4417. Below 760 px wide it switches to the phone layout. It listens on this PC only.

The app is also the clock: it polls build PRs, runs the job limit and sends the wake queue (`<home>\.altiora\wake-queue\`, one file per wake, `done\` keeps how each ended). It writes `<home>\.altiora\heartbeat.json` every 30 s, refuses to start a second copy, and a build won't start while it's off. To start it at every logon, hidden:

```powershell
powershell -ExecutionPolicy Bypass -File C:\Dev\Tools\altiora\scripts\logon-task.ps1
```

`altiora doctor` checks everything a real run leans on: the clock, claude.exe, gh, dotnet, the usage reading, each folder's settings and what its last session saw, each mod's git state, the wake queue.

This folder is what live sessions run. Work on Altiora itself happens in a git worktree, so this checkout stays on `main` with nothing changed; the app shows a banner when it isn't, or when it runs older code than the checkout.

Tests, lint and the type check (the same three run on every PR in `.github/workflows/check.yml`):

```powershell
cd C:\Dev\Tools\altiora; npm install; npm run check
```

`npm run lint` is ESLint (`eslint.config.js`) plus `tsc` checking the JavaScript (`tsconfig.json`, no build output). The app itself needs no packages; these are only for checking.

To install the plugin for every session, from this folder as a local marketplace:

```powershell
claude plugin marketplace add C:\Dev\Tools\altiora
```

```powershell
claude plugin install altiora@altiora-local
```

To try it in one session without installing it:

```powershell
claude --plugin-dir C:\Dev\Tools\altiora
```

## Tools per stage

`stages.json` is the one list of what each stage of work gets: `manager.routine` (Bossbot 9000), `publisher.routine` (Sir Beeps-a-lot), `researcher.routine` (Johnny 5), and `lead.routine`, `lead.spec`, `lead.build`, `lead.test` for a lead. Each names its built-in tools, whether the claude.ai connectors stay on, its skills and the helpers (agents/) it may hand work to.

- A session starts with its stage's tools (`--disallowedTools` for everything else, MCP tools included unless `connectors` is on), and the Talk line passes the same. Before the start Altiora writes the folder's `.claude\settings.local.json`: connectors off, every plugin but Altiora off, the account's own skills hidden.
- The toolkit never grows mid-session. A job that needs another tool goes to a helper that has it. A helper only gets tools its stage has, so a helper's tools line must be inside its stage's list.
- No helper fits: `altiora need <tool> --why "..."` mails the owner and the piece of work stops. A helper is approved once, when it's added to stages.json.
- **Building something new:** a new skill, helper (agents/*.md) or phase is red in `npm run check` and `altiora doctor` until stages.json puts it in a stage. Add it there as part of the same change.

## The gate

A board only grows. `hooks/board-guard.js` runs before every Write, Edit, MultiEdit, Bash and PowerShell call:

- A Write or Edit on a board goes through only if the old file is untouched at the top and the new text is whole entries with the next ids, signed by the lead.
- A shell command that names a board goes through only if it reads it, appends with `>>` or `Add-Content`, commits it, or uses the CLI. Deleting or moving anything in a `.altiora` folder is refused, and so are `git checkout`, `restore`, `reset`, `rm` and `stash` on it.
- Every refusal is written to `guard.log` next to the board.

The shell check is a list of known patterns. A script that opens the file itself would get past it. That limit is accepted in the plan.


## Stage 2: the Manager and the leads

Each lead is a Claude Code session started in its mod's folder (`C:\Dev\Enshrouded\LivingLarder` for Hazel). The Manager is a session in `C:\Dev\_manager`. The plugin works out which one it is from the folder it starts in.

Files a lead keeps in its mod folder:

| Path | What it is |
|---|---|
| `.altiora\board.md` | The record, as in stage 1 |
| `.altiora\notes.md` | Where the lead is: open now, decided by the owner, parked, and what to do first next session. Read first on every start |
| `.altiora\session.json` | Which background session is this lead's. Not committed |
| `.claude\settings.json` | `worktree.bgIsolation: "none"`, so the lead edits the mod folder itself rather than a copy, and one allow rule, `Edit(.altiora/notes.md)`, so a notes update never waits for the owner's approval. Sessions there start in auto mode, so the owner's own autoMode rules decide what goes ahead and what asks |

The standing answers and the never-list live in `C:\Dev\_manager\.altiora\rules.json`. Only the owner changes them: through the app's Rules view, or by a "Make it standing" reply to a mail. The guard refuses any agent edit to that file.

**Sleep and wake.** A lead that's been idle for about an hour is stopped by Claude Code and shows as asleep. Its notes are on disk. When the owner writes to it in the app, or answers its mail, the watcher (part of the app server, no Claude usage) runs `claude --resume <session> --bg "<message>"`, and the lead carries on in the same conversation. Resuming a session that is still running starts a copy instead, so a lead that is up but idle is stopped first; a busy one gets the message when it's free. A wake also drops the caller's own Claude Code variables: inherited, they start the lead as a child session in default mode, where even a notes update waits for approval. A live lead gets messages from the Manager through Claude Code's own messaging; an asleep one is woken with `altiora wake`.

**The notes gate.** After every reply, the Stop hook checks the notes. If the board has moved on since they were written, or the owner has sent five or more messages since, the session is sent back once to update them. Before compaction the same check runs, and a stale `/compact` is refused until the notes are current. Claude Code can't block a session from closing, so the end-of-reply check is what keeps notes current at close.

**One-time set-up**, after installing the plugin:

```powershell
node C:\Dev\Tools\altiora\bin\altiora.js setup
```

It creates the Manager's home, notes and rules file, and gives every existing board a notes file and lead settings. Then each folder a session will run in has to be trusted once, by the owner: `cd` into it, run `claude`, accept, `/exit`. `setup` and `project new` print the folders that still need it.

**Starting a project.** Tell the Manager. It asks the mod's name, the lead's name and the game, runs `altiora project new`, and after the owner's yes creates a private repo under RyrinsRealm. It never makes a repo public.

### Naming

Rule `project-naming`, checked by `altiora project new` for every new project:

- PascalCase, letters and digits only, starting with a capital, 3 to 30 characters.
- The folder and the private repo are the same word: `C:\Dev\Enshrouded\LivingFoods` and `RyrinsRealm/LivingFoods`. The display name keeps its spaces ("Living Foods"); the folder drops them.
- Not already taken, ignoring case, by a folder in `C:\Dev\Enshrouded` or `C:\Dev\WoW`, or by a RyrinsRealm repo. The repos are listed with `gh`; if that fails, `project new` says the repo check was skipped and carries on.
- Enshrouded mods start with a family word, for now Living or Kindle. WoW addons don't need one.
- Companions too: `KritoWeb`, not `Krito-Web`. Names from before the rule stay as they are.

The families live in `rules.json` under `"naming": {"enshrouded": {"families": ["Living", "Kindle"]}}`. The owner edits that list himself; the guard refuses agents. `setup` adds the key if it's missing. A bad name is refused with the reason, and the Manager asks the owner for another rather than picking one.


## Stage 3: spec with tests

A lead runs the interview with the owner; the Spec interviewer helper (`agents/spec-interviewer.md`) picks the questions and writes the spec and the tests. The spec skill has the whole flow.

| Path | What it is |
|---|---|
| `<mod>\.altiora\specs\<thread>\SPEC.md` | What he agreed to, with fixed headings and the tests in three layers: offline, automatic in game, his lettered steps |
| `...\interview.md` | Every question, the lead's suggestion, and who answered (The owner, a standing answer, or the lead's pick) |
| `...\first-run.trx` | The offline tests' run before anything is built |
| `...\spec.lock` | Written by the app when he approves: a fingerprint of SPEC.md and every file in the test project |
| `lib/spec.js` | Reads all of it and works out the five checks |

CLI: `spec new`, `spec ask`, `spec answer`, `spec picks`, `spec run`, `spec status`, `spec ready`, and `build start`, which refuses until all five checks pass. `ALTIORA_DOTNET` swaps `dotnet` for a stand-in in the tests.

The guard adds three rules: `spec-gate` (no Builder or Fixer while no build is running), `spec-locked` (nobody edits an approved spec or its tests), `tests-not-builders` (the Builder and Fixer never edit a test). In the app: a Specs tab, the waiting question as a card in Talk with the lead's pick first, "Spec so far" beside the team, and the five checks on an "Approve this spec?" mail. Links: `#talk/Hazel`, `#specs`, `#spec/living-larder/foods-1.3`.


## Stage 4: unattended build

Once a spec is approved the lead runs the build skill: the Builder (Sonnet) builds on `build/<thread>`, the Reviewer (Sonnet) reads the diff against the spec, the Fixer (Sonnet) takes one problem at a time with fresh eyes, and the Log reader (Haiku) quotes log lines. Helpers are in `agents/`.

| Path | What it is |
|---|---|
| `<mod>\.altiora\build.json` | The job: branch, PR, the four checks (Build, Lint, Offline tests, Review), tries per problem, the clock, guard refusals. One per mod at a time. Only Altiora writes it. |
| `<mod>\.altiora\watch.json` | Signatures of the PR events already passed on, so nothing wakes a lead twice |
| `<home>\.altiora\usage.json` | The 5-hour usage reading, written by the status line (`hooks/usage-line.js`) that `altiora setup` puts in each lead's settings |
| `lib/build.js`, `lib/prwatch.js` | The job record and limit; reading a PR through gh and turning it into events |

CLI: `build start`, `build status`, `build pr`, `build check build` and `build check lint` (Altiora runs `dotnet build -warnaserror` and `dotnet format --verify-no-changes` itself; the lead can't just say pass), `build check review pass|fail`, `build test` (reruns the offline tests; all must pass), `build try` (2 Fixer tries per problem, then the Builder once on Fable, then a "Stuck after 3 tries" mail), `build finish` ("Ready for your in-game test" with a zip in the staging folder, or "Finished, not verified" with none).

The watcher polls each running build's PR every 30 seconds with gh (`ALTIORA_GH` swaps in a stand-in, `ALTIORA_POLL=0` turns it off) and wakes the lead once per commit: checks red once every check has finished, changes asked for, review comments, merge conflict, ready to merge, merged or closed. Test files changed in a PR go to the owner as a mail. A lead waiting on him is never woken by PR news. It also stops a job at the limit (settings.json `jobs`, stock 90 minutes or 10% of the 5-hour window) and asks him "Give it 45 more minutes / Leave it".

New guard rule `job-record`: nobody edits the job files by hand. In the app: a build card on the board and beside the lead in the team panel. Link: `#board/living-larder`.


### Lessons are checks first

When the owner corrects the crew, the lead turns it into a check (an analyzer rule or banned call, an offline test, a guard pattern or an `altiora` refusal) and sends it with proof that it catches the old mistake: `altiora lesson --correction "..." --check analyzer --where BannedSymbols.txt --proof "label | file"`. A written lesson goes only with `--why-no-check`. Rule `lessons-check-first` (The owner 2026-12-07, after Lauren Tan's "every correction becomes a deterministic check").

## Stage 5: guided test

The owner plays; the lead runs the guided-test skill. It loads the build (Kiln unload and load when the change is code only, a relaunch otherwise), gives one lettered step at a time, checks each one the moment he says done, and writes every result on the board as it happens.

| Path | What it is |
|---|---|
| `<mod>\.altiora\tests\<build>\session.json` | The steps, each result, its evidence, and any proof he overrode |
| `...\evidence\` | Screenshots, phone photos and files, kept with the project's test records, and `kiln-1.log`, `kiln-2.log`...: copies of kiln.log, one per game run, that the kept log lines were found in |
| `...\RESULTS.md` | The proof sheet: every step, its result, each log line with its line number and time, each file, and the SHA-256 of every file. Linked from the results mail |
| `lib/guided.js` | Steps, results, carried FAILs, and what the release gate will ask (`releaseProblems`) |

CLI: `test start` (steps from the spec or `--sheet`, plus the last test's FAILs; refused until kiln.log shows the mod's `KilnModId` at that build loaded since the game started, and refused if any step names no command: backticks for what he types, "<lead> fires this", or "No command: <why>"), `test now`, `test evidence <letter> --log "whole line" [--log-file <path>] | --file`, `test verify [--build <label>]` (hashes the files again and re-checks each kept line), `test step <letter> pass|fail [--critical yes]`, `test resume`, `test end` (the results mail; a fix build follows when anything failed).

A PASS needs evidence. A log line is evidence only when Altiora finds that whole line in kiln.log itself, written after the step opened (the first step allows 10 minutes before the session started, for loading the build; later steps 1 minute before the previous result). It keeps the line as the log has it, its line number and time, and a copy of kiln.log; the lead's own text is never kept. The log's path is `kilnLog` in settings (stock `C:/Games/Steam/steamapps/common/Enshrouded/kiln/logs/kiln.log`). In the app his "override proof" click is logged on the board; the step can pass, but it blocks a release until it has real evidence. A critical FAIL pauses the session for a fix; any other FAIL is recorded and joins the next test sheet. In Talk, the lead's conversation shows the test panel: step dots, the last result, the step he's on, Done, Something's off, Screenshot or file, and Hold to talk (greyed until voice). A screenshot pasted into the Talk box goes in as proof for the current step. The phone view is the same page at phone width.

