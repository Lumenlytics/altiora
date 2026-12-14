# Altiora: what was planned but never built

Altiora is archived. This file records the rest of the plan, so anyone reading the code can see where it was headed. Nothing here is being worked on.

## Where it stopped

The plan had seven stages. The code on `main` covers:

| Stage | Status |
|---|---|
| 1. Board and mailbox | Built |
| 2. Manager and project leads | Built |
| 3. Spec interview with tests | Built |
| Foundations: checks before automation | Built (build and lint run by Altiora, `altiora lesson`) |
| 4. Unattended build with a PR watcher | Built |
| 5. Guided in-game test | Built |
| 6. Parking lot and briefing | Not built |
| 7. Shipping | Partly built (publish handoff sheets, Nexus API calls, release checks exist; the full release playbook does not) |

The first version was meant to be done once two releases of one mod had gone through the whole loop, from the spec interview to shipped. One release went through the test and release stages. The second never started.

## Stage 6: parking lot and briefing

- **Parking.** Say "park this" to whoever you're talking to. A lead files the idea under its mod, and the Manager takes ideas that have no mod yet. Nobody asks a follow-up question. Each mod keeps a parking lot next to its board.
- **Briefing.** One mail from the Manager when you open the app after being away (one hour with no message or click), and whenever you ask. One screen: what finished and its proof, what's waiting on you, which standing answers were used, what got parked, and how much plan usage is left. A finished job still sends its own mail right away and never waits for the briefing.
- **Idea pool.** The Manager keeps mod ideas in order with a one-line reason each. You can reorder it, and "what's next" names the top one for your go.
- **Gate.** A second briefing with nothing new says "nothing new". An idea raised mid-session gets filed, not started.

## Stage 7: the rest of shipping

- A release playbook: the lead bumps the version, writes the changelog, runs a last full test pass and sends one mail, "Release <mod> <version>?", with the zip, the changelog, the store page text and proof that every test step passed.
- After the yes: tag and push to the mod's repo, copy the zip to a releases folder, and hand it to the Publisher.
- Upload routes for CurseForge and Wago (Nexus is wired through its API plus paste).
- Gate: nothing counts as shipped unless every test step has PASS evidence and the owner accepted it.

## Wiring gaps still open

These come from a review of how the parts connect (gaps W1 to W24). Most were fixed in later PRs. The ones below look open on the final `main`, judged by a search of the code, not by a run:

- **PR poll cost.** The poll has no ETag and no backoff, so a signed-out or slow `gh` keeps failing every 30 seconds and nobody is told.
- **Wake loops.** Nothing caps how often two sessions can wake each other through `altiora wake`.
- **Thin Fixer input.** On a red check the Fixer gets a short summary, not the failing job's log, and PR conversation comments aren't read. The crew posts with the owner's login, so its own comments can come back as problems.
- **Check files unguarded.** The Builder and Fixer can still edit `BannedSymbols.txt`, `.editorconfig`, `Directory.Build.props` or add `NoWarn` and `#pragma` suppressions.
- **Hand-opened leads.** A lead opened by hand in a terminal is invisible to Altiora, so a wake can start a second one in the same folder.
- **Mail expiry.** Mail can be dismissed, but it can't carry an expiry time.
- **Phone reach.** The app listens on 127.0.0.1 only. Reaching it from a phone needs a private tunnel or the home network.

## After the first version

In the planned order:

1. **Voice.** Call the Manager and each lead by name through a separate voice project.
2. **Two more looks.** A flight-deck look and a terminal look over the same data as the Office look.
3. **A large mod through the loop.** A long design book turned into specs, one NPC at a time, with several leads inside one mod.
4. **More mods** from the idea pool.
5. **Builds on a schedule.**
6. **WoW addons** in the same loop.
7. **Websites** built on Wix Headless.
8. **Other models** (for example Gemini called as a tool), much later.

## Parked builds

Designed or asked for, never built:

- **Animated avatars.** Rive robots with moods for each bot in the app (about ten designed; the art isn't in this repo).
- **Emoji per bot** in Talk and on the board.
- **Discord Q&A bot.** An existing Discord bot answering questions from the repos, read-only, on mention only, with per-question and daily caps.
- **GitHub fixer bot.** Reads PR reviews and issues and pushes fixes to its own branch, with merges left to the owner.
- **Terminal output trimming.** Try a hook that trims shell output for one build and test phase to cut token use.
- **Dashboard over Claude desktop.** An installable artifact that shows every thread's status from files the threads write, as a lighter replacement for the app.

## Why it stopped

Most of what Altiora does (named threads, a coordinator, project memory, files shared between threads, decision cards) became available in Claude Projects and the Claude desktop app. Keeping a separate tool running cost more time than the mods it was built to ship, so the mod work moved to plain Claude and this repo was archived as is.
