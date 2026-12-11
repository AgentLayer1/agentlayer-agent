---
title: Responsibilities, not tasks
sources: [seeded by /agentlayer:init]
created: {{INIT_DATE}}
updated: {{INIT_DATE}}
---

# Responsibilities, not tasks

A way of handing work to an agent: give it an ongoing outcome to own, with a written agreement, instead of a stream of one-off prompts. Nick Baumann (OpenAI) described it in "How to give your dot responsibilities"; Riley Brown later turned his table into the ROCKETS template.

## The distinction

- **A task** is prompted: an input, an output, done. "Check whether my editor has the brief."
- **A responsibility** is an outcome the agent keeps owning: "watch for missing briefs, footage or access, and tell me who can fix it." Baumann's test: if you still have to tell the agent every time there's a launch, you're still the one keeping an eye on launches. What moves to the agent is the **remembering**, not just the doing.
- **Short-term responsibilities** are projects with an end ("own finding movers until one is booked at a good rate"). **Indefinite ones** run until retired (weekly expenses, keeping two calendars in step).
- Baumann sorts agent help into three kinds: **proactive small delights** (a package arrived) are nice but change nothing, **prompted big efforts** are tasks, and **ongoing responsibilities** are what actually take things off a person's mind.

Two agents can share one responsibility, each owning a side: a work agent copies trip invites to the personal calendar; the personal agent emails each week's expenses, with receipts, to the work agent, which checks them against policy and files them. The person hears only about reimbursements and whatever needs them.

## The failure mode it fixes

Agents already take on responsibilities without saying so. With nothing written down, overlapping instructions pile up into "a nasty web of tasks", most with no defined good outcome. The symptom: an agent whose unprompted messages are more often unhelpful than helpful.

## The agreement: one row per responsibility

| | Field | Decides |
|---|---|---|
| R | Responsibility | what's handed off and the outcome wanted |
| O | Operations and scope | which sources it reads, what it may do on its own, what needs approval |
| C | Cadence and triggers | what it watches for or when it checks, with the time zone |
| K | Key result ("done when") | what a good result is and how it's verified; for recurring work, what counts as done this time |
| E | Engagement | when it messages, where, and **when it stays quiet** |
| T | Term | when it stops, or how long before a review; never open-ended by default |
| S | Status | proposed, active, blocked, paused or done, a link to the real check, and the last result it verified |

**Cadence is when the job runs; engagement is when the person hears about it.** Keeping them apart stops a frequent check from becoming frequent noise.

**The row is an agreement, not a mechanism.** It grants no access and runs nothing. The real schedule and permissions are checked where they live, and a row goes active only after its check has been set up and verified.

## Operating rules

- **One shared page plus one standing instruction**: the agent reads the page before acting on or changing any responsibility.
- **On a hand-off, look for overlap first.** A one-off is just done as a task. If the agent can't set up the check, it says what's missing.
- **Retiring a responsibility stops its checks**, then updates the row. A periodic review flags overlaps and jobs that quietly stopped working.
- **A good responsibility is a trigger, a watch and a hand-back**: free trials flagged days before they charge and cancelled on a yes; a thread waiting on someone, followed up with a drafted reply after two business days.
- **The agent proposes new responsibilities before taking them on.** A good opener: "Based on our work together, what are the top 5 responsibilities you could take on for me?"
- **The inventory prompt** audits what's running: "What are you keeping an eye on for me right now? For each one, what did I ask you to handle, when do you check, and when should I expect to hear from you? Flag anything we talked about but never set up." Comparing the answer with the real schedules catches stale jobs and ones that never started.
- **The reset prompt** stops every responsibility and its checks but keeps the memory, and flags anything it couldn't turn off. The jobs go; the knowledge stays.
- **Pilot before scheduling**: one job, one source, one decision kept for the person. Run it once by hand, then feed it an empty or ambiguous input; it should report "nothing" rather than invent something.
- **Keep kinds of evidence apart in reports**: work someone reported, changes the agent inspected, results it tested, decisions the person approved.
- **A blocker alert repeats until it's resolved.** Publishing, outreach, permission changes and decisions about people stay with the person.
- **Track each input's id** (a ticket id, a video id) so a retry never does the same work twice.

## In your agent

Your agent keeps them as files, one per responsibility in `extensions/responsibilities/`, each the agreement above: what it owns, its schedule or the events it answers, when it speaks, what it may read and do, its done-when and its review date. The heartbeat runs them; its own jobs (keeping your tasks proposed, scouting for notes) are responsibilities too. The `responsibilities` skill takes one on with you (an interview, a hand-run pilot with the empty case, then a pilot whose first unattended run reaches you), suggests the ones worth taking on from your own work, and runs the inventory and reset prompts. You see them all on the dashboard's Heartbeats page and in the cmux sidebar, and run, pause or resume one from any session. The routines ship as proposed responsibilities you switch on: the morning brief and evening wrap run unattended and leave their report, while goals and the self-review need you in the session, so their job only puts a card on the deck at the right time.

## See also

- [[concepts/markdown-native-task-management]]: tasks as files, the "task" side of the distinction
- [[concepts/self-evolution-loop]]: the monthly review a responsibility review could join
