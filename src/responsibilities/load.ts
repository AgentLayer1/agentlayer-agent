import { FILES, FOLDERS } from '@/config';
import { asksFor, readUserSettings } from '@/home/settings-scope';
import { effectiveSettings } from '@/hooks/policy';
import { otherPluginRoots } from '@/hosts/plugin-roots';
import { kindOf } from '@/responsibilities/kinds';
import {
  isRunnable,
  LAYER,
  list,
  RESPONSIBILITY_STATUS,
  readLayerFile,
  validate,
  type Fields,
  type Layer,
  type LayerFile,
  type Loaded
} from '@/responsibilities/schema';
import { isRecord } from '@/shared/json-block';
import { pluginName } from '@/shared/naming';
import { writeJsonAtomic } from '@/shared/utils';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { agentTool } from '../../mods/heartbeat/beat';

/** Where responsibilities are read from, highest first: the home, then other enabled plugins in host order, then this plugin. */
export interface Roots {
  readonly home: string;
  readonly plugins: readonly string[];
  readonly builtin: string;
}

const FILE_EXTENSION = '.md';

export const defaultRoots = async (): Promise<Roots> => ({
  home: FOLDERS.HOME_RESPONSIBILITIES,
  plugins: (await otherPluginRoots()).map((root) => resolve(root, 'extensions', 'responsibilities')),
  builtin: resolve(FOLDERS.ROOT, 'responsibilities')
});

/**
 * What a home's file records when it switches on, or sets the commands of, a job a team plugin's file defines: that definition's
 * fingerprint, so an update to it, or another team's file taking its place, waits for the home's yes again. A plugin
 * update that leaves the file as it was keeps the approval.
 */
export const teamApproval = (files: readonly LayerFile[]): string | undefined => {
  const team = files.find((file) => file.kind === LAYER.plugin);
  return team && `team:${createHash('sha256').update(JSON.stringify([team.fields, team.body])).digest('hex').slice(0, 16)}`;
};

const ROOTS_MAX_AGE_MS = 15 * 60_000;

/**
 * The roots, with the other plugins' folders kept for 15 minutes: listing plugins asks every host's CLI, too slow for a
 * pane that redraws or a heartbeat that ticks. `refresh` lists them again (`responsibility reload`).
 */
// The other plugins' folders as last listed, and when; null when never listed.
const readRootsCache = (): { at: number; plugins: string[] } | null => {
  try {
    const cached: unknown = JSON.parse(readFileSync(FILES.RESPONSIBILITY_ROOTS, 'utf-8'));
    return isRecord(cached) && typeof cached.at === 'number' && Array.isArray(cached.plugins)
      ? { at: cached.at, plugins: cached.plugins.filter((plugin): plugin is string => typeof plugin === 'string') }
      : null;
  } catch {
    return null;
  }
};

const rootsWith = (plugins: string[]): Roots => ({ home: FOLDERS.HOME_RESPONSIBILITIES, plugins, builtin: resolve(FOLDERS.ROOT, 'responsibilities') });

export const cachedRoots = async (refresh = false, now: number = Date.now()): Promise<Roots> => {
  const cached = readRootsCache();
  if (!refresh && cached && now - cached.at < ROOTS_MAX_AGE_MS) {
    return rootsWith(cached.plugins);
  }
  const roots = await defaultRoots();
  writeJsonAtomic(FILES.RESPONSIBILITY_ROOTS, { at: now, plugins: roots.plugins });
  return roots;
};

/**
 * The roots as the CLI last listed them, however old, for a page or the sidebar that draws without waiting on every
 * host's CLI; a home whose CLI never listed them shows its own and the shipped ones.
 */
export const cachedRootsSync = (): Roots => rootsWith(readRootsCache()?.plugins ?? []);

const namesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(FILE_EXTENSION))
        .map((entry) => basename(entry.name, FILE_EXTENSION))
    : [];

const fileIn = (dir: string, name: string): string | null => {
  const path = resolve(dir, `${name}${FILE_EXTENSION}`);
  return existsSync(path) ? path : null;
};

// One file per layer, highest first. Two plugins shipping the same name: the first in host order is used, like flows.
export const layerFiles = (roots: Roots, name: string): { files: LayerFile[]; warnings: string[] } => {
  const home = fileIn(roots.home, name);
  const plugins = roots.plugins.map((dir) => fileIn(dir, name)).filter((path): path is string => path !== null);
  const builtin = fileIn(roots.builtin, name);
  const shadowed = plugins.slice(1).map((path) => `${path} is ignored: ${plugins[0]} ships a responsibility of the same name`);
  const files = [
    home ? readLayerFile(home, LAYER.home) : null,
    plugins[0] ? readLayerFile(plugins[0], LAYER.plugin) : null,
    builtin ? readLayerFile(builtin, LAYER.builtin) : null
  ].filter((file): file is LayerFile => file !== null);
  return { files, warnings: shadowed };
};

// The names a tool goes by in the operator's settings: a host's own (`Read`) and another server's have only the one written.
const namesOf = (tool: string): string[] =>
  /^(?!mcp__)[a-z]/.test(tool) ? [tool, agentTool(pluginName(), tool)] : [tool];

