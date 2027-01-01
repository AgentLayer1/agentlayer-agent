import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listSecretEntries } from '@/config';
import { connectors } from '@/helpdesk/registry';
import { codexAccountOf } from '@/home/codex-account';
import { readMergedSettings, readSettingsFile } from '@/home/settings-scope';
import { AGENT_STARTS, agentCommand } from '@/hosts/adapters/claude/launcher';
import { host } from '@/hosts/registry';
import {
  dbConnections,
  GITHUB_TOKEN_KEY,
  githubTokenKeys,
  isDeclared,
  isStorable,
  secretStatus
} from '@/shared/env';
import { isRecord, stringsOf, valueAt } from '@/shared/json-block';
import { macApps } from '@/shared/mac-app';
import { listMarkdown, readText } from '@/shared/text';
import { runVersion } from '@/upgrade/hosts';
import { videoParts } from '@/video/registry';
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

const codexServersOf = (home: string): string[] => {
  try {
    const servers = valueAt(Bun.TOML.parse(readFileSync(join(home, '.codex', 'config.toml'), 'utf-8')), 'mcp_servers');
    return isRecord(servers) ? Object.keys(servers) : [];
  } catch {
    return [];
  }
};

/** Everything the pack detectors read, from this home's settings (both layers, as Claude Code merges them), files and secret store. */
export const readProbe = (home: string, userDir = homedir()): Probe => {
  const { merged } = readMergedSettings(home);
  const permissions = isRecord(merged.permissions) ? merged.permissions : {};
  const servers = readSettingsFile(join(home, '.mcp.json')).mcpServers;
  const present = new Set(listSecretEntries().flatMap((entry) => (entry.present ? [entry.name] : [])));
  const macos = process.platform === 'darwin';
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
    codexServers: codexServersOf(home),
    exists: (path) => existsSync(join(home, path)),
    finances: financeEntities(home),
    macos,
    macApp: macos && macApps(userDir).some((path) => existsSync(path)),
    command: (name) => Bun.which(name) !== null,
    hosts: {
      codex: { installed: runVersion('codex') !== null, wired: host('codex').usedBy(home) },
      antigravity: { installed: runVersion('antigravity') !== null, wired: host('antigravity').usedBy(home) }
    },
    codexAccount: codexAccountOf(home, userDir) !== undefined,
    video: videoParts(),
    keys: secretStatus()
      .filter(({ name, problem }) => isStorable(name) && !problem)
      .map(({ name, location }) => ({ name, location })),
    agentCommand: process.platform === 'win32' ? undefined : agentCommand(userDir),
    codexCommand: process.platform === 'win32' ? undefined : agentCommand(userDir, AGENT_STARTS.codex)
  };
};
