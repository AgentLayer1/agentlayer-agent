import type { HostAdapter } from '@/hosts/contract';
import { SKILL_PREFIX } from '@/hosts/dialect';
import { HOSTS } from '@/hosts/registry';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { binaryOf, checkHosts, type HostStatus } from '@/upgrade/hosts';
import { checkRegistration } from '@/upgrade/registration';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

export type Integration = 'ready' | 'needs-you' | 'not-set-up' | 'not-installed';

export interface Todo {
  text: string;
  commands: string[];
}

/** What the upgrade's registration check found, by host. */
export interface Registration {
  findings: { host: string; detail: string; commands: string[] }[];
  warnings: string[];
}

export interface HostFacts {
  host: HostAdapter;
  cli: HostStatus;
  wired: boolean;
  issues: string[];
}

export interface HostView extends Omit<HostFacts, 'issues'> {
  state: Integration;
  todos: Todo[];
}

/** One host's state and what's left to do, from what was read about it. */
export const viewOf = ({ host, cli, wired, issues }: HostFacts, registration: Registration): HostView => {
  const cliTodos: Todo[] =
    cli.state === 'outdated'
      ? [
          {
            text: `${binaryOf(host.name)} ${cli.installed} is older than the ${cli.floor} the plugin needs`,
            commands: [cli.update]
          }
        ]
      : cli.state === 'absent' && wired
        ? [{ text: `${binaryOf(host.name)} isn't on your PATH, and this home is wired for it`, commands: [] }]
        : [];
  const todos = [
    ...cliTodos,
    ...registration.findings
      .filter((finding) => finding.host === host.name)
      .map(({ detail, commands }) => ({ text: detail, commands })),
    ...issues.map((text) => ({ text, commands: [] }))
  ];
  const state: Integration =
    todos.length > 0
      ? 'needs-you'
      : cli.state === 'absent' && !wired
        ? 'not-installed'
        : wired
          ? 'ready'
          : 'not-set-up';
  return { host, cli, wired, state, todos: state === 'not-set-up' ? [{ text: host.setup, commands: [] }] : todos };
};

const NO_REGISTRATION: Registration = { findings: [], warnings: [] };

/** The upgrade's registration check, the same one its preflight script runs. */
const readRegistration = (home: string): Registration => {
  const user = homedir();
  try {
    const report = checkRegistration({
      home,
      pluginRoot: PLUGIN_SOURCE_ROOT,
      claudeDir: resolve(user, '.claude'),
      codexDir: resolve(user, '.codex'),
      geminiDir: resolve(user, '.gemini')
    });
    // The home's Claude settings name a plugin id the upgrade renames itself.
    const renames = Object.values(report.settings).map((flip) => ({
      host: 'claude',
      detail: `The home's settings name ${flip.from}, which is now ${flip.to}; ${SKILL_PREFIX}upgrade renames it`,
      commands: []
    }));
    return { findings: [...report.findings, ...renames], warnings: report.warnings };
  } catch (err) {
    return {
      ...NO_REGISTRATION,
      warnings: [`The registration check failed: ${err instanceof Error ? err.message : String(err)}`]
    };
  }
};

export interface HostsOverview {
  home: string | undefined;
  hosts: HostView[];
  warnings: string[];
}

/** Every host the plugin knows, read from this machine and, when there is one, the home. */
export const gatherHosts = (home: string | undefined): HostsOverview => {
  const report = checkHosts(new Set());
  const registration = home ? readRegistration(home) : NO_REGISTRATION;
  const hosts = HOSTS.map((host) => {
    const cli = report.hosts.find((status) => status.name === host.name);
    if (!cli) {
      throw new Error(`no version check for ${host.name}`);
    }
    const wired = home !== undefined && host.usedBy(home);
    const issues = wired && home ? [...host.homeIssues(home, host.skill), ...host.machineIssues()] : [];
    return viewOf({ host, cli, wired, issues }, registration);
  });
  return { home, hosts, warnings: registration.warnings };
};
