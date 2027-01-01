import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readProbe } from './probe';
import { mcp, type PackDef, PACKS, PackState, packIds, type Probe, statusOf } from './registry';

const probe = (extra: Partial<Probe> = {}): Probe => ({
  allow: new Set(),
  deny: new Set(),
  env: {},
  key: () => false,
  signedIn: new Set(),
  connections: { github: 0, database: 0, helpdesk: 0 },
  mcpServers: [],
  codexServers: [],
  exists: () => false,
  finances: [],
  macos: true,
  macApp: false,
  command: () => false,
  hosts: { codex: { installed: true, wired: false }, antigravity: { installed: true, wired: false } },
  codexAccount: false,
  video: [],
  keys: [],
  agentCommand: undefined,
  codexCommand: undefined,
  ...extra
});

const without = (grants: string[], ...names: string[]): Set<string> =>
  new Set(grants.filter((grant) => !mcp(names).includes(grant)));

describe('statusOf', () => {
  test('a home with nothing set up has every pack new, and nothing missing listed', () => {
    const all = packIds().map((id) => statusOf(id, probe()));
    expect(all.every((pack) => pack.state === PackState.New && pack.missing.length === 0)).toBe(true);
  });

  test('Secret store shows only once .env has keys, then lists the plain ones as left to move until every one is stored', () => {
    expect(statusOf('secretStore', probe()).available).toBe(false);
    const plain = statusOf(
      'secretStore',
      probe({
        keys: [
          { name: 'A_KEY', location: 'file' },
          { name: 'B_KEY', location: 'file' }
        ]
      })
    );
    expect([plain.available, plain.state, plain.missing]).toEqual([
      true,
      PackState.Partial,
      ['A_KEY in the secret store', 'B_KEY in the secret store']
    ]);
    const moved = statusOf(
      'secretStore',
      probe({
        keys: [
          { name: 'A_KEY', location: 'system' },
          { name: 'B_KEY', location: 'system' }
        ]
      })
    );
    expect([moved.state, moved.missing]).toEqual([PackState.Ready, []]);
  });

  test('Claude account is new without a usable token, and once it has one, waits on the agent command that runs the launcher', () => {
    const token = { keys: [{ name: 'CLAUDE_CODE_OAUTH_TOKEN', location: 'file' as const }] };
    const status = (extra: Partial<Probe>) => {
      const { state, missing } = statusOf('claudeAccount', probe({ command: (name) => name === 'claude', ...extra }));
      return { state, missing };
    };
    expect(status({ agentCommand: { current: true, older: [] } })).toEqual({ state: PackState.New, missing: [] });
    // A settings file holding no usable token (blank, `{}`, broken JSON) lists no key, so the row stays new.
    expect(
      status({ exists: (path) => path.endsWith('.env.claude.json'), agentCommand: { current: true, older: [] } })
    ).toEqual({
      state: PackState.New,
      missing: []
    });
    expect(status({ ...token, agentCommand: { current: true, older: [] } })).toEqual({
      state: PackState.Ready,
      missing: []
    });
    expect(status({ ...token, agentCommand: { current: true, older: ['/Users/ada/.zprofile'] } })).toEqual({
      state: PackState.Partial,
      missing: ['the agent command in your shell profile (an older one is in /Users/ada/.zprofile)']
    });
    expect(status({ ...token, agentCommand: { current: false, older: [] } }).missing).toEqual([
      'the agent command in your shell profile'
    ]);
    // Where the profile can't be read, the token alone decides.
    expect(status(token).state).toBe(PackState.Ready);
    expect(statusOf('claudeAccount', probe()).available).toBe(false);
  });

  test('Codex account is offered in a home wired for Codex, and waits on an agent command that takes --codex', () => {
    const wired = { codex: { installed: true, wired: true }, antigravity: { installed: false, wired: false } };
    const status = (older: string[], codexAccount: boolean) =>
      statusOf('codexAccount', probe({ hosts: wired, codexCommand: { current: true, older }, codexAccount }));
    expect(statusOf('codexAccount', probe({ codexCommand: { current: true, older: [] } })).available).toBe(false);
    // Where the profile can't be read, the folder alone decides.
    expect(statusOf('codexAccount', probe({ hosts: wired, codexAccount: true }))).toMatchObject({
      available: true,
      state: PackState.Ready
    });
    expect(status([], false)).toMatchObject({ available: true, state: PackState.New });
    expect(status(['/Users/ada/.bashrc'], true)).toMatchObject({
      state: PackState.Partial,
      missing: ['the agent command in your shell profile, with --codex (an older one is in /Users/ada/.bashrc)']
    });
    expect(status([], true).state).toBe(PackState.Ready);
  });

  test('a pack with every required part is ready, its optional parts still off listed apart', () => {
    const helpdesk = probe({
      allow: without(PACKS.helpdesk.grants, 'helpdesk_note', 'helpdesk_assign'),
      connections: { github: 0, database: 0, helpdesk: 1 }
    });
    expect(statusOf('helpdesk', helpdesk)).toMatchObject({
      state: PackState.Ready,
      missing: [],
      optional: ['draft notes and assigning']
    });
  });

  test('Search needs its permission and a Perplexity key, or a SerpAPI one where a heartbeat on Codex can use it', () => {
    const grant = new Set(PACKS.search.grants);
    const withKey = (only: string, wired = false) =>
      statusOf(
        'search',
        probe({
          allow: grant,
          key: (name) => name === only,
          hosts: { codex: { installed: wired, wired }, antigravity: { installed: false, wired: false } }
        })
      );
    expect(withKey('PERPLEXITY_API_KEY').state).toBe(PackState.Ready);
    expect(withKey('SERPAPI_KEY').missing).toEqual(['a Perplexity key (PERPLEXITY_API_KEY)']);
    expect(withKey('SERPAPI_KEY', true).state).toBe(PackState.Ready);
    expect(statusOf('browser', probe({ allow: new Set(PACKS.browser.grants) })).state).toBe(PackState.Ready);
  });

  test('Media is ready once its programs answer, and asks for yap only on a Mac', () => {
    const answers =
      (...names: string[]) =>
      (name: string): boolean =>
        names.includes(name);
    expect(statusOf('media', probe({ command: answers('uvx', 'ffmpeg', 'yap') })).state).toBe(PackState.Ready);
    expect(statusOf('media', probe({ command: answers('uvx', 'ffmpeg') })).missing).toEqual([
      'yap, for speech on this Mac (macOS 26+)'
    ]);
    expect(statusOf('media', probe({ macos: false, command: answers('uvx', 'ffmpeg') })).state).toBe(
      PackState.Ready
    );
  });

  test("Video is ready with the built-in film alone; an adapter's parts are optional on top", () => {
    const allow = new Set(PACKS.video.grants);
    const adapter = { label: 'explainroo: its models', ok: false, optional: true };
    expect(statusOf('video', probe({ allow, video: [{ label: 'ffmpeg', ok: true }, adapter] })).state).toBe(PackState.Ready);
    expect(statusOf('video', probe({ allow, video: [{ label: 'ffmpeg', ok: false }, adapter] })).missing).toEqual(['ffmpeg']);
    expect(PACKS.video.grants).not.toContain(mcp(['video_setup'])[0]);
  });

  test('a pack with some of its parts is half-done, naming what is left', () => {
    expect(statusOf('github', probe({ allow: new Set(PACKS.github.grants) }))).toMatchObject({
      state: PackState.Partial,
      missing: ['gh kept out of the shell', 'a GitHub token']
    });
    expect(
      statusOf('helpdesk', probe({ allow: without(PACKS.helpdesk.grants, 'helpdesk_note', 'helpdesk_assign') }))
    ).toMatchObject({ missing: ['a helpdesk login'], optional: ['draft notes and assigning'] });
  });

  test('SEO granted for one capability is set up: each capability is optional by design', () => {
    expect(statusOf('seo', probe({ allow: new Set(mcp(['page_speed_audit'])) })).state).toBe(PackState.Ready);
  });

  test('finances is half-done until each company lists its accounts', () => {
    const entities = [
      { slug: 'acme', company: true, accounts: false },
      { slug: 'ada', company: false, accounts: false }
    ];
    expect(statusOf('finances', probe({ finances: entities }))).toMatchObject({
      state: PackState.Partial,
      missing: ["acme's bank accounts"],
      optional: ['categorising rules (RULES.md)']
    });
  });

  test('Xcode and Oppi for Mac are offered only on a Mac', () => {
    expect(statusOf('xcode', probe({ macos: false })).available).toBe(false);
    expect(statusOf('macApp', probe({ macos: false })).available).toBe(false);
    expect(statusOf('macApp', probe({ macApp: true }))).toMatchObject({ available: true, state: PackState.Ready });
  });

  test('Codex and Antigravity are offered only where their CLI answers, and set up once the agent is wired in', () => {
    const hosts = (installed: boolean, wired: boolean): Probe['hosts'] => ({
      codex: { installed, wired },
      antigravity: { installed, wired }
    });
    expect(statusOf('codex', probe({ hosts: hosts(false, false) })).available).toBe(false);
    expect(statusOf('antigravity', probe({ hosts: hosts(false, false) })).available).toBe(false);
    expect(statusOf('codex', probe()).state).toBe(PackState.New);
    expect(statusOf('antigravity', probe({ hosts: hosts(true, true) })).state).toBe(PackState.Ready);
  });

  test('Browser is always recommended, GitHub once a code path is set, and nothing else', () => {
    const recommended = (extra: Partial<Probe>) => packIds().filter((id) => statusOf(id, probe(extra)).recommended);
    expect(recommended({})).toEqual(['browser']);
    expect(recommended({ env: { AGENT_CODE_PATH: '/code' } })).toEqual(['browser', 'github']);
    expect(recommended({ allow: new Set(PACKS.browser.grants) })).toEqual([]);
  });

  test('no label or blurb carries angle brackets, which hosts escape in tool output', () => {
    const texts = packIds().flatMap((id) => {
      const def: PackDef = PACKS[id];
      return [
        def.label,
        def.blurb,
        ...def.parts(probe({ finances: [{ slug: 'acme', company: true, accounts: false }] })).map((part) => part.label)
      ];
    });
    expect(texts.filter((text) => /[<>]/.test(text))).toEqual([]);
  });

  test("a pack's own MCP server is not one of the operator's remote servers", () => {
    expect(statusOf('mcp', probe({ mcpServers: ['xcode'] })).state).toBe(PackState.New);
    expect(statusOf('mcp', probe({ mcpServers: ['xcode', 'linear'] })).state).toBe(PackState.Ready);
    const hosts = { ...probe().hosts, codex: { installed: true, wired: true } };
    const onCodex = (codexServers: string[]) => statusOf('mcp', probe({ mcpServers: ['xcode', 'linear'], codexServers, hosts }));
    expect(onCodex([]).state, 'Codex runs only the servers its own config names').toBe(PackState.Partial);
    expect(onCodex(['linear']).state).toBe(PackState.Ready);
  });
});

