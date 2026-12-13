# Media pack

## Set up

The media skill's tools (`media_transcribe`, `media_fetch`, `video_frames`) come with the plugin; what this pack sets up is the programs they run. Nothing here grants a permission: `media_transcribe` and `video_frames` are core, and `media_fetch` asks before every YouTube link.

| Program | For | Where |
|---|---|---|
| `uv` | YouTube links: it runs the latest yt-dlp each time | every system |
| `ffmpeg` | screenshots from video, and the audio of a YouTube video | every system |
| `yap` | transcribing speech on this Mac (Apple's on-device engine): recordings, and every YouTube video without a person's captions | macOS 26 or later only |

**(1) Check** what answers:

```bash
for program in uv ffmpeg yap; do command -v "$program" >/dev/null 2>&1 && echo "$program: yes" || echo "$program: missing"; done
```

On Linux and Windows, leave `yap` out: there's no on-device speech engine there yet, so a recording can't be transcribed, and a YouTube link uses its captions, YouTube's machine-made ones included.

**(2) A missing program** is the operator's to install. Print the line for their system and stop; never run it.

| System | Line |
|---|---|
| macOS | `brew install uv ffmpeg yap` (only the missing ones; `yap` needs macOS 26) |
| Linux | `curl -LsSf https://astral.sh/uv/install.sh \| sh` for uv, and the distribution's `ffmpeg` package (`sudo apt install ffmpeg`) |
| Windows | `winget install astral-sh.uv` and `winget install Gyan.FFmpeg` |

Then re-run (1) and carry on once everything answers, or note what's still missing for the summary.

**(3) Summary:**

```
✅ Media pack ready.

uv:       yes        (YouTube links)
ffmpeg:   yes        (screenshots, audio from links)
yap:      yes        (speech on this Mac)

Check with: "what's in this video? <a YouTube link>", or a recording's path.
```

There's nothing for configure to take out again: the tools are core, and the programs are the operator's to uninstall with the same package manager.
