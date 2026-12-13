## 🎬 Media: what I can do

Give me a video or audio file on this computer (a path, or drag it in), or a YouTube link. A file's speech is transcribed on this Mac and never uploaded. A YouTube link uses captions a person wrote when it has them; otherwise its audio is transcribed here, since YouTube's machine-made captions get words wrong. Links to other video sites aren't fetched, so download those and give me the file. I ask you before fetching each link. Needs `yap` (`brew install yap`, macOS 26+) for speech, `ffmpeg` (`brew install ffmpeg`) for screenshots and the audio of links, and `uv` (`brew install uv`) for links.

| Ask | Playbook | You get |
|---|---|---|
| "What's in this video?", a YouTube link, `/media summarize` | **summarize** | A short summary, a timeline of what was said and shown, and the key points |
| "The ticket has a video", `/media ticket` | **ticket** | Steps to reproduce, expected vs actual, on-screen errors, and questions for the reporter |
| "Transcribe this", `/media transcribe` | **transcribe** | The transcript with a timestamp on every line |
| "Screenshot at 1:13", `/media screenshots` | **screenshots** | Still images at scene changes, at set times, or every few seconds |
| "Remember this meeting", a YouTube link to keep, `/media remember` | **remember** | The summary and transcript saved to the brain; the next compile files what it teaches into a concept article |
