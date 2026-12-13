/**
 * A YouTube video from its link turned into the same capture folder `media_transcribe` writes: YouTube's
 * own captions when it has them, else the audio transcribed on-device. The logic behind the `media_fetch`
 * MCP tool, outside the Bash sandbox.
 */

import { resolvesToPublicWeb } from '@/browser/page';
import { BROWSER } from '@/config';
import { label, stampedPath } from '@/media/files';
import {
  canTranscribe,
  engineFor,
  toMarkdown,
  writeTranscript,
  type Transcript,
  type TranscriptResult,
  type TranscriptSegment
} from '@/media/transcribe';
import { runGroup } from '@/shared/process-group';
import { untrusted } from '@/shared/untrusted';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

// uvx with @latest pulls each yt-dlp release as it lands, which is what keeps pace with YouTube. The operator's
// own yt-dlp config and plugins (cookies among them) stay out. Only YouTube's extractors run: others accept any
// host, or let the linked page name the next one, so a link could steer yt-dlp past the public-web check.
const YT_DLP = [
  'uvx',
  '--from',
  'yt-dlp[default]@latest',
  'yt-dlp',
  '--ignore-config',
  '--no-plugin-dirs',
  '--use-extractors',
  'youtube,youtube:tab'
];
const INFO_TIMEOUT_MS = 180_000;
const DOWNLOAD_TIMEOUT_MS = 1_800_000;
const SEGMENT_CHARS = 200;
const ENDS_SENTENCE = /[.?!…]["'”’)\]]?$/;

const Tracks = z.record(z.string(), z.array(z.object({ ext: z.string(), name: z.string().optional() })));
type Tracks = z.infer<typeof Tracks>;

const Info = z.object({
  _type: z.string().optional(),
  live_status: z.string().nullish(),
  id: z.string(),
  title: z.string().optional(),
  channel: z.string().nullish(),
  uploader: z.string().nullish(),
  duration: z.number().nullish(),
  upload_date: z.string().nullish(),
  language: z.string().nullish(),
  webpage_url: z.string().optional(),
  description: z.string().nullish(),
  chapters: z.array(z.object({ start_time: z.number(), title: z.string() })).nullish(),
  subtitles: Tracks.nullish(),
  automatic_captions: Tracks.nullish()
});

const Json3 = z.object({
  events: z
    .array(
      z.object({
        tStartMs: z.number(),
        dDurationMs: z.number().optional(),
        segs: z.array(z.object({ utf8: z.string() })).optional()
      })
    )
    .default([])
});

export const CaptionKind = { HUMAN: 'human', AUTO: 'auto-generated', TRANSLATED: 'auto-translated' } as const;
type CaptionKind = (typeof CaptionKind)[keyof typeof CaptionKind];

interface CaptionTrack {
  /** yt-dlp's key for the track, e.g. `en`, `en-GB` or a creator's named `en-eEY6OEpapPo`. */
  key: string;
  name: string;
  kind: CaptionKind;
}

interface Chapter {
  start: number;
  title: string;
}

interface FetchOptions {
  url: string;
  /** BCP-47 language wanted (default `en-US`): picks the captions, and the locale when there are none. */
  language?: string;
  /** Also download the video (preferring 720p and mp4) for `video_frames`. */
  video?: boolean;
  name?: string;
  signal?: AbortSignal;
}

interface VideoSource {
  title: string;
  channel?: string;
  url: string;
  uploadDate?: string;
  duration: number;
  spokenLanguage?: string;
  chapters: Chapter[];
  captions?: CaptionTrack;
  /** Why the chosen caption track gave no transcript, when one was tried and the audio was transcribed instead. */
  captionsError?: string;
}

interface FetchResult extends TranscriptResult, VideoSource {
  sourcePath: string;
  videoPath?: string;
}

const primaryOf = (language: string): string => (language.split('-')[0] ?? language).toLowerCase();

const firstLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0]?.slice(0, 300) ?? '';

const readable = (tracks: Tracks | null | undefined, key: string): boolean =>
  tracks?.[key]?.some((format) => format.ext === 'json3') ?? false;

/**
 * The caption track to fetch, chosen from yt-dlp's metadata: a person's in the language (the bare language
 * before a variant) over YouTube's speech recognition, and only tracks offered as json3. Recognition tracks
 * are `<lang>` or `<lang>-orig`; the `<lang>-<source>` ones are machine translations of other tracks.
 */
export const chooseTrack = (
  info: Pick<z.infer<typeof Info>, 'subtitles' | 'automatic_captions' | 'language'>,
  primary: string
): CaptionTrack | undefined => {
  const nameOf = (tracks: Tracks | null | undefined, key: string): string => tracks?.[key]?.[0]?.name ?? key;
  const human = Object.keys(info.subtitles ?? {})
    .filter((key) => primaryOf(key) === primary && readable(info.subtitles, key))
    .toSorted((left, right) => Number(right === primary) - Number(left === primary))[0];
  if (human) {
    return { key: human, name: nameOf(info.subtitles, human), kind: CaptionKind.HUMAN };
  }
  const auto = [primary, `${primary}-orig`].find((key) => readable(info.automatic_captions, key));
  if (!auto) {
    return undefined;
  }
  const translated = info.language !== undefined && info.language !== null && primaryOf(info.language) !== primary;
  return {
    key: auto,
    name: nameOf(info.automatic_captions, auto),
    kind: translated ? CaptionKind.TRANSLATED : CaptionKind.AUTO
  };
};

