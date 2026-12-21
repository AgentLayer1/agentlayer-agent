export const VideoKind = {
  Explainer: 'explainer',
  Demo: 'demo',
  Slides: 'slides',
  Promo: 'promo',
  Other: 'other'
} as const;
export type VideoKind = (typeof VideoKind)[keyof typeof VideoKind];

export const VideoStep = {
  Voice: 'voice',
  Words: 'words',
  Check: 'check',
  Sheet: 'sheet',
  Still: 'still',
  Frames: 'frames',
  Render: 'render',
  Verify: 'verify'
} as const;
export type VideoStep = (typeof VideoStep)[keyof typeof VideoStep];

export const FRAMES = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 }
} as const;
export type VideoSize = keyof typeof FRAMES;
export const VIDEO_SIZES = Object.keys(FRAMES) as [VideoSize, ...VideoSize[]];

/** One thing an engine needs on this machine; an optional part never holds it back. */
export interface VideoPart {
  label: string;
  ok: boolean;
  optional?: boolean;
}

export interface VideoBrand {
  dark: boolean;
  background?: string;
  ink?: string;
  muted?: string;
  surface?: string;
  accent?: string;
}

export interface VideoSpec {
  title: string;
  size: VideoSize;
  /** A built-in look of the engine, used when there's no brand. */
  look?: string;
  brand?: VideoBrand;
  voice?: string;
  music?: boolean;
  captions?: boolean;
  /** Target length in seconds. */
  seconds?: number;
  /** Absolute paths of files to copy into the project's `assets/`. */
  assets: readonly string[];
}

export interface StepInput {
  /** Seconds (or an engine's own time specs, like `intro@2`) for frames, stills and sheets. */
  times?: readonly string[];
  scenes?: readonly string[];
  /** A quick, smaller render to look at, not the final file. */
  draft?: boolean;
}

export interface Outcome {
  ok: boolean;
  /** The engine's own report: parsed JSON when it gave some, else its text. */
  report: unknown;
  /** Files it wrote that are worth reading or handing over. */
  files: string[];
}

export interface VideoEngine {
  id: string;
  label: string;
  /** The kinds it's the right engine for; routing reads these. */
  kinds: readonly VideoKind[];
  steps: readonly VideoStep[];
  /** What it needs on this machine, read now. */
  parts: () => VideoPart[];
  owns: (dir: string) => boolean;
  /** What the wizard can offer (voices, looks, sizes), from the engine itself. */
  options: (signal?: AbortSignal) => Promise<unknown>;
  /** The engine's own instructions for the agent, when it publishes some. */
  docs?: (query: { topic?: string; section?: string; sections?: boolean }, signal?: AbortSignal) => Promise<string>;
  /** Fetches what it needs to run (runtimes, models). */
  setup?: (signal?: AbortSignal) => Promise<string>;
  create: (dir: string, spec: VideoSpec, signal?: AbortSignal) => Promise<Outcome>;
  run: (dir: string, step: VideoStep, input: StepInput, signal?: AbortSignal) => Promise<Outcome>;
}

export const isReady = (parts: readonly VideoPart[]): boolean => parts.every((part) => part.ok || part.optional === true);
