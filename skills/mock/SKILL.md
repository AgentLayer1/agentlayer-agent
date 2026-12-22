---
name: mock
description: >
  Mock a screen as one clickable HTML page, to agree on it before it's built. Triggers on "mock this
  up", "html mock", "mock UI", "mockup", "what would this look like", or /mock.
allowed-tools: AskUserQuestion, Read, Edit, Glob, Grep, Bash, mcp__plugin_agentlayer_agent__report_write, mcp__plugin_agentlayer_agent__browser_screenshot, mcp__plugin_agentlayer_agent__browser_record
---

# Mock

One self-contained HTML file in `<HOME>/reports/mocks/` that shows what a screen looks like and how it behaves, so people can agree before anyone builds it. It is never saved in a project folder or a code repo, and it is a picture, not a start on the real code: building it is the engineer skill's feature playbook.

## Steps

1. **Name the screen and what the mock has to settle.** Ask only when the request leaves the screen itself unclear. If `reports/mocks/` already has a mock of it, this is a new round: edit that file.
2. **Take the look from the product.** Read its real colours, radii, fonts and components (theme CSS, the Tailwind config, the component library, a screenshot the operator gave), and reuse the components it already has, so each piece maps to something buildable. A product with no look yet gets one chosen on purpose, with the host's design skill when it has one.
3. **List the states** before writing: the main path, then empty, loading, error, no permission and several items, whichever the screen can really reach. Competing layouts are one more control on the same page, never a second file.
4. **Write the page** from [the template](references/template.html). Keep its mock bar and script; replace the product styles, `CONTROLS` and `render`.
   - Every state opens from a link (`#state=sent&role=viewer`), which the template does for anything in `CONTROLS`.
   - `data-go="state=sent"` on an element makes a click move to that state.
   - `data-note="…"` on an element is a build note: what the piece needs, or what it reuses. Add `data-undecided` when it's still a decision.
   - Everything is inline: no CDN, web font, remote image or `fetch`, so it opens from disk and can be sent to someone.
   - Names, ids and amounts are invented, never copied from a real customer or a screenshot of one.
5. **Save it** with `report_write`: `category: 'mocks'`, `ext: '.html'`, `skill: 'mock'`, the whole page as `body`. That dates the file and lists it with the reports. When it belongs to a project, link it from the task it's for, or from the project's README when there is no task.
6. **Check it.** `browser_record` clicks the main path with a screenshot step after each click; `browser_screenshot` takes each remaining state by its link (`file://<path>#state=empty`), one of them dark when the product has a dark theme. Read the images and fix what they show. Without the Browser pack, say the page is unchecked.

## Hand over

The path on its own line, then a short table of the states with the link ending for each, the decisions still open (the `data-undecided` notes), and anything you didn't check.

A change is an `Edit` to the same file, so links to it keep working; git keeps the earlier rounds.