/** One cue per caption event, with YouTube's line-break events dropped. */
export const parseJson3 = (raw: string): TranscriptSegment[] =>
  Json3.parse(JSON.parse(raw))
    .events.map((event) => ({
      start: event.tStartMs / 1000,
      end: (event.tStartMs + (event.dDurationMs ?? 0)) / 1000,
      text: (event.segs ?? [])
        .map((seg) => seg.utf8)
        .join('')
        .replace(/\s+/g, ' ')
        .trim()
    }))
    .filter((cue) => cue.text !== '');

/** Joins caption cues into sentence-sized segments, like yap's `-m 200`. */
export const mergeCues = (cues: TranscriptSegment[]): TranscriptSegment[] =>
  cues.reduce<TranscriptSegment[]>((merged, cue) => {
    const last = merged.at(-1);
    if (!last || ENDS_SENTENCE.test(last.text) || last.text.length + cue.text.length >= SEGMENT_CHARS) {
      return [...merged, cue];
    }
    return [
      ...merged.slice(0, -1),
      { start: last.start, end: Math.max(last.end, cue.end), text: `${last.text} ${cue.text}` }
    ];
  }, []);

/** The transcript as `[mm:ss] text` lines, under a heading per chapter when the video has them. */
export const renderTranscript = (transcript: Transcript, chapters: Chapter[]): string => {
  const lines = (segments: TranscriptSegment[]): string =>
    segments.length > 0 ? toMarkdown({ ...transcript, segments }) : '';
  if (chapters.length === 0) {
    return lines(transcript.segments);
  }
  const lead = lines(transcript.segments.filter((segment) => segment.start < (chapters[0]?.start ?? 0)));
  const sections = chapters.map((chapter, index) => {
    const next = chapters[index + 1]?.start ?? Number.POSITIVE_INFINITY;
    const body = lines(transcript.segments.filter((segment) => segment.start >= chapter.start && segment.start < next));
    return `## [${label(chapter.start)}] ${chapter.title}\n\n${body}`;
  });
  return `${lead && `${lead}\n`}${sections.join('\n')}`;
};

/** A link's `transcript.md`: title, facts and transcript, all a stranger's words, so wrapped whole as untrusted. */
export const transcriptMarkdown = (source: VideoSource, credit: string, transcript: Transcript): string => {
  const facts = [source.channel, source.uploadDate, label(source.duration), source.url].filter(Boolean).join(' · ');
  const body = `# ${source.title}\n\n${facts}\n${credit}\n\n${renderTranscript(transcript, source.chapters)}`;
  return `${untrusted(`video:${source.url}`, body)}\n`;
};

