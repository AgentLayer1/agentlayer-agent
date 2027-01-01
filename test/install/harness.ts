import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';

export const ROOT = PLUGIN_SOURCE_ROOT;
const FRONT_DOOR = join(ROOT, 'install.sh');
const MAC_GUIDE = join(ROOT, 'install', 'macos.sh');
export const LINUX_GUIDE = join(ROOT, 'install', 'linux.sh');

// Nothing real is reachable from a pretend machine: PATH holds only its logging stubs and the system's own /usr/bin and /bin.
interface Machine {
  base: string;
  home: string;
  bin: string;
  apps: string;
  userApps: string;
  toolDirs: string;
  tmp: string;
  log: string;
  plugins: string;
}

// macOS checks every new executable on its first launch (about 0.3s each), so each distinct stub is written once
// and hard-linked into the machines that use it. Every suite shares the folder, so one that cleaned up is made again.
const stubs = mkdtempSync(join(tmpdir(), 'guide-stubs-'));
const made: string[] = [];

export const cleanUp = (): void => {
  running.forEach(stop);
  running.clear();
  [stubs, ...made.splice(0)].forEach((dir) => rmSync(dir, { recursive: true, force: true }));
};

export const stub = (machine: Machine, name: string, body: string, dir = machine.bin): void => {
  // One log line per call, even when an argument (a bun -e script) spans several.
  const script = `#!/bin/bash\nall="$*"\nprintf '%s %s\\n' "${name}" "\${all//$'\\n'/ }" >> "$STUB_LOG"\n${body}\n`;
  const cached = join(stubs, createHash('sha256').update(script).digest('hex'));
  if (!existsSync(cached)) {
    mkdirSync(stubs, { recursive: true });
    writeFileSync(cached, script);
    chmodSync(cached, 0o755);
  }
  mkdirSync(dir, { recursive: true });
  // Removed first, so restubbing a name never writes through a link into every other machine's copy.
  rmSync(join(dir, name), { force: true });
  linkSync(cached, join(dir, name));
};

const tool = (machine: Machine, name: string, version: string, dir = machine.bin): void =>
  stub(machine, name, `[ "$1" = --version ] && echo "${name} ${version}"\nexit 0`, dir);

export const app = (machine: Machine, name: string, version: string, dir = machine.apps): void => {
  const contents = join(dir, `${name}.app`, 'Contents');
  mkdirSync(contents, { recursive: true });
  writeFileSync(
    join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`
  );
};

export const agentHome = (machine: Machine, name: string, plugin = 'agentlayer'): string => {
  const home = join(machine.home, 'Documents', 'Agents', name);
  mkdirSync(join(home, '.state'), { recursive: true });
  writeFileSync(join(home, '.state', 'version.json'), JSON.stringify({ plugin }, null, 2));
  writeFileSync(join(home, 'SOUL.md'), '# Soul\n');
  return home;
};

interface DevMarketplace {
  name: string;
  plugins: { name: string; dependencies?: (string | { name: string; marketplace?: string })[] }[];
}

export const pluginFolder = (
  machine: Machine,
  name: string,
  options: { clone?: boolean; packages?: boolean; plugin?: string; marketplace?: DevMarketplace } = {}
): string => {
  const root = join(machine.base, name);
  mkdirSync(join(root, 'src'), { recursive: true });
  if (options.clone) {
    mkdirSync(join(root, '.claude-plugin'), { recursive: true });
    writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: options.plugin ?? 'agentlayer' }, null, 2));
  }
  if (options.marketplace) {
    writeFileSync(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify(options.marketplace, null, 2));
  }
  if (options.packages) {
    ['chromium-1223', 'chromium_headless_shell-1223'].forEach((name) => {
      const browser = join(root, 'node_modules', 'playwright-core', '.local-browsers', name);
      mkdirSync(browser, { recursive: true });
      writeFileSync(join(browser, 'INSTALLATION_COMPLETE'), '');
    });
  }
  return root;
};

// Claude Code reports a plugin run from a folder (a dev marketplace) with readFromFolder; one from a marketplace has
// only its cache folder.
export const plugins = (
  machine: Machine,
  entries: { home: string; root: string; source?: string; plugin?: string; enabled?: boolean; scope?: string; dev?: boolean }[]
): void =>
  writeFileSync(
    machine.plugins,
    JSON.stringify(
      entries.map(({ home, root, source = 'agentlayer', plugin = 'agentlayer', enabled = true, scope = 'local', dev = source.endsWith('-dev') }) => ({
        id: `${plugin}@${source}`,
        scope,
        ...(scope === 'user' ? {} : { projectPath: home }),
        installPath: root,
        ...(dev ? { readFromFolder: root } : {}),
        enabled
      }))
    )
  );

// The LaunchServices handlers Finder's Change All writes: content type → bundle id.
export const defaultApps = (machine: Machine, handlers: Record<string, string>): void => {
  const dir = join(machine.home, 'Library', 'Preferences', 'com.apple.LaunchServices');
  mkdirSync(dir, { recursive: true });
  const entries = Object.entries(handlers)
    .map(
      ([type, app]) =>
        `<dict><key>LSHandlerContentType</key><string>${type}</string><key>LSHandlerRoleAll</key><string>${app}</string></dict>`
    )
    .join('');
  writeFileSync(
    join(dir, 'com.apple.launchservices.secure.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>LSHandlers</key><array>${entries}</array></dict></plist>\n`
  );
};

