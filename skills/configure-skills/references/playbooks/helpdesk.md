# Helpdesk pack

## Set up

Gives the agent a support helpdesk through one tool surface, whichever helpdesk it is: `helpdesk_connections` lists the configured helpdesks, `helpdesk_tickets` lists tickets updated in a window, `helpdesk_ticket` reads one ticket's whole conversation, `helpdesk_attachment` downloads a log or screenshot from it into a temp folder, `helpdesk_accounts` and `helpdesk_lookups` list accounts and reference data (statuses, categories, tags, teammates, macros), `helpdesk_stats` counts the open tickets updated in a window (numbers only, the read sync runs), `helpdesk_note` adds a **private note** that agents see and the customer never does, and `helpdesk_assign` assigns a ticket to a teammate (SupportCandy). Those are the pack's two writes, there so the agent can leave a draft reply or a finding and hand the ticket to the person who sends it. No tool replies to a customer, changes a ticket's status or closes it. Tickets come back with the people on them (the customer, the assignee, each message's author) so the agent can find the account and answer by name. Two connectors ship: **SupportCandy** (the WordPress helpdesk plugin) and **Pylon**.

**(1) Pick the helpdesk(s)** (`AskUserQuestion`, multi-select): SupportCandy · Pylon. With both configured, each call names the one it means.

**(1b) Which project is it for?** One connection is one SupportCandy site or one Pylon workspace, and it usually serves one project's support. For each helpdesk picked in (1), ask (`AskUserQuestion`) which project this connection is for. Offer up to three of the home's projects (`projects/*/README.md`; prefer ones whose README mentions support, a helpdesk or the app, then the most recently updated), plus **No project**; "Other" takes any other project's slug. When the helpdesk skill's setup handed off for a project, that project is the answer: don't ask again.

- **A project** names the connection after its slug, and every key it uses carries that name as a suffix, uppercased with anything but letters and digits as `_` (project `acme-shop` → `SUPPORTCANDY_URL_ACME_SHOP`, `PYLON_API_TOKEN_ACME_SHOP`). Its queue profile gets `connection: <slug>` (step 6), so that project's tickets always come from that site. If the project shares a site or workspace already set up for another project, say which connection to reuse instead, and no new keys are written.
- **No project** is the **default** connection, on the plain keys below (`SUPPORTCANDY_URL`, `PYLON_API_TOKEN`). Calls and profiles that name no connection use it.

A named connection reads only its own keys and never borrows the default's, since those reach a different site. Then ask whether another project needs a connection, and repeat until the operator says no. Re-running this walk adds more and never overwrites a line that exists.

**(2) Pick the level** (`AskUserQuestion`):

> **What may the agent do in the helpdesk?**
> - Read tickets, leave draft notes and assign tickets (Recommended) — grants every helpdesk tool
> - Read only — grants `helpdesk_connections`, `helpdesk_tickets`, `helpdesk_ticket`, `helpdesk_attachment`, `helpdesk_accounts`, `helpdesk_lookups` and `helpdesk_stats`; no notes

**(3) SupportCandy** — surface these steps verbatim; they happen on the WordPress site, as an admin:

1. **Turn the REST API on:** SupportCandy → Settings → Advanced → REST API. While it's off the plugin registers no REST routes at all, so every call returns 404.
2. **Make an agent role for the assistant:** SupportCandy → Agent Roles → add a role (e.g. "Assistant") that can **view tickets** and **view and add private notes**, and nothing else: no reply, no status or category changes, no delete. The plugin checks reply and private-note rights separately, so this role can leave notes but can't answer a customer, whatever is asked of it. For the agent to assign tickets as well, also tick **Assign Agents** for the assignment states it should hand off (unassigned, and assigned to me).
3. **Make a dedicated WordPress user** (Users → Add New, e.g. `support-assistant`) with the lowest WordPress role the site allows, then add it under SupportCandy → Agents with the role from step 2. Never reuse a person's login: every note it writes is attributed to this user.
4. **Keep the API out of the page cache.** A caching plugin can save the answer to the assistant's API reads and hand it to anyone who asks for the same address, login or not, since the application password travels in a header rather than a cookie. Reads then go stale, and the ticket list is readable without a login. In LiteSpeed Cache, turn off **Cache → Cache REST API**, or add `/wp-json/supportcandy/` to **Excludes → Do Not Cache URIs**; then purge the cache. Other caching plugins have an equivalent exclude.
5. **Create its application password:** Users → that user → Application Passwords → name it after this agent → Add, and copy the password. WordPress only offers this on an HTTPS site.
6. For each connection, ask for the site address and the username (`AskUserQuestion`; neither is a secret) and write them with §D.2: `SUPPORTCANDY_URL` (the site root, e.g. `https://help.acme.test`) and `SUPPORTCANDY_USERNAME`, or `SUPPORTCANDY_URL_<NAME>` and `SUPPORTCANDY_USERNAME_<NAME>` for a named one. Steps 1–5 happen on each site.
7. Ensure the secret store exists (§D.1) and have the operator add one password line per connection, in their editor:
   ```
   SUPPORTCANDY_APP_PASSWORD=xxxx xxxx xxxx xxxx xxxx xxxx
   SUPPORTCANDY_APP_PASSWORD_<NAME>=xxxx xxxx xxxx xxxx xxxx xxxx
   ```

