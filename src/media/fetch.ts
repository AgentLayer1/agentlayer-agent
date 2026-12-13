/**
 * A public video from a link (YouTube, and the other sites yt-dlp supports) turned into the same
 * capture folder `media_transcribe` writes: the site's own captions when it has them, else the
 * audio transcribed on-device. The logic behind the `media_fetch` MCP tool, outside the Bash sandbox.
 */

import { resolvesToPublicWeb } from '@/browser/page';
import { BROWSER } from '@/config';
import { label, stampedPath } from '@/media/files';
import {
  engineFor,
  toMarkdown,
  writeTranscript,
  type Transcript,
  type TranscriptResult,
  type TranscriptSegment
} from '@/media/transcribe';
import { runGroup } from '@/shared/process-group';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

// uvx with @latest pulls each yt-dlp release as it lands, which is what keeps pace with YouTube.
const YT_DLP = ['uvx', '--from', 'yt-dlp[default]@latest', 'yt-dlp'];
const INFO_TIMEOUT_MS = 180_000;
const DOWNLOAD_TIMEOUT_MS = 1_800_000;
const SEGMENT_CHARS = 200;
const ENDS_SENTENCE = /[.?!…]["'”’)\]]?$/;

const Tracks = z.record(z.string(), z.array(z.object({ ext: z.string(), name: z.string().optional() })));
type Tracks = z.infer<typeof Tracks>;

const Info = z.object({
  _type: z.string().optional(),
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
  /** Also download the video (720p at most) for `video_frames`. */
  video?: boolean;
  name?: string;
  signal?: AbortSignal;
}

interface FetchResult extends TranscriptResult {
  title: string;
  channel?: string;
  url: string;
  uploadDate?: string;
  spokenLanguage?: string;
  chapters: Chapter[];
  captions?: CaptionTrack;
  sourcePath: string;
  videoPath?: string;
}

const primaryOf = (language: string): string => (language.split('-')[0] ?? language).toLowerCase();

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

  // One read of the page; every later step loads this record instead of asking the site again.
  const raw = await ytDlp(
    ['--no-playlist', '--flat-playlist', '--match-filters', '!is_live', '-J', '--', url.href],
    INFO_TIMEOUT_MS,
    signal
  );
  if (raw.trim() === '') {
    throw new Error(`yt-dlp found no video at ${url.href} (a live stream?).`);
  }
  const info = Info.parse(JSON.parse(raw));
  if (info._type !== undefined && info._type !== 'video') {
    throw new Error(`${url.href} is a ${info._type}, not one video: pass a single video's link.`);
  }

  const dir = stampedPath(BROWSER.CAPTURES_DIR, options.name ?? 'video');
  mkdirSync(dir, { recursive: true });
  const infoPath = resolve(dir, 'info.json');
  writeFileSync(infoPath, raw);
  const fromInfo = (args: string[], timeoutMs: number) =>
    ytDlp(['--load-info-json', infoPath, ...args], timeoutMs, signal);
  const download = async (file: string, format: string[]): Promise<string> => {
    await fromInfo([...format, '-o', resolve(dir, file.replace(/\.\w+$/, '.%(ext)s'))], DOWNLOAD_TIMEOUT_MS);
    const path = resolve(dir, file);
    if (!existsSync(path)) {
      throw new Error(`yt-dlp finished without writing ${path}.`);
    }
    return path;
  };

  const videoPath = options.video
    ? await download('video.mp4', [
        '-f',
        'bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b[height<=720]/b',
        '--merge-output-format',
        'mp4'
      ])
    : undefined;

  // A track the site won't hand over (YouTube rate-limits captions) leaves the audio to transcribe here.
  const track = chooseTrack(info, primary);
  const captionPath = track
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
      ).then(
        () => resolve(dir, `source.${track.key}.json3`),
        (error: unknown) => {
          if (signal?.aborted) {
            throw error;
          }
          return undefined;
        }
      )
    : undefined;
  const captions = track && captionPath && existsSync(captionPath) ? { track, path: captionPath } : undefined;

  const transcript: Transcript = captions
    ? {
        engine: 'captions',
        language: primary,
        duration: info.duration ?? 0,
        segments: mergeCues(parseJson3(readFileSync(captions.path, 'utf8')))
      }
    : await engineFor(process.platform)({
        file:
          videoPath ??
          (await download('audio.m4a', ['-f', 'bestaudio[ext=m4a]/bestaudio', '-x', '--audio-format', 'm4a'])),
        language,
        signal
      });

  const chapters = (info.chapters ?? []).map((chapter) => ({ start: chapter.start_time, title: chapter.title }));
  const source = {
    title: info.title ?? info.id,
    channel: info.channel ?? info.uploader ?? undefined,
    url: info.webpage_url ?? url.href,
    uploadDate: info.upload_date?.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
    duration: info.duration ?? transcript.duration,
    spokenLanguage: info.language ?? undefined,
    chapters,
    captions: captions?.track
  };
  const sourcePath = resolve(dir, 'source.json');
  writeFileSync(sourcePath, `${JSON.stringify({ ...source, description: info.description }, null, 2)}\n`);

  const facts = [source.channel, source.uploadDate, label(source.duration), source.url].filter(Boolean).join(' · ');
  const credit = captions
    ? `Captions: ${captions.track.name}, ${captions.track.kind}`
    : `Transcribed on this computer (${transcript.engine}, ${transcript.language}); ${
        track ? 'the site refused its captions' : `the site had no ${primary} captions it could hand over`
      }`;
  const markdown = `# ${source.title}\n\n${facts}\n${credit}\n\n${renderTranscript(transcript, chapters)}`;

  return {
    dir,
    engine: transcript.engine,
    language: transcript.language,
    segmentCount: transcript.segments.length,
    ...writeTranscript(dir, transcript, markdown),
    ...source,
    sourcePath,
    videoPath
  };
};