const ytDlp = async (args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> => {
  const run = await runGroup(
    [...YT_DLP, '--js-runtimes', `bun:${process.execPath}`, '--no-warnings', '--no-progress', ...args],
    { cwd: BROWSER.CAPTURES_DIR, timeoutMs, signal }
  ).catch((error: NodeJS.ErrnoException) => {
    throw new Error(
      error.code === 'ENOENT'
        ? 'uvx not found, which runs yt-dlp. Install uv with `brew install uv` from a normal terminal, then retry.'
        : `yt-dlp failed: ${error.message}`
    );
  });
  if (run.stopped) {
    throw new Error(
      run.stopped === 'cancel' ? 'yt-dlp was cancelled.' : `yt-dlp stopped after ${timeoutMs / 60_000} minutes.`
    );
  }
  if (run.exitCode !== 0) {
    const reason = run.stderr
      .split('\n')
      .filter((line) => line.startsWith('ERROR:'))
      .join('\n');
    throw new Error(`yt-dlp failed: ${reason || run.stderr.trim() || `exit ${run.exitCode}`}`);
  }
  return run.stdout;
};

/** Fetch a video's captions (or its audio, transcribed here) and metadata into a capture folder. */
export const fetchMedia = async (options: FetchOptions): Promise<FetchResult> => {
  const url = new URL(options.url);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`Only http(s) links can be fetched: ${options.url}`);
  }
  if (!(await resolvesToPublicWeb(url.href))) {
    throw new Error(
      `media_fetch reads the public web only, and ${url.href} is on this machine, its network, or nowhere`
    );
  }
  const { signal } = options;
  const language = options.language ?? 'en-US';
  const primary = primaryOf(language);
  mkdirSync(BROWSER.CAPTURES_DIR, { recursive: true });

  // Later steps load this record; yt-dlp reads the page again only to recover from a failed download.
  const raw = await ytDlp(['--no-playlist', '--flat-playlist', '-J', '--', url.href], INFO_TIMEOUT_MS, signal);
  const info = Info.parse(JSON.parse(raw));
  if (info._type !== undefined && info._type !== 'video') {
    throw new Error(`${url.href} is a ${info._type}, not one video: pass a single video's link.`);
  }
  if (info.live_status === 'is_live' || info.live_status === 'is_upcoming') {
    throw new Error(`${url.href} is a live stream or hasn't started: only a finished video can be fetched.`);
  }

  // The folder is this call's alone, so the cleanup below can never reach another call's capture.
  // Named after the video; a title with no Latin letters or digits would slug to nothing, so its id stands in.
  const named = info.title !== undefined && /[a-z0-9]/i.test(info.title) ? info.title : info.id;
  const dir = mkdtempSync(`${stampedPath(BROWSER.CAPTURES_DIR, options.name ?? named)}-`);
  try {
    const infoPath = resolve(dir, 'info.json');
    writeFileSync(infoPath, raw);
    const fromInfo = (args: string[], timeoutMs: number) =>
      ytDlp(['--load-info-json', infoPath, ...args], timeoutMs, signal);
    // The file yt-dlp finally wrote, as it reports it: the container depends on what the site offers.
    const download = async (stem: string, format: string[]): Promise<string> => {
      const printed = await fromInfo(
        [...format, '--no-simulate', '--print', 'after_move:filepath', '-o', resolve(dir, `${stem}.%(ext)s`)],
        DOWNLOAD_TIMEOUT_MS
      );
      const path = printed.trim().split('\n').at(-1) ?? '';
      if (!existsSync(path)) {
        throw new Error(`yt-dlp finished without writing the ${stem}.`);
      }
      return path;
    };

    const videoPath = options.video
      ? await download('video', ['-f', 'bv*+ba/b', '-S', 'res:720,ext:mp4:m4a', '--merge-output-format', 'mp4'])
      : undefined;

    // A person's captions beat any speech engine, and this Mac's engine beats YouTube's own speech recognition,
    // so machine-made captions stand in only where nothing here can transcribe. Captions count once they hold
    // words: YouTube rate-limits them and sometimes serves a file with none, and then the audio is transcribed.
    const offered = chooseTrack(info, primary);
    const track = offered?.kind === CaptionKind.HUMAN || !canTranscribe() ? offered : undefined;
    const attempt: { segments: TranscriptSegment[]; error?: string } = track
      ? await fromInfo(
          [
            '--skip-download',
            track.kind === CaptionKind.HUMAN ? '--write-subs' : '--write-auto-subs',
            '--sub-format',
            'json3',
            '--sub-langs',
            track.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
            '-o',
            resolve(dir, 'source.%(ext)s')
          ],
          INFO_TIMEOUT_MS
        )
          .then(() => mergeCues(parseJson3(readFileSync(resolve(dir, `source.${track.key}.json3`), 'utf8'))))
          .then((segments) => ({
            segments,
            ...(segments.length === 0 && { error: 'the caption file held no words' })
          }))
          .catch((error: unknown) => {
            if (signal?.aborted) {
              throw error;
            }
            return { segments: [], error: firstLine(error) };
          })
      : { segments: [] };
    const captions = track && attempt.segments.length > 0 ? { track, segments: attempt.segments } : undefined;

    const transcript: Transcript = captions
      ? { engine: 'captions', language: primary, duration: info.duration ?? 0, segments: captions.segments }
      : await engineFor(process.platform)({
          file:
            videoPath ??
            (await download('audio', ['-f', 'bestaudio[ext=m4a]/bestaudio/best', '-x', '--audio-format', 'm4a'])),
          language,
          signal
        });

    const source: VideoSource = {
      title: info.title ?? info.id,
      channel: info.channel ?? info.uploader ?? undefined,
      url: info.webpage_url ?? url.href,
      uploadDate: info.upload_date?.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
      duration: info.duration ?? transcript.duration,
      spokenLanguage: info.language ?? undefined,
      chapters: (info.chapters ?? []).map((chapter) => ({ start: chapter.start_time, title: chapter.title })),
      captions: captions?.track,
      captionsError: attempt.error
    };
    const sourcePath = resolve(dir, 'source.json');
    writeFileSync(sourcePath, `${JSON.stringify({ ...source, description: info.description }, null, 2)}\n`);

    const credit = captions
      ? `Captions: ${captions.track.name}, ${captions.track.kind}`
      : `Transcribed on this computer (${transcript.engine}, ${transcript.language}); ${
          track
            ? `YouTube's captions couldn't be read: ${attempt.error}`
            : offered
              ? `YouTube's ${offered.kind} captions are less accurate than transcribing here`
              : `YouTube has no ${primary} captions for it`
        }`;
    const paths = writeTranscript(dir, transcript, transcriptMarkdown(source, credit, transcript));
    // yt-dlp's raw record carries signed media URLs, and nothing reads it once the fetch is done.
    rmSync(infoPath);

    return {
      dir,
      engine: transcript.engine,
      language: transcript.language,
      segmentCount: transcript.segments.length,
      ...paths,
      ...source,
      sourcePath,
      videoPath
    };
  } catch (error) {
    // A fetch that fails leaves nothing behind that no result points at.
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
};