export const EDITOR_DEFAULTS = {
  'public.plain-text': 'com.coteditor.coteditor',
  'public.json': 'com.coteditor.coteditor',
  'net.daringfireball.markdown': 'app.cyan.markedit'
};

export const everything = (machine: Machine): void => {
  ['brew', 'uv', 'gh', 'jq'].forEach((name) => tool(machine, name, '1.0.0'));
  stub(machine, 'pdftoppm', 'echo "pdftoppm version 26.09.0" >&2\nexit 0');
  stub(machine, 'xcode-select', '[ "$1" = -p ] && echo /Library/Developer/CommandLineTools\nexit 0');
  ['CotEditor', 'MarkEdit', 'Rex', 'Oppi', 'Visual Studio Code'].forEach((name) => app(machine, name, '1.0'));
  defaultApps(machine, EDITOR_DEFAULTS);
};

// fnm reports its default Node only when STUB_FNM_NODE names one.
export const fnm = (machine: Machine): void =>
  stub(machine, 'fnm', '[ "$1" = exec ] && [ -n "$STUB_FNM_NODE" ] && echo "v$STUB_FNM_NODE" && exit 0\nexit 1');

// bun -e parses JSON for the guide, so it runs the real bun. The plugin's CLI lists
// the footprint with the real CLI, which reads only the pretend machine (its HOME) and writes nothing.
export const bun = (machine: Machine, dir = machine.bin): void =>
  stub(
    machine,
    'bun',
    `case "$1" in
  --version) echo "\${STUB_BUN:-1.4.4}" ;;
  -e) shift; exec "$REAL_BUN" -e "$@" ;;
  */src/cli.ts)
    if [ "$2" = footprint ]; then shift; BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 exec "$REAL_BUN" "$REAL_CLI" "$@"; fi ;;
esac
exit 0`,
    dir
  );

export const withCodex = (machine: Machine): void =>
  stub(machine, 'codex', '[ "$1" = --version ] && echo "codex-cli ${STUB_CODEX:-0.180.0}"\nexit 0');

export const withoutClaude = (machine: Machine): void => rmSync(join(machine.bin, 'claude'));

interface CodexCopy {
  market: string;
  source: string;
  local?: boolean;
  enabled?: boolean;
  /** The version in Codex's own folder; none for one it has yet to fetch. */
  version?: string;
}

/** What `codex plugin marketplace add` and `codex plugin add` leave in the operator's Codex folder. */
export const codexPlugins = (machine: Machine, copies: CodexCopy[]): void => {
  const dir = join(machine.home, '.codex');
  mkdirSync(dir, { recursive: true });
  const tables = copies.map(({ market, source, local = false, enabled = true }) =>
    [
      `[marketplaces.${market}]`,
      `source_type = "${local ? 'local' : 'git'}"`,
      `source = "${source}"`,
      `[plugins."agentlayer@${market}"]`,
      `enabled = ${enabled}`
    ].join('\n')
  );
  writeFileSync(join(dir, 'config.toml'), `${tables.join('\n\n')}\n`);
  copies.forEach(({ market, version }) => {
    if (version) {
      codexFetched(machine, version, market);
    }
  });
};

