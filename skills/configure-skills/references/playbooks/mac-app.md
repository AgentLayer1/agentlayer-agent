# Oppi for Mac

## Set up

A menu bar app that shows every agent on this Mac: its inbox, jobs, tasks and reports. It runs their heartbeats out of sight, sends their notifications, and opens sessions in Rex or cmux, or copies the command for any other terminal. It's optional and open source, one app serves all the agents, and it writes nothing in the home but the calendar file of an agent the operator shares one with.

**(1) Check** the Mac: `sw_vers -productVersion` must say macOS 26 or later. On an older one, say so and stop. A missing app holds nothing else back: the same page opens in any browser from `dashboard.sidebar.html`, and the heartbeat runs without the app too: `/heartbeat` in a Claude Code tab, or `heartbeat run --engine=codex` from the plugin's CLI in a terminal.

**(2) Send them to the downloads.** Both are the operator's to install:

1. **Oppi for Mac**, from https://agentlayer.one/oppi#mac-app: open the disk image, drag Oppi onto Applications, then open it from there.
2. **A terminal for the sessions it opens**, when neither Rex nor cmux is in `/Applications` or `~/Applications`. Recommend **Rex** (https://superlogical.com/rex/download): free, sessions keep running when its window closes, and each tab says whether its agent is working, waiting or done. **cmux** (https://cmux.com) is the open-source choice. Any other terminal works too, by pasting.

Wait for them to say it's done, then check that `ls -d /Applications/Oppi.app ~/Applications/Oppi.app` lists one of them.

**(3) The first minute in the app.** Settings opens by itself. Give them these, with this home's path filled in:

1. **Agents** → **Add an Agent…** → `<HOME_DIR>`.
2. **Workstation** → Rex, cmux, or None to copy the command.
3. **Heartbeat** → **Run with** first: **Claude** or **Codex**, whichever this agent uses, or **Checks only** on a Mac with neither. Then switch it on, for the agent's jobs to run while the app is open. With **Checks only**, take out a cron line that ticks this agent, or end it with `--checks`. Then **General** → **Open at login**, so they still run after a restart.
4. macOS asks about notifications once a heartbeat is on. **Notifications** turns them off, or on again.
5. Only if they want the agent to know their week: **Calendar** → **Allow**, then tick the calendars this agent may see. It gets titles, times and calendar names, never places, notes or guests; they go to its AI provider, and can stay in its reports and session notes.

**(4) Summary:**

```
✅ Oppi for Mac ready.

App:        in Applications, 🐙 in the menu bar
This agent: add it in Settings → Agents (<HOME_DIR>)

Guide: https://agentlayer.one/docs/workstation/mac-app
```

There's nothing for configure to take out again: the app is the operator's to quit and delete, and the uninstall guide lists what it leaves.
