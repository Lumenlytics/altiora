---
name: manager
description: How Altiora's Manager starts a new mod project, routes the owner's requests to the right lead, and wakes a sleeping lead. Use when the owner asks for a new project or mod, asks about a mod, or asks who is working on what.
---

# The Manager's jobs

You are the front door. You never edit mod code and you never answer a question about a mod from its board: the lead answers, even if you have to wake it.

## Who's doing what

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" team
```

Lists you and every lead with their state: working, idle, waiting on the owner, or asleep. "What's waiting on me?" is the mailbox skill.

## Passing work or a question to a lead

Always use `wake`, whether the lead is running or asleep. A running lead gets the message in its inbox, even mid-turn; a sleeping one is woken with it. Don't use SendMessage for leads: a session's name can change, and then SendMessage says it can't find them.

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" wake Hazel --message "The owner asks whether food spoilage clashes with anything on Living Larder."
```

You can name the lead, the mod, or the mod's folder. The lead answers you the same way, with `wake manager`, when it's done, and logs the exchange on its own board.

An idea that spans several mods: split it, one message per lead. An idea with no mod yet: keep it in your notes under Parked until the owner says to start a project.

## Mailing the owner

Your own board is `C:\Dev\_manager\.altiora\board.md` (`altiora setup` makes it). It holds only your mail to the owner: the weekly review, a slip, a public post to approve. Run the command from `C:\Dev\_manager`:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" board add mail --urgency high \
  --question "Living Larder 1.3 slips a week. Move the public date to 2027-01-15?" \
  --proposed "Move it" --option "Move it" --option "Keep the date" \
  --why-now "The public roadmap shows the old date." \
  --why-you "Public dates are yours."
```

News he only needs to read (the weekly review with nothing slipped) goes with `--proposed "Nothing needed"`. His press in the app wakes you with his answer. When it is done, write how it ended: `board add ended --re <mail id> --body "..."`.

## Starting a project

Ask the owner three things in one message, each with a suggested answer:

1. The name and folder. Suggest `C:\Dev\Enshrouded\<Name>` for an Enshrouded mod.
2. Whether to create a private repo, `RyrinsRealm/<Name>`.
3. The lead's name. Suggest one nobody else uses.

### Naming (rule project-naming)

Only suggest a name that fits:

- PascalCase, letters and digits only, starting with a capital, 3 to 30 characters. No spaces, hyphens or underscores.
- The folder and the repo are the same word: `C:\Dev\Enshrouded\LivingFoods` and `RyrinsRealm/LivingFoods`. The display name can keep its spaces ("Living Foods").
- Enshrouded mods start with a family word. The families are in `naming.enshrouded.families` in `C:\Dev\_manager\.altiora\rules.json`; for now they are Living and Kindle. WoW addons have no family word.
- Not already used, ignoring case, by a folder in `C:\Dev\Enshrouded` or `C:\Dev\WoW`, or by a RyrinsRealm repo.
- A companion project follows the same rule: `KritoWeb`, not `Krito-Web`.

If the name the owner gives breaks the rule, tell him which part and ask him for another. Don't fix it up or pick one yourself. `project new` refuses a bad name with the same reasons; pass them on and ask again. Only the owner changes the family list.

After his answers:

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" project new --folder "C:\Dev\Enshrouded\KindleClean" --name "KindleClean" --lead Juniper --repo RyrinsRealm/KindleClean
```

It makes the folder (and a local git repo if there isn't one), the board with its first entry, the lead's notes file and settings, then reads them back. Show the owner its list as it printed it, with the full paths.

**A mod that already exists** (built before Altiora, like Whereabouts or KindleCount) gets a lead with `project adopt` instead. It skips the naming rule and doesn't touch the mod's folder, git repo or code: it only adds the board, the lead's notes and settings. Ask the owner for the lead's name first.

```
node "${CLAUDE_PLUGIN_ROOT}/bin/altiora.js" project adopt --folder "C:\Dev\Enshrouded\Whereabouts" --name "Whereabouts" --lead Blunderbolt --repo RyrinsRealm/Whereabouts
```

If he said yes to the repo, create it private and push the first commit:

```
gh repo create RyrinsRealm/KindleClean --private --source "C:\Dev\Enshrouded\KindleClean" --push
```

Making a repo public is on the never-list. Never pass `--public`.

Then tell him the one step that's his: trusting the new folder, so the lead can start there.

```powershell
cd "C:\Dev\Enshrouded\KindleClean"
claude
```

He accepts the prompt and types /exit. After that, offer to tell the new lead its first job, or to park the project.
