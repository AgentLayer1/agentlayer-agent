import { splitFrontmatter } from '@/knowledge/utils';
import { ALERT_NAMES, RETIRED_ALERTS } from '@/responsibilities/alerts';
import { CHECKS, isCheckName } from '@/responsibilities/checks/registry';
import { KINDS, kindOf, type JobKind } from '@/responsibilities/kinds';
import { isRecord } from '@/shared/json-block';
import { Cron } from 'croner';
import { readFileSync } from 'node:fs';
import { basename, normalize } from 'node:path';

// A run never writes the whole home, a dot folder (host settings, hooks, state, secrets) or `extensions/`, where its
// own agreement and commands live: any of them would let it change what it's allowed.
const guardedWrite = (path: string): boolean => {
  const [head = ''] = normalize(path).split('/');
  return head.startsWith('.') || head === 'extensions';
};

export const RESPONSIBILITY_STATUS = {
  proposed: 'proposed',
  pilot: 'pilot',
  active: 'active',
  paused: 'paused',
  retired: 'retired'
} as const;
export type ResponsibilityStatus = (typeof RESPONSIBILITY_STATUS)[keyof typeof RESPONSIBILITY_STATUS];

/** A responsibility that is switched on: piloting or active. */
export const isRunnable = ({ status }: { status: string | null }): boolean =>
  status === RESPONSIBILITY_STATUS.pilot || status === RESPONSIBILITY_STATUS.active;

export const ENGAGE = { silent: 'silent', onChange: 'on-change', always: 'always' } as const;
export type Engage = (typeof ENGAGE)[keyof typeof ENGAGE];

/**
 * What sync would otherwise ask the operator for or write itself, which a job on duty takes over. The goals ones are
 * the keys sync's cadence check already keeps their watermarks under, which it looks them up by.
 */
export const COVER = {
  goalsWeek: 'goals-week',
  goalsMonth: 'goals-month',
  selfReview: 'self-review',
  briefingMorning: 'briefing-morning',
  briefingEvening: 'briefing-evening'
} as const;
export type Cover = (typeof COVER)[keyof typeof COVER];

/** What a job is about, in a word, so an operator can tell at a glance which ones touch their own work. */
export const CATEGORY = { engineering: 'engineering', planning: 'planning', briefings: 'briefings', brain: 'brain' } as const;
export type Category = (typeof CATEGORY)[keyof typeof CATEGORY];

export const RUN_CONTEXT = { home: 'home', lean: 'lean' } as const;
export type RunContext = (typeof RUN_CONTEXT)[keyof typeof RUN_CONTEXT];

export const LAYER = { home: 'home', plugin: 'plugin', builtin: 'builtin' } as const;
export type LayerKind = (typeof LAYER)[keyof typeof LAYER];

const MODELS = ['haiku', 'sonnet', 'opus'] as const;

/** The tools that ask the operator each time (`askOnly`), by name: the registry they sit in imports this module. */
export const ASKS_EACH_TIME: readonly string[] = [
  'browser_home_flow',
  'curl_run',
  'github_pr_create',
  'github_pr_update_branch',
  'install_dependencies',
  'media_fetch',
  'responsibility_commands',
  'seed_import',
  'video_setup'
];

export type Scalar = string | number | boolean;
export type FlatValue = Scalar | readonly Scalar[];
export type Fields = Readonly<Record<string, FlatValue>>;

export interface Layer {
  readonly kind: LayerKind;
  readonly path: string;
}

export interface LayerFile extends Layer {
  readonly fields: Fields;
  readonly body: string;
  readonly errors: readonly string[];
}

export interface Agreement {
  readonly name: string;
  readonly title: string;
  readonly owns: string;
  readonly category?: Category;
  readonly status: ResponsibilityStatus;
  readonly schedule: string;
  readonly scheduleText: string;
  /** The inbox event kinds that start it, each exact or a `prefix.*`. */
  readonly on: readonly string[];
  readonly until?: string;
  readonly review?: string;
  readonly engage: Engage;
  readonly notify: readonly string[];
  readonly tools: readonly string[];
  readonly commands: readonly string[];
  readonly doneWhen: string;
  readonly context: RunContext;
  readonly model?: string;
  readonly staleAfterMinutes: number;
  readonly runsPerDay: number;
  readonly maxItemsPerRun?: number;
  readonly timeoutMinutes: number;
  /** Home-relative files or folders its runs may also write, beside its reports and scratch folders. */
  readonly writes: readonly string[];
  readonly handler?: Handler;
  readonly covers: readonly Cover[];
  /** The shipped job this home copy stands in for: it takes that job's covers, and surfaces stop offering that job. */
  readonly replaces?: string;
  readonly settings: Fields;
  readonly instructions: string;
  readonly layers: readonly Layer[];
}

