/**
 * Is this plugin registered the way the current release expects, on each host? Reads the host registries and the
 * home's settings, never writes, and returns each finding with the exact commands that fix it plus the settings keys
 * the upgrade skill flips itself. On Antigravity, which loads the checkout named in the user's personal plugins.json,
 * it reports a manifest naming another checkout of this plugin, and an installed copy that would load it twice.
 */
import { entriesOf, namesCheckout } from '@/hosts/adapters/antigravity/host';
import { codexDataDir, codexHost } from '@/hosts/adapters/codex/host';
import type { HostName } from '@/hosts/contract';
import { isRecord, valueAt } from '@/shared/json-block';
import { resolveEnv } from '@/shared/naming';
import { listDirs } from '@/shared/text';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { compareSemver } from './version';

/** Where consumers install from, and the marketplace repos that name replaced. */
export const PUBLISHED = {
  name: 'agentlayer',
  repo: 'AgentLayer1/agentlayer-agent-marketplace',
  retired: ['AgentLayer1/agentlayer-claude-marketplace']
};

export interface RegistrationFinding {
  host: HostName;
  kind: 'renamed-catalog' | 'retired-marketplace' | 'not-installed' | 'stale-copy' | 'stale-path' | 'global-copy';
  detail: string;
  commands: string[];
  /** The commands as argument lists, for a finding the plugin fixes by running them. */
  steps?: [string, ...string[]][];
  /** The Codex folder the finding was read in, and so the one its steps belong to. */
  codexDir?: string;
}

export interface KeyFlip {
  from: string;
  to: string;
}

export interface RegistrationReport {
  plugin: string;
  ok: boolean;
  findings: RegistrationFinding[];
  /** The home's settings keys that name a renamed plugin id or marketplace, and what each becomes. */
  settings: { enabledPlugins?: KeyFlip; extraKnownMarketplaces?: KeyFlip };
  warnings: string[];
}

export interface RegistrationDirs {
  home: string;
  pluginRoot: string;
  /** Each host's own folder, the user's by default. */
  claudeDir?: string;
  codexDir?: string;
  geminiDir?: string;
  /** The home is about to be wired for Codex, so what its Codex has counts already. */
  isCodexNext?: boolean;
}

interface ClaudeMarketplace {
  source?: { source?: string; path?: string; repo?: string };
}

interface CodexConfig {
  marketplaces?: Record<string, { source_type?: string; source?: string }>;
  plugins?: Record<string, unknown>;
}

/** The markdown under a folder, by path relative to it: what a host reads of a skill. */
const markdownUnder = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: 'utf-8' }).filter((path) => path.endsWith('.md'))
    : [];

/** How many markdown files differ between a copy and its source, either side's extra files included. */
const differingText = (copy: string, source: string): number =>
  [...new Set([...markdownUnder(copy), ...markdownUnder(source)])].filter((path) => {
    const [ours, theirs] = [resolve(copy, path), resolve(source, path)];
    return !existsSync(ours) || !existsSync(theirs) || !readFileSync(ours).equals(readFileSync(theirs));
  }).length;

