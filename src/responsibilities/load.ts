import { FOLDERS } from '@/config';
import { otherPluginRoots } from '@/hosts/plugin-roots';
import { cronProblem } from '@/responsibilities/schedule';
import {
  LAYER,
  readLayerFile,
  validate,
  type Fields,
  type Layer,
  type LayerFile,
  type Loaded
} from '@/responsibilities/schema';
import { existsSync, readdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';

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

/**
 * Merges one responsibility's layers: each frontmatter key from the highest layer that sets it, the body from the highest
 * layer that has one, and grants only from the home, since nothing outside the home may give a job an outward action.
 */
export const merge = (name: string, files: readonly LayerFile[], shadowed: readonly string[] = []): Loaded => {
  const layers: Layer[] = files.map(({ kind, path }) => ({ kind, path }));
  const parseErrors = files.flatMap((file) => file.errors.map((error) => `${file.path}: ${error}`));
  const droppedGrants = files
    .filter((file) => file.kind !== LAYER.home && file.fields.grants !== undefined)
    .map((file) => `${file.path}: grants are ignored outside the home's own file`);
  const merged = [...files].reverse().reduce<Record<string, Fields[string]>>(
    (fields, file) => ({ ...fields, ...Object.fromEntries(Object.entries(file.fields).filter(([key]) => key !== 'grants')) }),
    {}
  );
  const homeGrants = files.find((file) => file.kind === LAYER.home)?.fields.grants;
  const fields: Fields = homeGrants === undefined ? merged : { ...merged, grants: homeGrants };
  const body = files.find((file) => file.body)?.body ?? '';
  const warnings = [...shadowed, ...droppedGrants];
  if (parseErrors.length > 0) {
    return { kind: 'invalid', name, errors: parseErrors, warnings, layers };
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
