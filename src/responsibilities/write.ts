import { kindOf } from '@/responsibilities/kinds';
import { layerFiles, merge, teamApproval, type Roots } from '@/responsibilities/load';
import { TERM, termOf } from '@/responsibilities/rules';
import {
  isRunnable,
  LAYER,
  NAME_PATTERN,
  parseLayerText,
  RESPONSIBILITY_STATUS,
  type Agreement,
  type Fields,
  type FlatValue,
  type LayerFile,
  type Loaded,
  type ResponsibilityStatus
} from '@/responsibilities/schema';
import { writeFileAtomic } from '@/shared/utils';
import { DAY_MS, todayDate } from '@/shared/date';
import { resolve } from 'node:path';

const SHORT_JOB_MAX_DAYS = 14;
const { proposed, pilot, active, paused, retired } = RESPONSIBILITY_STATUS;

/** The moves a responsibility's status may make. A job only goes active through a pilot, except a short one. */
const MOVES: Readonly<Record<ResponsibilityStatus, readonly ResponsibilityStatus[]>> = {
  proposed: [pilot, retired],
  pilot: [active, proposed, paused, retired],
  // Back to pilot when what it does changes, so its next unattended run reaches the operator again.
  active: [pilot, paused, retired],
  paused: [active, pilot, retired],
  retired: [proposed]
};

export interface Change {
  /** Keys to set in the home's file; `grants` and `commands` are refused here and in `unset`. */
  readonly set?: Readonly<Record<string, FlatValue>>;
  readonly unset?: readonly string[];
  readonly body?: string;
  /** A short job handed off mid-session: may start active, must end within 14 days, never carries grants. */
  readonly short?: boolean;
  /** Only the grant path sets these. */
  readonly grants?: readonly string[];
  readonly commands?: readonly string[];
}

// What a job may do on its own and the commands it may run change only behind the operator's yes.
const ASKED_KEYS = ['grants', 'commands'];

export type WriteResult =
  | { readonly ok: true; readonly path: string; readonly loaded: Loaded; readonly created: boolean }
  | { readonly ok: false; readonly errors: readonly string[] };

const render = (fields: Fields, body: string): string =>
  `---\n${Bun.YAML.stringify(fields, null, 2).trimEnd()}\n---\n${body ? `\n${body.trim()}\n` : ''}`;

const statusOf = (loaded: Loaded | null): ResponsibilityStatus | null =>
  loaded?.kind === 'valid' ? loaded.agreement.status : null;

// A short job, and a card job (which posts a card and runs no agent), skip the pilot: there's no unattended agent to try.
const moveProblem = (from: ResponsibilityStatus | null, to: ResponsibilityStatus, skipsPilot: boolean): string | null => {
  if (from === to) {
    return null;
  }
  if (from === null) {
    return to === proposed || to === pilot || (skipsPilot && to === active)
      ? null
      : `status: a new responsibility starts as proposed or pilot${skipsPilot ? '' : ' (a short job may start active)'}`;
  }
  return MOVES[from].includes(to) || (skipsPilot && from === proposed && to === active)
    ? null
    : `status: ${from} can't move to ${to}; it can move to ${MOVES[from].join(', ')}`;
};

// What a job does, as opposed to when and with what: a home changes these only in a job of its own.
const WHAT_IT_DOES = ['title', 'owns', 'done-when', 'tools', 'writes', 'context', 'model', 'covers', 'replaces'];

/**
 * A plugin's job is the plugin's: the home tunes when it runs, its settings, commands and grants, and pauses or retires
 * it, but changes what it does only in a copy under a new name.
 */
const shippedProblem = (name: string, files: readonly LayerFile[], change: Change): string | null => {
  const shipped = files.some((file) => file.kind !== LAYER.home);
  const touched = [...Object.keys(change.set ?? {}).filter((key) => WHAT_IT_DOES.includes(key)), ...(change.body !== undefined ? ['its instructions'] : [])];
  return shipped && touched.length > 0
    ? `${name} ships with a plugin, so ${touched.join(', ')} stay the plugin's: copy it under a new name with what should change and \`replaces: ${name}\`, and pause ${name}. Its schedule, status, settings, commands and grants change here.`
    : null;
};

const shortProblem = (loaded: Loaded, now: Date): string | null => {
  if (loaded.kind !== 'valid') {
    return null;
  }
  const { until, grants } = loaded.agreement;
  if (grants.length > 0) {
    return 'a short job carries no grants';
  }
  if (!until) {
    return `until: a short job needs an end date within ${SHORT_JOB_MAX_DAYS} days`;
  }
  return Date.parse(until) - now.getTime() > SHORT_JOB_MAX_DAYS * DAY_MS ? `until: a short job ends within ${SHORT_JOB_MAX_DAYS} days` : null;
};

