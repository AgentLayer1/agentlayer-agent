/**
 * explainroo (MIT, github.com/vincentsch/explainroo), run through npx at a pinned version, never installed as a dependency.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runProgram } from '@/media/run';
import { env, envWithoutSecrets } from '@/shared/env';
import { writeFileSync } from '@/shared/home-files';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { VideoKind, VideoStep, type Outcome, type StepInput, type VideoBrand, type VideoEngine, type VideoPart, type VideoSpec } from '../contract';
import { copyAssets, filesSince } from '../files';
import { reportOf } from '../run';

/** The release every call runs; a new one is a deliberate bump, since explainroo is young and runs code here. */
export const EXPLAINROO_VERSION = '0.6.2';

const QUICK_MS = 2 * 60_000;
const LONG_MS = 30 * 60_000;
const MISSING = 'npx not found, which runs explainroo. Install Node.js 20.11 or newer (`brew install node`) from a normal terminal, then retry.';

const STEPS = [VideoStep.Voice, VideoStep.Words, VideoStep.Check, VideoStep.Sheet, VideoStep.Still, VideoStep.Render, VideoStep.Verify] as const;

/** npx takes its settings (`.npmrc`) and any installed copy from the prefix, by default the video's folder, which the agent writes. */
const NPX = ['npx', '--prefix', PLUGIN_SOURCE_ROOT, '--yes', `explainroo@${EXPLAINROO_VERSION}`];

export const explainrooArgv = (args: readonly string[]): string[] => [...NPX, ...args, '--json'];

// On Linux, ONNX Runtime's install fetches GPU files from GitHub that explainroo never uses, and fails when GitHub is slow.
const programEnv = (): NodeJS.ProcessEnv | undefined =>
  process.platform === 'linux' ? { ...envWithoutSecrets(), ONNXRUNTIME_NODE_INSTALL_CUDA: 'skip' } : undefined;

const cacheDir = (): string => env('EXPLAINROO_CACHE') || join(homedir(), '.cache', 'explainroo');

const CHROME_APPS = ['/Applications/Google Chrome.app', '/Applications/Chromium.app'];
const hasChrome = (): boolean =>
  CHROME_APPS.some((app) => existsSync(app)) || ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].some((name) => Bun.which(name) !== null);

/** Each step's arguments after the project folder. */
export const stepArgs = (dir: string, step: VideoStep, { times = [], scenes = [], draft = false }: StepInput): string[] => {
  switch (step) {
    case VideoStep.Voice:
      return ['voice', dir];
    case VideoStep.Words:
      return ['words', dir, ...scenes];
    case VideoStep.Check:
      return ['check', dir];
    case VideoStep.Sheet:
      return times.length > 0 ? ['sheet', dir, '--times', times.join(',')] : ['sheet', dir, ...scenes.slice(0, 1)];
    case VideoStep.Still:
      return ['still', dir, ...times];
    case VideoStep.Render:
      return draft ? ['render', dir, '--draft'] : ['render', dir];
    case VideoStep.Verify:
      return ['verify', dir];
    default:
      throw new Error(`explainroo has no "${step}" step; it has ${STEPS.join(', ')}.`);
  }
};

const ACCENT_SLOT = 'purple';

export const lookFile = (brand: VideoBrand): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries({
      extends: brand.dark ? 'midnight' : 'studio',
      name: 'brand',
      dark: brand.dark,
      bg: brand.background,
      ink: brand.ink,
      muted: brand.muted,
      surface: brand.surface,
      // A look's accent names one of its ten colours, so the brand's hex takes over one of them.
      accent: brand.accent ? ACCENT_SLOT : undefined,
      colors: brand.accent ? { [ACCENT_SLOT]: brand.accent } : undefined
    }).filter(([, value]) => value !== undefined)
  );

const LOOK_FILE = 'look.json';

