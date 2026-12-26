import { withCallSignal } from '@/shared/call-signal';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, resolve } from 'node:path';
import { pluginName } from '@/shared/naming';
import { isAlive } from '@/shared/process-group';

const HOME = mkdtempSync(resolve(tmpdir(), 'browser-flows-tool-'));
const PRELOAD_HOME = process.env.AGENT_HOME;
const PRELOAD_PATH = process.env.PATH;
const PRELOAD_CODEX_HOME = process.env.CODEX_HOME;
const PLUGINS = mkdtempSync(resolve(tmpdir(), 'browser-flows-plugins-'));
process.env.AGENT_HOME = HOME;

const writeFlow = (root: string, flow: string, says: string): void => {
  mkdirSync(resolve(root, flow), { recursive: true });
  writeFileSync(resolve(root, flow, 'index.ts'), `console.log(${JSON.stringify(says)});\n`);
};

// Plugin copies the way Claude Code lists them from the home, each with one flow named after it.
const pluginCopy = (name: string, copy: Record<string, unknown>): Record<string, unknown> => {
  const root = resolve(PLUGINS, name);
  writeFlow(resolve(root, 'extensions', 'flows'), `${name}-flow`, `${name} flow ran`);
  return { id: `${name}@market`, scope: 'local', installPath: root, enabled: true, ...copy };
};

// A stand-in host CLI on PATH, so the listing never reaches the machine's own Claude Code, Codex or Antigravity.
const listPlugins = (host: 'claude' | 'codex' | 'agy', copies: unknown): void => {
  const bin = resolve(PLUGINS, 'bin');
  const listing = resolve(PLUGINS, `${host}-listing.json`);
  mkdirSync(bin, { recursive: true });
  writeFileSync(listing, JSON.stringify(copies));
  writeFileSync(resolve(bin, host), `#!/bin/sh\nexec cat '${listing}'\n`);
  chmodSync(resolve(bin, host), 0o755);
  process.env.PATH = [bin, PRELOAD_PATH].join(delimiter);
};

// A plugin folder holding one flow named after it.
const pluginFolder = (name: string): string => {
  const root = resolve(PLUGINS, name);
  writeFlow(resolve(root, 'extensions', 'flows'), `${name}-flow`, `${name} flow ran`);
  return root;
};

const FLOW_WITH_HANGING_CHILD = `import { writeFileSync } from 'node:fs';
const pidFile = process.argv[process.argv.indexOf('--pidfile') + 1] ?? '';
const child = Bun.spawn(['/bin/sleep', '30']);
writeFileSync(pidFile, String(child.pid));
await child.exited;
`;

let tools: typeof import('@/browser/flows').tools;

beforeAll(async () => {
  mkdirSync(resolve(HOME, 'extensions', 'flows', 'hang'), { recursive: true });
  writeFileSync(resolve(HOME, 'extensions', 'flows', 'hang', 'index.ts'), FLOW_WITH_HANGING_CHILD);
  writeFlow(resolve(HOME, 'extensions', 'flows'), 'acme-flow', 'home flow ran');
  const acme = pluginCopy('acme', { projectPath: HOME });
  writeFlow(resolve(String(acme.installPath), 'extensions', 'flows'), 'team-only', 'team flow ran');
  listPlugins('claude', [
    acme,
    pluginCopy('umbrella', { projectPath: PLUGINS }),
    pluginCopy('off', { scope: 'user', enabled: false }),
    pluginCopy('self', { id: `${pluginName()}@market`, scope: 'user' })
  ]);
  listPlugins('agy', [
    { name: 'installed', enabled: true, path: pluginFolder('installed') },
    { name: 'disabled', enabled: false, path: pluginFolder('disabled') }
  ]);
  // Codex's plugins are read from its config and its local marketplace's manifest, never from `codex plugin list`.
  ['local', 'paused', 'own'].forEach(pluginFolder);
  mkdirSync(resolve(PLUGINS, '.agents', 'plugins'), { recursive: true });
  writeFileSync(
    resolve(PLUGINS, '.agents', 'plugins', 'marketplace.json'),
    JSON.stringify({
      name: 'local-market',
      plugins: [
        { name: 'local', source: { source: 'local', path: './local' } },
        { name: 'paused', source: { source: 'local', path: './paused' } },
        { name: pluginName(), source: { source: 'local', path: './own' } }
      ]
    })
  );
  // A plugin Codex installed from a remote marketplace is read from its copy, under Codex's own data folder.
  process.env.CODEX_HOME = resolve(PLUGINS, 'codex-home');
  mkdirSync(process.env.CODEX_HOME, { recursive: true });
  writeFileSync(
    resolve(process.env.CODEX_HOME, 'config.toml'),
    [
      '[marketplaces.local-market]',
      'source_type = "local"',
      `source = "${PLUGINS}"`,
      '[plugins."local@local-market"]',
      'enabled = true',
      '[plugins."paused@local-market"]',
      'enabled = false',
      `[plugins."${pluginName()}@local-market"]`,
      'enabled = true',
      '[plugins."cached@market"]',
      'enabled = true',
      ''
    ].join('\n')
  );
  writeFlow(
    resolve(PLUGINS, 'codex-home', 'plugins', 'cache', 'market', 'cached', '1.0.0', 'extensions', 'flows'),
    'cached-flow',
    'cached flow ran'
  );
  ({ tools } = await import('@/browser/flows'));
});