**(4) Pylon** — a Pylon admin mints an API token under Settings → API. The token reads the whole workspace, and notes are posted as the token's user. Ensure the secret store (§D.1) and have the operator add `PYLON_API_TOKEN=…` in their editor, plus `PYLON_API_TOKEN_<NAME>=…` for each named workspace.

**(5) Grant** via §E: `mcp__plugin_agentlayer_agent__helpdesk_connections`, `mcp__plugin_agentlayer_agent__helpdesk_tickets`, `mcp__plugin_agentlayer_agent__helpdesk_ticket`, `mcp__plugin_agentlayer_agent__helpdesk_attachment`, `mcp__plugin_agentlayer_agent__helpdesk_accounts`, `mcp__plugin_agentlayer_agent__helpdesk_lookups`, `mcp__plugin_agentlayer_agent__helpdesk_stats`, and, at the recommended level, `mcp__plugin_agentlayer_agent__helpdesk_note` and `mcp__plugin_agentlayer_agent__helpdesk_assign`.

**(6) Offer each project its queue profile** (`AskUserQuestion`, one question per project from 1b that has no `projects/<slug>/helpdesk.md` yet): "Set up <slug>'s support queue now?" A profile is the queue's own workflow: its connection, which statuses count as open, what the pulse does and how often, the bug lifecycle, replies, context and any routines of its own. The helpdesk skill's setup interview writes it, with `connection: <slug>` already filled in, and tunes it later. A yes is done after the relaunch, since the interview lists the helpdesk's connections and statuses: carry `/agentlayer:helpdesk setup <slug>` into the summary for each. A **No project** connection gets no profile here; any project can use it later through setup by leaving `connection` out.

**(7) Summary:**

```
✅ Helpdesk pack activated.

Helpdesks:              <SupportCandy / Pylon>
Connections:            <no project (default) / <slug> for each project, …>
Tool permissions:       helpdesk_connections, helpdesk_tickets, helpdesk_ticket, helpdesk_attachment, helpdesk_accounts, helpdesk_lookups, helpdesk_stats[, helpdesk_note, helpdesk_assign]
Settings env:           SUPPORTCANDY_URL[_<NAME>], SUPPORTCANDY_USERNAME[_<NAME>]   (SupportCandy)
Secret lines to add:    SUPPORTCANDY_APP_PASSWORD[_<NAME>] and/or PYLON_API_TOKEN[_<NAME>]  (in .state/secrets/.env)

Relaunch to load the secrets, then check with: "list helpdesk tickets from the last day".
Then: /agentlayer:helpdesk setup <slug> for each project's queue, and /agentlayer:helpdesk pulse <slug> once it's written.
A 404 means the REST API is off; a 401 means the password, the username, or the user isn't a SupportCandy agent.
```

## Remove

- Revoke `helpdesk_connections`, `helpdesk_tickets`, `helpdesk_ticket`, `helpdesk_attachment`, `helpdesk_accounts`, `helpdesk_lookups`, `helpdesk_stats`, `helpdesk_note` and `helpdesk_assign` from `permissions.allow` (§E remove helper).
- `AskUserQuestion`: "Also remove the helpdesk keys?" (Yes/No). If yes, delete `SUPPORTCANDY_URL` and `SUPPORTCANDY_USERNAME` and every `_<NAME>` variant from `$SETTINGS_FILE` `env` (§D.2), and tell the user to delete `SUPPORTCANDY_APP_PASSWORD` and `PYLON_API_TOKEN`, with every `_<NAME>` variant, from `.state/secrets/.env` in their editor (§D.1).
- Remind them the WordPress user and its application password still exist on the site: revoke the password under Users → that user → Application Passwords.
- Queue profiles (`projects/*/helpdesk.md`) stay, but a `schedule` in one keeps sync nudging routines the revoked tools can't run. `AskUserQuestion`: "Stop sync's helpdesk nudges?" (Yes/No). If yes, remove the `schedule` line from each profile that has one, and leave the rest of the profile as written.