export type Loaded =
  | { readonly kind: 'valid'; readonly agreement: Agreement; readonly warnings: readonly string[] }
  | {
      readonly kind: 'invalid';
      readonly name: string;
      readonly errors: readonly string[];
      readonly warnings: readonly string[];
      readonly layers: readonly Layer[];
    };

/** A loaded responsibility's name, whether its file reads or not. */
export const loadedName = (loaded: Loaded): string => (loaded.kind === 'valid' ? loaded.agreement.name : loaded.name);

/** The agreement's own keys; any other flat key is a setting handed to the run, unless it's bookkeeping. */
const AGREEMENT_KEYS = [
  'title',
  'owns',
  'category',
  'status',
  'schedule',
  'schedule-text',
  'on',
  'until',
  'review',
  'engage',
  'notify',
  'tools',
  'commands',
  'done-when',
  'context',
  'model',
  'stale-after',
  'runs-per-day',
  'max-items-per-run',
  'timeout',
  'writes',
  'handler',
  'covers',
  'replaces'
] as const;

/** The heartbeat's own jobs a built-in responsibility can name for the code that runs it; no other file may. */
export type Handler = Exclude<JobKind['kind'], typeof KINDS.agent.kind | typeof KINDS.brain.kind>;
// An agent job is the default no file names, and no file defines the brain.
const HANDLERS: readonly Handler[] = Object.values(KINDS).flatMap(({ kind }) =>
  kind === KINDS.agent.kind || kind === KINDS.brain.kind ? [] : [kind]
);
// `approved` records whose definition the home's switch-on and commands were given for (see load.ts's merge); `session`
// the one that saved the job.
const BOOKKEEPING_KEYS = ['created', 'updated', 'approved', 'session'];

export const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
/** An inbox event's kind: lowercase, dotted (`github.pull_request.review_requested`). */
export const KIND_PATTERN = /^[a-z0-9_.:-]{1,128}$/;
const PREFIX_SUFFIX = '.*';

const onProblem = (pattern: string): string | null => {
  const kind = pattern.endsWith(PREFIX_SUFFIX) ? pattern.slice(0, -PREFIX_SUFFIX.length) : pattern;
  return KIND_PATTERN.test(kind)
    ? null
    : `on: "${pattern}" isn't an event kind (lowercase, dotted: github.pull_request.opened) or a prefix ending in .* (github.pull_request.*)`;
};

/**
 * Whether an event of `kind` starts a job whose `on:` lists `patterns`: an exact kind, or a prefix ending in `.*`, which
 * matches any kind below it but not the prefix itself.
 */
export const matchesOn = (patterns: readonly string[], kind: string): boolean =>
  patterns.some((pattern) => {
    const prefix = pattern.slice(0, -1);
    return pattern.endsWith(PREFIX_SUFFIX) ? kind.length > prefix.length && kind.startsWith(prefix) : pattern === kind;
  });
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?$/;
const EVERY = /^every\s+(\d+\s*[mhd])$/i;
const DURATION = /^(\d+)\s*(m|h|d)$/i;
const MIN_EVERY_MINUTES = 15;
export const MAX_TIMEOUT_MINUTES = 60;
const DEFAULTS = { staleAfter: '3d', runsPerDay: 4, timeout: '15m' } as const;
// The default cap bounds model spend; a job that posts its card from code spends none, so only its schedule bounds it.
const MAX_RUNS_A_DAY = (24 * 60) / MIN_EVERY_MINUTES;

const isScalar = (value: unknown): value is Scalar =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

