---
title: Scout for notes
category: briefings
owns: Once the brain is fresh, the operator hears about the few things in the world or the home worth acting on this week, as notes, never more than the day's cap.
status: active
handler: scout
schedule: heartbeat
schedule-text: Beside each brain refresh, while notes are on and the day has room
done-when: Each refresh that had room for notes was followed by one scouting pass through the lens the code picked.
engage: silent
tools: [note_add]
timeout: 20m
---
The heartbeat's code runs this job: it picks the lens (the web, through `knowledge/public.md` alone, or one of the home's), writes the scout's brief, and holds its calls that leave the machine to carrying no email and no private name. It runs beside each brain refresh while `AGENT_NOTES_SCOUT` is on and the day's notes have room. Pause this responsibility to stop it without turning notes off.
