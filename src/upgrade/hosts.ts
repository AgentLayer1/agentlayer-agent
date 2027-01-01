import type { HostFloor, HostName } from '@/hosts/contract';
import { HOSTS } from '@/hosts/registry';
import { compareSemver } from '@/upgrade/version';
import { execFileSync } from 'node:child_process';

export type ToolName = HostName | 'bun';
export type HostState = 'ok' | 'outdated' | 'absent';

interface ToolFloor extends HostFloor {
  name: ToolName;
}

const BUN_FLOOR: ToolFloor = {
  name: 'bun',
  version: '1.4.4',
  why: "YAML 1.2 parsing and Playwright's pipe transport on Windows (oven-sh/bun#11044, #27977)",
  update: 'bun upgrade'
};

export const HOST_FLOORS: readonly ToolFloor[] = [
  ...HOSTS.map((host) => ({ name: host.name, ...host.floor })),
  BUN_FLOOR
];

export const binaryOf = (name: ToolName): string => HOST_FLOORS.find((floor) => floor.name === name)?.binary ?? name;

export interface HostStatus {
  name: ToolName;
  required: boolean;
  installed: string | null;
  floor: string;
  why: string;
  state: HostState;
  update: string;
}

export interface HostReport {
  ok: boolean;
  hosts: HostStatus[];
}

/** The first `x.y.z` in a `--version` line: `2.1.270 (Claude Code)`, `codex-cli 0.154.0`. */
export const parseHostVersion = (output: string): string | null => output.match(/\d+\.\d+\.\d+/)?.[0] ?? null;

export type VersionRunner = (name: ToolName) => string | null;

export const runVersion: VersionRunner = (name) => {
  if (name === 'bun') {
    return Bun.version;
  }
  try {
    // On Windows the npm shims are .cmd files, which only a shell starts; the fixed name and flag carry nothing to quote.
    return execFileSync(binaryOf(name), ['--version'], {
      shell: process.platform === 'win32',
      encoding: 'utf-8',
      timeout: 5_000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    return null;
  }
};

/**
 * Every host the home is wired for or `also` names, then bun.
 */
export const requiredHosts = (home: string, also: readonly HostName[] = []): ReadonlySet<ToolName> =>
  new Set<ToolName>([
    ...HOSTS.filter((host) => host.usedBy(home) || also.includes(host.name)).map((host) => host.name),
    'bun'
  ]);

export const checkHosts = (required: ReadonlySet<ToolName>, run: VersionRunner = runVersion): HostReport => {
  const hosts = HOST_FLOORS.map((floor): HostStatus => {
    const output = run(floor.name);
    const installed = output === null ? null : parseHostVersion(output);
    const state: HostState =
      installed === null ? 'absent' : compareSemver(installed, floor.version) < 0 ? 'outdated' : 'ok';
    return {
      name: floor.name,
      required: required.has(floor.name),
      installed,
      floor: floor.version,
      why: floor.why,
      state,
      update: floor.update
    };
  });
  // A host the home once ran in may be gone from this computer, which stops nothing in the one that is here.
  return { ok: hosts.every((host) => host.state !== 'outdated' || !host.required), hosts };
};

/** One line per host here that is too old for the plugin. */
export const outdatedHosts = (report: HostReport): string[] =>
  report.hosts
    .filter((host) => host.state === 'outdated')
    .map(
      (host) =>
        `${binaryOf(host.name)} ${host.installed} is below the plugin's floor ${host.floor} (${host.why}) — run \`${host.update}\` and relaunch`
    );