const flatten = (raw: Record<string, unknown>): { fields: Fields; errors: string[] } =>
  Object.entries(raw).reduce<{ fields: Record<string, FlatValue>; errors: string[] }>(
    (acc, [key, value]) => {
      if (value === null || value === undefined) {
        return acc;
      }
      if (isScalar(value)) {
        return { ...acc, fields: { ...acc.fields, [key]: value } };
      }
      if (Array.isArray(value) && value.every(isScalar)) {
        return { ...acc, fields: { ...acc.fields, [key]: value } };
      }
      return { ...acc, errors: [...acc.errors, `${key}: frontmatter values are flat (text, numbers, booleans or a list of them)`] };
    },
    { fields: {}, errors: [] }
  );

/** One layer's file: its frontmatter as flat fields and its body. A file that can't be read or parsed carries why. */
export const readLayerFile = (path: string, kind: LayerKind): LayerFile => {
  const text = (() => {
    try {
      return readFileSync(path, 'utf-8');
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  })();
  if (text instanceof Error) {
    return { kind, path, fields: {}, body: '', errors: [`can't read ${basename(path)}: ${text.message}`] };
  }
  return parseLayerText(text, path, kind);
};

/** A responsibility file's text as a layer: its frontmatter as flat fields, its body, and why it can't be read if so. */
export const parseLayerText = (text: string, path: string, kind: LayerKind): LayerFile => {
  const { frontmatter, body } = splitFrontmatter(text);
  const yaml = frontmatter.replace(/^---\r?\n/, '').replace(/\r?\n---\r?\n?$/, '');
  const parsed: unknown = (() => {
    try {
      return yaml.trim() ? Bun.YAML.parse(yaml) : {};
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  })();
  if (parsed instanceof Error) {
    return { kind, path, fields: {}, body: body.trim(), errors: [`frontmatter isn't valid YAML: ${parsed.message}`] };
  }
  if (!isRecord(parsed)) {
    return { kind, path, fields: {}, body: body.trim(), errors: ['frontmatter must be a set of keys'] };
  }
  const { fields, errors } = flatten(parsed);
  return { kind, path, fields, body: body.trim(), errors };
};

/** Minutes in `15m`, `2h` or `3d`; null when it isn't one. */
export const durationMinutes = (text: string): number | null => {
  const match = DURATION.exec(text.trim());
  if (!match) {
    return null;
  }
  const amount = Number(match[1]);
  const unit = (match[2] ?? 'm').toLowerCase();
  return unit === 'd' ? amount * 24 * 60 : unit === 'h' ? amount * 60 : amount;
};

/** The schedule of a job the heartbeat runs on its own wake (with its idle and late rules), never on the due clock. */
export const ON_HEARTBEAT = 'heartbeat';

/** Minutes between the runs of an `every <duration>` schedule; null for any other. */
export const everyMinutes = (schedule: string): number | null => {
  const match = EVERY.exec(schedule.trim());
  return match ? durationMinutes(match[1] ?? '') : null;
};

/** Why a schedule can't run, or null: the heartbeat's own, `every <duration>` of at least 15 minutes, or five cron fields croner reads. */
export const scheduleProblem = (schedule: string): string | null => {
  const trimmed = schedule.trim();
  if (trimmed === ON_HEARTBEAT) {
    return null;
  }
  const every = everyMinutes(trimmed);
  if (every !== null) {
    return every >= MIN_EVERY_MINUTES ? null : `schedule: every runs at most every ${MIN_EVERY_MINUTES} minutes`;
  }
  // Croner also reads a seconds field, which would run a job on every tick.
  if (trimmed.split(/\s+/).length !== 5) {
    return 'schedule: use five cron fields ("0 9 * * 1-5") or "every 2h"';
  }
  try {
    new Cron(trimmed, { paused: true });
    return null;
  } catch (error) {
    return `schedule: ${error instanceof Error ? error.message : String(error)}`;
  }
};

const text = (fields: Fields, key: string): string => {
  const value = fields[key];
  return isScalar(value) ? String(value).trim() : '';
};

/** A key read as a list: a lone value becomes a list of one, blanks are dropped. */
export const list = (fields: Fields, key: string): string[] => {
  const value = fields[key];
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  return isScalar(value) && String(value).trim() ? [String(value).trim()] : [];
};

const oneOf = <T extends string>(choices: readonly T[], value: string): value is T => (choices as readonly string[]).includes(value);

const isCover = (value: string): value is Cover => oneOf(Object.values(COVER), value);

const wholeNumber = (fields: Fields, key: string): { value?: number; error?: string } => {
  const raw = fields[key];
  if (raw === undefined) {
    return {};
  }
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1
    ? { value: raw }
    : { error: `${key}: a whole number of at least 1` };
};

/**
 * The agreement a responsibility's merged fields describe, or every reason they don't. A responsibility only runs as
 * `pilot` or `active`, so those statuses add what a run needs: a schedule, a done-when, instructions, and (active) a review date.
 */
export const validate = (name: string, fields: Fields, body: string, layers: readonly Layer[], warnings: readonly string[] = []): Loaded => {
  const statusText = text(fields, 'status') || RESPONSIBILITY_STATUS.proposed;
  const engageText = text(fields, 'engage') || ENGAGE.onChange;
  const contextText = text(fields, 'context') || RUN_CONTEXT.home;
  const model = text(fields, 'model');
  const categoryText = text(fields, 'category');
  const category = Object.values(CATEGORY).find((known) => known === categoryText);
  const schedule = text(fields, 'schedule');
  const on = list(fields, 'on');
  const until = text(fields, 'until');
  const review = text(fields, 'review');
  const notify = [...new Set(list(fields, 'notify').map((name) => RETIRED_ALERTS[name] ?? name))];
  const staleAfter = durationMinutes(text(fields, 'stale-after') || DEFAULTS.staleAfter);
  const timeout = durationMinutes(text(fields, 'timeout') || DEFAULTS.timeout);
  const runsPerDay = wholeNumber(fields, 'runs-per-day');
  const maxItems = wholeNumber(fields, 'max-items-per-run');
  const status = oneOf(Object.values(RESPONSIBILITY_STATUS), statusText) ? statusText : null;
  const engage = oneOf(Object.values(ENGAGE), engageText) ? engageText : null;
  const context = oneOf(Object.values(RUN_CONTEXT), contextText) ? contextText : null;
  const runnable = isRunnable({ status });

  const handlerText = text(fields, 'handler');
  const handler = HANDLERS.find((known) => known === handlerText);
  const kind = kindOf({ handler });
  const writes = list(fields, 'writes');
  const covers = list(fields, 'covers');
  const replaces = text(fields, 'replaces');
  const errors = [
    NAME_PATTERN.test(name) ? '' : `name: "${name}" must be lowercase letters, digits and hyphens`,
    // The heartbeat's own brain refresh runs under this name beside the responsibilities.
    name === 'brain' ? 'name: "brain" is the heartbeat\'s brain refresh; pick another' : '',
    text(fields, 'title') ? '' : 'title: required',
    text(fields, 'owns') ? '' : 'owns: required, one sentence saying the outcome owned',
    categoryText && !category ? `category: one of ${Object.values(CATEGORY).join(', ')}` : '',
    status ? '' : `status: one of ${Object.values(RESPONSIBILITY_STATUS).join(', ')}`,
    runnable && !schedule && on.length === 0 ? 'schedule: required to run, unless on: lists the events it runs on' : '',
    ...on.map(onProblem).filter((problem): problem is string => problem !== null),
    schedule ? (scheduleProblem(schedule) ?? '') : '',
    runnable && !text(fields, 'done-when') ? 'done-when: required to run' : '',
    runnable && !body ? 'instructions: the file needs a body saying how to do the job' : '',
    // The heartbeat's own jobs run as long as the heartbeat does, and a short job ends on its own; everything else gets
    // looked at again.
    status === RESPONSIBILITY_STATUS.active && !review && !until && !kind.builtIn ? 'review: required while active (a date to look at it again)' : '',
    handlerText && !handler ? `handler: one of ${HANDLERS.join(', ')}` : '',
    schedule === ON_HEARTBEAT && !kind.builtIn ? `schedule: "${ON_HEARTBEAT}" is for the heartbeat's own jobs` : '',
    // A card job posts one proposal on its clock and never runs an agent: it needs the card's title and the prompt Start opens.
    kind === KINDS.card && (!text(fields, 'card') || !text(fields, 'prompt')) ? 'card: a card job needs a card (its title) and a prompt (what Start opens)' : '',
    // A check job runs the code the plugin ships under the job's own name; its cards come from what the code finds.
    kind === KINDS.check && !isCheckName(name) ? `handler: check is for the checks the plugin ships (${Object.keys(CHECKS).join(', ')})` : '',
    kind.postsCard && schedule === ON_HEARTBEAT ? `schedule: a ${kind.kind} job runs on its own clock, not "${ON_HEARTBEAT}"` : '',
    ...writes.filter((path) => path.startsWith('/') || path.split('/').includes('..')).map((path) => `writes: "${path}" must be a path inside the home, written from it`),
    ...writes.filter(guardedWrite).map((path) => `writes: "${path}" would let a run rewrite the home's settings or its own agreement; name a folder inside it`),
    review && !ISO_DATE.test(review) ? 'review: an ISO date (2027-01-10)' : '',
    // A day, not a time: the job runs through it and retires the day after, as every view and the term read it.
    until && !/^\d{4}-\d{2}-\d{2}$/.test(until) ? 'until: a date (2027-01-10); the job ends after that day' : '',
    engage ? '' : `engage: one of ${Object.values(ENGAGE).join(', ')}`,
    context ? '' : `context: one of ${Object.values(RUN_CONTEXT).join(', ')}`,
    !model || oneOf(MODELS, model) ? '' : `model: one of ${MODELS.join(', ')}`,
    ...notify.filter((adapter) => !oneOf(ALERT_NAMES, adapter)).map((adapter) => `notify: "${adapter}" isn't one of ${ALERT_NAMES.join(', ')}`),
    ...covers.filter((cover) => !isCover(cover)).map((cover) => `covers: "${cover}" isn't one of ${Object.values(COVER).join(', ')}`),
    // A run's answer is its end, so an agent it left running in the background would be cut off unrecorded.
    list(fields, 'tools').includes('Agent') ? "tools: a run never starts agents of its own, so Agent isn't one" : '',
    ...list(fields, 'tools')
      .filter((tool) => ASKS_EACH_TIME.some((name) => tool === name || tool.endsWith(`__${name}`)))
      .map((tool) => `tools: ${tool} asks you each time it runs, and nobody is there to answer a run`),
    replaces && (!NAME_PATTERN.test(replaces) || replaces === name) ? 'replaces: the name of the shipped job this one stands in for' : '',
    staleAfter === null ? 'stale-after: a duration like 3d, 12h or 90m' : '',
    timeout === null ? 'timeout: a duration like 15m or 1h' : '',
    timeout !== null && (timeout < 1 || timeout > MAX_TIMEOUT_MINUTES) ? `timeout: between 1 and ${MAX_TIMEOUT_MINUTES} minutes` : '',
    runsPerDay.error ?? '',
    maxItems.error ?? ''
  ].filter(Boolean);

  if (errors.length > 0 || !status || !engage || !context) {
    return { kind: 'invalid', name, errors, warnings, layers };
  }
  const settings = Object.fromEntries(
    Object.entries(fields).filter(([key]) => !oneOf(AGREEMENT_KEYS, key) && !BOOKKEEPING_KEYS.includes(key))
  );
  return {
    kind: 'valid',
    warnings,
    agreement: {
      name,
      title: text(fields, 'title'),
      owns: text(fields, 'owns'),
      ...(category ? { category } : {}),
      status,
      schedule,
      scheduleText: text(fields, 'schedule-text'),
      on,
      ...(until ? { until } : {}),
      ...(review ? { review } : {}),
      engage,
      notify,
      tools: list(fields, 'tools'),
      commands: list(fields, 'commands'),
      doneWhen: text(fields, 'done-when'),
      context,
      ...(model ? { model } : {}),
      staleAfterMinutes: staleAfter ?? 0,
      runsPerDay: runsPerDay.value ?? (kind.postsCard ? MAX_RUNS_A_DAY : DEFAULTS.runsPerDay),
      ...(maxItems.value ? { maxItemsPerRun: maxItems.value } : {}),
      timeoutMinutes: timeout ?? 0,
      writes,
      ...(handler ? { handler } : {}),
      covers: covers.filter(isCover),
      ...(replaces ? { replaces } : {}),
      settings,
      instructions: body,
      layers
    }
  };
};
