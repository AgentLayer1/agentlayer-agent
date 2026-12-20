#!/usr/bin/env bun
/**
 * Upgrade migration for v1.6.0: in cmux, each agent's sidebar page becomes a Dock tab of its own, and the Manager button
 * opens the cmux Manager.
 *
 * 1. While the Dock config opens any agent's sidebar, this home gets its own control there (the shared one an earlier
 *    install added becomes this home's when it showed this home's page; another agent's is left for that agent's
 *    upgrade). The file is backed up first.
 * 2. A Manager button still on a command an earlier template recommended (the native sidebar, then the Dock) is switched to
 *    the template's, which opens the cmux Manager, after a backup of `cmux.json`.
 * 3. When that button opens the cmux Manager and its file is missing, it is downloaded into `~/.config/cmux/sidebars/`,
 *    through a temporary file so a failed download leaves nothing behind; a failure reports the `curl` to run instead.
 * 4. The machine's list of agents the sidebar's picker read is deleted: the picker is gone.
 *
 * Every step is idempotent and safe to run from each home in turn. Run by the upgrade skill via `run_upgrade`, outside
 * the sandbox, which can't write `~/.config/cmux/`. `AGENT_UPGRADE_OPTIONS` may carry `managerUrl`. Contract: prints a
 * single-line JSON report as its LAST stdout line; exits non-zero on failure.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentDisplayName } from '../../../src/shared/agent-name';
import { isRecord } from '../../../src/shared/json-block';
import { PLUGIN_SOURCE_ROOT, pluginName } from '../../../src/shared/naming';
import { workstationNamed } from '../../../src/workstations/registry';

const VERSION = '1.6.0';
const HOME = resolve(process.env.AGENT_HOME?.trim() || process.cwd());
const USER = homedir();
const CMUX = join(USER, '.config', 'cmux');
const SETTINGS = join(CMUX, 'cmux.json');
const MANAGER_FILE = join(CMUX, 'sidebars', 'manager.js');
const MANAGER_URL = 'https://raw.githubusercontent.com/AgentLayer1/cmux-custom-manager/main/dist/manager.js';
const RETIRED_MANAGER_COMMANDS = ['cmux right-sidebar set custom agentlayer && exit', 'cmux right-sidebar set dock && exit'];
const DOWNLOAD_TIMEOUT_MS = 20_000;

interface Report {
  ok: boolean;
  version: string;
  dock: 'written' | 'present' | 'unreadable' | 'unused';
  managerButton: 'switched' | 'kept' | 'none' | 'unreadable';
  managerSidebar: 'downloaded' | 'present' | 'failed' | 'unused';
  roster: 'deleted' | 'none';
  next: string[];
}

const managerUrl = (): string => {
  try {
    const parsed: unknown = JSON.parse(process.env.AGENT_UPGRADE_OPTIONS || '{}');
    return isRecord(parsed) && typeof parsed.managerUrl === 'string' ? parsed.managerUrl : MANAGER_URL;
  } catch {
    return MANAGER_URL;
  }
};

const stamp = (): string => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

const readJson = (path: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const dock = (): Report['dock'] => {
  const sidebar = workstationNamed('cmux')?.sidebar;
  if (!sidebar?.inUse()) {
    return 'unused';
  }
  return sidebar.remember(pathToFileURL(join(HOME, 'dashboard.sidebar.html')).href, agentDisplayName());
};

const templateManager = (): Record<string, unknown> => {
  const actions = readJson(join(PLUGIN_SOURCE_ROOT, 'install', 'templates', 'cmux.json'))?.actions;
  const manager = isRecord(actions) ? actions.manager : undefined;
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
  const actions = isRecord(settings.actions) ? settings.actions : {};
  const command = isRecord(actions.manager) ? actions.manager.command : undefined;
  if (typeof command !== 'string' || !RETIRED_MANAGER_COMMANDS.includes(command)) {
    return isRecord(actions.manager) ? 'kept' : 'none';
  }
  copyFileSync(SETTINGS, `${SETTINGS}.bak-${stamp()}`);
  const next = { ...settings, actions: { ...actions, manager: templateManager() } };
  writeFileSync(SETTINGS, `${JSON.stringify(next, null, 2)}\n`);
  return 'switched';
};

const opensManager = (): boolean => {
  const actions = readJson(SETTINGS)?.actions;
  const manager = isRecord(actions) ? actions.manager : undefined;
  return isRecord(manager) && manager.command === templateManager().command;
};

const managerSidebar = async (): Promise<Report['managerSidebar']> => {
  if (!opensManager()) {
    return 'unused';
  }
  if (existsSync(MANAGER_FILE)) {
    return 'present';
  }
  mkdirSync(join(CMUX, 'sidebars'), { recursive: true });
  const partial = `${MANAGER_FILE}.download-${process.pid}`;
  try {
    const response = await fetch(managerUrl(), { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    const text = response.ok ? await response.text() : '';
    if (text.trim() === '') {
      return 'failed';
    }
    writeFileSync(partial, text);
    renameSync(partial, MANAGER_FILE);
    return 'downloaded';
  } catch {
    return 'failed';
  } finally {
    rmSync(partial, { force: true });
  }
};

// Where the sidebar's roster lived: the per-user state folder every home shares.
const roster = (): Report['roster'] => {
  const folder = join(process.env.AGENT_STATE_HOME?.trim() || join(USER, '.local', 'state'), pluginName(), 'sidebar');
  const file = join(folder, 'agents.js');
  if (!existsSync(file)) {
    return 'none';
  }
  rmSync(file);
  if (readdirSync(folder).length === 0) {
    rmdirSync(folder);
  }
  return 'deleted';
};

const main = async (): Promise<void> => {
  const report: Omit<Report, 'next'> = {
    ok: true,
    version: VERSION,
    dock: dock(),
    managerButton: managerButton(),
    managerSidebar: await managerSidebar(),
    roster: roster()
  };
  const next = [
    ...(report.dock === 'written'
      ? ['Windows already open keep the Dock they started with: run `workstations sidebar install` in a cmux terminal of this home to add its tab there (new windows open it).']
      : []),
    ...(report.dock === 'unreadable' ? ['~/.config/cmux/dock.json isn’t a Dock config cmux reads, so it was left as it was.'] : []),
    ...(report.managerButton === 'switched' ? ['Reload cmux’s settings from a cmux tab: cmux reload-config'] : []),
    ...(report.managerButton === 'unreadable' ? ['~/.config/cmux/cmux.json isn’t valid JSON, so its Manager button was left as it was.'] : []),
    ...(report.managerSidebar === 'failed'
      ? [`The cmux Manager didn’t download. Install it in a terminal: mkdir -p ~/.config/cmux/sidebars && curl -fsSL ${MANAGER_URL} -o ~/.config/cmux/sidebars/manager.js`]
      : [])
  ];
  console.log(JSON.stringify({ ...report, next }));
};

main().catch((error: unknown) => {
  console.log(JSON.stringify({ ok: false, version: VERSION, error: error instanceof Error ? error.message : String(error) }));
  process.exit(1);
});
