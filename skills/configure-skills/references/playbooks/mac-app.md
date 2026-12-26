# Oppi for Mac

## Set up

A menu bar app that shows every agent on this Mac: its inbox, jobs, tasks and reports. It runs their heartbeats out of sight, sends their notifications, and opens sessions in cmux or Rex, or copies the command for any other terminal. It's optional and open source, one app serves all the agents, and it writes nothing in the home. There is no download yet, so the operator's own Mac builds it.

**(1) Check** what the build needs:

```bash
sw_vers -productVersion
xcodebuild -version
```

It takes macOS 26 or later and Xcode 27.3 or later, the full app from the App Store (the Command Line Tools can't build it). When either is missing, say which and what it takes, add that the pack is there to come back to, and stop. A missing app holds nothing else back: the same page opens in any browser from `dashboard.sidebar.html`, and `/heartbeat` runs in a Claude Code tab.

**(2) Hand over the install line.** The shell sandbox can't build an app, so the operator pastes it in their own terminal:

```
( git clone https://github.com/AgentLayer1/oppi-mac.git ~/Developer/oppi-mac && ~/Developer/oppi-mac/Scripts/install.sh )
```

It builds the app, puts it in Applications and opens it. When `~/Developer/oppi-mac` is already there, the line that updates it is:

```
( git -C ~/Developer/oppi-mac pull --ff-only && ~/Developer/oppi-mac/Scripts/install.sh )
```

Wait for them to say it finished, then check with `ls -d /Applications/Oppi.app`. When the build failed, read what they paste and say what it means; never build it another way.

**(3) The first minute in the app.** Settings opens by itself. Give them these, with this home's path filled in:

1. **Agents** → **Add an Agent…** → `<HOME_DIR>`.
2. **Workstation** → cmux, Rex, or None to copy the command.
3. **Heartbeat** → on, for the agent's jobs to run while the app is open. Then **General** → **Open at login**, so they still run after a restart.
4. macOS asks about notifications once a heartbeat is on. **Notifications** turns them off, or on again.

**(4) Summary:**

```
✅ Oppi for Mac ready.

App:        in Applications, 🐙 in the menu bar
This agent: add it in Settings → Agents (<HOME_DIR>)

Guide: https://agentlayer.one/docs/workstation/mac-app
```

There's nothing for configure to take out again: the app is the operator's to quit and delete, and the uninstall guide lists what it leaves.
