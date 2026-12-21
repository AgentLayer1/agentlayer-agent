# Explainer and product demo (explainroo)

explainroo writes nothing itself: you write `script.md` (the narration) and `scenes.js` (the pictures), and its steps make the voice, check the layout, and render. Its own docs are the craft guide, written for coding agents; this playbook adds only the brief, the house rules, and the review bar.

## Its docs drive the build

1. **Before writing anything:** `video_docs({ engine: 'explainroo' })`, its start page (`explainroo docs`). Read it whole and follow its order of work.
2. **At each step, its topic:**

| Step | Topic |
|---|---|
| Writing `script.md` | `writing` |
| Planning the scenes | `pictures` |
| Writing `scenes.js` | `scene-api`, and `troubleshooting` before the first scene |
| A product demo | `product-demos` |
| A tall or square video | `sizes`, and `short-video` for Shorts, TikTok or Reels |
| A ready-made shape (launch, short, ad) | `formats` |

   A long topic: `video_docs({ engine: 'explainroo', topic, sections: true })` lists its sections, then `section` prints only the one needed.
3. **Where its docs and this playbook differ, this playbook wins on three things:**
   - A command its docs say to run (`voice`, `words`, `check`, `sheet`, `still`, `render`, `verify`) goes through `video_step({ dir, step })`, never the shell.
   - Its posting, sharing, account, AI image, AI clip and paid voice steps are skipped. When the operator wants one, name the command for their own terminal and what it costs or sends.
   - The watermark stays off.

## The loop

1. **Script.** Write `script.md` from the brief's Facts only, in the brief's length. Names the voice may misread get the `{shown|spoken}` form its `writing` topic describes. Then `video_step({ dir, step: 'voice' })`.
2. **Unconfirmed words.** A word the speech check couldn't confirm: listen to the report. Said right but heard differently (a number read as digits, a name spelled another way), add it to `heard` in `video.json`, as the report suggests. Said wrong, respell it with `{shown|spoken}` and run `voice` again.
3. **Scenes.** `video_step({ dir, step: 'words' })` for the cue words, then write `scenes.js`, one function per scene, placing everything from `s.safe` and using the brief's assets.
4. **Check until clean.** `video_step({ dir, step: 'check' })`; fix every error and every warning, then run it again. A hint gets a decision, not silence.
5. **Look at it.** `video_step({ dir, step: 'sheet' })`, then `Read` the sheet like a viewer: is each picture big enough, does each scene show what its words say, is anything empty, crowded or cut off? A doubtful frame gets `video_step({ dir, step: 'still', times: ['scene@2'] })` at full size. Fix, check, and look again.
6. **Render.** `video_step({ dir, step: 'render' })`, then `video_step({ dir, step: 'verify' })`. Its last line is the verdict. A verify that can't run (no `ffprobe`) is reported as not verified, with `brew install ffmpeg` as the fix, never as passed.

## A product demo

- Footage comes from the brief: a `browser_record` capture of the app or site, already in `assets/`. It plays with `s.clip`, inside a browser or window frame, with the narration's words cueing what it shows.
- Re-record rather than stretch: footage that runs much longer or shorter than its scene is recorded again with fewer or more steps.
- A real screen holds real data: check every frame for names, emails, customer records or keys, and crop or re-record before the render.

## Reply

The video's path (`out/video.mp4`), its subtitles and cover beside it, its length, verify's verdict in its own words, and what nobody checked: the audio by ear, and how it plays on the platform it's for.
