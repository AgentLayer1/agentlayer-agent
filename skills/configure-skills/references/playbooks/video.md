# Video pack

## Set up

The Video pack lets the media skill make videos on this computer. Two engines sit behind it:

| Engine | Makes | Needs |
|---|---|---|
| The built-in film | Animated slides, promo films, anything else | ffmpeg, and the Chromium the plugin already installs |
| explainroo (optional, MIT, fetched by npx at a pinned version, never added to the plugin) | Narrated explainers and product demos | Node.js 20.11+ (`npx`), ffmpeg with `ffprobe`, Google Chrome or Chromium, and its voice runtime and models (about 860 MB, in `~/.cache/explainroo`) |

Nothing either engine does posts, shares, signs in to a service or spends money; those steps aren't reachable from the tools.

**(1) Grant the tools.** `AskUserQuestion`:

> **Turn on the Video pack?**
> Adds the video tools to `permissions.allow`, so making a video doesn't prompt at every step. Downloads still ask every time.
>
> - Yes, grant them
> - Skip

If yes: add `video_engines`, `video_options`, `video_docs`, `video_new` and `video_step` to `permissions.allow` via §E. Then add `video_setup` to `permissions.ask` via §E's Ask step when it's missing, whatever the answer: it downloads, so it asks before every call, and the server refuses it in a home whose `permissions.ask` doesn't name it.

**(2) Check** what this machine has: `video_engines()`, and read each engine's `parts`.

**(3) A missing program** is the operator's to install. Print the line for their system and stop; never run it.

| System | Line |
|---|---|
| macOS | `brew install ffmpeg` (brings `ffprobe`; a standalone ffmpeg build often lacks it), and `brew install node` for explainroo |
| Linux | the distribution's `ffmpeg` and `nodejs` packages (`sudo apt install ffmpeg nodejs`) |
| Windows | `winget install Gyan.FFmpeg` and `winget install OpenJS.NodeJS.LTS` |

A missing Chromium is the Browser pack's install: send them to its walk ([browser](browser.md)).

**(4) explainroo.** `AskUserQuestion`:

> **Also set up explainroo, for narrated explainers and product demos?**
> It downloads its voice runtime and models once, about 860 MB, into `~/.cache/explainroo`. Without it, every video is made with the built-in film, which has no narration yet.
>
> - Yes, download it now
> - Not now

If yes, and its programs answer: `video_setup({ engine: 'explainroo' })` (it asks the operator again before downloading). Then `video_engines()` once more.

**(5) Summary:**

```
✅ Video pack ready.

Built-in film:  ready     (slides, promo films, anything else)
explainroo:     ready     (narrated explainers, product demos)

Try: "make a 60-second explainer about <topic>" or "turn our Q4 plan into animated slides".
```

Mark each engine ready, or missing with what it lacks.

## Remove

- Revoke the video tool grants from `permissions.allow` (§E remove helper): `video_engines`, `video_options`, `video_docs`, `video_new`, `video_step`.
- explainroo, when it was set up, leaves files outside the home. They're the operator's to delete; print the line and never run it:
  - its runtime and models: `~/.cache/explainroo`
  - npx's copy of the package: each folder under `~/.npm/_npx/` whose `package.json` names `explainroo`
  - its keys folder, only if it exists: `~/.config/explainroo`

  One line for macOS and Linux, which lists what it deletes first:

  ```
  ( roo=$(grep -l '"explainroo"' ~/.npm/_npx/*/package.json 2>/dev/null | xargs -n1 dirname); echo ~/.cache/explainroo $roo; rm -rf ~/.cache/explainroo $roo )
  ```

- Videos already made stay in their project folders; their `out/` and `build/` folders can be deleted to free space.