export const checkRegistration = ({
  home,
  pluginRoot,
  claudeDir = resolveEnv('CLAUDE_CONFIG_DIR') ?? resolve(homedir(), '.claude'),
  codexDir = codexDataDir(),
  geminiDir = resolve(homedir(), '.gemini'),
  isCodexNext = false
}: RegistrationDirs): RegistrationReport => {
  const warnings: string[] = [];
  /** A host registry or home file; one that does not parse is reported, not fatal. */
  const readJson = (path: string): Record<string, unknown> | undefined => {
    if (!existsSync(path)) return undefined;
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'));
      return isRecord(parsed) ? parsed : undefined;
    } catch (err) {
      warnings.push(`${path} did not parse: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  };
  const catalogName = (dir: string): string | undefined => {
    const claude = readJson(resolve(dir, '.claude-plugin', 'marketplace.json'))?.name;
    const codex = readJson(resolve(dir, '.agents', 'plugins', 'marketplace.json'))?.name;
    return typeof claude === 'string' ? claude : typeof codex === 'string' ? codex : undefined;
  };

  const manifest = readJson(resolve(pluginRoot, '.claude-plugin', 'plugin.json'));
  const plugin = String(manifest?.name ?? '');
  const version = String(manifest?.version ?? '');
  if (!plugin || !version) {
    throw new Error(`${pluginRoot} has no .claude-plugin/plugin.json naming the plugin and its version`);
  }
  const devName = catalogName(pluginRoot);
  const findings: RegistrationFinding[] = [];
  const settings: RegistrationReport['settings'] = {};

  // Claude Code: the user's marketplace registry, keyed by marketplace name.
  const known = (readJson(resolve(claudeDir, 'plugins', 'known_marketplaces.json')) ?? {}) as Record<
    string,
    ClaudeMarketplace
  >;
  const installed = (readJson(resolve(claudeDir, 'plugins', 'installed_plugins.json'))?.plugins ?? {}) as Record<
    string,
    unknown
  >;
  const relevant = Object.entries(known).filter(
    ([name, registration]) =>
      isRecord(registration) && (name === PUBLISHED.name || name === devName || `${plugin}@${name}` in installed)
  );
  const validIds: string[] = [];
  const renamed = new Map<string, string>();
  for (const [name, registration] of relevant) {
    const source = registration.source ?? {};
    if (source.source === 'directory' && source.path) {
      const catalog = catalogName(source.path);
      if (catalog && catalog !== name) {
        findings.push({
          host: 'claude',
          kind: 'renamed-catalog',
          detail: `Marketplace "${name}" is registered from ${source.path}, whose catalog is now named "${catalog}"; the plugin id becomes ${plugin}@${catalog}.`,
          commands: [
            `/plugin marketplace remove ${name}`,
            `/plugin marketplace add ${source.path}`,
            `/plugin install ${plugin}@${catalog}`
          ]
        });
        renamed.set(name, catalog);
        validIds.push(`${plugin}@${catalog}`);
        continue;
      }
    }
    if (source.source === 'github' && source.repo && PUBLISHED.retired.includes(source.repo)) {
      const renamedToo = name !== PUBLISHED.name;
      findings.push({
        host: 'claude',
        kind: 'retired-marketplace',
        detail: renamedToo
          ? `Marketplace "${name}" still points at ${source.repo}; the catalog moved to ${PUBLISHED.repo}, which registers as "${PUBLISHED.name}", so the plugin id becomes ${plugin}@${PUBLISHED.name}.`
          : `Marketplace "${name}" still points at ${source.repo}; the catalog moved to ${PUBLISHED.repo} under the same name, so adding it replaces the registration and ${plugin}@${name} is unchanged.`,
        commands: [`/plugin marketplace add ${PUBLISHED.repo}`, `/plugin install ${plugin}@${PUBLISHED.name}`]
      });
      if (renamedToo) renamed.set(name, PUBLISHED.name);
      validIds.push(`${plugin}@${PUBLISHED.name}`);
      continue;
    }
    validIds.push(`${plugin}@${name}`);
  }
  // Both home files: the plugin keys belong in the local one, and a home not yet upgraded keeps them in the shared one.
  const homeSettings = ['settings.local.json', 'settings.json'].map(
    (name) => readJson(resolve(home, '.claude', name)) ?? {}
  );
  const keysOf = (key: string): string[] =>
    homeSettings.flatMap((each) => {
      const value = each[key];
      return isRecord(value) ? Object.keys(value) : [];
    });
  const enabledKey = keysOf('enabledPlugins').find((key) => key.startsWith(`${plugin}@`));
  if (enabledKey && validIds.length > 0 && !validIds.includes(enabledKey)) {
    const marketplace = enabledKey.slice(plugin.length + 1);
    const target = renamed.get(marketplace);
    const installedId = validIds.find((id) => id in installed);
    settings.enabledPlugins = {
      from: enabledKey,
      to: target ? `${plugin}@${target}` : (installedId ?? validIds[0] ?? enabledKey)
    };
  }
  const staleMarketplace = keysOf('extraKnownMarketplaces').find((key) => renamed.has(key));
  if (staleMarketplace) {
    settings.extraKnownMarketplaces = { from: staleMarketplace, to: String(renamed.get(staleMarketplace)) };
  }

  // Codex: marketplaces and plugins are user-scoped tables in config.toml.
  const codexConfigPath = resolve(codexDir, 'config.toml');
  let config: CodexConfig = {};
  if (existsSync(codexConfigPath)) {
    try {
      config = Bun.TOML.parse(readFileSync(codexConfigPath, 'utf-8')) as CodexConfig;
    } catch (err) {
      warnings.push(`${codexConfigPath} did not parse: ${err instanceof Error ? err.message : String(err)}`);
    }
    for (const [name, marketplace] of Object.entries(config.marketplaces ?? {})) {
      if (!isRecord(marketplace) || marketplace.source_type !== 'local' || typeof marketplace.source !== 'string')
        continue;
      const catalog = catalogName(marketplace.source);
      if (!catalog || catalog === name || !(`${plugin}@${name}` in (config.plugins ?? {}))) continue;
      findings.push({
        host: 'codex',
        kind: 'renamed-catalog',
        detail: `Codex marketplace "${name}" is registered from ${marketplace.source}, whose catalog is now named "${catalog}"; the plugin id becomes ${plugin}@${catalog}.`,
        commands: [
          `codex plugin remove ${plugin}@${name}`,
          `codex plugin marketplace remove ${name}`,
          `codex plugin marketplace add ${marketplace.source}`,
          `codex plugin add ${plugin}@${catalog}`
        ]
      });
    }
  }
  const codexWired = isCodexNext || codexHost.usedBy(home);
  const codexIds = codexWired ? Object.keys(config.plugins ?? {}).filter((id) => id.startsWith(`${plugin}@`)) : [];
  if (codexWired && codexIds.length === 0) {
    const [source, catalog] =
      devName && existsSync(resolve(pluginRoot, '.git')) ? [pluginRoot, devName] : [PUBLISHED.repo, PUBLISHED.name];
    findings.push({
      host: 'codex',
      kind: 'not-installed',
      detail: `This home is wired for Codex, but Codex has no ${plugin} plugin, so Codex sessions here load none of its skills.`,
      commands: [`codex plugin marketplace add ${source}`, `codex plugin add ${plugin}@${catalog}`]
    });
  }
  // Codex reads the skills from a copy it makes at install, one folder per version, and does not refresh it when the
  // plugin updates, so a checkout changed since, at the same version, is stale too.
  findings.push(
    ...codexIds.filter((id) => valueAt(config, 'plugins', id, 'enabled') !== false).flatMap((id): RegistrationFinding[] => {
      const marketplace = id.slice(plugin.length + 1);
      const copies = resolve(codexDir, 'plugins', 'cache', marketplace, plugin);
      const cached = listDirs(copies);
      const fromGit = config.marketplaces?.[marketplace]?.source_type === 'git';
      // A release is the same wherever it was fetched, so only a clone's skills can have changed at one version.
      const changed = !fromGit && cached.includes(version)
        ? differingText(resolve(copies, version, 'skills'), resolve(pluginRoot, 'skills'))
        : 0;
      if (cached.length === 0 || (cached.includes(version) && changed === 0)) {
        return [];
      }
      // Codex updates these by itself, so a newer one is ahead of this plugin and waits for its upgrade.
      if (fromGit && cached.some((name) => compareSemver(name, version) > 0)) {
        return [];
      }
      const steps: [string, ...string[]][] = [
        ...(fromGit ? [['codex', 'plugin', 'marketplace', 'upgrade', marketplace] satisfies [string, ...string[]]] : []),
        ['codex', 'plugin', 'remove', id],
        ['codex', 'plugin', 'add', id]
      ];
      return [
        {
          host: 'codex',
          kind: 'stale-copy',
          detail:
            changed > 0
              ? `Codex's copy of ${id} is ${version} like this plugin, but ${changed} of its skill files differ from this checkout's, so Codex sessions here read older skills than the code they run; the next upgrade refreshes it.`
              : `Codex's copy of ${id} is ${cached.join(', ')}, and this plugin is ${version}, so Codex sessions here read older skills than the code they run; the next upgrade refreshes it.`,
          commands: steps.map((step) => step.join(' ')),
          steps,
          codexDir
        }
      ];
    })
  );

  // Antigravity loads the checkout its personal manifest names, in place.
  const pluginsManifest = resolve(geminiDir, 'config', 'plugins.json');
  const manifestPaths = entriesOf(readJson(pluginsManifest));
  // A missing path may have been an old checkout of this plugin or any other plugin, so it is named but never proves one.
  const ownCheckouts = manifestPaths.filter(
    (path) => readJson(resolve(path, '.antigravity-plugin', 'plugin.json'))?.name === plugin
  );
  const missing = manifestPaths.filter((path) => !existsSync(path));
  const loadsThis = namesCheckout(manifestPaths, pluginRoot);
  if (ownCheckouts.length > 0 && !loadsThis) {
    findings.push({
      host: 'antigravity',
      kind: 'stale-path',
      detail: `${pluginsManifest} loads ${ownCheckouts.join(', ')}, not this checkout (${pluginRoot}), so Antigravity runs other code than this release. Replace that entry's path with this checkout's (the note the upgrade writes has the line).`,
      commands: []
    });
  }
  if (missing.length > 0 && !loadsThis) {
    warnings.push(
      `${pluginsManifest} names ${missing.join(', ')}, which no longer exists, and not this checkout (${pluginRoot}). If that was ${plugin}, replace it with this checkout's path (the note the upgrade writes has the line).`
    );
  }
  if ((loadsThis || ownCheckouts.length > 0) && existsSync(resolve(geminiDir, 'config', 'plugins', plugin))) {
    findings.push({
      host: 'antigravity',
      kind: 'global-copy',
      detail: `Antigravity also has an installed copy of ${plugin} in ${resolve(geminiDir, 'config', 'plugins', plugin)}, which loads it a second time beside this checkout.`,
      commands: [`agy plugin uninstall ${plugin}`]
    });
  }

  const ok = findings.length === 0 && Object.keys(settings).length === 0;
  return { plugin, ok, findings, settings, warnings };
};
