/**
 * Films `film.html` frame by frame at exact clock times, so a long film never drifts the way a live screen recording does.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from 'playwright';
import { acquireContext, chromiumInstalled, getChromium, holdFilesToReadRules } from '@/browser/deps';
import { durationOf, FFMPEG_MISSING } from '@/media/frames';
import { runProgram } from '@/media/run';
import { mkdirSync, rmSync, writable, writeFileSync } from '@/shared/home-files';
import { escapeHtml } from '@/shared/html';
import { FRAMES, VideoKind, VideoStep, type Outcome, type StepInput, type VideoBrand, type VideoEngine, type VideoSpec } from './contract';
import { copyAssets, filesSince } from './files';
import { reportOf } from './run';

const FILM_FILE = 'film.html';
const FPS = 30;
const DRAFT_FPS = 15;
const DEFAULT_SECONDS = 30;
const MINUTE = 60_000;
const ffmpeg = (cwd: string, timeoutMs: number, signal?: AbortSignal) => ({ label: 'ffmpeg', missing: FFMPEG_MISSING, cwd, timeoutMs, signal });

const DARK_BRAND: VideoBrand = { dark: true, background: '#0b0b0f', ink: '#f5f5f7', muted: '#86868b', surface: '#1d1d1f', accent: '#2997ff' };
const LIGHT_BRAND: VideoBrand = { dark: false, background: '#ffffff', ink: '#1d1d1f', muted: '#6e6e73', surface: '#f5f5f7', accent: '#0071e3' };

/** The starting page: the frame, the brand as CSS variables, the clock, and one title slide to replace. */
export const filmSkeleton = (spec: VideoSpec): string => {
  const { width, height } = FRAMES[spec.size];
  const brand = { ...(spec.brand?.dark === false ? LIGHT_BRAND : DARK_BRAND), ...spec.brand };
  return `<!doctype html>
<!--
  The film's clock: the renderer reads film:size and film:duration, then for every frame calls
  window.film.seek(seconds) and takes a picture. Every motion follows that clock: CSS animations are paused and moved
  to the time (animation-delay places a slide on the timeline), and <video> elements are seeked. No timers, no
  requestAnimationFrame loops, no randomness, no network: fonts and images come from assets/.
-->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="film:size" content="${width}x${height}">
<meta name="film:duration" content="${spec.seconds ?? DEFAULT_SECONDS}">
<title>${escapeHtml(spec.title)}</title>
<style>
  :root {
    --bg: ${brand.background}; --ink: ${brand.ink}; --muted: ${brand.muted};
    --surface: ${brand.surface}; --accent: ${brand.accent};
  }
  html, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: var(--bg); color: var(--ink); }
  body { font-family: -apple-system, "SF Pro Display", "Helvetica Neue", Helvetica, Arial, sans-serif; }
  .slide { position: absolute; inset: 0; display: grid; place-items: center; opacity: 0; }
  @keyframes show { 0% { opacity: 0; transform: scale(0.98); } 12%, 88% { opacity: 1; transform: none; } 100% { opacity: 0; } }
  .title { animation: show 4s ease-in-out 0s both; }
  .title h1 { font-size: 120px; font-weight: 600; letter-spacing: -0.02em; margin: 0; }
</style>
</head>
<body>
  <section class="slide title"><h1>${escapeHtml(spec.title)}</h1></section>
<script>
  window.film = {
    async seek(seconds) {
      document.getAnimations().forEach((animation) => { animation.pause(); animation.currentTime = seconds * 1000; });
      const seeked = (video) => new Promise((done) => {
        video.pause();
        video.addEventListener('seeked', done, { once: true });
        setTimeout(done, 5000);
        video.currentTime = Math.min(seconds, video.duration || seconds);
      });
      await Promise.all([...document.querySelectorAll('video')].map(seeked));
    }
  };
</script>
</body>
</html>
`;
};

/** The film's frame size and length, from its two meta tags. */
export const filmClock = (html: string): { width: number; height: number; seconds: number } => {
  const size = /<meta name="film:size" content="(\d+)x(\d+)">/.exec(html);
  const seconds = Number(/<meta name="film:duration" content="([\d.]+)">/.exec(html)?.[1]);
  if (!size || !(seconds > 0)) {
    throw new Error(`${FILM_FILE} needs its film:size and film:duration meta tags; keep them from the skeleton.`);
  }
  return { width: Number(size[1]), height: Number(size[2]), seconds };
};

/** ffmpeg's command line that turns the numbered frames into an H.264 MP4 any player opens. */
export const encodeArgv = (framesDir: string, out: string, fps: number, draft = false): string[] => [
  'ffmpeg',
  '-y',
  '-loglevel',
  'error',
  '-framerate',
  String(fps),
  '-i',
  join(framesDir, '%06d.jpg'),
  '-c:v',
  'libx264',
  '-preset',
  draft ? 'veryfast' : 'slow',
  '-crf',
  '18',
  '-pix_fmt',
  'yuv420p',
  '-movflags',
  '+faststart',
  out
];