describe('readProbe', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  test('reads grants from both settings layers, env, .mcp.json and finance profiles', () => {
    const home = mkdtempSync(join(tmpdir(), 'packs-probe-'));
    dirs.push(home);
    const write = (file: string, body: string): void => {
      mkdirSync(dirname(join(home, file)), { recursive: true });
      writeFileSync(join(home, file), body);
    };
    write('.claude/settings.json', JSON.stringify({ permissions: { allow: ['a'], deny: ['Bash(gh *)'] } }));
    write('.claude/settings.local.json', JSON.stringify({ permissions: { allow: ['b'] }, env: { GSC_SITE_URL: 'x' } }));
    write('.mcp.json', JSON.stringify({ mcpServers: { xcode: {}, linear: {} } }));
    write(
      'projects/finances/entities/acme.md',
      '---\nkind: company\n---\n\n## Accounts\n\n```yaml\n- { id: acme-main }\n```\n'
    );
    write('projects/finances/entities/ada.md', '---\nkind: individual\n---\n');
    write(
      'projects/finances/entities/beta.md',
      '---\nname: Beta\n---\n\n## Accounts\n\n## Obligations\n\n```yaml\n- { id: sst, title: SST }\n```\n'
    );
    write('user/.zshrc', 'agent() {\n  bun "$PWD/.state/secrets/launch.js" # .env.claude.json\n}\n');
    const read = readProbe(home, join(home, 'user'));
    expect([...read.allow].toSorted()).toEqual(['a', 'b']);
    expect(read.agentCommand).toEqual(process.platform === 'win32' ? undefined : { current: true, older: [] });
    expect(read.codexCommand).toEqual(
      process.platform === 'win32' ? undefined : { current: false, older: [join(home, 'user', '.zshrc')] }
    );
    expect(read.deny.has('Bash(gh *)')).toBe(true);
    expect(read.env.GSC_SITE_URL).toBe('x');
    expect(read.mcpServers).toEqual(['xcode', 'linear']);
    expect(read.finances).toEqual([
      { slug: 'acme', company: true, accounts: true },
      { slug: 'ada', company: false, accounts: false },
      { slug: 'beta', company: true, accounts: false }
    ]);
  });
});
