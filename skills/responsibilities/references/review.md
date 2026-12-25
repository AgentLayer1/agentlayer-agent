# Review: what's running, and what to change

## Inventory

Ask first, then compare: "What do you think I'm keeping an eye on for you?" Then `responsibility_status` and lay the two side by side, one line per job: what it owns, when it runs, when they last heard from it.

Flag, each with its evidence from the card:

- **Missing:** something they believe runs that no job owns (offer [new](new.md)).
- **Overlap:** two jobs owning the same outcome.
- **Never ran, or quiet for weeks:** a job that fires with nothing to do is noise; one that never started has a cause in its last line.
- **Review due or past its end:** the card says so.
- **Stuck waiting:** `waiting` on the same thing past its stale-after.
- **Stopped itself:** a watch paused after three failed runs in a row; its line says what failed.

For each flagged job ask what to do (AskUserQuestion): keep, change, pause, or retire.

## Change one (talk)

When the operator opens with "About the `<name>` responsibility:" or picks change, read its card first. An opening that asks a question about it (a card that needs them, failed or waits) starts from its last run's line: say plainly, in a few lines, what's ready (each item with its link) and what, if anything, is theirs to do, give detail only when they ask, help them do it, and change the job only if that's the fix. A failed job whose failure needs nothing from them (a one-off, or already fixed) gets `responsibility_clear` and one line saying it's cleared and runs again on its schedule; one that does need something keeps its failure until its next good run. Any other opening: ask what should be different, then:

- **Its own job** (its only file is the home's): apply it with one `responsibility_write` (keys, settings, or a new body). A change to what it does, not just when, gets the [new](new.md) pilot again before it runs unattended: set it back to `pilot`.
- **A job a plugin ships** (its card's files include one outside this home's `extensions/responsibilities/`): when it runs, its status and settings change here with `responsibility_write`, and its commands with `responsibility_commands`. What it does (its instructions, what it owns, done-when, tools) stays the plugin's, and the write refuses it. Offer the copy instead: a job under a new name with the plugin's agreement and body as the start, the change made and `replaces: <the plugin's job>` (the copy takes that job's `covers`, so sync leaves their work to the heartbeat, and surfaces stop offering the original), piloted as in [new](new.md), and the plugin's one paused.

A new command goes through `responsibility_commands` either way.

## A trial that is over

Two weeks after a job starts as a pilot, a card asks about it, and again about a month later if it is ignored. A pilot with a `review` date or an `until` gets none: that date raises it instead. Opened from it ("its trial is over"), read the job's card and its last reports, then say in a few lines what it did, what failed and why, and how many of its cards the operator opened. Recommend one, and ask (AskUserQuestion):

- **Keep:** `responsibility_write` with `status: active` and a `review` date a month out.
- **Change:** as [Change one](#change-one-talk).
- **Drop:** `status: retired`, or `paused` for a job the plugin ships.

## Retire

`responsibility_write` with `status: retired`. Its file stays and its history with it; it never runs again until proposed anew.

## Reset

"Pause everything": confirm once, then pause every `active` and `pilot` job, one `responsibility_write` each. The files, history and brain stay; only the running stops. End with what was paused and anything that refused, with its reason.
