import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIN_CMUX } from '@/workstations/adapters/cmux/app';
import { WORKSTATIONS } from '@/workstations/registry';
import { NAME_RE } from '@/shared/agent-name';
import { BANNER_LINES, DEFAULT_AGENT_COLORS, DEFAULT_AGENT_NAME } from '@/shared/persona';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { secretsReadBlocked } from '@/shared/sandbox-probe';
import { HOST_FLOORS } from '@/upgrade/hosts';
import {
  LINUX_GUIDE,
  ROOT,
  agentHome,
  app,
  EDITOR_DEFAULTS,
  bun,
  changingCalls,
  defaultApps,
  cleanUp,
  everything,
  fnm,
  frontDoor,
  guide,
  machine,
  pluginFolder,
  plugins,
  stub
} from './harness';

afterAll(cleanUp);
// Each guide run spawns a few dozen stub processes, and the runs share the machine.
setDefaultTimeout(30_000);

const LOADER = readFileSync(join(ROOT, 'install', 'lib.sh'), 'utf-8');
const MODULES = /^AL_LIB_MODULES=\(([^)]*)\)$/m.exec(LOADER)?.[1]?.split(' ') ?? [];
const MODULE_FILES = MODULES.map((name) => `install/lib/${name}.sh`);
// The guides' shared code, every part the loader sources.
const LIB = MODULE_FILES.map((file) => readFileSync(join(ROOT, file), 'utf-8')).join('\n');
const WINDOWS_LOADER = readFileSync(join(ROOT, 'install', 'windows.ps1'), 'utf-8');
const WINDOWS_MODULES =
  /^\$Script:GuideModules = @\(([^)]*)\)$/m
    .exec(WINDOWS_LOADER)?.[1]
    ?.split(',')
    .map((name) => name.trim().replace(/'/g, '')) ?? [];
const WINDOWS_FILES = WINDOWS_MODULES.map((name) => `install/windows/${name}.ps1`);
// The Windows guide whole: the loader and every part it dot-sources.
const WINDOWS = [WINDOWS_LOADER, ...WINDOWS_FILES.map((file) => readFileSync(join(ROOT, file), 'utf-8'))].join('\n');

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A question's numbered option, its detail column lined up after the label, and nothing after the detail.
const option = (number: number, label: string, detail = ''): RegExp =>
  new RegExp(`│  ${number}  ${literal(label)}${detail ? ` +${literal(detail)}` : ''}$`, 'm');

const setUpMac = () => {
  const made = machine();
  everything(made);
  const clone = pluginFolder(made, 'clone', { clone: true, packages: true });
  const oppi = agentHome(made, 'Oppi');
  plugins(made, [{ home: oppi, root: clone, source: 'agentlayer-dev' }]);
  return { made, clone, oppi };
};

describe('a set-up Mac', () => {
  test.concurrent('a full run is all ticks, asks nothing, changes nothing, and ends with the agents table and a start command', async () => {
    const { made } = setUpMac();
    const run = await guide(made, []);

    expect(run.code).toBe(0);
    expect(run.out).not.toContain('○');
    expect(run.out).not.toContain('[Enter] check');
    expect(run.out).not.toContain('✓ Path');
    expect(run.out).not.toContain('✓ Plugin for');
    expect(run.out).not.toContain('✓ Packages');
    expect(run.out).toContain('Your agents');
    expect(run.out).toMatch(/│ Agent +│ Folder +│ Plugin +│ Billing +│ Start +│/);
    expect(run.out).toMatch(/│ Oppi +│ ~\/Documents\/Agents\/Oppi +│ installed \(dev\) +│ login +│ claude +│/);
    expect(run.out.indexOf('✓ cmux settings')).toBeLessThan(run.out.indexOf('Your agents'));
    expect(run.out).toContain('All set.');
    expect(run.out).toContain('cd ~/Documents/Agents/Oppi && claude');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('the table shows the plugin’s version, and a home behind it gets the upgrade line', async () => {
    const { made, clone, oppi } = setUpMac();
    writeFileSync(join(clone, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'agentlayer', version: '1.2.9' }));
    writeFileSync(join(oppi, '.state', 'version.json'), JSON.stringify({ plugin: 'agentlayer', templateVersion: '1.2.8' }));
    const run = await guide(made, []);
    expect(run.out).toMatch(/│ Oppi +│ \S+ +│ 1\.2\.9 \(dev\) +│/);
    expect(run.out).toContain("Oppi's home is set up for 1.2.8 and its plugin is 1.2.9: start Oppi and");
    expect(run.out).toContain('/agentlayer:upgrade');
  });

  test.concurrent('a home on the plugin’s own version gets no upgrade line', async () => {
    const { made, clone, oppi } = setUpMac();
    writeFileSync(join(clone, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'agentlayer', version: '1.2.9' }));
    writeFileSync(join(oppi, '.state', 'version.json'), JSON.stringify({ plugin: 'agentlayer', templateVersion: '1.2.9' }));
    expect((await guide(made, [])).out).not.toContain('/agentlayer:upgrade');
  });

  test.concurrent('an agent with its plugin turned off gets the fix card, and the table says so', async () => {
    const { made, clone, oppi } = setUpMac();
    plugins(made, [{ home: oppi, root: clone, source: 'agentlayer-dev', enabled: false }]);
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('── Plugin for Oppi');
    expect(run.out).toContain('plugin enable agentlayer@agentlayer-dev');
    expect(run.out).toMatch(/│ Oppi +│ \S+ +│ turned off +│/);
    expect(run.code).toBe(1);
  });

  test.concurrent('--check lists the agents too', async () => {
    const { made } = setUpMac();
    const run = await guide(made, ['--check']);
    expect(run.out).toMatch(/│ Oppi +│/);
    expect(run.out).not.toContain('✓ Plugin for');
  });

  test.concurrent('--check says everything is set up and exits 0', async () => {
    const { made } = setUpMac();
    const run = await guide(made, ['--check']);
    expect(run.code).toBe(0);
    expect(run.out).toContain("Everything's set up.");
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('two homes on one clone check its packages once', async () => {
    const made = machine();
    everything(made);
    const clone = pluginFolder(made, 'clone', { clone: true });
    const oppi = agentHome(made, 'Oppi');
    const nova = agentHome(made, 'Nova');
    plugins(made, [
      { home: oppi, root: clone, source: 'agentlayer-dev' },
      { home: nova, root: clone, source: 'agentlayer-dev' }
    ]);
    const run = await guide(made, ['--list']);
    expect(run.out.match(/── Packages/g)?.length).toBe(1);
    expect(run.out).toMatch(/│ Nova +│ \S+ +│ no packages +│/);
    expect(run.out).toMatch(/│ Oppi +│ \S+ +│ no packages +│/);
    expect(run.out).toContain('1 required step(s) left');
    expect(run.code).toBe(1);
  });

  test.concurrent('a second agent with no plugin is shown the dev install the first agent’s path reads', async () => {
    const { made, clone, oppi } = setUpMac();
    agentHome(made, 'Nova');
    plugins(made, [{ home: oppi, root: clone, source: 'agentlayer-dev' }]);
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('plugin install agentlayer@agentlayer-dev -s local');
  });

  test.concurrent('a home on the marketplace sets the path, and nothing about a clone comes up', async () => {
    const made = machine();
    everything(made);
    const cache = pluginFolder(made, 'cache', { packages: true });
    plugins(made, [{ home: agentHome(made, 'Oppi'), root: cache }]);
    const run = await guide(made, []);
    expect(run.out).toMatch(/│ Oppi +│ \S+ +│ installed +│/);
    expect(run.out).not.toContain('(dev)');
    expect(run.out).not.toContain('Your clone');
    expect(run.out).not.toContain('VS Code');
  });

  test.concurrent('a Walle-style home from another plugin is left out of the list', async () => {
    const { made } = setUpMac();
    agentHome(made, 'Other', 'acme-agent');
    expect((await guide(made, [])).out).not.toContain('Other');
  });
});

const bareMac = () => {
  const made = machine();
  ['node', 'bun', 'claude'].forEach((name) => rmSync(join(made.bin, name)));
  return made;
};

describe('a bare Mac', () => {
  test.concurrent('without a terminal, the checklist shows every missing step and its link or command', async () => {
    const run = await guide(bareMac(), ['--list']);
    expect(run.code).toBe(1);
    expect(run.out).toContain('https://coteditor.com');
    expect(run.out).toContain('https://github.com/MarkEdit-app/MarkEdit');
    expect(run.out).toContain('https://brew.sh');
    expect(run.out).toContain('xcode-select --install');
    expect(run.out).toContain('https://bun.sh');
    expect(run.out).toContain('https://code.claude.com/docs/en/setup');
    expect(run.out).toContain('required step(s) left');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('the guide waits on a required step and quits cleanly, having changed nothing', async () => {
    // 1 picks "set up an agent", then "use the agent"; s skips CotEditor, MarkEdit and Homebrew; the keys run out at the Command Line Tools.
    const run = await guide(bareMac(), [], '11sss');
    expect(run.code).toBe(0);
    expect(run.out).toContain('Command Line Tools');
    expect(run.out).toContain('xcode-select --install');
    expect(run.out).toContain('Stopped here.');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('a required step can’t be skipped', async () => {
    const run = await guide(bareMac(), [], '11ssss');
    expect(run.out).toContain('This one is required');
  });

  test.concurrent('--check counts what is left and exits 1', async () => {
    const run = await guide(bareMac(), ['--check']);
    expect(run.code).toBe(1);
    expect(run.out).toContain('○ Command Line Tools');
  });
});

describe('tools', () => {
  test.concurrent('a Claude Code below the floor shows both versions and the update command', async () => {
    const { made } = setUpMac();
    const run = await guide(made, ['--list'], '', { STUB_CLAUDE: '2.1.300' });
    expect(run.out).toContain('2.1.300 is older than 2.1.354');
    expect(run.out).toContain('claude update');
  });

  test.concurrent('a tool an installer put outside PATH is found, and later commands use its full path', async () => {
    const made = machine();
    everything(made);
    rmSync(join(made.bin, 'bun'));
    bun(made, made.toolDirs);
    mkdirSync(join(made.home, 'Documents', 'Agents', 'Ada'), { recursive: true });
    const cache = pluginFolder(made, 'cache');
    plugins(made, [{ home: join(made.home, 'Documents', 'Agents', 'Ada'), root: cache }]);
    const run = await guide(made, ['--list', '--name', 'Ada', '--marketplace']);
    expect(run.out).toContain('✓ Bun');
    expect(run.out).toContain(`${join(made.toolDirs, 'bun')} install`);
  });

  test.concurrent('t opens the user’s shell, and the step passes as soon as it exits', async () => {
    const { made } = setUpMac();
    rmSync(join(made.bin, 'bun'));
    const spare = join(made.base, 'spare');
    bun(made, spare);
    const run = await guide(made, [], '11t', { STUB_SHELL_DOES: `cp "${join(spare, 'bun')}" "${join(made.bin, 'bun')}"` });
    expect(run.out).toContain('Your shell, here.');
    expect(run.out).toContain('✓ Done · 1.4.4');
    expect(run.code).toBe(0);
    expect(changingCalls(run)).toEqual(['changed bin/bun']);
  });

  test.concurrent('a Mac without MarkEdit lists it as recommended, and nothing waits on it', async () => {
    const { made } = setUpMac();
    rmSync(join(made.apps, 'MarkEdit.app'), { recursive: true });
    const run = await guide(made, ['--check']);
    expect(run.code).toBe(0);
    expect(run.out).toContain('○ MarkEdit');
  });

  test.concurrent('editors that are not yet the default for their files are listed with Finder’s Change All', async () => {
    const { made } = setUpMac();
    defaultApps(made, { 'public.json': 'com.coteditor.coteditor' });
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('not set for .txt, .md');
    expect(run.out).toContain('.txt → CotEditor');
    expect(run.out).toContain('.md → MarkEdit');
    expect(run.out).not.toContain('.json → CotEditor');
    expect(run.out).toContain('Change All');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('a default set by Finder passes whatever the bundle id’s case', async () => {
    const { made } = setUpMac();
    defaultApps(made, { ...EDITOR_DEFAULTS, 'public.plain-text': 'com.coteditor.CotEditor' });
    expect((await guide(made, ['--list'])).out).toContain('✓ Default apps');
  });

  test.concurrent('only the installed editors are asked about, and none means no step', async () => {
    const { made } = setUpMac();
    rmSync(join(made.apps, 'MarkEdit.app'), { recursive: true });
    defaultApps(made, {});
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('not set for .txt, .json');
    expect(run.out).not.toContain('.md → MarkEdit');
    rmSync(join(made.apps, 'CotEditor.app'), { recursive: true });
    expect((await guide(made, ['--list'])).out).not.toContain('Default apps');
  });

  test.concurrent('without Homebrew, the tools it brings point at it instead of a brew command', async () => {
    const { made } = setUpMac();
    ['brew', 'pdftoppm'].forEach((name) => rmSync(join(made.bin, name)));
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('This one comes through Homebrew');
    expect(run.out).not.toContain('brew install poppler');
  });
});

describe('Node.js', () => {
  const withFnm = () => {
    const { made } = setUpMac();
    rmSync(join(made.bin, 'node'));
    fnm(made);
    return made;
  };

  test.concurrent('comes right before Bun, and without fnm links to fnm’s own page', async () => {
    const { made } = setUpMac();
    rmSync(join(made.bin, 'node'));
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('the macOS install on its page');
    expect(run.out).toContain('https://github.com/Schniz/fnm');
    expect(run.out.indexOf('Node.js')).toBeLessThan(run.out.indexOf('✓ Bun'));
    expect(run.out).toContain('required step(s) left');
  });

  test.concurrent('with fnm but no Node, shows the LTS install', async () => {
    const run = await guide(withFnm(), ['--list']);
    expect(run.out).toContain('fnm has no Node yet');
    expect(run.out).toContain('fnm install --lts');
  });

  test.concurrent('fnm’s default Node passes before this guide’s PATH has it, and changes nothing', async () => {
    const run = await guide(withFnm(), ['--list'], '', { STUB_FNM_NODE: '24.11.1' });
    expect(run.out).toContain('✓ Node.js · 24.11.1 through fnm');
    expect(changingCalls(run)).toEqual([]);
  });
});

describe('cmux', () => {
  test.concurrent('choosing cmux on a Mac without it starts with Ghostty', async () => {
    const { made } = setUpMac();
    ['Ghostty', 'cmux'].forEach((name) => rmSync(join(made.apps, `${name}.app`), { recursive: true }));
    const run = await guide(made, [], '12');
    expect(run.out).toContain('✓ Workspace · cmux');
    expect(run.out).not.toContain('recommended\n  2');
    expect(run.out).toContain('https://ghostty.org');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('an old cmux points at its own update', async () => {
    const { made } = setUpMac();
    app(made, 'cmux', '0.60.0');
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('0.60.0 is older than 0.65.2');
    expect(run.out).toContain('Check for Updates');
  });

  test.concurrent('any cmux from the floor up is taken, 2.0 included', async () => {
    const { made } = setUpMac();
    app(made, 'cmux', '2.0.0');
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('✓ cmux');
    expect(run.out).not.toContain('custom sidebars');
  });

  test.concurrent('with no workstation on the Mac, the default is none, and nothing is recommended', async () => {
    const { made } = setUpMac();
    rmSync(join(made.apps, 'cmux.app'), { recursive: true });
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('✓ Workspace · none for now');
    expect(run.out).not.toContain('Ghostty settings');
  });

  test.concurrent('an unknown workstation is refused by name', async () => {
    const { made } = setUpMac();
    const run = await guide(made, ['--list', '--workstation=rex']);
    expect(run.code).toBe(2);
    expect(run.out).toContain('--workstation takes one of: cmux, none.');
  });

  test.concurrent('cmux in ~/Applications is asked to move, since the sidebar looks in /Applications', async () => {
    const { made } = setUpMac();
    rmSync(join(made.apps, 'cmux.app'), { recursive: true });
    app(made, 'cmux', '0.65.2', made.userApps);
    expect((await guide(made, ['--list'])).out).toContain('Move cmux.app into');
  });

  test.concurrent('declining a workstation makes Obsidian the recommended way to read the brain', async () => {
    const { made } = setUpMac();
    rmSync(join(made.apps, 'Obsidian.app'), { recursive: true });
    const run = await guide(made, ['--list', '--workstation=none']);
    expect(run.out).toContain('✓ Workspace · none for now');
    expect(run.out).toContain('Obsidian');
    expect(run.out).toContain('recommended');
    expect(run.out).not.toContain('Ghostty settings');
  });

  test.concurrent('missing settings are shown with what to paste and the command, never applied', async () => {
    const { made } = setUpMac();
    writeFileSync(
      made.settings,
      JSON.stringify({ status: 'missing', summary: '3 of 5 set', missing: ['scrollback-limit'], report: ['Missing: scrollback-limit.'], command: 'pbpaste >> ~/.config/ghostty/config', paste: 'scrollback-limit = 25000000\n' })
    );
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('Missing: scrollback-limit.');
    expect(run.out).toContain('pbpaste >> ~/.config/ghostty/config');
    expect(changingCalls(run)).toEqual([]);
  });
});

describe('what the guide reads back', () => {
  test.concurrent('a write by any program, not only a stub, is caught', async () => {
    const { made } = setUpMac();
    const script = join(made.base, 'writes.sh');
    writeFileSync(script, `source ${join(ROOT, 'install', 'lib.sh')}\ntouch "$HOME/sneaky"\n`);
    const run = await guide(made, [], '', {}, script);
    expect(changingCalls(run)).toContain('changed home/sneaky');
  });

  test.concurrent('an AGENT_HOME pinned to another folder stops the guide for an existing home', async () => {
    const { made, oppi } = setUpMac();
    const elsewhere = agentHome(made, 'Elsewhere', 'acme-agent');
    const pinned = await guide(made, [], '', { AGENT_HOME: elsewhere });
    expect(pinned.code).toBe(1);
    expect(pinned.out).toContain('Remove the pin');
    const atHome = await guide(made, [], '', { AGENT_HOME: oppi });
    expect(atHome.code).toBe(0);
  });

  test.concurrent('a plugin that is installed but turned off gets the command to turn it on', async () => {
    const { made, clone, oppi } = setUpMac();
    plugins(made, [{ home: oppi, root: clone, source: 'agentlayer-dev', enabled: false }]);
    const run = await guide(made, ['--list']);
    expect(run.code).toBe(1);
    expect(run.out).toContain('but turned off');
    expect(run.out).toContain('claude plugin enable agentlayer@agentlayer-dev -s local');
  });

  test.concurrent('a browser folder without Playwright’s completion marker is an unfinished install', async () => {
    const { made, clone } = setUpMac();
    rmSync(join(clone, 'node_modules', 'playwright-core', '.local-browsers', 'chromium-1223', 'INSTALLATION_COMPLETE'));
    const run = await guide(made, ['--list']);
    expect(run.code).toBe(1);
    expect(run.out).toContain(`cd ${clone} && bun install`);
  });

  test.concurrent('picking the dev path for a home on the marketplace copy shows how to switch', async () => {
    const made = machine();
    everything(made);
    const cache = pluginFolder(made, 'cache', { packages: true });
    const clone = pluginFolder(made, 'clone', { clone: true });
    const oppi = agentHome(made, 'Oppi');
    plugins(made, [{ home: oppi, root: cache }]);
    const run = await guide(made, ['--list', '--name', 'Oppi', '--dev', clone]);
    expect(run.code).toBe(1);
    expect(run.out).toContain('not your clone');
    expect(run.out).toContain('plugin uninstall agentlayer@agentlayer -s local');
    expect(run.out).toContain('plugin install agentlayer@agentlayer-dev -s local');
  });

  test.concurrent('a settings file that can’t be read is explained, with no empty box to copy', async () => {
    const { made } = setUpMac();
    writeFileSync(made.settings, JSON.stringify({ status: 'broken', summary: "the file can't be read", missing: [], report: ["cmux.json isn't valid JSON."], command: '', paste: '' }));
    const run = await guide(made, ['--list']);
    expect(run.out).toContain("isn't valid JSON");
    expect(run.out).not.toContain('c copies what to paste');
  });

  test.concurrent('a folder with a quote in its name is shown so a pasted command keeps it literal', async () => {
    const made = machine();
    everything(made);
    const odd = join(made.base, "O'Brien agent");
    const run = await guide(made, ['--list', '--home', odd, '--marketplace']);
    expect(run.out).toContain(`mkdir -p '${made.base}/O'\\''Brien agent'`);
  });
});

describe('round 2 fixes', () => {
  test.concurrent('a step the user moved to another unfinished state is redrawn with its new command', async () => {
    const { made } = setUpMac();
    const create = { status: 'create', summary: 'none yet', missing: ['font-size'], report: ['No settings file yet.'], command: 'mkdir -p ~/.config/ghostty && pbpaste > ~/.config/ghostty/config', paste: 'font-size = 14' };
    const missing = { ...create, status: 'missing', report: ['Missing: scrollback-limit.'], command: 'pbpaste >> ~/.config/ghostty/config' };
    writeFileSync(made.settings, JSON.stringify(create));
    const next = join(made.base, 'next.json');
    writeFileSync(next, JSON.stringify(missing));
    const run = await guide(made, [], '1t', { STUB_SHELL_DOES: `cp "${next}" "${made.settings}"` });
    const afterRecheck = run.out.slice(run.out.indexOf('Not yet'));
    expect(afterRecheck).toContain('pbpaste >> ~/.config/ghostty/config');
    expect(afterRecheck).not.toContain('pbpaste > ~/.config/ghostty/config');
  });

  test.concurrent('a copy every folder shares is switched off for this folder, not uninstalled', async () => {
    const made = machine();
    everything(made);
    const cache = pluginFolder(made, 'cache', { packages: true });
    const clone = pluginFolder(made, 'clone', { clone: true });
    const oppi = agentHome(made, 'Oppi');
    plugins(made, [{ home: oppi, root: cache, scope: 'user' }]);
    const run = await guide(made, ['--list', '--name', 'Oppi', '--dev', clone]);
    expect(run.out).toContain('plugin disable agentlayer@agentlayer -s local');
    expect(run.out).not.toContain('plugin uninstall');
  });

  test.concurrent('the start line names Claude Code by its full path when the shell won’t find it', async () => {
    const { made } = setUpMac();
    mkdirSync(made.toolDirs, { recursive: true });
    copyFileSync(join(made.bin, 'claude'), join(made.toolDirs, 'claude'));
    rmSync(join(made.bin, 'claude'));
    const run = await guide(made, []);
    expect(run.out).toContain(`cd ~/Documents/Agents/Oppi && ${join(made.toolDirs, 'claude')}`);
  });

  test.concurrent('a folder name outside the name rule isn’t passed to setup, which asks instead', async () => {
    const made = machine();
    everything(made);
    const odd = join(made.base, 'Agent$USER');
    mkdirSync(odd, { recursive: true });
    const cache = pluginFolder(made, 'cache', { packages: true });
    plugins(made, [{ home: odd, root: cache }]);
    const run = await guide(made, ['--home', odd, '--marketplace']);
    expect(run.out).toContain('claude "/agentlayer:init"');
    expect(run.out).not.toContain('name=Agent');
  });

  // The sandbox this suite may run in hides .state/secrets from reads and refuses to delete it.
  test.skipIf(secretsReadBlocked())('a home with its own Claude subscription starts with agent, the others with claude', async () => {
    const { made, clone, oppi } = setUpMac();
    const nova = agentHome(made, 'Nova');
    plugins(made, [
      { home: oppi, root: clone, source: 'agentlayer-dev' },
      { home: nova, root: clone, source: 'agentlayer-dev' }
    ]);
    mkdirSync(join(oppi, '.state', 'secrets'), { recursive: true });
    writeFileSync(join(oppi, '.state', 'secrets', '.env.claude.json'), '{}');
    const run = await guide(made, []);
    expect(run.out).toMatch(/│ Oppi +│ \S+ +│ [^│]+│ token +│ agent +│/);
    expect(run.out).toMatch(/│ Nova +│ \S+ +│ [^│]+│ login +│ claude +│/);
    expect(run.out).toContain('cd ~/Documents/Agents/Nova && claude');
    expect(changingCalls(run)).toEqual([]);
  });

  test.skipIf(secretsReadBlocked())('a home with its own subscription makes agent the recommended button launcher', async () => {
    const { made, oppi } = setUpMac();
    mkdirSync(join(oppi, '.state', 'secrets'), { recursive: true });
    writeFileSync(join(oppi, '.state', 'secrets', '.env.claude.json'), '{}');
    const run = await guide(made, []);
    expect(run.calls.filter((call) => call.includes('cmux settings')).every((call) => call.includes('--launcher=agent'))).toBe(true);
  });

  test.skipIf(secretsReadBlocked())('an agent with its own Claude account gets the agent command until the profile has it', async () => {
    const { made, clone, oppi } = setUpMac();
    mkdirSync(join(clone, 'templates', 'shell'), { recursive: true });
    copyFileSync(join(PLUGIN_SOURCE_ROOT, 'templates', 'shell', 'agent.sh'), join(clone, 'templates', 'shell', 'agent.sh'));
    const before = await guide(made, []);
    expect(before.out).not.toContain('The agent command');
    mkdirSync(join(oppi, '.state', 'secrets'), { recursive: true });
    writeFileSync(join(oppi, '.state', 'secrets', '.env.claude.json'), '{}');
    writeFileSync(join(made.home, '.bashrc'), 'agent() {\n  local s=$PWD/.state/secrets/.env.claude.json\n}\n');
    const older = await guide(made, []);
    expect(older.out).toContain('Delete the older agent()');
    expect(older.out).toMatch(/cat \S+\/templates\/shell\/agent\.sh >> ~\/\.bashrc/);
    copyFileSync(join(clone, 'templates', 'shell', 'agent.sh'), join(made.home, '.bashrc'));
    const added = await guide(made, []);
    expect(added.out).toContain('✓ The agent command');
    expect(changingCalls(added)).toEqual([]);
  });

  test.concurrent('without one, the button stays on claude', async () => {
    const { made } = setUpMac();
    const run = await guide(made, []);
    const settings = run.calls.filter((call) => call.includes('cmux settings'));
    expect(settings).toHaveLength(2);
    expect(settings.every((call) => call.includes('--launcher=claude'))).toBe(true);
  });

  test.concurrent('a ~ pin at this agent’s own folder is accepted', async () => {
    const { made } = setUpMac();
    const run = await guide(made, [], '', { AGENT_HOME: '~/Documents/Agents/Oppi' });
    expect(run.code).toBe(0);
  });

  test.concurrent('an unfinished headless shell is an unfinished install', async () => {
    const { made, clone } = setUpMac();
    rmSync(join(clone, 'node_modules', 'playwright-core', '.local-browsers', 'chromium_headless_shell-1223', 'INSTALLATION_COMPLETE'));
    const run = await guide(made, ['--list']);
    expect(run.code).toBe(1);
    expect(run.out).toContain(`cd ${clone} && bun install`);
  });

  test.concurrent('a permission change is caught too', async () => {
    const { made } = setUpMac();
    const target = join(made.home, 'mode-target');
    writeFileSync(target, 'x', { mode: 0o600 });
    const script = join(made.base, 'chmods.sh');
    writeFileSync(script, `source ${join(ROOT, 'install', 'lib.sh')}\nchmod 644 "${target}"\n`);
    const run = await guide(made, [], '', {}, script);
    expect(changingCalls(run)).toContain('changed home/mode-target');
  });

  test.concurrent('a write to the temp folder is caught too', async () => {
    const { made } = setUpMac();
    const script = join(made.base, 'writes.sh');
    writeFileSync(script, `source ${join(ROOT, 'install', 'lib.sh')}\ntouch "$TMPDIR/sneaky"\n`);
    const run = await guide(made, [], '', {}, script);
    expect(changingCalls(run)).toContain('changed tmp/sneaky');
  });
});

describe('a new agent', () => {
  test.concurrent('beside an existing home, only the new folder’s steps come up', async () => {
    const { made } = setUpMac();
    const run = await guide(made, ['--list', '--name', 'Ada']);
    expect(run.out).toContain('mkdir -p ~/Documents/Agents/Ada');
    expect(run.out).not.toContain('Plugin for Oppi');
    expect(run.code).toBe(1);
  });

  test.concurrent('stopped after the plugin install, the next step is the packages', async () => {
    const { made, clone } = setUpMac();
    const ada = join(made.home, 'Documents', 'Agents', 'Ada');
    mkdirSync(ada, { recursive: true });
    const cache = pluginFolder(made, 'cache');
    plugins(made, [{ home: ada, root: cache }]);
    const run = await guide(made, ['--list', '--name', 'Ada', '--marketplace']);
    expect(run.out).toContain('✓ Plugin for Ada · from the agentlayer marketplace');
    expect(run.out).toContain(`cd ${cache} && bun install`);
    expect(run.out).not.toContain(clone);
  });

  test.concurrent('a ready folder ends with setup’s command, with the name passed on', async () => {
    const { made } = setUpMac();
    const ada = join(made.home, 'Documents', 'Agents', 'Ada');
    mkdirSync(ada, { recursive: true });
    const cache = pluginFolder(made, 'cache', { packages: true });
    plugins(made, [{ home: ada, root: cache }]);
    const run = await guide(made, ['--name', 'Ada', '--marketplace']);
    expect(run.code).toBe(0);
    expect(run.out).toContain('cd ~/Documents/Agents/Ada && claude "/agentlayer:init name=Ada"');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('on the dev path, the clone is checked and the plugin comes from its own marketplace', async () => {
    const { made, clone } = setUpMac();
    mkdirSync(join(made.home, 'Documents', 'Agents', 'Ada'), { recursive: true });
    plugins(made, []);
    const run = await guide(made, ['--list', '--name', 'Ada', '--dev', clone]);
    expect(run.out).toContain('✓ Your clone');
    expect(run.out).toContain(`plugin marketplace add ${clone}`);
    expect(run.out).toContain('plugin install agentlayer@agentlayer-dev -s local');
    expect(run.out).toContain('✓ VS Code');
  });

  test.concurrent('a home another plugin made is pointed at its move', async () => {
    const made = machine();
    everything(made);
    const other = join(made.base, 'Other');
    mkdirSync(join(other, '.state'), { recursive: true });
    writeFileSync(join(other, '.state', 'version.json'), JSON.stringify({ plugin: 'acme-agent' }));
    const run = await guide(made, ['--list', '--home', other, '--marketplace']);
    expect(run.code).toBe(1);
    expect(run.out).toContain('move command');
  });

  test.concurrent('a folder inside a git repository is refused', async () => {
    const made = machine();
    everything(made);
    const repo = join(made.base, 'code');
    expect(spawnSync('git', ['init', '-q', repo]).status).toBe(0);
    const run = await guide(made, ['--list', '--home', join(repo, 'agent'), '--marketplace']);
    expect(run.code).toBe(1);
    expect(run.out).toContain('git repository');
  });

  test.concurrent('a name that breaks the rule is refused before anything else', async () => {
    const run = await guide(machine(), ['--name', 'Ada;x']);
    expect(run.code).toBe(2);
    expect(run.out).toContain("won't work as a name");
  });
});

// A team's plugin built on agentlayer, its dev marketplace taking agentlayer from a clone of its own unless told otherwise.
const acmeClone = (
  made: ReturnType<typeof machine>,
  dependencies: (string | { name: string; marketplace?: string })[] = [{ name: 'agentlayer', marketplace: 'agentlayer-dev' }],
  extra: { name: string }[] = []
): string =>
  pluginFolder(made, 'acme-agent', {
    clone: true,
    plugin: 'acme',
    marketplace: { name: 'acme-dev', plugins: [{ name: 'acme', dependencies }, ...extra] }
  });

// agentlayer's clone where the guide looks first.
const usualClone = (made: ReturnType<typeof machine>): string =>
  pluginFolder(made, join('home', 'Developer', 'agentlayer-agent'), { clone: true, packages: true });

const newFolder = (made: ReturnType<typeof machine>, name = 'Ada'): string => {
  const folder = join(made.home, 'Documents', 'Agents', name);
  mkdirSync(folder, { recursive: true });
  return folder;
};

describe('where a new agent’s plugin comes from', () => {
  test.concurrent('the clone question offers every clone the agents run from, a team agent’s agentlayer clone too', async () => {
    const { made, clone, oppi } = setUpMac();
    const acme = acmeClone(made);
    const nova = agentHome(made, 'Nova');
    plugins(made, [
      { home: oppi, root: clone, source: 'agentlayer-dev' },
      { home: nova, root: clone, source: 'agentlayer-dev' },
      { home: nova, root: acme, source: 'acme-dev', plugin: 'acme' }
    ]);
    const run = await guide(made, [], '22');
    expect(run.out).toContain("Where's the plugin's clone or fork?");
    expect(run.out).toMatch(option(1, acme, 'acme · used by Nova'));
    expect(run.out).toMatch(option(2, clone, 'agentlayer · used by Nova, Oppi'));
    expect(run.out).toMatch(option(3, 'Another folder'));
    expect(run.out).not.toContain('~/Developer/agentlayer-agent');
    expect(run.out.indexOf("Where's the plugin's clone or fork?")).toBeLessThan(run.out.indexOf('What should your new agent be called?'));
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('a clone in the usual folder leads, and agents on it are named there', async () => {
    const { made, oppi } = setUpMac();
    const usual = usualClone(made);
    const nova = agentHome(made, 'Nova');
    plugins(made, [
      { home: oppi, root: usual, source: 'agentlayer-dev' },
      { home: nova, root: usual, source: 'agentlayer-dev' }
    ]);
    const run = await guide(made, [], '22');
    expect(run.out).toMatch(option(1, '~/Developer/agentlayer-agent', 'agentlayer · used by Nova, Oppi'));
    expect(run.out).toMatch(option(2, 'Another folder'));
  });

  test.concurrent('the marketplace question offers AgentLayer’s, the ones agents install from, and another', async () => {
    const made = preparedMac();
    const cache = pluginFolder(made, 'cache', { packages: true });
    const acmeCache = pluginFolder(made, 'acme-cache');
    const nova = agentHome(made, 'Nova');
    newFolder(made);
    plugins(made, [
      { home: nova, root: cache, source: 'acme' },
      { home: nova, root: acmeCache, source: 'acme', plugin: 'acme' }
    ]);
    const run = await guide(made, [], '2\n2Ada\n');
    expect(run.out).toMatch(option(1, 'agentlayer', 'the AgentLayer marketplace'));
    expect(run.out).toMatch(option(2, 'acme', 'the acme marketplace · used by Nova'));
    expect(run.out).toMatch(option(3, 'Another marketplace', "your team's, or a fork's"));
    expect(run.out).toContain('cd ~/Documents/Agents/Ada && claude plugin install acme@acme -s local');
    expect(run.out).not.toContain('--marketplace');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('another marketplace takes its repository and the plugin to install', async () => {
    const { made } = setUpMac();
    newFolder(made);
    const run = await guide(made, [], '2\n2acme/acme-agent-marketplace\nacme\nAda\n');
    expect(run.out).toContain('claude plugin install acme --marketplace acme/acme-agent-marketplace -s local');
    expect(run.out).toContain('gh auth login then gh auth setup-git');
  });

  test.concurrent('another folder holding a team’s plugin is read, then agentlayer’s clone is asked for', async () => {
    const { made, clone } = setUpMac();
    const acme = acmeClone(made);
    newFolder(made);
    const run = await guide(made, [], `222${acme}\n1Ada\n`);
    expect(run.out).toContain('acme runs on a clone of agentlayer. Where\'s yours?');
    expect(run.out).toContain(`plugin marketplace add ${clone}`);
    expect(run.out).toContain(`plugin marketplace add ${acme}`);
    expect(run.out).toContain('plugin install acme@acme-dev -s local');
  });
});

describe('a team’s plugin', () => {
  test.concurrent('from a clone whose dev marketplace takes agentlayer from a clone: both clones, two marketplaces, one install', async () => {
    const { made } = setUpMac();
    const acme = acmeClone(made);
    usualClone(made);
    newFolder(made);
    plugins(made, []);
    const run = await guide(made, ['--list', '--name', 'Ada', '--dev', acme]);
    expect(run.out).toContain('✓ Your clone');
    expect(run.out).toContain('✓ Your agentlayer clone');
    expect(run.out).toContain('plugin marketplace add ~/Developer/agentlayer-agent');
    expect(run.out).toContain(`plugin marketplace add ${acme}`);
    expect(run.out).toContain('plugin install acme@acme-dev -s local');
    expect(run.out.indexOf('add ~/Developer/agentlayer-agent')).toBeLessThan(run.out.indexOf(`add ${acme}`));
  });

  test.concurrent('from a clone whose dev marketplace lists agentlayer itself: one clone, one marketplace', async () => {
    const { made } = setUpMac();
    const acme = acmeClone(made, ['agentlayer'], [{ name: 'agentlayer' }]);
    newFolder(made);
    plugins(made, []);
    const run = await guide(made, ['--list', '--name', 'Ada', '--dev', acme]);
    expect(run.out).not.toContain('agentlayer clone');
    expect(run.out.match(/plugin marketplace add/g)?.length).toBe(1);
    expect(run.out).toContain('plugin install acme@acme-dev -s local');
  });

  test.concurrent('a clone of a plugin not built on agentlayer is refused', async () => {
    const { made } = setUpMac();
    const acme = acmeClone(made, []);
    newFolder(made);
    const run = await guide(made, ['--list', '--name', 'Ada', '--dev', acme]);
    expect(run.code).toBe(1);
    expect(run.out).toContain("isn't built on agentlayer");
  });

  test.concurrent('a clone of another plugin than --team names is refused', async () => {
    const { made } = setUpMac();
    const acme = acmeClone(made);
    newFolder(made);
    const run = await guide(made, ['--list', '--name', 'Ada', '--dev', acme, '--team', 'umbrella']);
    expect(run.code).toBe(1);
    expect(run.out).toContain('is a clone of acme, not umbrella');
  });

  test.concurrent('installed from both clones, with packages of its own to install', async () => {
    const { made } = setUpMac();
    const acme = acmeClone(made);
    writeFileSync(join(acme, 'package.json'), '{}');
    const base = usualClone(made);
    const ada = newFolder(made);
    plugins(made, [
      { home: ada, root: base, source: 'agentlayer-dev' },
      { home: ada, root: acme, source: 'acme-dev', plugin: 'acme' }
    ]);
    const run = await guide(made, ['--list', '--name', 'Ada', '--dev', acme]);
    expect(run.out).toContain(`✓ Plugin for Ada · dev install from ${acme}`);
    expect(run.out).toContain('── Packages for acme');
    expect(run.out).toContain(`cd ${acme} && bun install`);
    expect(run.out).not.toContain('── Packages\n');
  });

  test.concurrent('from its marketplace, nothing installed yet: one line, which brings agentlayer', async () => {
    const { made } = setUpMac();
    newFolder(made);
    const run = await guide(made, ['--list', '--name', 'Ada', '--team', 'acme', '--marketplace', 'acme/acme-agent-marketplace']);
    expect(run.out).toContain('cd ~/Documents/Agents/Ada && claude plugin install acme --marketplace acme/acme-agent-marketplace -s local');
    expect(run.out).toContain('with agentlayer, which it');
    expect(run.out).not.toContain('Which marketplace');
  });

  test.concurrent('from its marketplace, installed with its agentlayer: ticked, and the table names both', async () => {
    const made = preparedMac();
    const cache = pluginFolder(made, 'cache', { packages: true });
    const acmeCache = pluginFolder(made, 'acme-cache', { clone: true, plugin: 'acme' });
    writeFileSync(join(acmeCache, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'acme', version: '2.0.0' }));
    const nova = agentHome(made, 'Nova');
    plugins(made, [
      { home: nova, root: cache, source: 'acme' },
      { home: nova, root: acmeCache, source: 'acme', plugin: 'acme' }
    ]);
    const ticked = await guide(made, ['--list', '--name', 'Nova', '--team', 'acme', '--marketplace', 'acme/acme-agent-marketplace']);
    expect(ticked.code).toBe(0);
    const checked = await guide(made, []);
    expect(checked.out).toMatch(/│ Nova +│ \S+ +│ acme 2\.0\.0 \+ agentlayer installed +│/);
  });

  test.concurrent('a second agentlayer the folder already had is removed, and the team’s kept', async () => {
    const made = preparedMac();
    const cache = pluginFolder(made, 'cache', { packages: true });
    const ours = pluginFolder(made, 'ours', { packages: true });
    const acmeCache = pluginFolder(made, 'acme-cache');
    const ada = newFolder(made);
    plugins(made, [
      { home: ada, root: ours, source: 'agentlayer' },
      { home: ada, root: cache, source: 'acme' },
      { home: ada, root: acmeCache, source: 'acme', plugin: 'acme' }
    ]);
    const run = await guide(made, ['--list', '--name', 'Ada', '--team', 'acme', '--marketplace', 'acme/acme-agent-marketplace']);
    expect(run.out).toContain('beside a second copy of agentlayer');
    expect(run.out).toContain('plugin uninstall agentlayer@agentlayer -s local');
    expect(run.out).not.toContain('plugin uninstall agentlayer@acme');
    expect(run.out).not.toContain('plugin install acme');
  });

  test.concurrent('checking a team agent holds it to its own plugin: its packages, and a second agentlayer beside it', async () => {
    const { made, clone, oppi } = setUpMac();
    const acme = acmeClone(made);
    writeFileSync(join(acme, 'package.json'), '{}');
    const cache = pluginFolder(made, 'cache', { packages: true });
    const nova = agentHome(made, 'Nova');
    plugins(made, [
      { home: oppi, root: clone, source: 'agentlayer-dev' },
      { home: nova, root: clone, source: 'agentlayer-dev' },
      { home: nova, root: acme, source: 'acme-dev', plugin: 'acme' },
      { home: nova, root: cache, source: 'agentlayer', scope: 'user' }
    ]);
    const run = await guide(made, ['--list']);
    expect(run.out).toContain('beside a second copy of agentlayer');
    expect(run.out).toContain('cd ~/Documents/Agents/Nova && claude plugin disable agentlayer@agentlayer -s local');
    expect(run.out).toContain('cd ~/Documents/Agents/Oppi && claude plugin disable agentlayer@agentlayer -s local');
    plugins(made, [
      { home: oppi, root: clone, source: 'agentlayer-dev' },
      { home: nova, root: clone, source: 'agentlayer-dev' },
      { home: nova, root: acme, source: 'acme-dev', plugin: 'acme' }
    ]);
    const fixed = await guide(made, ['--list']);
    expect(fixed.out).toContain('── Packages for acme');
    expect(fixed.out).toContain(`cd ${acme} && bun install`);
  });

  test.concurrent('a plain agent with agentlayer also on for every folder gets that copy switched off here', async () => {
    const { made, clone, oppi } = setUpMac();
    const cache = pluginFolder(made, 'cache', { packages: true });
    plugins(made, [
      { home: oppi, root: clone, source: 'agentlayer-dev' },
      { home: oppi, root: cache, source: 'agentlayer', scope: 'user' }
    ]);
    const run = await guide(made, ['--list']);
    expect(run.code).toBe(1);
    expect(run.out).toContain('beside a second copy of agentlayer');
    expect(run.out).toContain('cd ~/Documents/Agents/Oppi && claude plugin disable agentlayer@agentlayer -s local');
    expect(run.out).not.toContain('Packages for agentlayer');
  });

  test.concurrent('checking an agent whose clone is gone says so in a line, with no commands', async () => {
    const { made, oppi } = setUpMac();
    const gone = join(made.base, 'gone');
    plugins(made, [{ home: oppi, root: gone, source: 'agentlayer-dev' }]);
    const run = await guide(made, ['--list']);
    expect(run.out).toContain(`no clone at ${gone}`);
    expect(run.out).toContain('Put your clone or fork of the plugin in');
    expect(run.out).not.toContain('git clone');
  });

  test.concurrent('a new agent’s folder that already holds files is left alone unless Yes is picked', async () => {
    const made = preparedMac();
    writeFileSync(join(newFolder(made), 'notes.txt'), 'kept');
    const kept = await guide(made, ['--name', 'Ada', '--marketplace'], '\n');
    expect(kept.out).toMatch(option(1, 'No', 'pick another folder'));
    expect(kept.out).toContain('Pick another folder with --name or --home');
    const used = await guide(made, ['--name', 'Ada', '--marketplace'], '2');
    expect(used.out).not.toContain('Pick another folder');
    expect(used.out).toContain('── Plugin for Ada');
  });

  test.concurrent('a typed folder with no plugin in it is refused and asked again', async () => {
    const { made, clone } = setUpMac();
    newFolder(made);
    const empty = join(made.base, 'empty');
    const run = await guide(made, ['--name', 'Ada', '--dev'], `2${empty}\n${clone}\n`);
    expect(run.out).toContain(`There's no plugin clone or fork at ${empty}.`);
    expect(run.out).toContain(`✓ Your clone · ${clone}`);
    expect(run.out).not.toContain('git clone');
  });

  test.concurrent('a team agent whose own plugin is turned off gets the line to turn it back on', async () => {
    const made = preparedMac();
    const cache = pluginFolder(made, 'cache', { packages: true });
    const acmeCache = pluginFolder(made, 'acme-cache');
    const nova = agentHome(made, 'Nova');
    plugins(made, [
      { home: nova, root: cache, source: 'acme' },
      { home: nova, root: acmeCache, source: 'acme', plugin: 'acme', enabled: false }
    ]);
    const run = await guide(made, ['--list']);
    expect(run.code).toBe(1);
    expect(run.out).toContain('cd ~/Documents/Agents/Nova && claude plugin enable acme@acme -s local');
    expect(run.out).toMatch(/│ Nova +│ \S+ +│ acme turned off \+ agentlayer installed +│/);
  });

  test.concurrent('a team clone may name its agentlayer as "agentlayer@<marketplace>"', async () => {
    const { made } = setUpMac();
    const acme = acmeClone(made, ['agentlayer@agentlayer-dev']);
    usualClone(made);
    newFolder(made);
    plugins(made, []);
    const run = await guide(made, ['--list', '--name', 'Ada', '--dev', acme]);
    expect(run.out).not.toContain("isn't built on agentlayer");
    expect(run.out).toContain('✓ Your agentlayer clone');
    expect(run.out).toContain('plugin install acme@acme-dev -s local');
  });

  test.concurrent('a marketplace given as a URL is shown as one quoted argument', async () => {
    const { made } = setUpMac();
    newFolder(made);
    const url = 'https://example.test/acme/plugins.json?ref=main&format=git';
    const run = await guide(made, ['--list', '--name', 'Ada', '--team', 'acme', '--marketplace', url]);
    expect(run.out).toContain(`--marketplace '${url}' -s local`);
  });

  test.concurrent('the table reads the agentlayer a team plugin runs on, not the first one listed', async () => {
    const made = preparedMac();
    const versioned = (name: string, plugin: string, version: string): string => {
      const root = pluginFolder(made, name, { clone: true, packages: true, plugin });
      writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: plugin, version }));
      return root;
    };
    const nova = agentHome(made, 'Nova');
    plugins(made, [
      { home: nova, root: versioned('stale', 'agentlayer', '1.0.0'), source: 'obsolete', enabled: false },
      { home: nova, root: versioned('base', 'agentlayer', '2.0.0'), source: 'acme' },
      { home: nova, root: versioned('acme-cache', 'acme', '3.0.0'), source: 'acme', plugin: 'acme' }
    ]);
    const run = await guide(made, []);
    expect(run.out).toMatch(/│ Nova +│ \S+ +│ acme 3\.0\.0 \+ agentlayer 2\.0\.0 +│/);
  });

  test.concurrent('a dev install is told by where it runs from, not by its marketplace’s name', async () => {
    const made = preparedMac();
    const fork = pluginFolder(made, 'fork', { clone: true, packages: true, marketplace: { name: 'custom', plugins: [{ name: 'agentlayer' }] } });
    const cache = pluginFolder(made, 'cache', { packages: true });
    plugins(made, [
      { home: agentHome(made, 'Nova'), root: fork, source: 'custom', dev: true },
      { home: agentHome(made, 'Zed'), root: cache, source: 'acme-dev', dev: false }
    ]);
    const run = await guide(made, []);
    expect(run.out).toMatch(/│ Nova +│ \S+ +│ installed \(dev\) +│/);
    expect(run.out).toMatch(/│ Zed +│ \S+ +│ installed +│/);
  });

  test.concurrent('--team without its marketplace or a clone is refused', async () => {
    const run = await guide(machine(), ['--team', 'acme']);
    expect(run.code).toBe(2);
    expect(run.out).toContain("comes from the team's marketplace");
  });

  test.concurrent('a marketplace that isn’t a repository is refused', async () => {
    const run = await guide(machine(), ['--marketplace', 'not a repo']);
    expect(run.code).toBe(2);
  });
});

// The tools and apps a Mac has before any agent: Bun and Claude Code come from the machine's stubs.
const preparedMac = () => {
  const made = machine();
  everything(made);
  return made;
};

describe('the welcome screen', () => {
  test.concurrent('opens with the banner, says nothing runs by itself, and offers the menu', async () => {
    const run = await guide(preparedMac(), [], 'q');
    expect(run.out).toContain(' ╔═╗ ╔═╗ ╔═╗ ╔╗╔ ╔╦╗');
    expect(run.out).toContain('   ===OPPI=== 🐙\n');
    expect(run.out).toContain('A guide, not an installer');
    expect(run.out).toContain('Nothing here installs or changes anything by itself.');
    expect(run.out).toContain('2  Prepare this Mac');
    expect(run.out).toContain('Stopped here.');
    expect(run.out).not.toContain('This Mac ·');
    expect(run.code).toBe(0);
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('is left out when the output is a checklist', async () => {
    const run = await guide(preparedMac(), ['--list']);
    expect(run.out).not.toContain('A guide, not an installer');
    expect(run.out).not.toContain('What would you like to do?');
  });

  test.concurrent('a name on the command line skips the menu', async () => {
    const run = await guide(preparedMac(), ['--name', 'Ada', '--marketplace'], 'q');
    expect(run.out).not.toContain('What would you like to do?');
  });

  test.concurrent('with agents here, the menu names them and Enter checks them', async () => {
    const { made, clone, oppi } = setUpMac();
    const nova = agentHome(made, 'Nova');
    plugins(made, [
      { home: oppi, root: clone, source: 'agentlayer-dev' },
      { home: nova, root: clone, source: 'agentlayer-dev' }
    ]);
    const run = await guide(made, [], '\n');
    expect(run.out).toContain('You have 2 agents: Nova, Oppi.');
    expect(run.out).toContain('1  Check my agents');
    expect(run.out).toContain('2  Set up a new agent');
    expect(run.out).not.toContain('Prepare this Mac');
    expect(run.out).not.toContain('agent be called?');
    expect(run.out).toMatch(/│ Nova +│ ~\/Documents\/Agents\/Nova +│/);
    expect(run.out).toContain('All set.');
    expect(run.out).toContain('choose Set up a new agent');
    expect(run.code).toBe(0);
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('2 beside an agent asks for a new name, with no taken name offered, and guides only its folder', async () => {
    const { made } = setUpMac();
    const run = await guide(made, [], '2\n\nAda\n');
    expect(run.out).toContain('You have one agent: Oppi.');
    expect(run.out).toContain('How will you use AgentLayer?');
    expect(run.out).toContain('What should your new agent be called?');
    expect(run.out).not.toContain('[Oppi]');
    expect(run.out).toContain('mkdir -p ~/Documents/Agents/Ada');
    expect(run.out).not.toContain('Plugin for Oppi');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('2 then a ready folder ends with setup’s command for the new name', async () => {
    const { made, clone, oppi } = setUpMac();
    const ada = join(made.home, 'Documents', 'Agents', 'Ada');
    mkdirSync(ada, { recursive: true });
    plugins(made, [
      { home: oppi, root: clone, source: 'agentlayer-dev' },
      { home: ada, root: clone, source: 'agentlayer-dev' }
    ]);
    const run = await guide(made, [], '221Ada\n');
    expect(run.code).toBe(0);
    expect(run.out).toContain('cd ~/Documents/Agents/Ada && claude "/agentlayer:init name=Ada"');
  });

  test.concurrent('a name an agent already has is refused, and an empty answer with nothing left to read stops', async () => {
    const { made } = setUpMac();
    const run = await guide(made, [], '2\n\nOppi\n\n');
    expect(run.out).toContain('Oppi is already an agent: pick another name.');
    expect(run.out).not.toContain("won't work");
    expect(run.out).toContain('Stopped here.');
    expect(run.code).toBe(0);
  });

  test.concurrent('3 checks the Mac instead of guiding', async () => {
    const run = await guide(bareMac(), [], '3');
    expect(run.code).toBe(1);
    expect(run.out).toContain('○ Command Line Tools');
    expect(run.out).not.toContain('[Enter] check');
  });
});

describe('preparing a Mac', () => {
  test.concurrent('--prereqs ticks the apps and tools, then stops before any agent', async () => {
    const run = await guide(preparedMac(), ['--prereqs', '--marketplace']);
    expect(run.code).toBe(0);
    expect(run.out).not.toContain('What would you like to do?');
    expect(run.out).toContain('✓ Obsidian');
    expect(run.out).toContain('Your Mac is ready for an agent.');
    expect(run.out).not.toContain('What should your agent be called?');
    expect(run.out).not.toContain('Plugin for');
    expect(run.out).not.toContain('Ghostty settings ');
    expect(run.out).not.toContain('○');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('2 in the menu does the same', async () => {
    const run = await guide(preparedMac(), [], '21');
    expect(run.code).toBe(0);
    expect(run.out).toContain('Your Mac is ready for an agent.');
    expect(run.out).not.toContain('What should your agent be called?');
  });

  test.concurrent('an existing home is never touched while preparing', async () => {
    const { made } = setUpMac();
    const run = await guide(made, ['--prereqs']);
    expect(run.out).toContain('Your Mac is ready for an agent.');
    expect(run.out).not.toContain('Plugin for Oppi');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('--prereqs --check counts what is left and stops before any agent', async () => {
    const run = await guide(bareMac(), ['--prereqs', '--check']);
    expect(run.code).toBe(1);
    expect(run.out).toContain('○ Bun');
    expect(run.out).toContain('required step(s) left');
    expect(run.out).not.toContain('Plugin for');
  });

  test.concurrent('on Linux too', async () => {
    const made = preparedMac();
    stub(made, 'uname', '[ "$1" = -sr ] && echo "Linux 6.8.0" || echo Linux');
    stub(made, 'obsidian', 'exit 0');
    const run = await guide(made, ['--prereqs', '--marketplace'], '', {}, LINUX_GUIDE);
    expect(run.code).toBe(0);
    expect(run.out).toContain('Your machine is ready for an agent.');
    expect(run.out).not.toContain('Browser libraries');
  });
});

describe('this Mac', () => {
  test.concurrent('a macOS older than 26 stops at the first step', async () => {
    const run = await guide(machine(), ['--list'], '', { STUB_MACOS: '15.5' });
    expect(run.code).toBe(1);
    expect(run.out).toContain('macOS 26 or later');
    expect(run.out).not.toContain('CotEditor');
  });

  test.concurrent('without a UTF-8 locale the marks are plain ASCII', async () => {
    const { made } = setUpMac();
    const run = await guide(made, [], '', { LANG: 'C' });
    expect(run.out).toContain('  ok This Mac');
    expect(run.out).not.toContain('✓');
  });
});

const setUpLinux = () => {
  const made = machine();
  everything(made);
  stub(made, 'uname', '[ "$1" = -sr ] && echo "Linux 6.8.0" || echo Linux');
  stub(made, 'apt-get', 'exit 0');
  stub(made, 'obsidian', 'exit 0');
  const cache = pluginFolder(made, 'cache', { packages: true });
  const oppi = agentHome(made, 'Oppi');
  plugins(made, [{ home: oppi, root: cache }]);
  return { made, cache };
};

const linux = (made: ReturnType<typeof machine>, args: string[], keys = '', env: Record<string, string> = {}) =>
  guide(made, args, keys, env, LINUX_GUIDE);

describe('Linux', () => {
  test.concurrent('a set-up box is all ticks and changes nothing', async () => {
    const { made } = setUpLinux();
    const run = await linux(made, []);
    expect(run.code).toBe(0);
    expect(run.out).toContain('Linux setup guide');
    expect(run.out).toContain('✓ Browser libraries');
    expect(run.out).not.toContain('cmux');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('a browser missing system libraries gets Playwright’s own install command', async () => {
    const { made, cache } = setUpLinux();
    const shell = join(cache, 'node_modules', 'playwright-core', '.local-browsers', 'chromium_headless_shell-1223', 'chrome-linux');
    mkdirSync(shell, { recursive: true });
    writeFileSync(join(shell, 'chrome-headless-shell'), '');
    spawnSync('chmod', ['+x', join(shell, 'chrome-headless-shell')]);
    stub(made, 'ldd', 'echo "\tlibnss3.so => not found"\necho "\tlibc.so.6 => /lib/libc.so.6"');
    const run = await linux(made, ['--list']);
    expect(run.out).toContain('missing libnss3.so');
    expect(run.out).toContain(`sudo ${join(made.bin, 'bun')} x playwright install-deps chromium`);
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('a missing Node links to fnm’s own page for its Linux install', async () => {
    const { made } = setUpLinux();
    rmSync(join(made.bin, 'node'));
    const run = await linux(made, ['--list']);
    expect(run.out).toContain('the Linux install on its page');
    expect(run.out).toContain('https://github.com/Schniz/fnm');
  });

  test.concurrent('the shown install commands follow the system’s package manager', async () => {
    const { made } = setUpLinux();
    rmSync(join(made.bin, 'apt-get'));
    stub(made, 'dnf', 'exit 0');
    rmSync(join(made.bin, 'pdftoppm'));
    const run = await linux(made, ['--list']);
    expect(run.out).toContain('sudo dnf install poppler-utils');
  });
});

describe('packs', () => {
  const asked = { AL_PACKS: '' };

  test.concurrent('asked, Media is the default and Search waits, so only Media’s tools come up', async () => {
    const { made } = setUpMac();
    const run = await guide(made, ['--list', '--name', 'Ada'], '', asked);
    expect(run.out).toContain('✓ Packs · media');
    expect(run.out).toContain('ffmpeg pulls screenshots out of a video');
    expect(run.out).not.toContain('Perplexity account');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('checking the agents already here never asks about packs; preparing the Mac does', async () => {
    const { made } = setUpMac();
    const checking = await guide(made, ['--list'], '', asked);
    expect(checking.out).not.toContain('Packs');
    expect(checking.out).not.toContain('ffmpeg');
    const preparing = await guide(made, ['--list', '--prereqs'], '', asked);
    expect(preparing.out).toContain('✓ Packs · media');
  });

  test.concurrent('both packs bring ffmpeg, yap and the Perplexity account; none brings neither', async () => {
    const { made } = setUpMac();
    const both = await guide(made, ['--list', '--packs', 'media,search']);
    expect(both.out).toContain('✓ Packs · media, search');
    expect(both.out).toContain('yap transcribes speech on this Mac');
    expect(both.out).toContain('Perplexity account');
    const none = await guide(made, ['--list', '--packs', 'none']);
    expect(none.out).toContain('✓ Packs · none');
    expect(none.out).not.toContain('ffmpeg');
    expect(none.out).not.toContain('Perplexity account');
  });

  test.concurrent('on Linux, Media asks for ffmpeg and uv but no yap', async () => {
    const { made } = setUpLinux();
    const run = await linux(made, ['--list', '--name', 'Ada'], '', asked);
    expect(run.out).toContain('✓ Packs · media');
    expect(run.out).toContain('ffmpeg pulls screenshots out of a video');
    expect(run.out).not.toContain('yap');
  });

  test.concurrent('a new agent’s setup line carries the packs picked', async () => {
    const { made } = setUpMac();
    stub(made, 'ffmpeg', 'echo "ffmpeg version 7.1"\nexit 0');
    stub(made, 'yap', 'exit 0');
    const ada = join(made.home, 'Documents', 'Agents', 'Ada');
    mkdirSync(ada, { recursive: true });
    plugins(made, [{ home: ada, root: pluginFolder(made, 'cache', { packages: true }) }]);
    const run = await guide(made, ['--name', 'Ada', '--marketplace', '--packs', 'media,search']);
    expect(run.code).toBe(0);
    expect(run.out).toContain('claude "/agentlayer:init name=Ada packs=media,search"');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('a pack the guide doesn’t know is refused', async () => {
    const run = await guide(machine(), ['--packs', 'video']);
    expect(run.code).toBe(2);
    expect(run.out).toContain("isn't a pack list");
  });
});

describe('the front door', () => {
  const darwin = (made: ReturnType<typeof machine>) => stub(made, 'uname', 'echo Darwin');

  test.concurrent('with no terminal it runs the Mac guide as a checklist', async () => {
    const { made } = setUpMac();
    darwin(made);
    const run = await frontDoor(made, []);
    expect(run.code).toBe(0);
    expect(run.out).toContain('Mac setup guide');
    expect(run.out).toContain('All set.');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('piped from curl, it fetches the guide from the repository and runs it', async () => {
    const { made } = setUpMac();
    darwin(made);
    stub(
      made,
      'curl',
      'out=""; url=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; https://*) url=$1 ;; esac; shift; done\ncp "$STUB_SOURCE/${url#*/install/}" "$out"'
    );
    const run = await frontDoor(made, [], { script: readFileSync(join(ROOT, 'install.sh'), 'utf-8'), env: { STUB_SOURCE: join(ROOT, 'install') } });
    expect(run.code).toBe(0);
    expect(run.calls.filter((call) => call.startsWith('curl '))).toHaveLength(2 + MODULES.length);
    expect(run.out).toContain('All set.');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('a download cut short is refused before it runs', async () => {
    const made = machine();
    darwin(made);
    const broken = mkdtempSync(join(tmpdir(), 'broken-'));
    copyFileSync(join(ROOT, 'install', 'macos.sh'), join(broken, 'macos.sh'));
    writeFileSync(join(broken, 'lib.sh'), LOADER.slice(0, LOADER.length / 2));
    stub(
      made,
      'curl',
      'out=""; url=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; https://*) url=$1 ;; esac; shift; done\ncp "$STUB_SOURCE/${url#*/install/}" "$out"'
    );
    const run = await frontDoor(made, [], { script: readFileSync(join(ROOT, 'install.sh'), 'utf-8'), env: { STUB_SOURCE: broken } });
    rmSync(broken, { recursive: true, force: true });
    expect(run.code).toBe(1);
    expect(run.out).toContain('incomplete');
    expect(run.out).not.toContain('Mac setup guide');
  });

  test.concurrent('a download that fails stops with the reason and runs nothing', async () => {
    const made = machine();
    darwin(made);
    stub(made, 'curl', 'echo "curl: (6) Could not resolve host" >&2\nexit 6');
    const run = await frontDoor(made, [], { script: readFileSync(join(ROOT, 'install.sh'), 'utf-8') });
    expect(run.code).toBe(1);
    expect(run.out).toContain("Couldn't download the guide (lib.sh)");
    expect(run.out).not.toContain('Mac setup guide');
  });

  test.concurrent('on Linux it runs the Linux guide', async () => {
    const { made } = setUpLinux();
    const run = await frontDoor(made, []);
    expect(run.out).toContain('Linux setup guide');
    expect(run.code).toBe(0);
  });

  test.concurrent('on Windows it points at the PowerShell line', async () => {
    const made = machine();
    stub(made, 'uname', 'echo MINGW64_NT-10.0');
    const run = await frontDoor(made, []);
    expect(run.code).toBe(1);
    expect(run.out).toContain('irm https://agentlayer.one/install.ps1 | iex');
  });

  test.concurrent('under sudo it refuses', async () => {
    const made = machine();
    darwin(made);
    const run = await frontDoor(made, [], { env: { SUDO_USER: 'ada' } });
    expect(run.code).toBe(1);
    expect(run.out).toContain('without sudo');
  });
});

describe('the guide’s copies of the plugin’s rules', () => {
  const value = (name: string): string => LIB.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]?.replace(/^'|'$/g, '') ?? '';
  const floor = (name: string): string => HOST_FLOORS.find((host) => host.name === name)?.version ?? '';

  test.concurrent('the floors and the name rule match their sources', async () => {
    expect(value('AL_MIN_BUN')).toBe(floor('bun'));
    expect(value('AL_MIN_CLAUDE')).toBe(floor('claude'));
    expect(value('AL_MIN_CMUX')).toBe(MIN_CMUX);
    // The guide sets up the ones the plugin puts its sidebar in; the Mac app comes with its own.
    expect(value('AL_WORKSTATIONS').split(' ')).toEqual(WORKSTATIONS.filter((station) => station.start && station.sidebar).map((station) => station.name));
    expect(value('AL_NAME_PATTERN')).toBe(NAME_RE.source);
  });

  test.concurrent('the Windows guide’s copies match them too', async () => {
    const windows = WINDOWS;
    const script = (name: string): string => windows.match(new RegExp(`^\\$Script:${name} = '(.*)'$`, 'm'))?.[1] ?? '';
    expect(script('MinBun')).toBe(floor('bun'));
    expect(script('MinClaude')).toBe(floor('claude'));
    expect(script('NamePattern')).toBe(NAME_RE.source);
    expect(script('MarketplaceRepo')).toBe(value('AL_MARKETPLACE_REPO'));
    expect(script('MarketplaceName')).toBe(value('AL_MARKETPLACE_NAME'));
    expect(script('PluginPattern')).toBe(value('AL_PLUGIN_PATTERN'));
  });

  test.concurrent('the banner and colors match the plugin’s, in both guides', async () => {
    const windows = WINDOWS;
    const script = (name: string): string => windows.match(new RegExp(`^\\$Script:${name} = '(.*)'$`, 'm'))?.[1] ?? '';
    expect(LIB).toContain(`AL_WORDMARK=(${BANNER_LINES.map((line) => `'${line}'`).join(' ')})`);
    expect(windows).toContain(`$Script:Wordmark = @(${BANNER_LINES.map((line) => `'${line}'`).join(', ')})`);
    expect({ primary: value('AL_COLOR_PRIMARY'), accent: value('AL_COLOR_ACCENT') }).toEqual(DEFAULT_AGENT_COLORS);
    expect({ primary: script('ColorPrimary'), accent: script('ColorAccent') }).toEqual(DEFAULT_AGENT_COLORS);
    expect(value('AL_DEFAULT_NAME')).toBe(DEFAULT_AGENT_NAME);
    expect(script('DefaultName')).toBe(DEFAULT_AGENT_NAME);
  });
});

test.concurrent('every guide file ends with the line the front door checks it arrived whole by', async () => {
  [
    'install/lib.sh',
    ...MODULE_FILES,
    'install/macos.sh',
    'install/linux.sh',
    'install/windows.ps1',
    ...WINDOWS_FILES
  ].forEach((file) =>
    expect(readFileSync(join(ROOT, file), 'utf-8').trimEnd().split('\n').at(-1)).toBe('# agentlayer:end')
  );
});

test.concurrent('every guide and the front door parse under the bash a fresh Mac has', async () => {
  ['install.sh', 'install/lib.sh', ...MODULE_FILES, 'install/macos.sh', 'install/linux.sh'].forEach((file) =>
    expect(spawnSync('/bin/bash', ['-n', join(ROOT, file)]).status).toBe(0)
  );
});

test.concurrent(
  'the front door downloads every part the loader sources, and the loader sources every part there is',
  async () => {
    const frontDoorList = /^LIB_MODULES="([^"]*)"$/m
      .exec(readFileSync(join(ROOT, 'install.sh'), 'utf-8'))?.[1]
      ?.split(' ');
    expect(MODULES.length).toBeGreaterThan(0);
    expect(frontDoorList).toEqual(MODULES);
    expect(readdirSync(join(ROOT, 'install', 'lib')).sort()).toEqual(MODULES.map((name) => `${name}.sh`).sort());
  }
);

test.concurrent(
  'the Windows front door downloads every part the guide dot-sources, and the guide loads every part there is',
  async () => {
    const frontDoorList = /^\s*\$parts = @\(([^)]*)\)$/m
      .exec(readFileSync(join(ROOT, 'install.ps1'), 'utf-8'))?.[1]
      ?.split(',')
      .map((name) => name.trim().replace(/'/g, ''));
    expect(WINDOWS_MODULES.length).toBeGreaterThan(0);
    expect(frontDoorList).toEqual(WINDOWS_MODULES);
    expect(readdirSync(join(ROOT, 'install', 'windows')).sort()).toEqual(
      WINDOWS_MODULES.map((name) => `${name}.ps1`).sort()
    );
  }
);

describe('seeing what AgentLayer changed, and removing it', () => {
  // A Mac whose agents each have the plugin installed for their folder, which the footprint lists, and a plugin copy
  // whose CLI the guide finds. The bun stub answers footprint with the real CLI, which reads only this machine.
  const withAgents = (...names: string[]) => {
    const made = machine();
    everything(made);
    const clone = pluginFolder(made, 'clone', { clone: true, packages: true });
    writeFileSync(join(clone, 'src', 'cli.ts'), '');
    const homes = names.map((name) => agentHome(made, name));
    plugins(
      made,
      homes.map((home) => ({ home, root: clone, source: 'agentlayer-dev' }))
    );
    const installed = join(made.home, '.claude', 'plugins', 'installed_plugins.json');
    mkdirSync(join(made.home, '.claude', 'plugins'), { recursive: true });
    writeFileSync(
      installed,
      JSON.stringify({
        plugins: { 'agentlayer@agentlayer-dev': homes.map((home) => ({ scope: 'local', projectPath: home })) }
      })
    );
    return { made, homes, installed, clone };
  };
  const INSTALL_TITLE = 'The plugin, installed for its folder';
  // The checkout running the tests is the plugin folder the footprint finds, listed with what the agents share.
  const SHARED_TITLE = 'Your clone of the plugin’s code';
  const count = (text: string, part: string): number => text.split(part).length - 1;

  test.concurrent(
    '--uninstall --list prints everything AgentLayer put here, asks nothing and changes nothing',
    async () => {
      const { made } = withAgents('Ada');
      const run = await guide(made, ['--uninstall', '--list']);
      expect(run.code).toBe(0);
      // One wordmark: the guide's own, which it draws for this list in any mode, and none from the list.
      expect(count(run.out, BANNER_LINES[0])).toBe(1);
      expect(count(run.out, '===OPPI===')).toBe(1);
      expect(run.out).toContain('A list, not an uninstaller');
      expect(run.out).not.toContain('A guide, not an installer');
      expect(run.out).not.toContain('This only lists.');
      expect(run.out).toContain('What AgentLayer put on this machine');
      expect(run.out).toContain('Ada’s own');
      expect(run.out).toContain(INSTALL_TITLE);
      expect(run.out).toContain('  The plugin itself');
      expect(run.out).not.toContain('What would you like to do?');
      expect(run.out).not.toContain('✓ This Mac');
      expect(changingCalls(run)).toEqual([]);
    }
  );

  test.concurrent('a lone agent outside the usual folder, installed for that folder only, gets its list', async () => {
    const { made, installed, clone } = withAgents();
    const nova = join(made.home, 'code', 'Nova');
    mkdirSync(join(nova, '.state'), { recursive: true });
    writeFileSync(join(nova, '.state', 'version.json'), JSON.stringify({ plugin: 'agentlayer' }));
    plugins(made, [{ home: nova, root: clone, source: 'agentlayer-dev' }]);
    writeFileSync(
      installed,
      JSON.stringify({ plugins: { 'agentlayer@agentlayer-dev': [{ scope: 'local', projectPath: nova }] } })
    );
    const run = await guide(made, ['--uninstall', '--list']);
    expect(run.code).toBe(0);
    expect(run.out).not.toContain('no copy of it that runs');
    expect(run.out).toContain('Nova’s own');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('a settings file that won’t parse stops the list, never reading as nothing to remove', async () => {
    const { made } = withAgents('Ada');
    mkdirSync(join(made.home, '.codex'), { recursive: true });
    writeFileSync(join(made.home, '.codex', 'config.toml'), '[projects."half\n');
    const run = await guide(made, ['--uninstall', '--list']);
    expect(run.code).toBe(1);
    expect(run.out).toContain("The list couldn't be read, so nothing here can be checked.");
    expect(run.out).not.toContain('Nothing to remove.');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('an agent outside the usual folder can be picked, from the list’s own agents', async () => {
    const { made, homes, installed } = withAgents('Ada');
    const nova = join(made.home, 'code', 'Nova');
    mkdirSync(join(nova, '.state'), { recursive: true });
    writeFileSync(join(nova, '.state', 'version.json'), JSON.stringify({ plugin: 'agentlayer' }));
    writeFileSync(
      installed,
      JSON.stringify({
        plugins: {
          'agentlayer@agentlayer-dev': [...homes, nova].map((home) => ({ scope: 'local', projectPath: home }))
        }
      })
    );
    const run = await guide(made, ['--uninstall'], '22s\n');
    expect(run.code).toBe(0);
    expect(run.out).toContain('Which agent?');
    expect(run.out).toContain("Keep Nova's folder?");
    expect(run.out).toContain('Still here: Ada.');
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent('the welcome menu offers it last, and Just the list stops after the list', async () => {
    const { made } = withAgents('Ada');
    const run = await guide(made, [], '3\n');
    expect(run.out).toMatch(
      option(3, 'See what AgentLayer changed, and remove it', 'lists it all first; you run each step')
    );
    expect(run.out).toContain('What AgentLayer put on this machine');
    // The menu chose the removal after the header drew the welcome panel: the removal draws its own, once.
    expect(count(run.out, 'A list, not an uninstaller')).toBe(1);
    expect(run.out).toMatch(option(1, 'Just the list', 'stop here; nothing is removed'));
    expect(run.out).toContain('Stopped here.');
    expect(run.code).toBe(0);
    expect(changingCalls(run)).toEqual([]);
  });

  test.concurrent(
    'removing one agent of two shows only its own items, keeps its folder on Enter, and names the one left',
    async () => {
      const { made } = withAgents('Ada', 'Nova');
      const run = await guide(made, ['--uninstall'], '21s\n');
      expect(run.code).toBe(0);
      expect(run.out).toMatch(
        option(2, 'Remove one agent', 'its own items; what the agents share stays while one is left')
      );
      expect(run.out).toContain("Ada's own");
      // Once in the list (one row, a tick for each agent), once for Ada's step.
      expect(count(run.out, INSTALL_TITLE)).toBe(2);
      expect(count(run.out, SHARED_TITLE)).toBe(1);
      expect(run.out).toContain("Keep Ada's folder?");
      expect(run.out).toContain('✓ Kept');
      expect(run.out).toContain('Still here: Nova.');
      expect(changingCalls(run)).toEqual([]);
    }
  );

  test.concurrent(
    'removing everything ends with what the agents share, and a step ticks once its item is gone',
    async () => {
      const { made, homes, installed } = withAgents('Ada');
      const run = await guide(made, ['--uninstall'], '3t\nss', {
        STUB_SHELL_DOES: `echo '{"plugins":{}}' > '${installed}'`
      });
      expect(run.code).toBe(0);
      expect(run.out).toContain(`cd '${homes[0]}' && claude plugin uninstall agentlayer@agentlayer-dev -s local`);
      expect(run.out).toContain('✓ Done · gone');
      expect(count(run.out, SHARED_TITLE)).toBe(2);
      expect(run.out).toContain('3 item(s) left: the ones you skipped or kept');
      expect(changingCalls(run)).toEqual(['changed home/.claude/plugins/installed_plugins.json']);
    }
  );

  test.concurrent('a step that leaves its file unreadable never ticks as done', async () => {
    const { made, installed } = withAgents('Ada');
    const run = await guide(made, ['--uninstall'], '3t\nss', { STUB_SHELL_DOES: `echo '{' > '${installed}'` });
    expect(run.out).not.toContain('done by you');
    expect(run.out).toContain("the list can't read it now: check the file you edited");
  });

  test.concurrent('with no plugin copy to ask, it points at the docs instead', async () => {
    const made = machine();
    everything(made);
    const run = await guide(made, ['--uninstall', '--list']);
    expect(run.code).toBe(0);
    expect(run.out).toContain('https://agentlayer.one/docs/run/uninstall');
    expect(changingCalls(run)).toEqual([]);
  });
});