export const withBriefSettings =(settings: Record<string, unknown>, spec: VideoSpec): Record<string, unknown> => ({
  ...settings,
  ...(spec.brand ? { theme: `./${LOOK_FILE}`, ...(spec.brand.accent ? { brand: { accent: spec.brand.accent } } : {}) } : {}),
  ...(spec.music === undefined ? {} : { music: spec.music }),
  // explainroo already captions tall and square sizes; asked for captions, a video gets its bold ones on every size.
  ...(spec.captions ? { captions: 'bold' } : {}),
  ...(spec.seconds === undefined ? {} : { targetSeconds: spec.seconds }),
  watermark: false
});

const run = async (cwd: string, argv: string[], timeoutMs: number, signal?: AbortSignal) =>
  runProgram(argv, { label: 'explainroo', cwd, env: programEnv(), timeoutMs, signal, missing: MISSING });

export const explainroo: VideoEngine = {
  id: 'explainroo',
  label: 'explainroo',
  kinds: [VideoKind.Explainer, VideoKind.Demo],
  steps: STEPS,
  parts: (): VideoPart[] => [
    { label: 'Node.js (npx), which runs explainroo', ok: Bun.which('npx') !== null },
    { label: 'ffmpeg', ok: Bun.which('ffmpeg') !== null },
    { label: 'ffprobe, for the final verify (comes with `brew install ffmpeg`)', ok: Bun.which('ffprobe') !== null },
    { label: 'Google Chrome or Chromium, which draws the frames', ok: hasChrome() },
    { label: "explainroo's voice runtime and models (about 860 MB)", ok: existsSync(join(cacheDir(), 'models')) }
  ],
  owns: (dir) => existsSync(join(dir, 'video.json')) && existsSync(join(dir, 'scenes.js')),
  options: async (signal) => {
    const [voices, looks, sizes] = await Promise.all(
      ['voices', 'themes', 'sizes'].map(async (command) => reportOf(await run(homedir(), explainrooArgv([command]), QUICK_MS, signal)))
    );
    return { voices, looks, sizes };
  },
  docs: async ({ topic, section, sections }, signal) => {
    const args = ['docs', ...(topic ? [topic] : []), ...(section ? [section] : []), ...(sections ? ['--sections'] : [])];
    const result = await run(homedir(), [...NPX, ...args], QUICK_MS, signal);
    if (result.exitCode !== 0) {
      throw new Error(`explainroo docs failed: ${result.stderr.trim() || result.stdout.trim()}`);
    }
    return result.stdout;
  },
  setup: async (signal) => {
    const result = await run(homedir(), explainrooArgv(['doctor', '--fetch']), LONG_MS, signal);
    const report = JSON.stringify(reportOf(result), null, 2);
    if (result.exitCode !== 0) {
      throw new Error(`explainroo's setup failed:\n${report}`);
    }
    return report;
  },
  create: async (dir, spec, signal): Promise<Outcome> => {
    const since = Date.now();
    const look = spec.brand ? undefined : spec.look;
    const init = await run(
      homedir(),
      explainrooArgv(['init', dir, '--size', spec.size, '--title', spec.title, ...(look ? ['--theme', look] : []), ...(spec.voice ? ['--voice', spec.voice] : [])]),
      QUICK_MS,
      signal
    );
    if (init.exitCode !== 0) {
      return { ok: false, report: reportOf(init), files: [] };
    }
    const settingsPath = join(dir, 'video.json');
    if (spec.brand) {
      writeFileSync(join(dir, LOOK_FILE), `${JSON.stringify(lookFile(spec.brand), null, 2)}\n`);
    }
    const settings = JSON.parse(readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>;
    writeFileSync(settingsPath, `${JSON.stringify(withBriefSettings(settings, spec), null, 2)}\n`);
    copyAssets(dir, spec.assets);
    return { ok: true, report: reportOf(init), files: filesSince(dir, since) };
  },
  run: async (dir, step, input, signal): Promise<Outcome> => {
    const since = Date.now();
    const result = await run(dir, explainrooArgv(stepArgs(dir, step, input)), LONG_MS, signal);
    return { ok: result.exitCode === 0, report: reportOf(result), files: filesSince(join(dir, 'out'), since) };
  }
};
