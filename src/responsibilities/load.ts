import { FILES, FOLDERS } from '@/config';
import { otherPluginRoots } from '@/hosts/plugin-roots';
import { cronProblem } from '@/responsibilities/schedule';
import {
  HANDLER,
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
import { writeJsonAtomic } from '@/shared/utils';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

/** Where responsibilities are read from, highest first: the home, then other enabled plugins in host order, then this plugin. */
export interface Roots {
  readonly home: string;
  readonly plugins: readonly string[];
  readonly builtin: string;
}

const FILE_EXTENSION = '.md';

// Keys that name code the plugin ships, so only its own files may set them: a home or team file can't point a job at it.
const CODE_KEYS: readonly string[] = ['handler', 'check'];

export const defaultRoots = async (): Promise<Roots> => ({
  home: FOLDERS.HOME_RESPONSIBILITIES,
  plugins: (await otherPluginRoots()).map((root) => resolve(root, 'extensions', 'responsibilities')),
  builtin: resolve(FOLDERS.ROOT, 'responsibilities')
});

/**
 * What a home's file records when it switches on, or grants, a job a team plugin's file defines: that definition's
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

const PLUGIN_ROOT_VARIABLE = '${CLAUDE_PLUGIN_ROOT}';

// A shipped file sits at `<plugin>/responsibilities/<name>.md`, a team's at `<plugin>/extensions/responsibilities/<name>.md`;
// a home's line names this plugin's scripts.
const rootOf = (file: LayerFile): string =>
  file.kind === LAYER.home ? FOLDERS.ROOT : dirname(dirname(file.kind === LAYER.plugin ? dirname(file.path) : file.path));

/**
 * Merges one responsibility's layers: each frontmatter key from the highest layer that sets it, the body from the highest
 * layer that has one, and grants only from the home, since nothing outside the home may give a job an outward action.
 */
export const merge = (name: string, files: readonly LayerFile[], shadowed: readonly string[] = []): Loaded => {
  const layers: Layer[] = files.map(({ kind, path }) => ({ kind, path }));
  const parseErrors = files.flatMap((file) => file.errors.map((error) => `${file.path}: ${error}`));
  const home = files.find((file) => file.kind === LAYER.home)?.fields ?? {};
  const team = files.filter((file) => file.kind === LAYER.plugin);
  // The home's switch-on and grants hold for the definition they were given for: one a team file took over since
  // waits as proposed, with no grants, until the home switches it on again.
  const holds = team.length === 0 || home.approved === teamApproval(files);
  // Only the home grants; a team plugin can only propose, so nothing of a team's runs until the home switches it on.
  const ignored = [
    ...files
      .filter((file) => file.kind !== LAYER.home && file.fields.grants !== undefined)
      .map((file) => `${file.path}: grants are ignored outside the home's own file`),
    ...team
      .filter((file) => file.fields.status !== undefined && file.fields.status !== RESPONSIBILITY_STATUS.proposed)
      .map((file) => `${file.path}: a team plugin only proposes; this stays proposed until the home sets its status`),
    ...(team.length > 0 && home.status === undefined && files.some((file) => file.kind === LAYER.builtin)
      ? [`${team[0]?.path}: changes a job this plugin ships, so it waits as proposed until the home sets its status`]
      : []),
    ...(!holds && (home.status !== undefined || home.grants !== undefined)
      ? [`${team[0]?.path}: isn't the definition the home switched on (new or changed since), so it waits as proposed, with no grants, until the home switches it on again`]
      : []),
    ...files.flatMap((file) =>
      CODE_KEYS.filter((key) => file.kind !== LAYER.builtin && file.fields[key] !== undefined).map(
        (key) => `${file.path}: ${key} is code this plugin ships for its own jobs, so only its own file names one`
      )
    )
  ];
  const merged = [...files].reverse().reduce<Record<string, Fields[string]>>(
    (fields, file) => ({
      ...fields,
      ...Object.fromEntries(
        Object.entries(file.fields).filter(
          ([key]) =>
            key !== 'grants' &&
            !(key === 'status' && file.kind === LAYER.plugin) &&
            !(CODE_KEYS.includes(key) && file.kind !== LAYER.builtin)
        )
      )
    }),
    {}
  );
  // Commands add up, so a home that adds its repo's test command keeps the scripts a shipped file needs; each names its
  // own plugin's folder as `${CLAUDE_PLUGIN_ROOT}`.
  const commands = [
    ...new Set(files.flatMap((file) => list(file.fields, 'commands').map((command) => command.replaceAll(PLUGIN_ROOT_VARIABLE, rootOf(file)))))
  ];
  const fields: Fields = {
    ...merged,
    // A team's file changes what runs, so with one present nothing runs until the home itself says so.
    status: (team.length > 0 ? (holds ? home.status : undefined) : merged.status) ?? RESPONSIBILITY_STATUS.proposed,
    ...(holds && home.grants !== undefined ? { grants: home.grants } : {}),
    ...(commands.length > 0 ? { commands } : {})
  };
  const body = files.find((file) => file.body)?.body ?? '';
  const warnings = [...shadowed, ...ignored];
  // A check runs the plugin's code, never instructions, so a job of the home's or a team's that shares its name would
  // turn into the check without a word: it stays broken until renamed instead.
  const clashes =
    files.find((file) => file.kind === LAYER.builtin)?.fields.handler === HANDLER.check
      ? files
          .filter((file) => file.kind !== LAYER.builtin && file.body)
          .map(
            (file) =>
              `${file.path}: has instructions, but the plugin ships a check named ${name}, which runs its own code; rename this job`
          )
      : [];
  if (parseErrors.length > 0 || clashes.length > 0) {
    return { kind: 'invalid', name, errors: [...parseErrors, ...clashes], warnings, layers };
  }
  const loaded = validate(name, fields, body, layers, warnings);
  const problem = loaded.kind === 'valid' && loaded.agreement.schedule ? cronProblem(loaded.agreement.schedule) : null;
  return problem ? { kind: 'invalid', name, errors: [problem], warnings, layers } : loaded;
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
