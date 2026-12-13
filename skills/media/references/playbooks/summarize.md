# Summarize — what a recording says and shows (`/media summarize <file>`)

1. Follow [Read the recording](../../SKILL.md#read-the-recording).
2. `Write` `summary.md` into the capture folder:

```markdown
# <a title that names the topic, not the file>

<source path, or for a link its title, channel, date and URL> · <duration mm:ss> · spoken in <language>

## TL;DR
<two or three sentences>

## Timeline
| Time | Said | Shown |
|---|---|---|
| 00:12 | … | … (frames/<file>.png) |

## Key points
- …

## Open questions
- <only what the recording leaves unanswered; omit the section when nothing is>
```

The timeline keeps one row per real step or topic change, not one per transcript line; a link with chapters gets at least one row per chapter. An audio file, or a link fetched without its video, drops the Shown column. A YouTube link's times link to the moment (`<url>&t=<seconds>s`). When the operator asked a question about the video, answer it first, under the TL;DR, with the times that back it.

## Reply

The TL;DR, the number of key points, and the path to `summary.md`.
