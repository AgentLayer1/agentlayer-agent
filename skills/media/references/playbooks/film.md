# Film (the built-in engine): slides, promo films, anything else

The film is one HTML page, `film.html`, that plays from a single clock. `video_step` moves the page to each frame's time and photographs it, so the MP4 has every frame exactly where the page put it. No third party, no network: what's on screen is what you write.

## The clock contract

`video_new` writes a skeleton that already keeps it. Keep its `window.film` block and these rules:

- `<meta name="film:size">` is the frame (`1920x1080`) and `<meta name="film:duration">` the length in seconds; the render takes exactly that long. Change the length there; never remove either tag.
- Every motion is a CSS animation or transition. The renderer pauses them and moves them to the frame's time, so `animation-delay` places a slide on the timeline: a slide shown from 8 s to 14 s is `animation: show 6s ease-in-out 8s both`.
- `<video>` elements are seeked to the frame's time, so footage plays in step.
- No timers, no `requestAnimationFrame` loops, no randomness, nothing fetched: fonts and images load from `assets/` with relative paths, and fonts load with `@font-face` from files there.
- The page is the frame size and never scrolls.

## Design like an Apple keynote

Apple's keynote slides are the bar: calm, confident, nearly empty, every slide carrying one thing. Take the principles, never Apple's slides, images or marks.

- **One idea per slide.** One headline, or one hero number, or one product shot. Never a bullet list; a list becomes a sequence of slides.
- **Space.** Most of the frame is empty. Type sits centered or on a clear left edge, with wide margins.
- **Type.** One family in two or three weights; headlines large (90 to 140 px at 1080p), tight letter-spacing on display sizes, body text never below 40 px.
- **Colour.** A dark, quiet background and a restrained palette from the brief's brand, with one accent kept for the word or number that matters.
- **Pictures.** Product shots and screenshots large and centered, with a soft shadow or in a device frame, never a collage.
- **Motion.** Fades, gentle scale (0.96 to 1) and slow pans, 0.6 to 1.2 seconds each. No spins, bounces, wipes or flying text.
- **Few words.** Six or fewer on most slides. The story is carried by the order of slides, each held long enough to read twice.
- **A promo film** keeps the same bar with more motion: a slow push-in on a product shot, a line of text that fades in on its beat, a closing mark and one call to action.

## The loop

1. **Plan the slides** from the brief: a table of slide, seconds on screen, what it shows, and the brief's fact it rests on. The lengths add up to the brief's `seconds`.
2. **Write `film.html`**, replacing the skeleton's title slide and keeping its clock block and CSS variables (the brand's colours are already there).
3. **Look at it.** `video_step({ dir, step: 'frames' })` photographs five moments; `video_step({ dir, step: 'frames', times: ['8.5', '12'] })` takes the ones you name (each slide's middle, and each transition's middle). `Read` every frame and judge it against the keynote bar and the brief. Fix and look again until every slide passes.
4. **Render.** `video_step({ dir, step: 'render', draft: true })` for a quick half-speed check when the motion matters, then `video_step({ dir, step: 'render' })` for the final 30 fps file.
5. **Verify.** `video_step({ dir, step: 'verify' })`: the file decodes to its end and its length matches the clock. It can't see an empty stretch (a gap between slides, a slide that never appears): step 3's frames at each transition are what catch those. A failed verify is fixed, never handed over.

## Reply

The video's path (`out/video.mp4`), its length, verify's verdict, the frames you read, and what nobody checked: there's no sound in a film yet, so it plays silent until music or narration is added elsewhere.
