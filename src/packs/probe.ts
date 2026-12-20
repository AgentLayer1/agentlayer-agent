import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listSecretEntries } from '@/config';
import { connectors } from '@/helpdesk/registry';
import { readMergedSettings, readSettingsFile } from '@/home/settings-scope';
import { antigravityHost } from '@/hosts/adapters/antigravity/host';
import { agentCommand } from '@/hosts/adapters/claude/launcher';
import { codexHost } from '@/hosts/adapters/codex/host';
import {
  dbConnections,
  GITHUB_TOKEN_KEY,
  githubTokenKeys,
  isDeclared,
  isStorable,
  secretStatus
} from '@/shared/env';
import { isRecord, stringsOf } from '@/shared/json-block';
import { listMarkdown, readText } from '@/shared/text';
import { runVersion } from '@/upgrade/hosts';
import { WORKSTATIONS } from '@/workstations/registry';
import { readRoster } from '@/workstations/sidebar/roster';
import type { Probe } from './registry';

// The finances skill's own rules (skills/finances/scripts/calendar.ts parseEntity): an entity is a
// company unless its frontmatter says individual, and its accounts are the yaml block under ## Accounts.
const ACCOUNTS = /^## Accounts[ \t]*\n(?:(?!^## )[\s\S])*?^```ya?ml\n(?:(?!^```)[\s\S])*?\bid:/m;

const financeEntities = (home: string): Probe['finances'] => {
  const dir = join(home, 'projects', 'finances', 'entities');
  return listMarkdown(dir).map((name) => {
    const text = readText(join(dir, name));
    const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
    return {
      slug: name.slice(0, -3),
      company: !/^kind:\s*individual\s*$/m.test(front),
      accounts: ACCOUNTS.test(text)
    };
  });
};

/** Everything the pack detectors read, from this home's settings (both layers, as Claude Code merges them), files and secret store. */
export const readProbe = (home: string, userDir = homedir()): Probe => {
  const { merged } = readMergedSettings(home);
  const permissions = isRecord(merged.permissions) ? merged.permissions : {};
  const servers = readSettingsFile(join(home, '.mcp.json')).mcpServers;
  const skills = join(home, '.claude', 'skills');
  const present = new Set(listSecretEntries().flatMap((entry) => (entry.present ? [entry.name] : [])));
  const macos = process.platform === 'darwin';
  const joined = readRoster().some((agent) => agent.home === home);
  return {
    allow: new Set(stringsOf(permissions.allow)),
    deny: new Set(stringsOf(permissions.deny)),
    env: isRecord(merged.env)
      ? Object.fromEntries(
          Object.entries(merged.env).filter((pair): pair is [string, string] => typeof pair[1] === 'string')
        )
      : {},
    key: isDeclared,
    signedIn: new Set([
      ...(present.has('google/tokens') ? (['google'] as const) : []),
      ...([...present].some((name) => name.startsWith('slack/')) ? (['slack'] as const) : [])
    ]),
    connections: {
      github: githubTokenKeys().length + (isDeclared(GITHUB_TOKEN_KEY) ? 1 : 0),
      database: dbConnections().length,
      helpdesk: connectors().length
    },
    mcpServers: isRecord(servers) ? Object.keys(servers) : [],
    exists: (path) => existsSync(join(home, path)),
    libraries:
      existsSync(skills) &&
      readdirSync(skills, { withFileTypes: true }).some(
        (entry) => !entry.name.startsWith('.') && entry.isSymbolicLink()
      ),
    finances: financeEntities(home),
    macos,
    command: (name) => Bun.which(name) !== null,
    workstations: Object.fromEntries(
      WORKSTATIONS.map((station) => [
        station.name,
        {
          installed: station.installed(),
          here: station.locate(process.env) !== null,
          sidebar: (station.sidebar?.shown() ?? false) && joined
        }
      ])
    ),
    hosts: {
      codex: { installed: runVersion('codex') !== null, wired: codexHost.usedBy(home) },
      antigravity: { installed: runVersion('antigravity') !== null, wired: antigravityHost.usedBy() }
    },
    keys: secretStatus()
      .filter(({ name, problem }) => isStorable(name) && !problem)
      .map(({ name, location }) => ({ name, location })),
    agentCommand: process.platform === 'win32' ? undefined : agentCommand(userDir)
  };
};