/** What Codex has of a version, as far as the guide reads it; one from before 1.8.2 has no connect script. */
export const codexFetched = (machine: Machine, version: string, market = 'agentlayer', connects = true): void => {
  const scripts = join(machine.home, '.codex', 'plugins', 'cache', market, 'agentlayer', version, 'skills', 'init', 'scripts');
  mkdirSync(scripts, { recursive: true });
  if (connects) {
    writeFileSync(join(scripts, 'codex-connect.ts'), '');
  }
};

/** The fixed copy plugin-copy.ts makes. */
export const codexCopy = (machine: Machine, version: string, packages = true, market = 'agentlayer'): string => {
  const root = pluginFolder(machine, join('home', '.local', 'state', 'agentlayer', 'plugin'), { clone: true, packages });
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'agentlayer', version }, null, 2));
  writeFileSync(join(root, '.codex-marketplace.json'), JSON.stringify({ marketplace: market }, null, 2));
  return root;
};

/** What the connection step writes into an agent's folder, as far as the guide reads it. */
export const wired = (folder: string, root: string): void => {
  ['.claude', '.codex', join('.state', 'updates')].forEach((name) => mkdirSync(join(folder, name), { recursive: true }));
  writeFileSync(join(folder, '.gitignore'), '.state/*\n');
  writeFileSync(join(folder, '.claude', 'settings.json'), '{}');
  writeFileSync(join(folder, '.codex', 'hooks.json'), JSON.stringify({ command: `bun "${root}/src/cli.ts" guard` }));
  writeFileSync(
    join(folder, '.codex', 'config.toml'),
    `[mcp_servers.agentlayer]\ncommand = "bun"\nargs = ["${root}/src/server.ts"]\n`
  );
};

export const machine = (): Machine => {
  const base = mkdtempSync(join(tmpdir(), 'guide-'));
  made.push(base);
  const made_ = {
    base,
    home: join(base, 'home'),
    bin: join(base, 'bin'),
    apps: join(base, 'Applications'),
    userApps: join(base, 'home', 'Applications'),
    toolDirs: join(base, 'tool-dirs'),
    tmp: join(base, 'tmp'),
    log: join(base, 'calls.log'),
    plugins: join(base, 'plugins.json')
  };
  [made_.home, made_.bin, made_.apps, made_.tmp].forEach((dir) => mkdirSync(dir, { recursive: true }));
  writeFileSync(made_.log, '');
  writeFileSync(made_.plugins, '[]');
  stub(made_, 'sw_vers', 'echo "${STUB_MACOS:-27.2}"');
  stub(made_, 'xcode-select', 'exit 2');
  stub(
    made_,
    'claude',
    `case "$1" in
  --version) echo "\${STUB_CLAUDE:-2.1.357} (Claude Code)" ;;
  plugin) [ "$2" = list ] && cat "$STUB_PLUGINS" ;;
esac
exit 0`
  );
  bun(made_);
  tool(made_, 'node', 'v24.11.1');
  ['open', 'pbcopy'].forEach((name) => stub(made_, name, 'exit 0'));
  stub(made_, 'shell', '[ -n "$STUB_SHELL_DOES" ] && sh -c "$STUB_SHELL_DOES"\nexit 0');
  return made_;
};

interface Run {
  code: number | null;
  out: string;
  calls: string[];
  changes: string[];
}

// Every file and folder in the fixture with its permissions, size and modified time, so a run that changes it shows up,
// whatever binary it used. The stubs' own call log is the one file allowed to change. Writes outside the fixture
// (an absolute path elsewhere) aren't seen.
const snapshot = (machine: Machine): Map<string, string> =>
  new Map(
    readdirSync(machine.base, { recursive: true, encoding: 'utf-8' })
      .filter((path) => path !== 'calls.log')
      .map((path) => {
        const stat = statSync(join(machine.base, path));
        return [path, stat.isDirectory() ? `dir:${stat.mode}` : `${stat.mode}:${stat.size}:${stat.mtimeMs}`];
      })
  );

const changed = (before: Map<string, string>, after: Map<string, string>): string[] =>
  [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path)).sort();

