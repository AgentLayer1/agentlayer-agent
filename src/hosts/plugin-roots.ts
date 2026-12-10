import { FOLDERS } from '@/config';
import { pluginRoots as antigravityPluginRoots } from '@/hosts/antigravity';
import { codexDataDir } from '@/hosts/codex';
import { callSignal } from '@/shared/call-signal';
import { isRecord } from '@/shared/json-block';
import { pluginName } from '@/shared/naming';
import { existingTarget } from '@/shared/paths';
import { runGroup } from '@/shared/process-group';
import { resolve } from 'node:path';

const LISTING_TIMEOUT_MS = 10_000;

const textOf = (record: Record<string, unknown>, key: string): string => {
  const field = record[key];
  return typeof field === 'string' ? field : '';
};

const listing = async (command: string[]): Promise<string> =>
  (await runGroup(command, { cwd: FOLDERS.HOME, timeoutMs: LISTING_TIMEOUT_MS, signal: callSignal() })).stdout;

// Claude Code's listing reports `enabled` for the folder it runs in, so it runs in the home.
const claudePluginRoots = async (): Promise<string[]> => {
  try {
    const copies: unknown = JSON.parse(await listing(['claude', 'plugin', 'list', '--json']));
    const home = existingTarget(FOLDERS.HOME);
    const self = `${pluginName()}@`;
    return (Array.isArray(copies) ? copies : [])
      .filter(isRecord)
      .filter(
        (copy) =>
          copy.enabled === true &&
          !textOf(copy, 'id').startsWith(self) &&
          (copy.scope === 'user' || existingTarget(textOf(copy, 'projectPath')) === home)
      )
      .map((copy) => textOf(copy, 'readFromFolder') || textOf(copy, 'installPath'))
      .filter(Boolean);
  } catch {
    return [];
  }
};

// Codex lists its installed plugins for the user: a local one is read where it lives, any other from Codex's copy.
const codexPluginRoots = async (): Promise<string[]> => {
  try {
    const listed: unknown = JSON.parse(await listing(['codex', 'plugin', 'list', '--json']));
    const installed = isRecord(listed) && Array.isArray(listed.installed) ? listed.installed : [];
    const self = `${pluginName()}@`;
    return installed
      .filter(isRecord)
      .filter((copy) => copy.enabled === true && !textOf(copy, 'pluginId').startsWith(self))
      .map(
        (copy) =>
          (isRecord(copy.source) ? textOf(copy.source, 'path') : '') ||
          resolve(
            codexDataDir(),
            'plugins',
            'cache',
            textOf(copy, 'marketplaceName'),
            textOf(copy, 'name'),
            textOf(copy, 'version')
          )
      );
  } catch {
    return [];
  }
};

/**
 * The folders of every other plugin enabled for this home, on every host installed here, this plugin left out. A team
 * plugin lends its `extensions/<kind>/` from here, whichever host runs the session; a host that isn't installed lends none.
 */
export const otherPluginRoots = async (): Promise<string[]> => {
  const [claude, codex, antigravity] = await Promise.all([
    claudePluginRoots(),
    codexPluginRoots(),
    antigravityPluginRoots(() => listing(['agy', 'plugin', 'list', '--json']))
  ]);
  const self = existingTarget(FOLDERS.ROOT);
  const roots = [...claude, ...codex, ...antigravity].map(existingTarget).filter((root) => root !== self);
  return [...new Set(roots)];
};