const withFilm = async <T>(dir: string, use: (page: Page, seconds: number) => Promise<T>): Promise<T> => {
  const { width, height, seconds } = filmClock(readFileSync(join(dir, FILM_FILE), 'utf-8'));
  const { context, close } = await acquireContext(await getChromium(), { viewport: { width, height }, deviceScaleFactor: 1 });
  try {
    await holdFilesToReadRules(context);
    const page = await context.newPage();
    await page.goto(pathToFileURL(join(dir, FILM_FILE)).href, { waitUntil: 'load' });
    await page.evaluate('document.fonts.ready');
    return await use(page, seconds);
  } finally {
    await close();
  }
};

const seek = async (page: Page, seconds: number): Promise<void> => {
  await page.evaluate(`window.film.seek(${seconds})`);
};

const frames = async (dir: string, times: readonly string[]): Promise<Outcome> => {
  const out = join(dir, 'out', 'frames');
  mkdirSync(out, { recursive: true });
  const since = Date.now();
  const seconds = await withFilm(dir, async (page, length) => {
    const wanted = times.length > 0 ? times.map(Number) : [0.5, length / 4, length / 2, (length * 3) / 4, length - 0.5];
    const bad = wanted.filter((time) => !Number.isFinite(time) || time < 0 || time > length);
    if (bad.length > 0) {
      throw new Error(`Frame times are seconds between 0 and ${length}; got ${times.join(', ')}.`);
    }
    for (const time of wanted) {
      await seek(page, time);
      await page.screenshot({ path: join(out, `t${time.toFixed(2)}.png`), type: 'png' });
    }
    return length;
  });
  return { ok: true, report: { seconds }, files: filesSince(out, since) };
};

const render = async (dir: string, draft: boolean, signal?: AbortSignal): Promise<Outcome> => {
  const framesDir = join(dir, 'build', 'frames');
  const fps = draft ? DRAFT_FPS : FPS;
  const out = writable(join(dir, 'out', draft ? 'draft.mp4' : 'video.mp4'));
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });
  mkdirSync(join(dir, 'out'), { recursive: true });
  try {
    const seconds = await withFilm(dir, async (page, length) => {
      for (const index of Array.from({ length: Math.round(length * fps) }, (_, i) => i)) {
        if (signal?.aborted) {
          throw new Error('The film render was cancelled.');
        }
        await seek(page, index / fps);
        await page.screenshot({ path: join(framesDir, `${String(index + 1).padStart(6, '0')}.jpg`), type: 'jpeg', quality: 92 });
      }
      return length;
    });
    const encoded = await runProgram(encodeArgv(framesDir, out, fps, draft), ffmpeg(dir, 30 * MINUTE, signal));
    return encoded.exitCode === 0 ? { ok: true, report: { seconds, fps }, files: [out] } : { ok: false, report: reportOf(encoded), files: [] };
  } finally {
    rmSync(framesDir, { recursive: true, force: true });
  }
};

const verify = async (dir: string, signal?: AbortSignal): Promise<Outcome> => {
  const file = join(dir, 'out', 'video.mp4');
  if (!existsSync(file)) {
    throw new Error('There is no out/video.mp4 yet; render first.');
  }
  // -xerror stops at the first broken frame, so a file that plays to its end exits 0.
  const decoded = await runProgram(['ffmpeg', '-hide_banner', '-nostats', '-xerror', '-i', file, '-f', 'null', '-'], ffmpeg(dir, 10 * MINUTE, signal));
  const seconds = durationOf(decoded.stderr);
  const expected = filmClock(readFileSync(join(dir, FILM_FILE), 'utf-8')).seconds;
  const passed = decoded.exitCode === 0 && seconds !== null && Math.abs(seconds - expected) <= 0.5;
  return { ok: passed, report: { verdict: passed ? 'passed' : 'failed', seconds, expected, decodes: decoded.exitCode === 0 }, files: [file] };
};

const STEPS = [VideoStep.Frames, VideoStep.Render, VideoStep.Verify];

export const film: VideoEngine = {
  id: 'film',
  label: 'built-in film',
  kinds: Object.values(VideoKind),
  steps: STEPS,
  parts: () => [
    { label: 'ffmpeg', ok: Bun.which('ffmpeg') !== null },
    { label: "the browser pack's Chromium", ok: chromiumInstalled() }
  ],
  owns: (dir) => existsSync(join(dir, FILM_FILE)),
  options: async () => ({
    sizes: Object.keys(FRAMES),
    looks: ['the brand from the brief', 'dark keynote (the default)'],
    voices: [],
    note: 'The built-in film has no narration or music yet.'
  }),
  create: async (dir, spec): Promise<Outcome> => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.gitignore'), 'build/\nout/\n');
    writeFileSync(join(dir, FILM_FILE), filmSkeleton(spec));
    const assets = copyAssets(dir, spec.assets);
    return { ok: true, report: { seconds: spec.seconds ?? DEFAULT_SECONDS }, files: [join(dir, FILM_FILE), ...assets] };
  },
  run: async (dir, step, { times = [], draft = false }: StepInput, signal) => {
    switch (step) {
      case VideoStep.Frames:
        return frames(dir, times);
      case VideoStep.Render:
        return render(dir, draft, signal);
      case VideoStep.Verify:
        return verify(dir, signal);
      default:
        throw new Error(`The built-in film has no "${step}" step; it has ${STEPS.join(', ')}.`);
    }
  }
};