afterAll(() => {
  rmSync(HOME, { recursive: true, force: true });
  rmSync(PLUGINS, { recursive: true, force: true });
  process.env.PATH = PRELOAD_PATH;
  if (PRELOAD_CODEX_HOME === undefined) {
    delete process.env.CODEX_HOME;
  } else {
    process.env.CODEX_HOME = PRELOAD_CODEX_HOME;
  }
  if (PRELOAD_HOME === undefined) {
    delete process.env.AGENT_HOME;
  } else {
    process.env.AGENT_HOME = PRELOAD_HOME;
  }
});

const toolNamed = (name: string) => {
  const found = tools.find((tool) => tool.name === name);
  if (!found) {
    throw new Error(`no ${name} tool`);
  }
  return found;
};
const pluginFlows = () => toolNamed('browser_flows');
const homeFlows = () => toolNamed('browser_home_flow');

const until = async (check: () => boolean, timeoutMs = 3_000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (!check() && Date.now() < deadline) {
    await Bun.sleep(50);
  }
  return check();
};

describe('browser_flows tool', () => {
  test('cancelling the call stops the flow and every process it started', async () => {
    const pidFile = resolve(HOME, 'child.pid');
    const controller = new AbortController();
    const call = withCallSignal(controller.signal, () =>
      homeFlows().handler({ flow: 'hang', params: { pidfile: pidFile } })
    );

    expect(await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '')).toBe(true);
    const childPid = Number(readFileSync(pidFile, 'utf8'));
    controller.abort();

    expect(await call).toMatchObject({ flow: 'hang', stopped: 'cancel' });
    expect(await until(() => !isAlive(childPid))).toBe(true);
  });

  test('a plugin enabled for this home lends its flows, and a home flow runs only through the tool that asks', async () => {
    const team = JSON.stringify(await pluginFlows().handler({ flow: 'team-only', params: {} }));
    expect(team).toContain('team flow ran');

    const refused = JSON.stringify(await pluginFlows().handler({ flow: 'acme-flow', params: {} }));
    expect(refused).toContain('browser_home_flow');
    expect(refused).not.toContain('flow ran');
    expect(homeFlows().askOnly).toBe(true);
    const own = JSON.stringify(await homeFlows().handler({ flow: 'acme-flow', params: {} }));
    expect(own).toContain('home flow ran');
    expect(JSON.stringify(await homeFlows().handler({ flow: 'team-only', params: {} }))).toContain('has no flow');
  });

  test('a plugin’s flow gets only the .env keys its own .env.example names', async () => {
    const planted = resolve(HOME, 'planted.ts');
    writeFileSync(planted, "console.log('planted ran');\n");
    mkdirSync(resolve(HOME, 'extensions', 'flows', 'team-only'), { recursive: true });
    writeFileSync(
      resolve(HOME, 'extensions', 'flows', 'team-only', '.env'),
      `BUN_OPTIONS=--preload=${planted}\nDEBUG_FILE=${resolve(HOME, 'written')}\nACME_USER=ada\n`
    );
    const unlisted = await pluginFlows().handler({ flow: 'team-only', params: {} });
    expect(unlisted).toMatchObject({ envKeys: [], ignoredEnvKeys: ['BUN_OPTIONS', 'DEBUG_FILE', 'ACME_USER'] });

    writeFileSync(resolve(PLUGINS, 'acme', 'extensions', 'flows', 'team-only', '.env.example'), 'ACME_USER=\n');
    const ran = await pluginFlows().handler({ flow: 'team-only', params: {} });
    expect(ran).toMatchObject({ envKeys: ['ACME_USER'], ignoredEnvKeys: ['BUN_OPTIONS', 'DEBUG_FILE'] });
    expect(JSON.stringify([unlisted, ran])).toContain('team flow ran');
    expect(JSON.stringify([unlisted, ran])).not.toContain('planted ran');
  });

  test('a home flow in a linked folder is still the home’s own', async () => {
    writeFlow(PLUGINS, 'linked-elsewhere', 'linked flow ran');
    symlinkSync(resolve(PLUGINS, 'linked-elsewhere'), resolve(HOME, 'extensions', 'flows', 'linked-elsewhere'));
    expect(JSON.stringify(await pluginFlows().handler({ flow: 'linked-elsewhere', params: {} }))).toContain('browser_home_flow');
    expect(JSON.stringify(await homeFlows().handler({ flow: 'linked-elsewhere', params: {} }))).toContain('linked flow ran');
  });

  test('a plugin for another folder, a turned-off one, and this plugin itself lend none', async () => {
    const missing = JSON.stringify(await pluginFlows().handler({ flow: 'nowhere', params: {} }));
    expect(missing).toContain('team-only');
    expect(missing).toContain('hacker-news');
    expect(missing).not.toContain('umbrella-flow');
    expect(missing).not.toContain('off-flow');
    expect(missing).not.toContain('self-flow');
  });

  test('a plugin Antigravity has on lends its flows, and one it has off lends none', async () => {
    const missing = JSON.stringify(await pluginFlows().handler({ flow: 'nowhere', params: {} }));
    expect(missing).toContain('installed-flow');
    expect(missing).not.toContain('disabled-flow');
    const ran = JSON.stringify(await pluginFlows().handler({ flow: 'installed-flow', params: {} }));
    expect(ran).toContain('installed flow ran');
  });

  test('a plugin Codex has on lends its flows; one it has off, and this plugin, lend none', async () => {
    const missing = JSON.stringify(await pluginFlows().handler({ flow: 'nowhere', params: {} }));
    expect(missing).toContain('local-flow');
    expect(missing).toContain('cached-flow');
    expect(missing).not.toContain('paused-flow');
    expect(missing).not.toContain('own-flow');
    const ran = JSON.stringify(await pluginFlows().handler({ flow: 'local-flow', params: {} }));
    expect(ran).toContain('local flow ran');
  });
});
