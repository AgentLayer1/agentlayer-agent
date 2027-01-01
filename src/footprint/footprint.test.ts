import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { downloadsFolder } from '@/helpdesk/download';
import { HOME_BINDING_KEY, HOME_GIT_DIR_KEY } from '@/home/git-dir-record';
import { CODEX_FOOTER } from '@/hosts/adapters/codex/footer';
import { PLUGIN_SOURCE_ROOT, RUNTIME_DIR, pluginName } from '@/shared/naming';
import { fencedJsonAfter } from '../../skills/init/scripts/fenced-json';
import { BANNER_LINES } from '@/shared/persona';
import { LIST_SEPARATOR, stepsText } from './command';
import { footprintDetailText, footprintText } from './render';
import { gatherFootprint } from './gather';
import { deleteEmptyCommand, GROUPS, type FootprintDirs, type FootprintItem } from './items';

const PLUGIN = pluginName();
const scratch: string[] = [];
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

interface AutoModeBlock {
  permissions: { defaultMode: string };
  autoMode: { environment: string[]; allow: string[]; soft_deny: string[] };
}
const PLAYBOOK = join('skills', 'init', 'references', 'playbooks', 'settings.md');
const BLOCK = fencedJsonAfter<AutoModeBlock>(
  readFileSync(join(PLUGIN_SOURCE_ROOT, PLAYBOOK), 'utf-8'),
  '### Offer the auto-mode knowledge-base exception'
);

/** A machine in a temp folder: the user's folder with each host's, an agents folder, and a copy of the plugin. */
const machine = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'footprint-')));
  scratch.push(root);
  const user = join(root, 'user');
  const dirs: FootprintDirs = {
    user,
    claude: join(user, '.claude'),
    codex: join(user, '.codex'),
    gemini: join(user, '.gemini'),
    temp: join(root, 'tmp'),
    state: join(user, '.local', 'state'),
    agents: join(user, 'Documents', 'Agents'),
    plugin: join(root, 'plugin'),
    platform: 'darwin'
  };
  const write = (path: string, value: unknown) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  write(join(dirs.plugin, '.claude-plugin', 'plugin.json'), { name: PLUGIN, version: '9.9.9' });
  mkdirSync(dirname(join(dirs.plugin, PLAYBOOK)), { recursive: true });
  copyFileSync(join(PLUGIN_SOURCE_ROOT, PLAYBOOK), join(dirs.plugin, PLAYBOOK));
  mkdirSync(dirs.temp, { recursive: true });
  const agent = (name: string): string => {
    const home = join(dirs.agents, name);
    write(join(home, RUNTIME_DIR, 'version.json'), { plugin: PLUGIN });
    return home;
  };
  const gather = (query: { home?: string; id?: string } = {}) => gatherFootprint({ dirs, ...query });
  const ids = (query: { home?: string; id?: string } = {}): string[] => gather(query).items.map((item) => item.id);
  return { root, dirs, write, agent, gather, ids };
};