const environment = (machine: Machine, extra: Record<string, string>): Record<string, string> => ({
  PATH: `${machine.bin}:/usr/bin:/bin`,
  HOME: machine.home,
  // Inside the fixture, so the snapshot sees temp files too.
  TMPDIR: machine.tmp,
  LANG: 'en_US.UTF-8',
  NO_COLOR: '1',
  TERM: 'dumb',
  SHELL: join(machine.bin, 'shell'),
  AL_TOOL_DIRS: machine.toolDirs,
  // The pack questions are their own tests; everywhere else they'd shift the keys a run types.
  AL_PACKS: 'none',
  AL_APP_DIRS: `${machine.apps}:${machine.userApps}`,
  STUB_LOG: machine.log,
  STUB_PLUGINS: machine.plugins,
  REAL_BUN: process.execPath,
  REAL_CLI: join(ROOT, 'src', 'cli.ts'),
  ...extra
});

const calls = (machine: Machine): string[] => readFileSync(machine.log, 'utf-8').split('\n').filter(Boolean);

// Under the tests' 30s timeout: a timed-out test never stops what it spawned, and a run whose fixture is then deleted
// under it can spin for days. Each run leads its own process group, so stopping it stops its stubs too.
const RUN_LIMIT_MS = 25_000;
const running = new Set<number>();

const stop = (pid: number): void => {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // The group has already exited.
  }
};

const collect = (child: ReturnType<typeof spawn>, machine: Machine, input: string, before: Map<string, string>): Promise<Run> =>
  new Promise((done) => {
    const { pid } = child;
    if (pid !== undefined) {
      running.add(pid);
    }
    const limit = setTimeout(() => pid !== undefined && stop(pid), RUN_LIMIT_MS);
    let out = '';
    child.stdout?.on('data', (chunk) => (out += chunk));
    child.stderr?.on('data', (chunk) => (out += chunk));
    child.stdin?.end(input);
    child.on('close', (code) => {
      clearTimeout(limit);
      if (pid !== undefined) {
        stop(pid);
        running.delete(pid);
      }
      done({ code, out, calls: calls(machine), changes: changed(before, snapshot(machine)) });
    });
  });

export const guide = (machine: Machine, args: string[], keys = '', env: Record<string, string> = {}, script = MAC_GUIDE): Promise<Run> => {
  const before = snapshot(machine);
  const child = spawn('/bin/bash', [script, ...args], { env: environment(machine, env), detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  return collect(child, machine, keys, before);
};

// Detached, so the front door never finds the terminal running the tests and waits on it.
export const frontDoor = (
  machine: Machine,
  args: string[],
  options: { script?: string; env?: Record<string, string> } = {}
): Promise<Run> => {
  const piped = options.script !== undefined;
  const before = snapshot(machine);
  const child = spawn('/bin/bash', piped ? ['-s', '--', ...args] : [FRONT_DOOR, ...args], {
    env: environment(machine, options.env ?? {}),
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  return collect(child, machine, options.script ?? '', before);
};

// Every call a guide may make. Anything else that reaches a stub is a change, and fails the test.
const READ_ONLY = [
  /^\S+ --version$/,
  /^sw_vers -productVersion$/,
  /^xcode-select -p$/,
  /^pdftoppm -v$/,
  /^ffmpeg -version$/,
  /^claude plugin list --json$/,
  /^bun -e /,
  /^fnm exec --using=default node --version$/,
  /^bun \S+\/src\/cli\.ts footprint( --(steps|no-banner|home=\S+|id=.+))*$/,
  /^shell -l$/,
  /^pbcopy $/,
  /^open https?:\/\/\S+$/,
  /^uname -s$/,
  /^uname -sr$/,
  /^ldd \S+$/,
  /^curl .* https:\/\/raw\.githubusercontent\.com\/AgentLayer1\/agentlayer-agent\/v\d+\.\d+\.\d+\/install\/\S+ -o \S+$/
];

// Calls outside the allowlist, and any file a run changed.
export const changingCalls = (run: Run): string[] => [
  ...run.calls.filter((call) => !READ_ONLY.some((pattern) => pattern.test(call.split('\n')[0] ?? ''))),
  ...run.changes.map((path) => `changed ${path}`)
];
