---
name: build
description: How a project lead runs an Altiora build once the owner has approved a spec: the crew (Builder, Reviewer, Fixer), the PR the watcher follows, tries per problem, the job limit, and the two clean endings. Use after "Approve and build", when the owner says "build it", or when the watcher wakes you about a build's PR.
---

# Running a build

A build turns an approved, locked spec into a zip the owner can test in the game. He isn't watching. You run the crew, keep score with `altiora build`, and the watcher follows the PR. Every command runs from the mod folder: `node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" build <command>`.

## Start

1. `build start --thread <name>`. It refuses unless the spec gate is open (approved, locked, offline tests failing), the Altiora app is running (it is the clock that follows the PR and the job limit), and main has no changes outside the spec and its tests. It commits the approved spec and test project to main, pushes main, and switches you to the new branch `build/<name>`. One build at a time per mod. If it refuses because main has other changes, tell the owner what they are; don't commit or move his work yourself. Once it passes, update your notes and end your turn: the build runs in a fresh session on the build model, which Altiora wakes with where you are. Don't start the Builder in the old session.
2. Start the **builder** helper with the thread, the mod folder and the spec path. The Builder and Fixer can't start while no build is running; the guard refuses them.

## Keep score

The four checks a zip waits on. Three are run by Altiora itself, so nobody's word stands in for them:

- `build check build` runs `dotnet build -warnaserror` on the mod's project. Warnings are errors, so the mod's analyzers and banned calls stop it. Fix the code the message points to; never add a suppression, a `#pragma` or a `NoWarn` to get past one. If a rule looks wrong for this case, stop and tell the owner.
- `build check lint` runs `dotnet format --verify-no-changes`.
- `build test` reruns the offline tests (the same ones that failed before the build). All must pass; it records "N of N pass (0 before)" itself.
- `build check review pass|fail --detail "..."` after the **reviewer** helper answers. "Changes needed" is a fail, and each finding is a problem (below).

Each check records the commit it ran on. Commit the crew's work before you run them: a check run with uncommitted changes, or on an older commit than the PR's, doesn't count at merge time.

`build status` shows where the job stands. The job file is Altiora's record; the guard refuses hand edits.

## The PR

When the Builder has pushed and the tests pass, open the PR from `build/<name>` to main with gh, then `build pr --url <pr url>`. From then on the watcher checks it every 30 seconds and wakes you, once per commit, with everything new: red checks (after every check has finished), changes asked for, review comments, a merge conflict, test files changed, or ready to merge. It never wakes you while you are waiting on the owner.

## Problems and tries

Each red check, review comment, review finding or conflict is its own problem. For each one: `build try --problem <id> --what "<one line>"` (the watcher gives you the id). It answers who takes it:

1. **Fixer**, twice. Start the **fixer** helper fresh with the problem text and the failing test, nothing else.
2. **Builder on Fable**, once, on the failing step only. Start the **builder** helper with model `fable`.
3. **The owner.** The third `try` writes the "Stuck after 3 tries" mail and stops the job. Stop the crew and wait.

Test files changed in the PR are never a Fixer problem: the watcher mails the owner. Don't merge until he answers.

A review finding that has come up before on this mod is a sign the check is missing. After the build, propose one with `altiora lesson` (board skill, "When the owner corrects you"), so the Reviewer never has to catch it again.

## Merge and finish

- Ready to merge and the Reviewer passed: `build merge`. It squash-merges the PR only when build, lint, the offline tests and the review all passed on the PR's current commit, and lists what's missing if not. Merging is yours, but only through this command: the guard refuses `gh pr merge`.
- After the merge: `build finish`. It switches to main, pulls, checks the merge is there, runs build, lint and the offline tests again on main, runs the mod's pack step (`dotnet build -t:KilnPack`) and copies the zip into the staging folder (`C:\Dev\Enshrouded\_staging`). Then it sends "Ready for your in-game test" with the proof and the job's numbers. You never make the zip.
- If the crew is done but a check didn't pass or nothing got merged, `build finish` sends "Finished, not verified" with no zip.

## The job limit

The owner's setting, stock 90 minutes or 10% of the 5-hour window, whichever first. When it runs out the watcher stops the job, mails him "Give it 45 more minutes / Leave it" and wakes you. Stop at a clean point: commit and push, no new tries, update your notes. His answer comes back to you.

## While building

- Ideas that come up mid-build are parked, not built.
- Board progress: `build start` and `build finish` write the progress entries. Add notes for anything the owner would want to see later.
- Keep your notes current: what's built, which problems are open, how many tries are spent.