describe('footprint', () => {
  test('a machine with no agents lists only the plugin folder itself, the copy this list runs from', () => {
    const { gather } = machine();
    const { homes, items } = gather();
    expect(homes).toEqual([]);
    expect(items.map(({ id, group }) => ({ id, group }))).toEqual([
      { id: expect.stringMatching(/^plugin-folder:/), group: GROUPS.PLUGIN }
    ]);
  });

  test('run from a host’s cached copy, that copy comes off after the pasted settings, not with the shared items', () => {
    const { dirs, write, agent } = machine();
    const ada = agent('Ada');
    const running = join(dirs.claude, 'plugins', 'cache', 'acme', PLUGIN, '9.9.9');
    mkdirSync(dirname(join(running, PLAYBOOK)), { recursive: true });
    copyFileSync(join(dirs.plugin, PLAYBOOK), join(running, PLAYBOOK));
    write(join(dirs.claude, 'plugins', 'known_marketplaces.json'), {
      agentlayer: { source: { source: 'github', repo: 'acme/agentlayer-marketplace' } }
    });
    write(join(dirs.codex, 'config.toml'), 'approval_policy = "on-request"\n');
    const items = gatherFootprint({ dirs: { ...dirs, plugin: running } }).items;
    expect(items.map(({ id, group }) => `${group} ${id}`)).toEqual([
      `agent folder:${ada}`,
      'shared claude-marketplace:agentlayer',
      'pasted codex-keys',
      'plugin claude-cache:acme'
    ]);
  });

  test('the fixed copy Codex agents run is listed from any copy, goes with the last agent, and takes its folder only when alone', () => {
    const { dirs, write, agent, gather } = machine();
    const ada = agent('Ada');
    const root = join(dirs.state, PLUGIN);
    write(join(root, 'plugin', '.claude-plugin', 'plugin.json'), { name: PLUGIN, version: '9.9.9' });
    write(join(root, 'plugin.json'), { marketplace: 'acme', version: '9.9.9' });
    mkdirSync(dirname(join(root, 'plugin', PLAYBOOK)), { recursive: true });
    copyFileSync(join(dirs.plugin, PLAYBOOK), join(root, 'plugin', PLAYBOOK));
    const mine = (query: { home?: string } = {}, plugin = dirs.plugin) =>
      gatherFootprint({ dirs: { ...dirs, plugin }, ...query }).items.filter(({ path }) => path.startsWith(root));
    const gone = [`rm -rf '${join(root, 'plugin')}'`, `rm -rf '${join(root, 'plugin.json')}'`];
    expect(mine()).toMatchObject([
      { id: 'codex-plugin-copy', group: GROUPS.SHARED, removal: { commands: [...gone, `rmdir '${root}'`] } }
    ]);
    expect(mine({}, join(root, 'plugin')), 'last of all when the list runs from it').toMatchObject([
      { id: 'codex-plugin-copy', group: GROUPS.PLUGIN }
    ]);
    const nova = agent('Nova');
    expect(mine({ home: ada }), 'another agent still runs from it').toEqual([]);
    expect(gather().homes).toContain(nova);
    mkdirSync(join(root, 'Documents-Agents-Kim.git'));
    expect(mine().find(({ id }) => id === 'codex-plugin-copy')).toMatchObject({ removal: { commands: gone } });
    expect(mine().map(({ id }) => id)).toContain('history-root');
  });

  test('each agent comes with its own items, its folder last, before anything shared', () => {
    const { dirs, write, agent, gather } = machine();
    const ada = agent('Ada');
    const nova = agent('Nova');
    write(join(dirs.claude, 'plugins', 'installed_plugins.json'), {
      plugins: {
        [`${PLUGIN}@acme`]: [
          { scope: 'local', projectPath: ada },
          { scope: 'local', projectPath: nova }
        ]
      }
    });
    write(join(dirs.claude, 'plugins', 'known_marketplaces.json'), {
      acme: { source: { source: 'directory', path: dirs.plugin } },
      other: { source: { source: 'github', repo: 'acme/other-plugins' } }
    });
    const { homes, items } = gather();
    expect(homes).toEqual([ada, nova]);
    expect(items.map(({ id }) => id)).toEqual([
      `claude-install:${PLUGIN}@acme:${ada}`,
      `folder:${ada}`,
      `claude-install:${PLUGIN}@acme:${nova}`,
      `folder:${nova}`,
      'claude-marketplace:acme',
      `plugin-folder:${dirs.plugin}`
    ]);
    const install = items[0];
    expect(install?.removal).toEqual({
      kind: 'command',
      commands: [`( cd '${ada}' && claude plugin uninstall ${PLUGIN}@acme -s local )`]
    });
    expect(items.find((item) => item.id === `folder:${ada}`)?.removal.kind).toBe('folder');
  });

  test('removing one agent shows only its items while another agent stays, and the shared ones once it is the last', () => {
    const { dirs, write, agent, gather } = machine();
    const ada = agent('Ada');
    const nova = agent('Nova');
    write(join(dirs.claude, 'plugins', 'known_marketplaces.json'), {
      acme: { source: { source: 'directory', path: dirs.plugin } }
    });
    const first = gather({ home: ada });
    expect(first.home).toBe(ada);
    expect(first.remaining).toEqual([nova]);
    expect(first.items.map(({ id }) => id)).toEqual([`folder:${ada}`]);
    const text = footprintText(first, { version: '9.9.9', color: false }).split('\n');
    expect(text).toContain('  ● Ada, 1 of 2 agents');
    expect(text).toContain(`  Ada’s own   ${ada}`);
    expect(text).toContain('  Still here: Nova. What the agents share stays until the last one goes.');
    rmSync(nova, { recursive: true });
    write(join(dirs.codex, 'config.toml'), 'approval_policy = "on-request"\n');
    const last = gather({ home: ada });
    expect(last.remaining).toEqual([]);
    // The copy this list runs from last of all, with the marketplace that is that same folder.
    expect(last.items.map(({ id }) => id)).toEqual([
      `folder:${ada}`,
      'codex-keys',
      'claude-marketplace:acme',
      `plugin-folder:${dirs.plugin}`
    ]);
  });

  test('Codex trust: an agent’s tables, a gone agent’s hook entries as leftovers, and a project the user trusted left out', () => {
    const { dirs, write, agent, gather } = machine();
    const ada = agent('Ada');
    const gone = join(dirs.agents, 'Scout');
    const repo = join(dirs.user, 'code', 'acme');
    const personal = join(dirs.user, 'code', 'personal');
    const former = join(dirs.user, 'code', 'Nova');
    // The command as setup writes it, double-quoted, so JSON escapes its quotes.
    const ours = (home: string) =>
      `bun "${dirs.plugin}/src/cli.ts" session-start --hook-protocol=codex --home="${home}"`;
    const hookFile = (...commands: string[]) => ({
      hooks: { SessionStart: commands.map((command) => ({ hooks: [{ type: 'command', command }] })) }
    });
    write(join(personal, '.codex', 'hooks.json'), hookFile('./lint.sh'));
    write(join(former, '.codex', 'hooks.json'), hookFile(ours(former)));
    // Setup keeps the user's own hook in an agent's file and adds its own group after it.
    write(join(ada, '.codex', 'hooks.json'), hookFile('./health-check.sh', ours(ada)));
    write(
      join(dirs.codex, 'config.toml'),
      [
        `[hooks.state."${ada}/.codex/hooks.json:session_start:0:0"]`,
        'trusted_hash = "u"',
        `[hooks.state."${ada}/.codex/hooks.json:session_start:1:0"]`,
        'trusted_hash = "a"',
        `[hooks.state."${gone}/.codex/hooks.json:session_start:0:0"]`,
        'trusted_hash = "b"',
        `[hooks.state."${personal}/.codex/hooks.json:session_start:0:0"]`,
        'trusted_hash = "c"',
        `[hooks.state."${former}/.codex/hooks.json:session_start:0:0"]`,
        'trusted_hash = "d"',
        `[projects."${ada}"]`,
        'trust_level = "trusted"',
        `[projects."${repo}"]`,
        'trust_level = "trusted"',
        `[plugins."${PLUGIN}@acme"]`,
        'enabled = true',
        '[marketplaces.acme]',
        'source_type = "local"',
        `source = "${dirs.plugin}"`
      ].join('\n')
    );
    const items = gather().items;
    const trust = items.filter((item) => item.id.startsWith('codex-trust:'));
    // Another project's trusted hooks are its own; a folder that is gone, or still runs the agent's hooks, is ours.
    expect(trust.map(({ id, group, title }) => ({ id, group, title }))).toEqual([
      { id: `codex-trust:${ada}`, group: GROUPS.AGENT, title: 'Its folder and hooks, trusted' },
      { id: `codex-trust:${gone}`, group: GROUPS.LEFTOVER, title: 'Trust for Scout, a folder that is gone' },
      { id: `codex-trust:${former}`, group: GROUPS.LEFTOVER, title: 'Trust for Nova, an agent that is gone' }
    ]);
    // Only the agent's own handler: the user's hook beside it keeps its trust.
    expect(trust[0]?.removal).toMatchObject({
      kind: 'edit',
      lines: [`[projects."${ada}"]`, `[hooks.state."${ada}/.codex/hooks.json:session_start:1:0"]`]
    });
    expect(items.map(({ id }) => id)).toEqual(
      expect.arrayContaining([`codex-plugin:${PLUGIN}@acme`, 'codex-marketplace:acme'])
    );
  });

  test('Antigravity: rules on one agent’s folders are its own, the rest pasted, a gone agent’s left behind, the user’s own left out', () => {
    const { root, dirs, write, agent, gather } = machine();
    const ada = agent('Ada');
    agent('Nova');
    const history = join(dirs.state, PLUGIN, 'Documents-Agents-Ada.git');
    const vault = join(root, 'vault');
    const scout = join(dirs.agents, 'Scout');
    mkdirSync(vault);
    write(join(ada, '.claude', 'settings.local.json'), { sandbox: { filesystem: { allowWrite: [history] } } });
    write(join(dirs.claude, 'settings.json'), { permissions: { deny: [`Read(/${vault}/**)`] } });
    write(join(dirs.gemini, 'antigravity-cli', 'settings.json'), {
      enableTerminalSandbox: true,
      permissions: {
        allow: [`write_file(${history})`, 'read_url(example.com)'],
        deny: [`read_file(${ada}/.state/secrets)`, `read_file(${vault})`, `read_file(${scout}/.state/secrets)`]
      }
    });
    const items = gather().items;
    const lines = (id: string): string[] => {
      const item = items.find((each) => each.id === id);
      return item?.removal.kind === 'edit' ? item.removal.lines : [];
    };
    expect(lines(`antigravity-rules:${ada}`)).toEqual([
      `permissions.allow: write_file(${history})`,
      `permissions.deny: read_file(${ada}/.state/secrets)`
    ]);
    expect(lines('antigravity-settings')).toEqual([
      '"enableTerminalSandbox": true',
      `permissions.deny: read_file(${vault})`
    ]);
    expect(lines(`antigravity-rules:${scout}`)).toEqual([`permissions.deny: read_file(${scout}/.state/secrets)`]);
    expect(items.find(({ id }) => id === `antigravity-rules:${scout}`)?.group).toBe(GROUPS.LEFTOVER);
  });

  test('a pasted Codex key is listed only while it holds the value the setup recommended', () => {
    const { dirs, write, gather } = machine();
    const config = (policy: string) =>
      write(
        join(dirs.codex, 'config.toml'),
        [`approval_policy = "${policy}"`, '[otel]', 'exporter = "none"'].join('\n')
      );
    config('on-request');
    const keys = (): string[] => {
      const item = gather().items.find(({ id }) => id === 'codex-keys');
      return item?.removal.kind === 'edit' ? item.removal.lines : [];
    };
    expect(keys()).toEqual(['approval_policy = "on-request"', '[otel] exporter = "none"']);
    // A matching value may be one the user set before the setup: the card says so rather than claiming it.
    const note = gather().items.find(({ id }) => id === 'codex-keys')?.removal;
    expect(note?.kind === 'edit' ? note.note : '').toContain('one you had set yourself before is yours, so keep it');
    config('never');
    expect(keys()).toEqual(['[otel] exporter = "none"']);
  });

  test('Codex’s status line is listed while it is the agent’s, and never once the user picked another', () => {
    const { dirs, write, gather } = machine();
    const listed = (server: string): boolean => {
      write(join(dirs.codex, 'config.toml'), `[tui.status_line_provider]\nserver = "${server}"\ntool = "statusline"\n`);
      return gather().items.some(({ id }) => id === 'codex-statusline');
    };
    expect(listed(CODEX_FOOTER.server)).toBe(true);
    expect(listed('mine')).toBe(false);
  });

  test('a settings file that exists but won’t parse stops the list, rather than reading as nothing there', () => {
    const { dirs, write, gather } = machine();
    write(join(dirs.codex, 'config.toml'), 'approval_policy = "on-request"\n');
    expect(gather().items.map(({ id }) => id)).toContain('codex-keys');
    write(join(dirs.codex, 'config.toml'), 'approval_policy = "on-request"\n[projects."half\n');
    expect(() => gather({ id: 'codex-keys' })).toThrow(`Can’t read ${join(dirs.codex, 'config.toml')}`);
    // A file read line by line counts too: one that exists but can't be read is no answer either.
    write(join(dirs.codex, 'config.toml'), 'approval_policy = "on-request"\n');
    mkdirSync(join(dirs.codex, 'rules', 'default.rules'), { recursive: true });
    expect(() => gather({ id: 'codex-rules' })).toThrow(`Can’t read ${join(dirs.codex, 'rules', 'default.rules')}`);
  });

  test('the auto-mode block: the agent’s path is its own item, the rules are pasted, and a rule of the user’s is left out', () => {
    const { dirs, write, agent, gather } = machine();
    const ada = agent('Ada');
    const ownRule = BLOCK.autoMode.allow.find((rule) => rule !== '$defaults') ?? '';
    write(join(dirs.claude, 'settings.json'), {
      permissions: { defaultMode: BLOCK.permissions.defaultMode },
      autoMode: {
        environment: [
          '$defaults',
          `Agent homes: ${ada} — a session started anywhere under this path is an agent-home session`
        ],
        allow: [
          '$defaults',
          `${ownRule.split(':')[0]}: reworded by the user, still ours by name`,
          'Nightly Builds: the user’s own'
        ],
        soft_deny: ['$defaults']
      }
    });
    const items = gather().items;
    expect(items.find(({ id }) => id === `automode-home:${ada}`)).toMatchObject({ group: GROUPS.AGENT, home: ada });
    const rules = items.find(({ id }) => id === 'automode-rules');
    expect(rules?.removal).toMatchObject({
      kind: 'edit',
      lines: [
        `permissions.defaultMode: ${JSON.stringify(BLOCK.permissions.defaultMode)}`,
        `autoMode.allow: the string starting "${ownRule.split(/[:[]/)[0]?.trim()}"`
      ],
      alternative: expect.stringContaining('claude auto-mode reset')
    });
  });

  test("an agent's own Codex account signs out before its folder goes, and one whose agent is gone is left behind, never taken for a history", () => {
    const { dirs, write, agent, gather } = machine();
    const ada = agent('Ada');
    const account = (name: string, home: string, record = 'agent-home'): string => {
      const folder = join(dirs.state, PLUGIN, `${name}.codex`);
      write(join(folder, record), `${home}\n`);
      return folder;
    };
    const elsewhere = join(dirs.user, 'Elsewhere', 'Nova');
    write(join(elsewhere, '.state', 'version.json'), { plugin: PLUGIN });
    const [own, orphan] = [account('Ada', ada), account('Scout', join(dirs.agents, 'Scout'))];
    const [far, released] = [account('Nova', elsewhere), account('Old', ada, 'agent-home.off')];
    write(join(orphan, 'auth.json'), '{}');
    write(join(dirs.state, PLUGIN, 'unknown.codex', 'notes.txt'), 'not ours');
    const items = gather().items;
    const commands = (folder: string, list = items): string[] => {
      const item = list.find(({ id }) => id === `codex-account:${folder}`);
      return item?.removal.kind === 'command' ? item.removal.commands : [];
    };
    expect(items.find(({ id }) => id === `codex-account:${own}`)?.home).toBe(ada);
    expect(items.find(({ id }) => id === `codex-account:${orphan}`)?.group).toBe(GROUPS.LEFTOVER);
    expect(items.find(({ id }) => id === `codex-account:${far}`)?.home, 'an agent nothing else names').toBe(elsewhere);
    const logout = (store: string): string => `codex -c cli_auth_credentials_store=${store} logout`;
    expect(commands(own)).toEqual([`CODEX_HOME='${own}' ${logout('auto')} && rm -rf '${own}'`]);
    expect(commands(orphan), 'a sign-in in a file').toEqual([
      `CODEX_HOME='${orphan}' ${logout('auto')} || CODEX_HOME='${orphan}' ${logout('file')} && rm -rf '${orphan}'`
    ]);
    expect(commands(released)).toEqual([`rm -rf '${released}'`]);
    expect(items.filter(({ id }) => id.includes('unknown.codex'))).toEqual([]);
    const onWindows = gatherFootprint({ dirs: { ...dirs, platform: 'win32' } }).items;
    expect(commands(own, onWindows)).toEqual([
      `& { $before = $env:CODEX_HOME; try { $env:CODEX_HOME = '${own}'; ${logout('auto')} && Remove-Item -Recurse -Force -LiteralPath '${own}' } finally { $env:CODEX_HOME = $before } }`
    ]);
    expect(items.filter(({ id }) => id.startsWith('history:'))).toEqual([]);
  });

  test('history kept outside the agent: the folder and its pointer, an orphan, then the folder holding them', () => {
    const { root, dirs, write, agent, ids, gather } = machine();
    const ada = agent('Ada');
    const kept = join(dirs.state, PLUGIN, 'Documents-Agents-Ada.git');
    const orphan = join(dirs.state, PLUGIN, 'Documents-Agents-Scout.git');
    const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf-8' });
    git('init', '--bare', '--quiet', kept);
    git('--git-dir', kept, 'config', HOME_BINDING_KEY, ada);
    mkdirSync(orphan, { recursive: true });
    write(join(ada, '.git'), `gitdir: ${kept}\n`);
    const all = ids();
    expect(all).toEqual(expect.arrayContaining([`history:${ada}`, `history:${orphan}`]));
    expect(all).not.toContain(`history:${kept}`);
    // The holding folder goes only once it is empty, so it comes after every history in it.
    expect(all.indexOf('history-root')).toBeGreaterThan(all.indexOf(`history:${orphan}`));
    expect(gather({ id: 'history-root' }).items[0]?.group).toBe(GROUPS.LEFTOVER);
    expect(deleteEmptyCommand('C:\\x', 'win32')).toBe("[System.IO.Directory]::Delete('C:\\x')");

    // A .git file is also a worktree's or a submodule's: one pointing at a repository it didn't make is left alone.
    const nova = agent('Nova');
    const worktree = join(root, 'work', '.git', 'worktrees', 'Nova');
    mkdirSync(worktree, { recursive: true });
    write(join(nova, '.git'), `gitdir: ${worktree}\n`);
    expect(ids().filter((id) => id.includes(nova) && id.startsWith('history:'))).toEqual([]);

    // A history the settings record stays ours even when the .git file now points elsewhere; that pointer isn't.
    const recorded = join(dirs.state, PLUGIN, 'Documents-Agents-Nova.git');
    git('init', '--bare', '--quiet', recorded);
    git('--git-dir', recorded, 'config', HOME_BINDING_KEY, nova);
    write(join(nova, '.claude', 'settings.local.json'), { env: { [HOME_GIT_DIR_KEY]: recorded } });
    expect(gather({ id: `history:${nova}` }).items[0]?.removal).toEqual({
      kind: 'command',
      commands: [`rm -rf '${recorded}'`]
    });
  });

  test('what an older version put in cmux is listed: each agent’s Dock tab as that agent’s own, and the files it made', () => {
    const { dirs, write, gather, agent } = machine();
    const folder = join(dirs.user, '.config', 'cmux');
    const dock = join(folder, 'dock.json');
    write(dock, { controls: [{ id: 'mine', type: 'browser', url: 'https://example.com' }] });
    const found = () => gather().items.filter(({ area }) => area === 'cmux');
    expect(found()).toEqual([]);
    const ada = agent('Ada #1 100%');
    const tab = (id: string, home: string) => ({ id, url: `${pathToFileURL(join(home, 'dashboard.sidebar.html')).href}#host=cmux` });
    const copy = join(folder, 'dock.json.bak-20261220-101500');
    write(dock, {
      controls: [tab('agentlayer-ada', ada), tab('the-operators-own', ada), { id: 'odd', url: 'file:///100%/dashboard.sidebar.html' }]
    });
    write(join(folder, 'cmux.json.bak-1'), 'the operator’s own copy');
    write(join(folder, 'dock.json.bak-mine'), 'the operator’s own copy');
    mkdirSync(join(folder, 'dock.json.bak-20261220-101501'));
    write(copy, '{}');
    const [own, files, ...rest] = found();
    expect(own).toMatchObject({ group: GROUPS.AGENT, home: ada, path: dock, removal: { lines: ['controls: the entry whose id is "agentlayer-ada"'] } });
    expect(files?.removal).toEqual({ kind: 'command', commands: [`rm -rf '${copy}'`] });
    expect(rest).toEqual([]);
  });

  test('the Mac app is listed once it has been used, with everything it keeps, and as each agent’s own step', () => {
    const { dirs, write, gather, agent } = machine();
    const found = () => gather().items.filter(({ area }) => area === 'Oppi for Mac');
    const [ada, nova] = [agent('Ada'), agent('Nova')];
    const calendar = join(ada, '.state', 'cache', 'calendar.json');
    write(calendar, '{}');
    mkdirSync(join(nova, '.state', 'cache', 'calendar.json'), { recursive: true });
    const app = join(dirs.user, 'Applications', 'Oppi.app');
    write(join(app, 'Contents', 'Info.plist'), '');
    const shared = { group: GROUPS.AGENT, home: ada, path: calendar, removal: { commands: [`rm -rf '${calendar}'`] } };
    expect(found(), 'a calendar left behind, though nothing else of the app is').toMatchObject([shared]);
    const library = join(dirs.user, 'Library');
    const support = join(library, 'Application Support', 'Oppi');
    write(join(support, 'Prompts', 'one.prompt'), '');
    expect(found().map(({ id }) => id), 'its files show without its preferences').toContain('mac-app');
    const cache = join(library, 'Caches', 'one.agentlayer.oppi');
    mkdirSync(cache, { recursive: true });
    const preferences = join(library, 'Preferences', 'one.agentlayer.oppi.plist');
    write(preferences, '');
    const paths = [...['/Applications/Oppi.app'].filter((path) => existsSync(path)), app, support, cache, preferences];
    expect(found()).toMatchObject([
      { group: GROUPS.AGENT, home: ada, removal: { kind: 'manual' } },
      shared,
      { group: GROUPS.AGENT, home: nova, removal: { kind: 'manual' } },
      { group: GROUPS.SHARED, removal: { commands: paths.map((path) => `rm -rf '${path}'`) } }
    ]);
    expect(gather({ home: ada }).items.filter(({ area }) => area === 'Oppi for Mac'), 'one agent goes, the app stays').toMatchObject([
      { id: `mac-app:${ada}` },
      { id: `calendar:${ada}` }
    ]);

    const elsewhere = join(dirs.user, 'somewhere-else');
    renameSync(dirname(calendar), elsewhere);
    symlinkSync(elsewhere, dirname(calendar), 'junction');
    expect(found().map(({ id }) => id), 'one reached through a link out of the home isn’t ours to list').not.toContain(`calendar:${ada}`);
  });

  test('the shell function and helpdesk downloads, each listed only when there', () => {
    const { dirs, write, gather } = machine();
    const zshrc = join(dirs.user, '.zshrc');
    const download = join(downloadsFolder(dirs.temp, PLUGIN), 'download-abc');
    mkdirSync(join(dirs.temp, 'helpdesk-personal'));
    write(zshrc, 'export PATH=x\nagent() {\n  claude "$@"\n}\n');
    expect(gather().items.map(({ group }) => group)).toEqual([GROUPS.PLUGIN]);
    write(
      zshrc,
      [
        'export PATH=x',
        'agent() {',
        '  local s=$PWD/.state/secrets/.env.claude.json',
        '  claude "$@"',
        '}',
        'alias ll=ls'
      ].join('\n')
    );
    mkdirSync(download, { recursive: true });
    const items = gather().items;
    const found = (id: string): FootprintItem | undefined => items.find((item) => item.id === id);
    expect(found(`shell-function:${zshrc}`)?.removal).toMatchObject({
      lines: ['agent() {', '  local s=$PWD/.state/secrets/.env.claude.json', '  claude "$@"', '}']
    });
    // The helpdesk's own folder, by its literal path: a helpdesk- folder of someone else's isn't counted.
    expect(found('helpdesk-files')).toMatchObject({
      area: 'Helpdesk',
      title: '1 attachment download',
      removal: { kind: 'command', commands: [`rm -rf '${dirname(download)}'`] }
    });
  });

  test('a marketplace folder that lists the plugin beside others is a marketplace, never a copy to delete', () => {
    const { root, dirs, write, gather } = machine();
    const team = join(root, 'team-marketplace');
    write(join(team, '.claude-plugin', 'marketplace.json'), {
      name: 'team',
      plugins: [
        { name: PLUGIN, source: { source: 'github', repo: 'acme/agentlayer' } },
        { name: 'team', source: './team' }
      ]
    });
    write(join(dirs.claude, 'plugins', 'known_marketplaces.json'), {
      team: { source: { source: 'directory', path: team } }
    });
    const ids = gather().items.map(({ id }) => id);
    expect(ids).toContain('claude-marketplace:team');
    expect(ids.filter((id) => id.includes(team))).toEqual([]);
  });

  test('--id answers for one item, and comes back empty once that item is gone', () => {
    const { dirs, agent, ids } = machine();
    const ada = agent('Ada');
    const stray = join(downloadsFolder(dirs.temp, PLUGIN), 'download-one');
    mkdirSync(stray, { recursive: true });
    expect(ids({ id: 'helpdesk-files' })).toEqual(['helpdesk-files']);
    expect(ids({ id: `folder:${ada}` })).toEqual([`folder:${ada}`]);
    rmSync(dirname(stray), { recursive: true });
    expect(ids({ id: 'helpdesk-files' })).toEqual([]);
  });

  test('--steps: the agents, then one tab-separated record per item, lists split by the separator', () => {
    const { agent, gather } = machine();
    const ada = agent('Ada');
    const footprint = gather();
    const lines = stepsText(footprint).split('\n');
    expect(lines[0]).toBe(`homes\t${ada}`);
    expect(lines[1]).toBe(`remaining\t${ada}`);
    const records = lines.slice(2).map((line) => line.split('\t'));
    expect(records).toHaveLength(footprint.items.length);
    records.forEach((record) => expect(record).toHaveLength(12));
    expect(records[0]?.slice(0, 6)).toEqual([
      'item',
      `folder:${ada}`,
      GROUPS.AGENT,
      ada,
      'Folder',
      'Its own folder, your files'
    ]);
    expect(records[0]?.[9]?.split(LIST_SEPARATOR)).toEqual([`rm -rf '${ada}'`]);
  });

  test('the overview: the banner, a count per group, a tick per agent, and a table per group, every line one width', () => {
    const { dirs, write, agent, gather } = machine();
    const ada = agent('Ada');
    agent('Nova');
    write(join(dirs.claude, 'plugins', 'installed_plugins.json'), {
      plugins: { [`${PLUGIN}@acme`]: [{ scope: 'local', projectPath: ada }] }
    });
    const text = footprintText(gather(), { version: '9.9.9', color: false, width: 100, command: 'footprint' });
    const lines = text.split('\n');
    expect(lines.slice(1, 6)).toEqual([...BANNER_LINES.map((line) => `  ${line.trim()}`), '  ===OPPI=== 🐙', '']);
    expect(lines[6]).toBe('  What AgentLayer put on this machine  · 9.9.9');
    expect(lines[8]).toBe('  ● 2 agents   ● 1 shared');
    expect(lines[9]).toBe('  This only lists. Nothing is changed.');
    expect(text).toMatch(/│ Held by +│ What +│ Ada │ Nova │ To remove +│/);
    expect(text).toMatch(
      /│ Claude Code │ The plugin, installed for its folder +│ {2}✓ {2}│ {2}· {3}│ run a command +│/
    );
    expect(text).toMatch(/│ Folder +│ Its own folder, your files +│ {2}✓ {2}│ {2}✓ {3}│ yours to keep +│/);
    expect(text).toContain('  The plugin itself');
    expect(text).toContain('  Every command and line   footprint --detail');
    const table = lines.filter((line) => line.startsWith('  ┌') || line.startsWith('  │') || line.startsWith('  └'));
    expect(new Set(table.slice(0, 4).map((line) => line.length)).size).toBe(1);
    expect(lines.every((line) => line.length <= 100 && !line.endsWith(' '))).toBe(true);
  });

  test('without the banner, the view opens on its title: the setup guide has drawn the wordmark already', () => {
    const { gather } = machine();
    const text = footprintText(gather(), { version: '9.9.9', color: false, banner: false });
    expect(text.split('\n')[0]).toBe('  What AgentLayer put on this machine  · 9.9.9');
    expect(text).not.toContain(BANNER_LINES[0].trim());
    expect(text).not.toContain('===OPPI===');
    expect(text).not.toContain('This only lists.');
  });

  test('the detail view: every command, and the lines to delete under the file they are in', () => {
    const { dirs, write, agent, gather } = machine();
    const ada = agent('Ada');
    write(join(dirs.claude, 'plugins', 'installed_plugins.json'), {
      plugins: { [`${PLUGIN}@acme`]: [{ scope: 'local', projectPath: ada }] }
    });
    write(join(dirs.codex, 'config.toml'), `[projects."${ada}"]\ntrust_level = "trusted"\n`);
    const text = footprintDetailText(gather(), { version: '9.9.9', color: false, width: 120 });
    expect(text).toContain('  Ada   ');
    expect(text).toContain(`  run   ( cd '${ada}' && claude plugin uninstall ${PLUGIN}@acme -s local )`);
    expect(text).toContain(`  edit  ${join(dirs.codex, 'config.toml')}`);
    expect(text).toContain(`        − [projects."${ada}"]`);
    expect(text).toContain('  keep  Your files. Delete the folder yourself only if you mean to.');
  });

  test('the CLI runs it from a folder that is no agent, reading the user’s folders and writing nothing', () => {
    const { root, dirs, agent } = machine();
    agent('Ada');
    const cli = join(PLUGIN_SOURCE_ROOT, 'src', 'cli.ts');
    const tree = (): string[] => readdirSync(root, { recursive: true, encoding: 'utf-8' }).sort();
    const before = tree();
    const env = {
      ...process.env,
      HOME: dirs.user,
      TMPDIR: dirs.temp,
      CODEX_HOME: dirs.codex,
      CLAUDE_CONFIG_DIR: '',
      AGENT_HOME: '',
      // Bun's own transpiler cache would land under the stand-in HOME.
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0'
    };
    const run = spawnSync(process.execPath, [cli, 'footprint', '--json'], { cwd: root, encoding: 'utf-8', env });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout).homes).toEqual([join(dirs.agents, 'Ada')]);
    expect(spawnSync(process.execPath, [cli, 'footprint', '--nope'], { cwd: root, env }).status).toBe(1);
    expect(tree()).toEqual(before);
  });
});
