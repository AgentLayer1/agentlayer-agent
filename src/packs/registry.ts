import { FILES, FOLDERS, MCP_PREFIX, PLUGIN_NAME } from '@/config';
import type { AgentCommand } from '@/hosts/adapters/claude/launcher';
import { CLAUDE_TOKEN } from '@/shared/env';
import type { Location } from '@/keystore/registry';
import { relative } from 'node:path';

/**
 * Every optional pack the configure-skills skill sets up, in the order it shows them: what each
 * gives the operator, the configure section that walks it, and what a home holds once it's set up.
 * init, configure-skills and seed read this; nothing else lists the packs.
 */

export const PackGroup = {
  Web: 'Web & research',
  Code: 'Code',
  Support: 'Support & people',
  Workspace: 'Your workspace',
  Extend: 'Extend'
} as const;
export type PackGroup = (typeof PackGroup)[keyof typeof PackGroup];

/** What a pack's detector reads: the home's settings and files, and what the secret store holds. */
export interface Probe {
  allow: ReadonlySet<string>;
  deny: ReadonlySet<string>;
  env: Readonly<Record<string, string>>;
  /** Whether a secret-store key holds a value. */
  key: (name: string) => boolean;
  /** The OAuth sign-ins the secret store holds. */
  signedIn: ReadonlySet<'google' | 'slack'>;
  /** The connections each pack's own code finds: GitHub tokens, databases, helpdesk logins. */
  connections: Readonly<Record<'github' | 'database' | 'helpdesk', number>>;
  mcpServers: readonly string[];
  /** True when a path under the home exists. */
  exists: (path: string) => boolean;
  /** Each finances entity, and whether a company one lists its accounts. */
  finances: readonly { slug: string; company: boolean; accounts: boolean }[];
  macos: boolean;
  /** True when a program answers on PATH. */
  command: (name: string) => boolean;
  /**
   * Each workstation by name: whether it is on this machine, whether this session runs inside it, and whether it shows
   * this home's sidebar page in new windows.
   */
  workstations: Readonly<Record<string, { installed: boolean; here: boolean; sidebar: boolean }>>;
  /** Each other host: whether its CLI answers here, and whether the agent is wired into it. */
  hosts: Readonly<Record<'codex' | 'antigravity', { installed: boolean; wired: boolean }>>;
  /** What the video engines need on this machine; an adapter's parts are optional. */
  video: readonly Part[];
  /** Each key in `.env` with a usable line that may move to a secret store, by name, and where its value lives. */
  keys: readonly { name: string; location: Location }[];
  /** The `agent()` in the operator's shell profiles; undefined where they can't be read (Windows' PowerShell). */
  agentCommand: AgentCommand | undefined;
}

/** One thing a set-up pack has; an optional part never holds a pack back from set up. */
export interface Part {
  label: string;
  ok: boolean;
  optional?: boolean;
}

export interface PackDef {
  label: string;
  group: PackGroup;
  blurb: string;
  /** The configure-skills playbook that sets it up: `references/playbooks/<walk>.md`. */
  walk: string;
  /** Whether configure-skills can take it out again (its playbook has a `## Remove` section). */
  removable: boolean;
  /** Whether this machine can run it; every machine when absent. */
  available?: (probe: Probe) => boolean;
  /** Whether setup offers it first; never when absent. */
  recommended?: (probe: Probe) => boolean;
  parts: (probe: Probe) => Part[];
  /** Grants the walk adds to `permissions.allow`; seed carries them with the pack. */
  grants?: string[];
  denies?: string[];
  /** Secret key names the pack's tools read, for a seed recipient to fill in. */
  secretKeys?: string[];
  /** Non-secret keys the walk plants in settings.local.json `env`. */
  settingsEnv?: string[];
}

export const mcp = (names: string[]): string[] => names.map((name) => `${MCP_PREFIX}${name}`);
const granted = (probe: Probe, grants: string[]): boolean => grants.every((grant) => probe.allow.has(grant));
const anyGranted = (probe: Probe, grants: string[]): boolean => grants.some((grant) => probe.allow.has(grant));
const hasEnv = (probe: Probe, key: string): boolean => (probe.env[key] ?? '').trim() !== '';

