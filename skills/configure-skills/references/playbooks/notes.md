# Notes

## Set up

Turns on the heartbeat's scouting: beside each brain refresh it sends at most three short notes a day (one while none of the last ten was started), each a finding it checked with one next step. A home lens (the brain against itself, what waits on the operator) reads the home and reaches no web. A web lens runs in a separate scout that sees only `knowledge/public.md`: the operator's list of what may go into a web search. Scouting stays off until the operator approves that list, so this walk writes it first and turns scouting on last. No keys, no permissions.

**(1) Read what's there.** If `<HOME>/knowledge/public.md` exists, show it as it is and ask whether to keep it or redraft it; keeping it goes to (4).

**(2) Draft it from the home.** Read the project READMEs (`projects/*/README.md`), the user profile (`knowledge/user/profile.md`, its `## Signal Topics` and location) and the manual's confidentiality rules (`AGENTS.md`, `SOUL.md`). Write bullets under five headings, nothing else:

- `## Names`: companies, products and apps that have a public website.
- `## Sites`: those websites, each one plain `https://` link with no query (the READMEs' **Website:** and domain lines; the operator's public profile or portfolio site when they keep one), and each product's source of truth: its store listing, its changelog or releases page. The scout reads what is current there, so nobody updates this list on a release.
- `## Facts`: at most five short public facts that stay true across releases (what a product is, where it runs). Never a version number (the code refuses one), a plan, a date not yet reached, or a former name.
- `## Topics`: the signal topics, each one short line.
- `## Place`: the city and country.

Leave out everything that isn't already public: people's names (family, colleagues, clients), customers, an employer or client the manual keeps confidential and any topic about one, emails, phone numbers, registration and ID numbers, addresses, amounts and prices, internal ids, private repositories, and anything not yet released. When unsure, leave it out and say so. Show the draft as a fenced block with a line per item left out and why.

**(3) The operator approves it.** `AskUserQuestion`: **Write this list?** — Write it / Change it / Cancel. On Change, take their edits and show the result again. Nothing is written before a Write. Then write `<HOME>/knowledge/public.md` with `title`, `created` and `updated` frontmatter, a one-line note that every bullet may go into a web search and that the compile never writes the file, and the five headings. Add it to `knowledge/index.md` under `## User` if it isn't there.

**(4) Check what the code keeps.**

```bash
bun "<plugin root>/src/cli.ts" notes public
```

It prints how many bullets the code keeps under each heading, then a "Left out" line for each bullet it refuses: an email address, a long number, a secret, a version number in a fact, or a link that isn't plain https. Relay any, and fix them with the operator before going on. It hands out no scouting run, so checking spends no lens's turn.

**(5) Turn scouting on.** Set `AGENT_NOTES_SCOUT` to `true` in `$SETTINGS_FILE`'s `env` (§D.2). The heartbeat reads it at its next tick; no restart. Turned on with no `public.md`, scouting runs the home lenses only.

**(6) Summary:**

```
✅ Notes activated.

Public brief:  knowledge/public.md (N names, N sites, N facts, N topics)
Scouting:      AGENT_NOTES_SCOUT=true in .claude/settings.local.json
Runs:          beside each brain refresh, while the heartbeat has a runner; at most 3 notes a day, 1 while none gets started
Try it now:    /heartbeat scout in any Claude Code tab; under another host, the plugin CLI's `heartbeat emit scout`
```

## Remove

- Set `AGENT_NOTES_SCOUT` to `false` in `$SETTINGS_FILE`'s `env` (§D.2); scouting stops at the heartbeat's next tick. Notes already sent stay in the list.
- `AskUserQuestion`: "Also delete `knowledge/public.md`?" (Yes/No). Default to keeping it: it holds nothing private, and turning scouting on again reuses it.