// The heartbeat pauses a job a week past its review date; switching it back on with that date still standing would only
// be paused again at its next check.
const overdueProblem = (agreement: Agreement, now: Date): string | null =>
  isRunnable(agreement) && termOf(agreement, todayDate(now)) === TERM.pauseForReview
    ? `review: ${agreement.review ?? ''} is over a week past; set a new review date to switch it on`
    : null;

/**
 * Creates or changes a responsibility's file in the home, the only layer the home owns. The change is merged with the
 * other layers and validated before anything is written, so an edit that would leave the responsibility invalid, or move
 * its status in a way the lifecycle doesn't allow, is refused whole.
 */
export const writeHome = (roots: Roots, name: string, change: Change, now: Date = new Date()): WriteResult => {
  if (!NAME_PATTERN.test(name)) {
    return { ok: false, errors: [`name: "${name}" must be lowercase letters, digits and hyphens`] };
  }
  const asked = ASKED_KEYS.filter((key) => Object.hasOwn(change.set ?? {}, key) || (change.unset ?? []).includes(key));
  if (asked.length > 0) {
    return { ok: false, errors: asked.map((key) => `${key}: changed only through responsibility_grant, which asks the operator`) };
  }
  const { files, warnings } = layerFiles(roots, name);
  const shipped = shippedProblem(name, files, change);
  if (shipped) {
    return { ok: false, errors: [shipped] };
  }
  const before = files.length > 0 ? merge(name, files, warnings) : null;
  const path = resolve(roots.home, `${name}.md`);
  const current = files.find((file) => file.kind === LAYER.home);
  // A home file that doesn't parse would be rewritten from nothing, losing what the operator wrote in it.
  if (current && current.errors.length > 0) {
    return { ok: false, errors: current.errors.map((error) => `${path}: ${error}; fix the file first`) };
  }
  const granting = change.grants !== undefined || change.commands !== undefined;
  // A switch-on or a grant over a team plugin's definition names that definition, so no other can run under it.
  const approval = change.set?.status !== undefined || granting ? teamApproval(files) : undefined;
  // Grants and commands given for a team definition that changed since are asked for again, never carried over.
  const lapsed = approval !== undefined && approval !== current?.fields.approved;
  const kept = Object.fromEntries(
    Object.entries(current?.fields ?? {}).filter(([key]) => !(change.unset ?? []).includes(key) && !(lapsed && ASKED_KEYS.includes(key)))
  );
  const fields: Fields = {
    ...kept,
    ...(change.set ?? {}),
    ...(change.grants !== undefined ? { grants: [...change.grants] } : {}),
    ...(change.commands !== undefined ? { commands: [...change.commands] } : {}),
    ...(approval ? { approved: approval } : {})
  };
  const home: LayerFile = { kind: LAYER.home, path, fields, body: (change.body ?? current?.body ?? '').trim(), errors: [] };
  const after = merge(name, [home, ...files.filter((file) => file.kind !== LAYER.home)], warnings);
  if (after.kind === 'invalid') {
    return { ok: false, errors: after.errors };
  }
  const problems = [
    moveProblem(statusOf(before), after.agreement.status, change.short === true || kindOf(after.agreement).postsCard),
    // A job with an end is a short one on every write that leaves it running or grants it something, not only the one that
    // made it; pausing or retiring one is always allowed.
    change.short ||
    (after.agreement.until !== undefined && (isRunnable(after.agreement) || change.grants !== undefined))
      ? shortProblem(after, now)
      : null,
    overdueProblem(after.agreement, now)
  ].filter((problem): problem is string => problem !== null);
  if (problems.length > 0) {
    return { ok: false, errors: problems };
  }
  writeFileAtomic(path, render(fields, home.body));
  return { ok: true, path, loaded: after, created: current === undefined };
};

/**
 * A responsibility file arriving from a seed bundle, as it lands in this home: proposed, with no grants, commands or
 * session of the sender's, so its schedule, every grant and every command are approved again here before anything
 * runs. Null when unreadable.
 */
export const asProposed = (text: string): string | null => {
  const layer = parseLayerText(text, 'seed', LAYER.home);
  if (layer.errors.length > 0) {
    return null;
  }
  const { grants: _grants, commands: _commands, session: _session, approved: _approved, ...kept } = layer.fields;
  return render({ ...kept, status: proposed }, layer.body);
};

/** Pause, resume or retire: a status move written to the home's file. */
export const setStatus = (roots: Roots, name: string, status: ResponsibilityStatus): WriteResult =>
  writeHome(roots, name, { set: { status } });

export const STATUS_FOR_VERB = { pause: paused, resume: active, retire: retired } as const;