const SEO = mcp([
  'serpapi_search',
  'open_page_rank',
  'gsc_inspect',
  'gsc_query',
  'gsc_sites',
  'google_auth',
  'page_speed_audit',
  'page_speed_psi'
]);
const PLAYWRIGHT = mcp(['browser_screenshot', 'browser_pdf', 'browser_markdown', 'browser_record', 'browser_flows', 'web_read']);
const DATABASE = mcp(['database_list', 'database_query', 'database_schema', 'database_fork']);
const VIDEO = mcp(['video_engines', 'video_options', 'video_docs', 'video_new', 'video_step']);
const GITHUB = mcp([
  'github_fast_forward',
  'github_pr_list',
  'github_pr_view',
  'github_pr_comments',
  'github_pr_diff',
  'github_pr_checks',
  'github_run_list',
  'github_run_view',
  'github_run_log',
  'github_issue_list',
  'github_issue_view',
  'github_sweep',
  'github_issue_create',
  'github_issue_comment',
  'github_issue_update',
  'github_pr_update',
  'github_comment_update'
]);
const HELPDESK_READ = mcp([
  'helpdesk_connections',
  'helpdesk_tickets',
  'helpdesk_ticket',
  'helpdesk_attachment',
  'helpdesk_accounts',
  'helpdesk_lookups',
  'helpdesk_stats'
]);
const HELPDESK_DRAFT = mcp(['helpdesk_note', 'helpdesk_assign']);
const SLACK = [
  ...mcp([
    'slack_whoami',
    'slack_channels',
    'slack_history',
    'slack_batch_history',
    'slack_thread',
    'slack_search',
    'slack_waiting'
  ]),
  'WebFetch(domain:slack.com)',
  `Skill(${PLUGIN_NAME}:slack)`
];

/** MCP servers a pack registers in `.mcp.json`, so they don't count as the operator's own. */
const PACK_SERVERS = ['xcode'];

