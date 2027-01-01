import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  agentHome,
  changingCalls,
  cleanUp,
  codexCopy,
  codexFetched,
  codexPlugins,
  everything,
  guide,
  LINUX_GUIDE,
  machine,
  pluginFolder,
  plugins,
  stub,
  wired,
  withCodex,
  withoutClaude
} from './harness';

afterAll(cleanUp);
setDefaultTimeout(30_000);

const PUBLISHED = 'https://github.com/AgentLayer1/agentlayer-agent-marketplace.git';
const MARKET = { market: 'agentlayer', source: PUBLISHED, version: '2.0.0' };

/** A Mac with every tool, Codex, and no Claude Code. */
const codexMac = () => {
  const made = machine();
  everything(made);
  withCodex(made);
  withoutClaude(made);
  return made;
};
const folderOf = (made: ReturnType<typeof machine>, name = 'Ada'): string => {
  const folder = join(made.home, 'Documents', 'Agents', name);
  mkdirSync(folder, { recursive: true });
  return folder;
};

describe('a new agent on a Mac with only Codex', () => {
  test.concurrent('is never asked for Claude Code, and gets the plugin through Codex', async () => {
    const made = codexMac();
    folderOf(made);
    const run = await guide(made, ['--list', '--name', 'Ada', '--marketplace']);
    expect(run.out).toContain('✓ Runs in · Codex');
    expect(run.out).toContain('✓ Codex · 0.180.0');
    expect(run.out).not.toContain('Claude Code');
    expect(run.out).toContain('codex plugin marketplace add AgentLayer1/agentlayer-agent-marketplace');
    expect(run.out).toContain('codex plugin add agentlayer@agentlayer');
    expect(run.code).toBe(1);
  });

  test.concurrent('then makes the fixed copy from the version Codex has', async () => {
    const made = codexMac();
    folderOf(made);
    codexPlugins(made, [MARKET]);
    codexFetched(made, '10.0.0');
    const run = await guide(made, ['--list', '--name', 'Ada', '--marketplace']);
    expect(run.out).toContain('✓ Plugin for Ada · from the agentlayer marketplace');
    expect(run.out).toContain(
      'bun ~/.codex/plugins/cache/agentlayer/agentlayer/10.0.0/skills/init/scripts/codex-connect.ts'
    );
  });

  test.concurrent('then connects the folder from that copy', async () => {
    const made = codexMac();
    folderOf(made);
    codexPlugins(made, [MARKET]);
    codexCopy(made, '2.0.0');
    const run = await guide(made, ['--list', '--name', 'Ada', '--marketplace']);
    expect(run.out).toContain(
      'bun ~/.local/state/agentlayer/plugin/skills/init/scripts/codex-connect.ts --home ~/Documents/Agents/Ada'
    );
  });

  test.concurrent('and ends on setup, in quotes that keep the skill’s $, having changed nothing', async () => {
    const made = codexMac();
    codexPlugins(made, [MARKET]);
    wired(folderOf(made), codexCopy(made, '2.0.0'));
    const run = await guide(made, ['--name', 'Ada', '--marketplace'], '', { AL_PACKS: 'search' });
    expect(run.out).toContain("cd ~/Documents/Agents/Ada && codex '$agentlayer:init name=Ada packs=search'");
    expect(run.out).toContain('trust');
    expect(run.code).toBe(0);
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('from a clone, runs the clone itself and makes no copy', async () => {
    const made = codexMac();
    folderOf(made);
    const clone = pluginFolder(made, 'clone', { clone: true, packages: true });
    const before = await guide(made, ['--list', '--name', 'Ada', '--dev', clone]);
    expect(before.out).toContain(`codex plugin marketplace add ${clone}`);
    expect(before.out).toContain('codex plugin add agentlayer@agentlayer-dev');
    codexPlugins(made, [{ market: 'agentlayer-dev', source: clone, local: true, version: '2.0.0' }]);
    const after = await guide(made, ['--list', '--name', 'Ada', '--dev', clone]);
    expect(after.out).toContain(`✓ Plugin for Ada · dev install from ${clone}`);
    expect(after.out).not.toContain('fixed copy');
    expect(after.out).toContain(`bun ${clone}/skills/init/scripts/codex-connect.ts --home`);
  });

  test.concurrent('works the same from the Linux guide', async () => {
    const made = codexMac();
    folderOf(made);
    stub(made, 'uname', 'echo Linux');
    const run = await guide(made, ['--list', '--name', 'Ada', '--marketplace'], '', {}, LINUX_GUIDE);
    expect(run.out).toContain('✓ Codex · 0.180.0');
    expect(run.out).not.toContain('Claude Code');
    expect(run.out).toContain('codex plugin add agentlayer@agentlayer');
  });
});

describe('a copy that isn’t the one picked', () => {
  const listed = async (copies: Parameters<typeof codexPlugins>[1], args: string[]) => {
    const made = codexMac();
    folderOf(made);
    codexPlugins(made, copies);
    return (await guide(made, ['--list', '--name', 'Ada', ...args])).out;
  };

  test.concurrent('from another marketplace is taken out first', async () => {
    const out = await listed([{ market: 'acme', source: 'https://github.com/acme/plugins.git' }], ['--marketplace']);
    expect(out).toContain('from the acme marketplace, not the marketplace you picked');
    expect(out).toContain('codex plugin remove agentlayer@acme');
  });

  test.concurrent('under the same name is taken out with its marketplace, which Codex won’t replace', async () => {
    const taken = [{ market: 'agentlayer', source: 'https://github.com/acme/plugins.git' }];
    const out = await listed(taken, ['--marketplace']);
    const lines = ['remove agentlayer@agentlayer', 'marketplace remove agentlayer', 'marketplace add AgentLayer1/'].map(
      (line) => out.indexOf(`codex plugin ${line}`)
    );
    expect(lines).toEqual(lines.toSorted((one, other) => one - other));
    expect(lines).not.toContain(-1);
    expect(await listed([{ market: 'acme', source: 'https://github.com/acme/plugins.git' }], ['--marketplace'])).not.toContain(
      'marketplace remove'
    );
  });

  test.concurrent('beside the right one is taken out, and the right one stays', async () => {
    const out = await listed(
      [MARKET, { market: 'acme', source: 'https://github.com/acme/plugins.git' }],
      ['--marketplace']
    );
    expect(out).toContain('beside a second copy');
    expect(out).toContain('codex plugin remove agentlayer@acme');
    expect(out).not.toContain('codex plugin remove agentlayer@agentlayer');
  });

  test.concurrent('turned off is turned back on', async () => {
    const out = await listed([{ ...MARKET, enabled: false }], ['--marketplace']);
    expect(out).toContain('but turned off');
    expect(out).toContain('codex plugin add agentlayer@agentlayer');
  });

  test.concurrent('a marketplace of your own is added, then installed from by the name Codex gave it', async () => {
    const first = await listed([], ['--marketplace', 'acme/plugins']);
    expect(first).toContain('codex plugin marketplace add acme/plugins');
    expect(first).not.toContain('codex plugin add');
    const made = codexMac();
    folderOf(made);
    mkdirSync(join(made.base, 'codex'), { recursive: true });
    writeFileSync(
      join(made.base, 'codex', 'config.toml'),
      '[marketplaces.acme-tools]\nsource_type = "git"\nsource = "https://github.com/Acme/plugins.git"\n'
    );
    const then = await guide(made, ['--list', '--name', 'Ada', '--marketplace', 'acme/plugins'], '', {
      CODEX_HOME: join(made.base, 'codex')
    });
    expect(then.out).toContain('codex plugin add agentlayer@acme-tools');
  });
});

describe('a copy Codex has moved past', () => {
  test.concurrent('from another marketplace is changed over, and one ahead of Codex is left', async () => {
    const made = codexMac();
    folderOf(made);
    codexPlugins(made, [MARKET]);
    codexCopy(made, '2.0.0', true, 'acme');
    const other = (await guide(made, ['--list', '--name', 'Ada', '--marketplace'])).out;
    expect(other).toContain('from the acme marketplace, and Codex has the plugin from agentlayer');
    expect(other).toContain('/skills/init/scripts/codex-connect.ts --switch');
    rmSync(join(made.home, '.local', 'state', 'agentlayer', 'plugin', '.codex-marketplace.json'));
    expect((await guide(made, ['--list', '--name', 'Ada', '--marketplace'])).out).toContain('from an unknown marketplace');
    codexCopy(made, '2.1.0');
    expect((await guide(made, ['--list', '--name', 'Ada', '--marketplace'])).out).toContain('fixed copy · 2.1.0');
  });

  test.concurrent('says both versions, and one cut off before its packages isn’t ready', async () => {
    const made = codexMac();
    folderOf(made);
    codexPlugins(made, [MARKET]);
    codexCopy(made, '1.9.0');
    expect((await guide(made, ['--list', '--name', 'Ada', '--marketplace'])).out).toContain(
      'still 1.9.0, and Codex has 2.0.0'
    );
    const other = codexMac();
    folderOf(other);
    codexPlugins(other, [MARKET]);
    codexCopy(other, '2.0.0', false);
    expect((await guide(other, ['--list', '--name', 'Ada', '--marketplace'])).out).toContain(
      "packages aren't installed"
    );
  });
});

describe('with both apps here', () => {
  const both = () => {
    const made = machine();
    everything(made);
    withCodex(made);
    folderOf(made);
    return made;
  };

  test.concurrent('a new agent’s is asked for, and only that one’s steps follow', async () => {
    const asked = await guide(both(), ['--name', 'Ada', '--marketplace'], '2');
    expect(asked.out).toContain('Which app will run your agent?');
    expect(asked.out).toContain('✓ Runs in · Codex');
    expect(asked.out).toContain('codex plugin add agentlayer@agentlayer');
    expect(asked.out).not.toContain('claude plugin install');
  });

  test.concurrent('a flag answers it, and a plugin Claude Code has is never taken for Codex’s', async () => {
    const made = both();
    plugins(made, [{ home: '*', root: pluginFolder(made, 'cache', { packages: true }), scope: 'user' }]);
    const run = await guide(made, ['--list', '--name', 'Ada', '--marketplace', '--host', 'codex']);
    expect(run.out).not.toContain('Which app');
    expect(run.out).toContain('not installed in Codex');
  });
});

describe('a plugin Codex has and can’t load', () => {
  test.concurrent('is fetched before anything is read from it', async () => {
    const made = codexMac();
    folderOf(made);
    codexPlugins(made, [{ market: 'agentlayer', source: PUBLISHED }]);
    const { out } = await guide(made, ['--list', '--name', 'Ada', '--marketplace']);
    expect(out).toContain('but not fetched yet');
    expect(out).toContain('codex plugin add agentlayer@agentlayer');
    expect(out).not.toContain('codex-connect.ts');
  });

  test.concurrent('in a version too old to connect an agent, is brought up to date first', async () => {
    const made = codexMac();
    folderOf(made);
    codexPlugins(made, [{ market: 'agentlayer', source: PUBLISHED }]);
    codexFetched(made, '1.8.1', 'agentlayer', false);
    const { out } = await guide(made, ['--list', '--name', 'Ada', '--marketplace']);
    expect(out).toContain('but 1.8.1 is too old');
    expect(out).toContain('codex plugin marketplace upgrade agentlayer');
    expect(out).not.toContain('codex-connect.ts');
  });

  test.concurrent('turned off and from elsewhere, is replaced, never turned on', async () => {
    const made = codexMac();
    folderOf(made);
    codexPlugins(made, [{ market: 'acme', source: 'https://github.com/acme/plugins.git', enabled: false }]);
    const { out } = await guide(made, ['--list', '--name', 'Ada', '--marketplace']);
    expect(out).toContain('codex plugin remove agentlayer@acme');
    expect(out).not.toContain('codex plugin add agentlayer@acme');
  });
});

describe('agents already here', () => {
  test.concurrent('keep their app and their copy, whatever a flag says', async () => {
    const made = machine();
    everything(made);
    withCodex(made);
    codexPlugins(made, [MARKET]);
    wired(agentHome(made, 'Ada'), codexCopy(made, '1.9.0'));
    plugins(made, [{ home: agentHome(made, 'Oppi'), root: pluginFolder(made, 'cache', { packages: true }) }]);
    const [ada, oppi] = await Promise.all([
      guide(made, ['--check', '--name', 'Ada']),
      guide(made, ['--check', '--name', 'Oppi', '--host', 'codex'])
    ]);
    expect(ada.out).toContain('✓ Codex · 0.180.0');
    expect(ada.out, 'its own upgrade moves it').not.toContain('still 1.9.0');
    expect(ada.code).toBe(0);
    expect(oppi.out).toContain('✓ Claude Code');
    expect(oppi.out).not.toContain('Codex connection');
    expect(oppi.code).toBe(0);
  });

  test.concurrent('on Codex aren’t held up by what Claude Code’s settings pin', async () => {
    const made = codexMac();
    codexPlugins(made, [MARKET]);
    wired(agentHome(made, 'Ada'), codexCopy(made, '2.0.0'));
    mkdirSync(join(made.home, '.claude'), { recursive: true });
    writeFileSync(join(made.home, '.claude', 'settings.json'), '{ "env": { "AGENT_HOME": "/other" } }');
    expect((await guide(made, ['--check'])).code).toBe(0);
  });

  test.concurrent('one whose sessions open in Codex is Codex’s, though Claude Code has the plugin for every folder', async () => {
    const made = machine();
    everything(made);
    withCodex(made);
    const ada = agentHome(made, 'Ada');
    plugins(made, [{ home: '*', root: pluginFolder(made, 'cache', { packages: true }), scope: 'user' }]);
    codexPlugins(made, [MARKET]);
    wired(ada, codexCopy(made, '1.9.0'));
    expect((await guide(made, ['--check'])).out, 'nothing saved').toMatch(/Ada +│ .*│ claude/);
    mkdirSync(join(ada, '.state', 'ledger'));
    writeFileSync(join(ada, '.state', 'ledger', 'host.json'), '{ "sessions": "codex" }');
    const run = await guide(made, ['--check']);
    expect(run.out).toMatch(/Ada +│ [^│]+│ 1\.9\.0 +│ login +│ codex/);
    expect(run.out, 'its own upgrade brings the newer version').toContain('Codex has 2.0.0 and Ada runs 1.9.0');
    expect(run.code).toBe(0);
  });

  test.concurrent('one with its hooks and no tools isn’t connected', async () => {
    const made = codexMac();
    const ada = agentHome(made, 'Ada');
    codexPlugins(made, [MARKET]);
    wired(ada, codexCopy(made, '2.0.0'));
    writeFileSync(join(ada, '.codex', 'config.toml'), '');
    const run = await guide(made, ['--check']);
    expect(run.out).toContain('only partly connected');
    expect(run.code).toBe(1);
  });

  test.concurrent(
    'one that runs in Codex is checked there, and starts on its own account when it has one',
    async () => {
      const made = codexMac();
      const ada = agentHome(made, 'Ada');
      codexPlugins(made, [MARKET]);
      wired(ada, codexCopy(made, '2.0.0'));
      const shared = await guide(made, ['--check']);
      expect(shared.out).toMatch(/Ada +│ ~\/Documents\/Agents\/Ada +│ 2\.0\.0 +│ login +│ codex/);
      expect(shared.out).not.toContain('Claude Code');
      expect(shared.code).toBe(0);
      const account = join(made.home, '.local', 'state', 'agentlayer', 'Documents-Agents-Ada.codex');
      mkdirSync(account, { recursive: true });
      writeFileSync(join(account, 'agent-home'), `${realpathSync(ada)}\n`);
      expect((await guide(made, ['--check'])).out).toMatch(/own account +│ agent --codex/);
      expect(changingCalls(shared)).toEqual([]);
    }
  );

  test.concurrent('each is asked only for the app it runs in', async () => {
    const made = machine();
    everything(made);
    withCodex(made);
    const clone = pluginFolder(made, 'clone', { clone: true, packages: true });
    plugins(made, [{ home: agentHome(made, 'Oppi'), root: clone, source: 'agentlayer-dev' }]);
    wired(agentHome(made, 'Ada'), codexCopy(made, '2.0.0'));
    codexPlugins(made, [MARKET]);
    const run = await guide(made, ['--check']);
    expect(run.out).toContain('✓ Claude Code');
    expect(run.out).toContain('✓ Codex');
    expect(run.out).toMatch(/Ada .*│ codex/);
    expect(run.out).toMatch(/Oppi .*│ claude/);
  });

  test.concurrent('one connected to another copy is shown how to connect again', async () => {
    const made = codexMac();
    wired(agentHome(made, 'Ada'), '/gone/plugin');
    codexPlugins(made, [MARKET]);
    codexCopy(made, '2.0.0');
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('only partly connected, or to another copy of the plugin');
    expect(run.out).toContain('codex-connect.ts --home ~/Documents/Agents/Ada');
  });
});

describe('what the guide refuses for Codex', () => {
  test.concurrent('an app it doesn’t set up, a team’s plugin, and a Codex that is too old', async () => {
    expect((await guide(codexMac(), ['--host', 'cursor'])).code).toBe(2);
    const team = await guide(codexMac(), ['--host', 'codex', '--team', 'acme', '--marketplace', 'acme/plugins']);
    expect(team.code).toBe(2);
    expect(team.out).toContain('Claude Code for now');
    const settled = await guide(codexMac(), ['--list', '--name', 'Ada', '--team', 'acme', '--marketplace', 'acme/plugins']);
    expect(settled.out).toContain('✓ Runs in · Claude Code');
    const made = codexMac();
    folderOf(made);
    const old = await guide(made, ['--list', '--name', 'Ada', '--marketplace'], '', { STUB_CODEX: '0.150.0' });
    expect(old.out).toContain('0.150.0 is older than 0.175.0');
    expect(old.out).toContain('codex update');
  });
});

test('the Windows guide reads the same from Codex’s config, with the real Bun', () => {
  const made = machine();
  codexPlugins(made, [{ market: 'acme', source: '/code/acme', enabled: false, version: '1.9.0' }, { ...MARKET, version: '1.9.0' }]);
  mkdirSync(join(made.home, '.codex', 'plugins', 'cache', 'agentlayer', 'agentlayer', '1.10.0'));
  const guideFile = readFileSync(resolve(import.meta.dir, '..', '..', 'install', 'windows', 'codex.ps1'), 'utf-8');
  const script = /\$script = @'\n([\s\S]*?)\n'@/.exec(guideFile)?.[1] ?? '';
  const { stdout } = spawnSync(process.execPath, ['-e', script, join(made.home, '.codex'), 'agentlayer'], { encoding: 'utf-8' });
  expect(JSON.parse(stdout)).toMatchObject({
    market: 'agentlayer',
    enabled: true,
    source: PUBLISHED,
    version: '1.10.0',
    clone: '',
    cache: join(made.home, '.codex', 'plugins', 'cache', 'agentlayer', 'agentlayer', '1.10.0'),
    extra: [],
    markets: [{ name: 'acme' }, { name: 'agentlayer' }]
  });
});
