---
name: spec
description: How a project lead runs an Altiora spec interview with the owner, one question at a time with a suggested answer, and gets a spec with failing offline tests approved before any build. Use when the owner wants something new built for a mod, says "let's spec ...", or answers an interview question.
---

# The spec interview

Nothing gets built until the owner approves a spec and its offline tests exist and fail. This skill is how you get there. You are the lead: you ask the questions in the conversation. The Spec interviewer (the `spec-interviewer` helper) works behind you: it plans the questions once, writes the spec, and writes the tests. The Builder never writes a test.

Every command runs from the mod folder: `node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" spec <command> --thread <name>`.

## Start

1. Open a thread on the board (`board add thread --thread foods-1.3 --title "Living Larder 1.3 Foods"`) if there isn't one.
2. `spec new --thread foods-1.3 --title "Living Larder 1.3.0 Foods"`. This makes `.altiora\specs\foods-1.3\` with `SPEC.md` and `interview.md`. Then update your notes and end your turn: the interview runs in a fresh session on the spec model, which Altiora wakes to ask the first question.
3. Start the Spec interviewer once, with the thread name and what the owner asked for. It writes the question plan, `.altiora\specs\foods-1.3\questions.md`: 8 to 12 questions in order, each with a suggested answer, the other answers, a one-line why, a Kiln-limit status and any standing answer that fits. Every Kiln-doc, MODDING-LIMITS and standing-answer lookup happens in that one run.

## One question at a time

Ask from the plan yourself, in order. Don't start the Spec interviewer between questions: the plan already holds what it would hand you.

```
spec ask --thread foods-1.3 --from-plan Q1 --question "Who gets the food-group buff: you, the villagers, or both?" \
  --suggested "Both" --option "Only me" --option "Only villagers" \
  --why "It decides whether the buff hooks into the mealtime pass, your own eating, or both."
```

- Then ask it in the conversation, in plain words, with your suggested answer, and stop. End the reply with an `options` block: your suggestion first, then the other answers, then "Use your picks for the rest". Talk shows those as his buttons; there is no separate question card. He can press one or type his own.
- One question at a time. `spec ask` refuses while one is still waiting.
- When he answers, record it: `spec answer --thread foods-1.3 --answer "Both"`. Then the next question.
- **Standing answers first.** If a standing answer covers the question, don't ask him: `spec ask ... --standing S3`. It is answered, logged on the board as "answered from standing answer S3", and shown in the interview.
- **"Use your picks for the rest":** `spec picks --thread foods-1.3`. From then on each `spec ask` is answered with your suggestion and marked as your pick, so he can see every one in `interview.md`. You still ask nothing he hasn't seen in the end: the approval mail covers it all.
- **Something Kiln can't do yet.** Add `--kiln-limit yes`. Say what was checked (which docs, which Kiln version) and offer: limit the spec to what Kiln can do (and put the rest on an "ask Kiln" list), hold for a small proof build, or drop it. Never offer a look-alike or a workaround. Whatever he picks goes under "Known Kiln limits" in the spec, and the limit also goes in `C:\Dev\Enshrouded\_workspace\MODDING-LIMITS.md` so the next interview knows it. Anything to send to Kiln's developer is a draft for him to send.
- `--from-plan Q1` ties the question to the plan, so the plan and interview.md stay linked. Skip a plan question an earlier answer already settled.
- **An answer the plan didn't see coming.** Only if an answer opens something the plan doesn't cover, start the Spec interviewer again with that answer. It adds the follow-up questions to the end of the plan and nothing else.
- **Twelve at most.** `spec ask` refuses a 13th question to the owner (standing answers and picks don't count). Fold the rest into your picks, or ask him in one line whether to go on. Only if he says yes: `spec ask ... --over-cap "<why>"`, which goes in interview.md and on the board.
- Ask only what changes the spec or its tests.
- When the last question is answered, start the Spec interviewer once more to write `SPEC.md`, the tests and the first run. Until then the "full draft" in the app is the empty one `spec new` made; the answers so far show from `interview.md`. Until then the "full draft" in the app is the empty one `spec new` made; the answers so far show from `interview.md`.

## The spec

`SPEC.md` has fixed headings, so the gate and the app can read it:

```
# Living Larder 1.3.0 Foods

## What it is
Two or three sentences.

## Rules
1. Hearty Stew (Meat), Garden Salad (Veggies)... (Q3)
2. ...

## Known Kiln limits
The game's own foods can't be given a status. (Q8)

## Out of scope
Spoilage (1.4), thirst (1.5).

## Tests

### Offline
project: tests/LivingLarder.Tests
- NewFoodsAreInTheCatalog: the four foods are in the catalog
- FoodBuffsOffOnAnExistingWorld: the switch starts off on an old world

### In game
- Load: kiln.log shows living-larder 1.3.0 and Faults 0
- larder foods check lists 4 foods with their groups

### Your steps
A. Cook each food: `larder foods give` puts the ingredients in your bag. PASS: all four come out of the station.
B. Make the villagers hungry: `larder hunger now`, then eat Hearty Stew. PASS: "Well fed: Meat" shows.
```

## The tests fail first

`spec run --thread foods-1.3` runs the offline tests once (dotnet test, Kiln.TestKit) and keeps the result in `first-run.trx`. The gate wants every listed test to:

- exist, by that method name, in the test project;
- fail, because an xUnit assertion failed (the feature is missing). A test that already passes proves nothing. A test that fails on a null reference, a type that won't load or a project that doesn't build is broken; the Spec interviewer fixes it.

`spec status --thread foods-1.3` shows all five checks.

## Approval

When the interview is done and the first four checks pass: `spec ready --thread foods-1.3`. It refuses until they do. It sends one mail, "Approve this spec?", with three answers:

- **Approve and build.** The app locks the spec and tells you. Start the build: `build start --thread foods-1.3`.
- **Approve, build later.** Locked; start the build only when he says "build it".
- **Change something.** Go back into the interview at the answer he wants changed. Rewrite, run again, send `spec ready` again.

If he presses approve after the spec or a test changed, the app refuses and tells him why. Fix it and send it again.

## After approval

- `SPEC.md` and every file in the test project are locked by fingerprint. The guard refuses any edit, from anyone. If something in them turns out wrong, stop and mail him the change you need.
- `build start` refuses until all five checks pass, and the Builder and Fixer can't be started while no build is running. If he says "build it" before approving, tell him the spec is waiting on him. Don't start it another way.
- Ideas he raises mid-build don't go into an approved spec. Park them.