export const PACKS = {
  browser: {
    label: 'Browser',
    group: PackGroup.Web,
    blurb: 'screenshots, PDFs and page text from any site, and scripted flows',
    walk: 'browser',
    removable: true,
    // Playwright works with no key.
    recommended: () => true,
    parts: (probe) => [{ label: 'browser tool permissions', ok: granted(probe, PLAYWRIGHT) }],
    grants: PLAYWRIGHT
  },
  search: {
    label: 'Search',
    group: PackGroup.Web,
    blurb: 'better web search through Perplexity: dated results with snippets, and recency, site and country filters',
    walk: 'search',
    removable: true,
    parts: (probe) => [
      { label: 'the search tool permission', ok: granted(probe, mcp(['web_search'])) },
      { label: 'a Perplexity key (PERPLEXITY_API_KEY)', ok: probe.key('PERPLEXITY_API_KEY') }
    ],
    grants: mcp(['web_search']),
    secretKeys: ['PERPLEXITY_API_KEY']
  },
  media: {
    label: 'Media',
    group: PackGroup.Web,
    blurb: 'transcripts of recordings and YouTube links, and screenshots from video',
    walk: 'media',
    removable: false,
    // The tools are core; what this pack sets up is the programs they run.
    parts: (probe) => [
      { label: 'uv, which runs yt-dlp for YouTube links', ok: probe.command('uvx') },
      { label: 'ffmpeg, for screenshots and audio from links', ok: probe.command('ffmpeg') },
      ...(probe.macos ? [{ label: 'yap, for speech on this Mac (macOS 26+)', ok: probe.command('yap') }] : [])
    ]
  },
  video: {
    label: 'Video',
    group: PackGroup.Web,
    blurb: 'explainer videos, product demos, animated slides and short films, made on this computer',
    walk: 'video',
    removable: true,
    parts: (probe) => [{ label: 'video tool permissions', ok: granted(probe, VIDEO) }, ...probe.video],
    grants: VIDEO
  },
  seo: {
    label: 'SEO',
    group: PackGroup.Web,
    blurb: 'site audits, page fixes and drafts, Search Console, PageSpeed, live Google results',
    walk: 'seo',
    removable: true,
    parts: (probe) => [
      { label: 'SEO tool permissions', ok: anyGranted(probe, SEO) },
      { label: 'site URL (GSC_SITE_URL)', ok: hasEnv(probe, 'GSC_SITE_URL'), optional: true },
      { label: 'Google sign-in', ok: probe.signedIn.has('google'), optional: true },
      { label: 'SerpAPI key', ok: probe.key('SERPAPI_KEY'), optional: true },
      { label: 'Open PageRank key', ok: probe.key('OPENPAGERANK_API_KEY'), optional: true }
    ],
    grants: SEO,
    secretKeys: ['SERPAPI_KEY', 'OPENPAGERANK_API_KEY'],
    settingsEnv: ['GSC_SITE_URL']
  },
  notes: {
    label: 'Notes',
    group: PackGroup.Web,
    blurb: 'the heartbeat sends up to three checked findings a day, from public facts you approve',
    walk: 'notes',
    removable: true,
    parts: (probe) => [
      { label: 'approved public facts (knowledge/public.md)', ok: probe.exists(relative(FOLDERS.HOME, FILES.PUBLIC)) },
      { label: 'scouting turned on (AGENT_NOTES_SCOUT)', ok: probe.env.AGENT_NOTES_SCOUT === 'true' }
    ]
  },
  github: {
    label: 'GitHub',
    group: PackGroup.Code,
    blurb: 'PRs, issues and CI runs: reviews, replies, walkthroughs, and keeping your checkouts current',
    walk: 'github',
    removable: true,
    // Without a token, sync never fast-forwards the operator's checkouts and the agent reads stale code.
    recommended: (probe) => hasEnv(probe, 'AGENT_CODE_PATH'),
    parts: (probe) => [
      { label: 'GitHub tool permissions', ok: granted(probe, GITHUB) },
      { label: 'gh kept out of the shell', ok: probe.deny.has('Bash(gh *)') },
      { label: 'a GitHub token', ok: probe.connections.github > 0 }
    ],
    grants: GITHUB,
    denies: ['Bash(gh)', 'Bash(gh *)'],
    secretKeys: ['GITHUB_TOKEN']
  },
  database: {
    label: 'Database',
    group: PackGroup.Code,
    blurb: 'read-only Postgres queries and schema, and a private copy of a local database for risky work',
    walk: 'database',
    removable: true,
    parts: (probe) => [
      { label: 'database tool permissions', ok: granted(probe, DATABASE) },
      { label: 'a database connection (an AGENT_DB_ key)', ok: probe.connections.database > 0 }
    ],
    grants: DATABASE
  },
  api: {
    label: 'API',
    group: PackGroup.Code,
    blurb: 'API requests drafted as Bruno, Postman or curl collections you send yourself',
    walk: 'api',
    removable: false,
    parts: (probe) => [
      {
        label: 'a collection folder (reports/api/)',
        ok: ['bruno', 'postman', 'curl'].some((adapter) => probe.exists(`reports/api/${adapter}`))
      }
    ]
  },
  xcode: {
    label: 'Xcode',
    group: PackGroup.Code,
    blurb: "build, test, run and debug Apple apps through Xcode's own MCP server",
    walk: 'xcode',
    removable: true,
    available: (probe) => probe.macos,
    parts: (probe) => [
      { label: 'the xcode server in .mcp.json', ok: probe.mcpServers.includes('xcode') },
      { label: 'Xcode tool permissions', ok: probe.allow.has('mcp__xcode__*') },
      { label: 'the Xcode rules (.claude/rules/xcode.md)', ok: probe.exists('.claude/rules/xcode.md') }
    ],
    grants: ['mcp__xcode__*']
  },
  codex: {
    label: 'Codex',
    group: PackGroup.Code,
    blurb: "this agent in OpenAI's Codex too: the same brain, skills, tools and home rules",
    walk: 'codex',
    removable: false,
    available: (probe) => probe.hosts.codex.installed,
    parts: (probe) => [{ label: 'wired into this home (.codex/)', ok: probe.hosts.codex.wired }]
  },
  antigravity: {
    label: 'Antigravity',
    group: PackGroup.Code,
    blurb: "this agent in Google's Antigravity too: the same brain, skills, tools and home rules",
    walk: 'antigravity',
    removable: false,
    available: (probe) => probe.hosts.antigravity.installed,
    parts: (probe) => [{ label: 'the plugin in ~/.gemini/config/plugins.json', ok: probe.hosts.antigravity.wired }]
  },
  helpdesk: {
    label: 'Helpdesk',
    group: PackGroup.Support,
    blurb: 'read SupportCandy or Pylon tickets and leave private draft notes; a person sends every reply',
    walk: 'helpdesk',
    removable: true,
    parts: (probe) => [
      { label: 'helpdesk tool permissions', ok: granted(probe, HELPDESK_READ) },
      { label: 'a helpdesk login', ok: probe.connections.helpdesk > 0 },
      { label: 'draft notes and assigning', ok: granted(probe, HELPDESK_DRAFT), optional: true }
    ],
    grants: [...HELPDESK_READ, ...HELPDESK_DRAFT],
    secretKeys: ['SUPPORTCANDY_APP_PASSWORD', 'PYLON_API_TOKEN'],
    settingsEnv: ['SUPPORTCANDY_URL', 'SUPPORTCANDY_USERNAME']
  },
  appstore: {
    label: 'App Store',
    group: PackGroup.Support,
    blurb: "read any app's App Store reviews; read-only, never replies",
    walk: 'appstore',
    removable: true,
    parts: (probe) => [{ label: 'the reviews tool permission', ok: granted(probe, mcp(['appstore_reviews'])) }],
    grants: mcp(['appstore_reviews'])
  },
  slack: {
    label: 'Slack',
    group: PackGroup.Support,
    blurb: 'read-only Slack through your account: pulses, replies you owe, threads waiting on you',
    walk: 'slack',
    removable: true,
    parts: (probe) => [
      { label: 'Slack tool permissions', ok: granted(probe, SLACK) },
      // A sign-in carries the app that made it, so one is enough without the default.
      {
        label: 'a Slack app (AGENT_SLACK_CLIENT_ID)',
        ok: hasEnv(probe, 'AGENT_SLACK_CLIENT_ID') || probe.signedIn.has('slack')
      },
      { label: 'signed in to Slack', ok: probe.signedIn.has('slack') }
    ],
    grants: SLACK,
    settingsEnv: ['AGENT_SLACK_CLIENT_ID']
  },
  cmux: {
    label: 'cmux',
    group: PackGroup.Workspace,
    blurb: "the AgentLayer sidebar in cmux's Dock: a tab per agent with its inbox, jobs, tasks and pages, its buttons run by its heartbeat",
    walk: 'cmux',
    removable: true,
    available: (probe) => probe.workstations.cmux?.installed ?? false,
    recommended: (probe) => probe.workstations.cmux?.here ?? false,
    parts: (probe) => [{ label: "this agent's sidebar as a tab in the Dock", ok: probe.workstations.cmux?.sidebar ?? false }]
  },
  finances: {
    label: 'Finances',
    group: PackGroup.Workspace,
    blurb: 'tax deadlines and books for your companies and you, statements, spending by category',
    walk: 'finances',
    removable: false,
    parts: (probe) => [
      { label: 'a profile per company and for you (projects/finances/entities/)', ok: probe.finances.length > 0 },
      ...probe.finances
        .filter((entity) => entity.company)
        .map((entity) => ({ label: `${entity.slug}'s bank accounts`, ok: entity.accounts })),
      { label: 'categorising rules (RULES.md)', ok: probe.exists('projects/finances/RULES.md'), optional: true }
    ]
  },
  mcp: {
    label: 'Remote MCP servers',
    group: PackGroup.Extend,
    blurb: "another service's MCP server, behind a hardened wrapper in .mcp.json",
    walk: 'remote-mcp',
    removable: false,
    parts: (probe) => [
      {
        label: 'a server in .mcp.json',
        ok: probe.mcpServers.some((name) => !PACK_SERVERS.includes(name))
      }
    ]
  },
  claudeAccount: {
    label: 'Claude account',
    group: PackGroup.Extend,
    blurb: 'bill this agent to its own Claude subscription instead of your /login account',
    walk: 'claude-account',
    removable: true,
    available: (probe) => probe.command('claude'),
    parts: (probe) => {
      const token = probe.keys.some(({ name }) => name === CLAUDE_TOKEN);
      const command = token ? probe.agentCommand : undefined;
      return [
        { label: "this agent's own Claude token (.state/secrets/.env.claude.json)", ok: token },
        ...(command
          ? [
              {
                label: `the agent command in your shell profile${command.older.length > 0 ? ` (an older one is in ${command.older.join(', ')})` : ''}`,
                ok: command.current && command.older.length === 0
              }
            ]
          : [])
      ];
    }
  },
  codexAccount: {
    label: 'Codex account',
    group: PackGroup.Extend,
    blurb: 'run this agent on its own ChatGPT account in Codex instead of your main one',
    walk: 'codex-account',
    removable: true,
    // Its folder is made of links, and `agent --codex` is a shell function: neither is set up on Windows yet.
    available: (probe) => probe.agentCommand !== undefined && probe.hosts.codex.installed && probe.hosts.codex.wired,
    parts: (probe) => {
      const account = probe.exists('.codex/account');
      const { current = false, withoutCodex = [] } = probe.agentCommand ?? {};
      return [
        { label: "this agent's own Codex folder (.codex/account/)", ok: account },
        ...(account
          ? [
              {
                label: `the agent command in your shell profile, with --codex${withoutCodex.length > 0 ? ` (an older one is in ${withoutCodex.join(', ')})` : ''}`,
                ok: current && withoutCodex.length === 0
              }
            ]
          : [])
      ];
    }
  },
  secretStore: {
    label: 'Secret store',
    group: PackGroup.Extend,
    blurb: "your keys in your system's secret store, out of .env and its backups; optional, since .env is already hidden from the agent",
    walk: 'secret-store',
    removable: false,
    available: (probe) => probe.keys.length > 0,
    // Keys in .env count as started, so a home with plain keys lists each one as left to move rather than as new.
    parts: (probe) => [
      { label: 'keys in .state/secrets/.env', ok: probe.keys.length > 0 },
      ...probe.keys.map(({ name, location }) => ({ label: `${name} in the secret store`, ok: location !== 'file' }))
    ]
  }
} satisfies Record<string, PackDef>;