/** The tools the operator's settings ask about before each call. */
const askedEachTime = (tools: readonly string[]): string[] => {
  try {
    const settings = effectiveSettings(FOLDERS.HOME, readUserSettings().settings);
    return tools.filter((tool) => namesOf(tool).some((name) => asksFor(settings, name)));
  } catch {
    // Settings that don't parse ask about nothing in the host either, and the banner says they're broken.
    return [];
  }
};

/**
 * Merges one responsibility's layers: each frontmatter key from the highest layer that sets it, the body from the highest
 * layer that has one.
 */
export const merge = (name: string, files: readonly LayerFile[], shadowed: readonly string[] = []): Loaded => {
  const layers: Layer[] = files.map(({ kind, path }) => ({ kind, path }));
  const parseErrors = files.flatMap((file) => file.errors.map((error) => `${file.path}: ${error}`));
  const home = files.find((file) => file.kind === LAYER.home)?.fields ?? {};
  const team = files.filter((file) => file.kind === LAYER.plugin);
  // The home's switch-on holds for the definition it was given for: one a team file took over since waits as proposed
  // until the home switches it on again.
  const holds = team.length === 0 || home.approved === teamApproval(files);
  // A team plugin can only propose, so nothing of a team's runs until the home switches it on.
  const ignored = [
    ...team
      .filter((file) => file.fields.status !== undefined && file.fields.status !== RESPONSIBILITY_STATUS.proposed)
      .map((file) => `${file.path}: a team plugin only proposes; this stays proposed until the home sets its status`),
    ...(team.length > 0 && home.status === undefined && files.some((file) => file.kind === LAYER.builtin)
      ? [`${team[0]?.path}: changes a job this plugin ships, so it waits as proposed until the home sets its status`]
      : []),
    ...(!holds && home.status !== undefined
      ? [`${team[0]?.path}: isn't the definition the home switched on (new or changed since), so it waits as proposed until the home switches it on again`]
      : []),
    ...files
      .filter((file) => file.kind !== LAYER.builtin && file.fields.handler !== undefined)
      .map((file) => `${file.path}: handler is code this plugin ships for its own jobs, so only its own file names one`)
  ];
  const merged = [...files].reverse().reduce<Record<string, Fields[string]>>(
    (fields, file) => ({
      ...fields,
      ...Object.fromEntries(
        Object.entries(file.fields).filter(
          ([key]) =>
            !(key === 'status' && file.kind === LAYER.plugin) && !(key === 'handler' && file.kind !== LAYER.builtin)
        )
      )
    }),
    {}
  );
  // Commands add up, so a home that adds its repo's test command keeps the ones a shipped file needs.
  const commands = [...new Set(files.flatMap((file) => list(file.fields, 'commands')))];
  // Tools add up the same way, so a team's file that adds its own tool (its repo's test gate) keeps every tool the
  // shipped job needs.
  const tools = [...new Set(files.flatMap((file) => list(file.fields, 'tools')))];
  const fields: Fields = {
    ...merged,
    // A team's file changes what runs, so with one present nothing runs until the home itself says so.
    status: (team.length > 0 ? (holds ? home.status : undefined) : merged.status) ?? RESPONSIBILITY_STATUS.proposed,
    ...(commands.length > 0 ? { commands } : {}),
    ...(tools.length > 0 ? { tools } : {})
  };
  const body = files.find((file) => file.body)?.body ?? '';
  const warnings = [...shadowed, ...ignored];
  // A shipped job whose kind runs its own code never reads instructions, so a home's or team's job of the same name would
  // turn into it without a word: it stays broken until renamed instead.
  const shipped = files.find((file) => file.kind === LAYER.builtin)?.fields.handler;
  const clashes = kindOf({ handler: typeof shipped === 'string' ? shipped : undefined }).readsBody
    ? []
    : files
        .filter((file) => file.kind !== LAYER.builtin && file.body)
        .map(
          (file) =>
            `${file.path}: has instructions, but the plugin ships a job named ${name} that runs its own code; rename this job`
        );
  if (parseErrors.length > 0 || clashes.length > 0) {
    return { kind: 'invalid', name, errors: [...parseErrors, ...clashes], warnings, layers };
  }
  const loaded = validate(name, fields, body, layers, warnings);
  // Only while it is on: a run's own prompts are answered for it, and one that is off can still be paused or retired.
  const asked = (loaded.kind === 'valid' && isRunnable(loaded.agreement) ? askedEachTime(loaded.agreement.tools) : []).map(
    (tool) => `tools: ${tool} asks you each time, and nobody is there to answer a run; pause the job, or take the tool out of its tools`
  );
  return asked.length > 0 ? { kind: 'invalid', name, errors: asked, warnings, layers } : loaded;
};

/** One responsibility by name, merged across its layers; null when no layer has it. */
export const loadOne = (roots: Roots, name: string): Loaded | null => {
  const { files, warnings } = layerFiles(roots, name);
  return files.length > 0 ? merge(name, files, warnings) : null;
};

/** Every responsibility any layer defines, in name order. */
export const loadAll = (roots: Roots): Loaded[] =>
  [...new Set([roots.home, ...roots.plugins, roots.builtin].flatMap(namesIn))]
    .sort()
    .map((name) => loadOne(roots, name))
    .filter((loaded): loaded is Loaded => loaded !== null);
