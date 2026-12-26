#!/usr/bin/env bun
/**
 * Upgrade migration for v1.6.0: in cmux, the native AgentLayer sidebar is retired for each agent's web sidebar page, a
 * Dock tab of its own, and the toolbar's Manager button opens the cmux Manager.
 *
 * 1. On a Mac that used the sidebar (the native sidebar's file is there, the Manager button still opens it, or the Dock
 *    config already opens another agent's page, which an earlier home's upgrade wrote), this agent gets its own control
 *    in `~/.config/cmux/dock.json`, backed up in the home first, and the report gives the line that opens its tab.
 * 2. A Manager button still opening the native sidebar is switched to the template's, which opens the cmux Manager,
 *    after a backup of `cmux.json` in the home.
 * 3. When that button opens the cmux Manager and its file is missing, it is downloaded into `~/.config/cmux/sidebars/`;
 *    a failure reports the `curl` to run instead.
 * 4. The native sidebar's file, which nothing updates any more, is deleted once this agent's control is in the Dock
 *    config. Until then it is kept: it is what tells a run after a fix that this Mac used the sidebar.
 *
 * A Dock config that can't be read fails the run, so the upgrade stops and is run again once the file is fixed.
 * Each step runs on its own: one that fails is reported and the others still run. Every step is idempotent and safe to
 * run from each home in turn. Run by the upgrade skill via `run_upgrade`, outside the sandbox, which can't write
 * `~/.config/cmux/`. `AGENT_UPGRADE_OPTIONS` may carry `managerUrl`. Contract: prints a single-line JSON report as its
 * LAST stdout line; exits non-zero on failure.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { dockConfigPath, sidebarControls } from '../../../mods/workstations/adapters/cmux/read';
import { backupsOf, newBackup } from '../../../src/home/backups';
import { agentDisplayName } from '../../../src/shared/agent-name';
import { copyFileSync, rmSync } from '../../../src/shared/home-files';
import { isRecord, valueAt } from '../../../src/shared/json-block';
import { PLUGIN_SOURCE_ROOT } from '../../../src/shared/naming';
import { writeFileAtomic } from '../../../src/shared/utils';
import { workstationNamed } from '../../../src/workstations/registry';

const VERSION = '1.6.0';
const HOME = resolve(process.env.AGENT_HOME?.trim() || process.cwd());
const USER = homedir();
const CMUX = join(USER, '.config', 'cmux');
const SETTINGS = join(CMUX, 'cmux.json');
const NATIVE_SIDEBAR = join(CMUX, 'sidebars', 'agentlayer.js');
const MANAGER_FILE = join(CMUX, 'sidebars', 'manager.js');
const MANAGER_URL = 'https://raw.githubusercontent.com/AgentLayer1/cmux-custom-manager/main/dist/manager.js';
const RETIRED_MANAGER_COMMAND = 'cmux right-sidebar set custom agentlayer && exit';
const DOWNLOAD_TIMEOUT_MS = 20_000;
const FAILED = 'failed';

type Failed = typeof FAILED;
type Step<T extends string> = T | Failed;

interface Report {
  ok: boolean;
  version: string;
  dock: Step<'written' | 'present' | 'unreadable' | 'unused'>;
  managerButton: Step<'switched' | 'kept' | 'none' | 'unreadable'>;
  managerSidebar: Step<'downloaded' | 'present' | 'failed' | 'unused'>;
  nativeSidebar: Step<'deleted' | 'kept' | 'none'>;
  errors: string[];
  next: string[];
}

const managerUrl = (): string => {
  try {
    const url = valueAt(JSON.parse(process.env.AGENT_UPGRADE_OPTIONS || '{}'), 'managerUrl');
    return typeof url === 'string' ? url : MANAGER_URL;
  } catch {
    return MANAGER_URL;
  }
};

const readJson = (path: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const managerCommand = (): unknown => valueAt(readJson(SETTINGS), 'actions', 'manager', 'command');

// Read before any step changes them: each is a sign this Mac used the sidebar.
const usedSidebar =
  existsSync(NATIVE_SIDEBAR) || managerCommand() === RETIRED_MANAGER_COMMAND || sidebarControls(readJson(dockConfigPath(USER))).length > 0;

const dock = (): Report['dock'] =>
  usedSidebar ? (workstationNamed('cmux')?.sidebar?.remember(HOME, agentDisplayName()) ?? 'unused') : 'unused';

const templateManager = (): Record<string, unknown> => {
  const manager = valueAt(readJson(join(PLUGIN_SOURCE_ROOT, 'install', 'templates', 'cmux.json')), 'actions', 'manager');
  if (!isRecord(manager)) {
    throw new Error('the cmux template has no Manager button');
  }
  return manager;
};

const managerButton = (): Report['managerButton'] => {
  if (!existsSync(SETTINGS)) {
    return 'none';
  }
  const settings = readJson(SETTINGS);
  if (settings === null) {
    return 'unreadable';
  }
  if (managerCommand() !== RETIRED_MANAGER_COMMAND) {
    return isRecord(valueAt(settings, 'actions', 'manager')) ? 'kept' : 'none';
  }
  copyFileSync(SETTINGS, join(newBackup(backupsOf(HOME), 'cmux'), 'cmux.json'));
  const actions = isRecord(settings.actions) ? settings.actions : {};
  writeFileAtomic(SETTINGS, `${JSON.stringify({ ...settings, actions: { ...actions, manager: templateManager() } }, null, 2)}\n`);
  return 'switched';
};

const managerSidebar = async (): Promise<Report['managerSidebar']> => {
  if (managerCommand() !== templateManager().command) {
    return 'unused';
  }
  if (existsSync(MANAGER_FILE)) {
    return 'present';
  }
  try {
    const response = await fetch(managerUrl(), { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    const text = response.ok ? await response.text() : '';
    if (text.trim() === '') {
      return 'failed';
    }
    writeFileAtomic(MANAGER_FILE, text);
    return 'downloaded';
  } catch {
    return 'failed';
  }
};

const nativeSidebar = (docked: Report['dock']): Report['nativeSidebar'] => {
  if (!existsSync(NATIVE_SIDEBAR)) {
    return 'none';
  }
  if (docked !== 'written' && docked !== 'present') {
    return 'kept';
  }
  rmSync(NATIVE_SIDEBAR);
  return 'deleted';
};

const main = async (): Promise<void> => {
  const errors: string[] = [];
  const attempt = async <T extends string>(name: string, step: () => T | Promise<T>): Promise<Step<T>> => {
    try {
      return await step();
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      return FAILED;
    }
  };
  const docked = await attempt('dock', dock);
  if (docked === 'unreadable') {
    errors.push('dock: ~/.config/cmux/dock.json isn’t a Dock config cmux reads, so it was left as it was; fix it, then run the upgrade again');
  }
  const report: Omit<Report, 'ok' | 'errors' | 'next'> = {
    version: VERSION,
    dock: docked,
    managerButton: await attempt('managerButton', managerButton),
    managerSidebar: await attempt('managerSidebar', managerSidebar),
    nativeSidebar: await attempt('nativeSidebar', () => nativeSidebar(docked))
  };
  const next = [
    ...(report.dock === 'written'
      ? [`Open this agent's sidebar as a Dock tab: in a cmux terminal, run bun "${PLUGIN_SOURCE_ROOT}/src/cli.ts" workstations sidebar install --home="${HOME}"`]
      : []),
    ...(report.managerButton === 'switched' ? ['The toolbar’s Sessions button now opens the cmux Manager. Reload cmux’s settings from a cmux tab: cmux reload-config'] : []),
    ...(report.managerButton === 'unreadable' ? ['~/.config/cmux/cmux.json isn’t valid JSON, so its Sessions button was left as it was.'] : []),
    ...(report.managerSidebar === 'failed'
      ? [`The cmux Manager didn’t download. Install it in a terminal: mkdir -p ~/.config/cmux/sidebars && curl -fsSL ${managerUrl()} -o ~/.config/cmux/sidebars/manager.js`]
      : []),
    ...(errors.length > 0 ? ['A step failed (see errors); run the upgrade again once it is fixed.'] : [])
  ];
  console.log(JSON.stringify({ ok: errors.length === 0, ...report, errors, next }));
  if (errors.length > 0) {
    process.exit(1);
  }
};

main().catch((error: unknown) => {
  console.log(JSON.stringify({ ok: false, version: VERSION, error: error instanceof Error ? error.message : String(error) }));
  process.exit(1);
});
