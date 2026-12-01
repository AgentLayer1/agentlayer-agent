# Finances

## Set up

Sets up the finances project: a profile per company and for the operator, their tax obligations and accounts, and the categorising rules. No keys or permissions; the `finances` skill is granted at init.

**(1) Exchange rates.** The page's summaries switch between each entity's currency and USD at monthly central-bank reference rates from Frankfurter (no key; only currency codes and dates are sent). Add `api.frankfurter.dev` to `sandbox.network.allowedDomains` in `$PROJECT_SETTINGS` when it's missing (union, never replace), before anything renders the page. A refusal or an offline machine only means the USD view leaves lines out until the next render.

**(2) Profiles.** Open `<plugin root>/skills/finances/references/playbooks/tax/setup.md` and follow it from its first step. It creates `$PROJECTS/finances/` with an `entities/<slug>.md` per entity and runs the calendar. For a half-done pack, `packs_status` names what's left ("acme's bank accounts"): do only that part of the playbook.

**(3) Categorising rules.** When `projects/finances/RULES.md` is absent, run `bun "<plugin root>/skills/finances/scripts/rules.ts" init` and tell the operator the file is where their plain-language rules go ("Grab rides are transport").

**(4) Summary:**

```
✅ Finances set up.

Profiles:   projects/finances/entities/ (N companies, personal)
Calendar:   N deadlines filed as tasks
Rules:      projects/finances/RULES.md
Next:       drop statements into projects/finances/data/inbox/ and say "import my statements"
```

Finances can't be removed here: the project holds the operator's books and statements. Say so if asked, and point at archiving the project instead.