export type PackId = keyof typeof PACKS;

export const PackState = { New: 'new', Partial: 'partial', Ready: 'ready' } as const;
export type PackState = (typeof PackState)[keyof typeof PackState];

export interface PackStatus extends Pick<PackDef, 'label' | 'group' | 'blurb' | 'walk' | 'removable'> {
  id: PackId;
  available: boolean;
  /** Offered first, and only while it isn't set up. */
  recommended: boolean;
  state: PackState;
  /** The required parts still missing. */
  missing: string[];
  /** The optional parts still off. */
  optional: string[];
}

/** A pack is new when it has none of its parts, set up when it has every required one, and half-done between. */
export const statusOf = (id: PackId, probe: Probe): PackStatus => {
  const def: PackDef = PACKS[id];
  const parts = def.parts(probe);
  const off = (optional: boolean): string[] =>
    parts.filter((part) => !part.ok && (part.optional === true) === optional).map((part) => part.label);
  const state = !parts.some((part) => part.ok)
    ? PackState.New
    : off(false).length === 0
      ? PackState.Ready
      : PackState.Partial;
  return {
    id,
    label: def.label,
    group: def.group,
    blurb: def.blurb,
    walk: def.walk,
    removable: def.removable,
    available: def.available?.(probe) ?? true,
    recommended: state !== PackState.Ready && (def.recommended?.(probe) ?? false),
    state,
    missing: state === PackState.New ? [] : off(false),
    optional: state === PackState.New ? [] : off(true)
  };
};

export const packIds = (): PackId[] => Object.keys(PACKS).filter((id): id is PackId => id in PACKS);
