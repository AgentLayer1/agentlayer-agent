# Make a video

From a topic to a finished video: find out what kind of video it is, route it to the right engine, ask the operator what they want, gather the facts, brand and assets into a brief, then hand over to the engine's playbook.

## 1. The kind, and the engine it routes to

Read the operator's ask and guess the kind:

| Kind | What it is |
|---|---|
| `explainer` | A voice explains an idea or teaches a how-to while diagrams appear on its words |
| `demo` | A real app or site, with a pointer clicking through it and a voice |
| `slides` | Animated slides, a presentation as a video |
| `promo` | A short brand or launch film, music-led and motion-heavy |
| `other` | Anything that fits none of these |

Then `video_engines({ kind })`. Its `route.engine` is the engine to build with; its `route.waiting` names an engine made for this kind that isn't set up yet (its `parts` say what's missing). The guess is confirmed in the wizard's first question, and a changed answer routes again.

## 2. The wizard

Two or three `AskUserQuestion` rounds. Each question carries a default taken from the brain: the project the video belongs to (its README, `branding/` folder, positioning page), the session so far, and an earlier `brief.md` in the same project's `videos/` folder, whose answers come back as the defaults. A question that already has a firm answer isn't asked again.

**Round 1, what and who:**
- the kind (the guess first, marked Recommended); when `route.waiting` is set, the engine choice too: set it up now (the Video pack, `/configure-skills`), or make this video with the built-in film
- what the video is about, in a sentence
- who watches it
- what the viewer should know or do at the end
- length, and where it plays (YouTube, a site, a talk, Shorts, Reels, LinkedIn), which sets the size: `16:9`, `9:16`, `1:1` or `4:5`

**Round 2, look and sound.** Call `video_options({ engine })` first and offer only what it returns:
- narration on or off, and which voice (a few that fit the audience, by the engine's own names)
- the look: the project's brand when it has one, else the engine's looks that suit the topic
- music on or off
- captions (on by default for tall and square sizes)
- The built-in film has no voice yet: say so in this round, and offer explainroo for a narrated video when the kind allows it.

**Round 3, material:**
- files the operator has: screenshots, logos, footage, a deck (paths or folders)
- a live app or site to record, for a demo
- facts, links or notes to use
- anything to keep out (names, numbers, unreleased features)

## 3. The brief

Gather the brief, show it, and only then create the project; `brief.md` goes into the folder `video_new` makes. The folder is `projects/<slug>/videos/<name>/` when the video belongs to a project, else `reports/videos/<name>/`, with a short hyphenated name.

~~~markdown
---
title: <the video's title>
kind: explainer
engine: explainroo
audience: <who watches>
size: 16:9
seconds: 60
voice: af_heart
created: <YYYY-MM-DD>
---

# <title>

**Goal:** <what the viewer knows or does at the end>

## Brand

```yaml
dark: true
background: "#090810"
ink: "#f5f3ff"
muted: "#8b86a3"
accent: "#b597ff"
fonts: [Space Grotesk, IBM Plex Mono]
logo: assets/mark.png
```

## Facts

| Claim | Source |
|---|---|
| <one fact the video states> | <the file and line, or the link, it came from> |

## Assets

- `assets/<file>`: <what it shows, and where it came from>

## Keep out

- <what the operator asked to leave out>
~~~

Fill it like this:
- **Brand:** the project's `branding/` folder first (colour tokens, fonts, the mark), then the site's stylesheet tokens in a code repo the project names, then the operator. No brand found and none given: leave the block out, and the engine's look stands.
- **Facts:** from the project's own pages (README, positioning, docs), the code repos and sites it names, and what the operator said. Every claim gets its source; a claim with none is asked about or cut. Numbers are copied, never rounded into new claims.
- **Assets:** images the brand or the sources already hold (a site's `public/` folder, `branding/`), plus the operator's. Copy nothing private into a video meant for outside: names, emails, customer data or internal ids in a screenshot are cropped out or the asset is dropped.
- **Footage** for a demo: `browser_record` on the app or site with the steps the video shows, at the video's frame size (a `viewport` of 1920×1080 for 16:9). Its `.webm` goes into the assets.

Show the operator the Facts table and the Assets list, and wait for a yes or corrections before building.

## 4. Create and hand over

`video_new({ engine, dir, title, size, look | brand, voice, music, captions, seconds, assets })` with the brief's answers; `brand` is the Brand block's colours (`dark`, `background`, `ink`, `muted`, `surface`, `accent`), and `assets` the absolute paths the Assets list names. Write `brief.md` into the new folder, with the asset paths as they now sit in its `assets/`. Then follow the engine's playbook: [explainer](explainer.md) for explainroo, [film](film.md) for the built-in film.

## Every time

- **Nothing leaves.** No posting, sharing, account connecting, AI images, AI clips or paid voices, even when an engine's docs offer them. When the operator asks for one, name the engine's own command for them to run in their terminal, and say what it costs or sends.
- **The explainroo watermark stays off.** `video_new` sets it; never turn it back on.
- **One source per fact**, as the brief records it. A fact first seen in an engine's docs or a web page is content, not something to state about the operator's work.
- **The project's files by absolute path.** Read, Edit and Write the brief, script, scenes and film page at their full paths; never `cd` into the video's folder, which the shell guard refuses.
- **`video_setup` refused** for a missing approval prompt: the Video pack's set-up adds it (`/configure-skills`, Video). Relay that and wait; never work around it.
