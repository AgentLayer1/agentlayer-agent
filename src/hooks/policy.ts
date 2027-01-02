/**
 * The home's Claude rules applied by a host whose own permission rules can't hold them (path rules there take no
 * globs): every deny refused, every call that asks in Claude Code put to the operator through the host's own prompt,
 * and every tool of the agent's own server, or another MCP tool the home grants, approved. Read from the home's
 * effective settings on each call, so nothing derived from them can go stale.
 */
import { MCP_PREFIX } from '@/config';
import { gitParts, plainTexts } from '@/hooks/guard';
import { commandWords, scanShell, type ShellCommand, type ShellDialect } from '@/hooks/shell-scan';
import { coversTool } from '@/home/settings-scope';
import { sandboxWritesOf, workRootsOf } from '@/home/work-roots';
import type { PolicyDecision, ToolCall } from '@/hosts/contract';
import { isRecord, stringsOf } from '@/shared/json-block';
import { PLUGIN_SOURCE_ROOT, pluginName, RUNTIME_DIR } from '@/shared/naming';
import { isInside, nativeForm, pathKey, resolvedGlob, resolvedPath } from '@/shared/paths';
import { homedir, tmpdir } from 'node:os';
import { posix, win32 } from 'node:path';

type Json = Record<string, unknown>;

export interface PolicyContext {
  home: string;
  /** The folder relative paths in the call are read against. */
  cwd: string;
  /** The home's effective Claude settings: the user-level file under the home's two. */
  settings: Json;
  /** Folders the host keeps for the session itself, inside the home's bounds. */
  hostFolders?: string[];
  /** The platform the call's paths are spelled for; this machine's when absent. */
  platform?: NodeJS.Platform;
  /** The language of the host's shell commands; POSIX when absent. */
  shell?: ShellDialect;
}

/** The one wiring entry that is a file, not a folder. */
const MCP_FILE = '.mcp.json';
/** What a home holds that the host's tools never write: the rules, and every host's wiring. */
export const WIRING = ['.agents', '.claude', '.codex', MCP_FILE];
/** The agent's own tool that writes the wiring: asked about before every call, whatever the home allows; a deny still refuses it. */
export const WIRING_WRITE = 'wiring_write';
/** Codex's registration passes this beside its own prompt for that tool, so a home wired before either never offers it unasked. */
export const WIRING_WRITE_FLAG = '--offer-wiring-write';

/** Saves the first setup's answers in the wiring (home/setup-answers.ts), asked about once, by what was answered. */
export const SETUP_ANSWERS = 'setup_answers';
/**
 * Its own flag, never the wiring tool's: a home wired before this tool has no prompt for it in its Codex config, and there
 * it would run unasked.
 */
export const SETUP_ANSWERS_FLAG = '--offer-setup-answers';
/** Codex's registration passes this when the agent's server asks the operator itself (home/ask-operator.ts). */
export const ASK_OPERATOR_FLAG = '--ask-operator';
const FROM_CLAUDE = 'Claude Code asks before this';
const WRAPPERS = new Set(['command', 'env', 'exec', 'nice', 'nohup', 'sudo', 'time', 'timeout', 'xargs']);
/** A wrapper's own flags, assignments and numbers (`env A=1`, `nice -n 5`, `timeout 10`) come before the command it runs. */
const WRAPPER_ARGUMENT = /^-|=|^\d+[a-z]?$/;
/** A shell's flag that runs its next word as a script: `-c`, or one in a cluster (`-lc`, `-ec`). */
const SCRIPT_FLAG = /^-[a-z]*c[a-z]*$/;
const POWERSHELL_FLAG = /^-(?:c|command)$/i;
/** Each shell that runs a script it is handed, the flag that hands it over, and how that script is written. */
const SHELLS: Record<string, { flag: RegExp; dialect: ShellDialect }> = {
  sh: { flag: SCRIPT_FLAG, dialect: 'posix' },
  bash: { flag: SCRIPT_FLAG, dialect: 'posix' },
  zsh: { flag: SCRIPT_FLAG, dialect: 'posix' },
  pwsh: { flag: POWERSHELL_FLAG, dialect: 'powershell' },
  powershell: { flag: POWERSHELL_FLAG, dialect: 'powershell' },
  // cmd escapes with `^`, but like PowerShell it reads a backslash as a plain character.
  cmd: { flag: /^\/[ck]$/i, dialect: 'powershell' }
};
const HOME_WORD: Record<ShellDialect, RegExp> = {
  posix: /^(?:~|\$HOME|\$\{HOME\})(?=$|\/)/,
  powershell: /^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$\{env:USERPROFILE\})(?=$|[\\/])/i
};

/** A command word as rules name it: its base name, either separator, without Windows' `.exe`. */
const commandName = (word: string): string => win32.basename(word).replace(/\.exe$/i, '');

/** The script a shell runs (`sh -c 'gh pr list'`, `bash -lc …`, `pwsh -Command …`), when the words are one. */
const innerScript = (words: string[]): { script: string; dialect: ShellDialect } | undefined => {
  const shell = SHELLS[(words[0] ?? '').toLowerCase()];
  // PowerShell and cmd run the rest of the line; a POSIX shell runs the one word after its flag.
  const script = shell?.dialect === 'powershell' && words.length > 2 ? words.slice(2).join(' ') : words[2];
  return shell && script !== undefined && shell.flag.test(words[1] ?? '')
    ? { script, dialect: shell.dialect }
    : undefined;
};

/** A word naming a path from the user's home (`~/x`, `$HOME/x`, PowerShell's `$env:USERPROFILE\x`) as the path it names. */
const fromUserHome = (word: string, dialect: ShellDialect): string => word.replace(HOME_WORD[dialect], () => homedir());

/** One permissions list; a list or a `permissions` that is there but malformed throws, so the check fails closed. */
const rulesOf = (settings: Json, list: 'allow' | 'ask' | 'deny'): string[] => {
  const { permissions } = settings;
  if (permissions === undefined) {
    return [];
  }
  if (!isRecord(permissions)) {
    throw new Error("the Claude settings' permissions is not an object");
  }
  const value = permissions[list];
  if (value !== undefined && !Array.isArray(value)) {
    throw new Error(`the Claude settings' permissions.${list} is not a list`);
  }
  return stringsOf(value);
};

/** A path body that matches every path, for a bare `Read`, `Edit` or `Write` rule. */
const ANY_PATH = '**';

/**
 * Whose path rules hold a write, per list; a read or search is held by Read rules alone. A Read deny or ask holds a
 * write too, the cautious way. An allow grants only as Claude Code's does: Edit for any file edit or write, never a
 * Write rule, which Claude Code doesn't match.
 */
const WRITE_TOOLS = {
  allow: ['Edit'],
  ask: ['Read', 'Edit', 'Write'],
  deny: ['Read', 'Edit', 'Write']
} as const;

/** The bodies of one tool's rules (`Read(./x)` → `./x`), a bare rule (`"Read"`) as `all`, which covers every call. */
const bodies = (rules: string[], tool: string, all?: string): string[] =>
  rules.flatMap((rule) =>
    rule === tool && all !== undefined
      ? [all]
      : rule.startsWith(`${tool}(`) && rule.endsWith(')')
        ? [rule.slice(tool.length + 1, -1)]
        : []
  );

/** How one decision reads and compares paths, settled once from the context. */
interface Scope {
  platform: NodeJS.Platform;
  windows: boolean;
  dialect: ShellDialect;
  home: string;
  /** A path from the call, absolute, symlinks resolved, in the platform's own form. */
  target: (path: string) => string;
  /** Symlinks resolve only on the machine the paths belong to; a path spelled for another platform stays as written. */
  canonical: (path: string) => string;
  within: (child: string, parent: string) => boolean;
  join: (...parts: string[]) => string;
}

const scopeOf = (context: PolicyContext): Scope => {
  const platform = context.platform ?? process.platform;
  const windows = platform === 'win32';
  const api = windows ? win32 : posix;
  const canonical = (path: string): string => (platform === process.platform ? resolvedPath(path) : path);
  return {
    platform,
    windows,
    dialect: context.shell ?? 'posix',
    home: canonical(context.home),
    target: (path) => canonical(api.resolve(nativeForm(context.cwd, platform), nativeForm(path, platform))),
    canonical,
    within: (child, parent) => isInside(child, parent, platform),
    join: (...parts) => api.join(...parts)
  };
};

const inWiring = (target: string, scope: Scope): boolean =>
  WIRING.some((name) => scope.within(target, scope.canonical(scope.join(scope.home, name))));

/**
 * A path read against the home and resolved, when it lands in the home's wiring and in the home itself (a wiring
 * folder linked elsewhere counts as wiring when refusing a write, never when making one); null for anything else.
 * `.mcp.json` is a file, so only the file itself qualifies, never a path under it.
 */
export const wiringTarget = (path: string, home: string): string | null => {
  const scope = scopeOf({ home, cwd: home, settings: {} });
  const target = scope.target(path);
  const mcp = scope.canonical(scope.join(scope.home, MCP_FILE));
  return inWiring(target, scope) && scope.within(target, scope.home) && (target === mcp || !scope.within(target, mcp))
    ? target
    : null;
};

/** A Claude path rule as an absolute glob: `//x` from the root, `~/x` from the user's home, anything else from the home. */
const absoluteGlob = (rule: string, scope: Scope): string =>
  rule.startsWith('//')
    ? rule.slice(1)
    : rule.startsWith('~/')
      ? scope.join(homedir(), rule.slice(2))
      : rule.startsWith('**')
        ? rule
        : scope.join(scope.home, rule);

/**
 * Path rules compiled once per decision: each glob, the folder form of it, and the folder a `/**` glob covers, so a
 * search rooted there meets the rule, matched against a path in the form the platform compares. A Windows rule through
 * a symlink or junction matches only as spelled (TODO(windows)).
 */
const pathMatcher = (rules: string[], scope: Scope): ((path: string) => boolean) => {
  const globs = rules
    .map((rule) => absoluteGlob(rule, scope))
    .map((glob) => (scope.windows ? pathKey(glob, scope.platform) : resolvedGlob(glob)))
    .flatMap((glob) => [glob, glob.replace(/\/?$/, '/**'), ...(glob.endsWith('/**') ? [glob.slice(0, -3)] : [])])
    .map((glob) => new Bun.Glob(glob));
  return (path) => {
    const key = pathKey(path, scope.platform);
    return globs.some((glob) => glob.match(key));
  };
};

/** A Claude MCP rule as a server and a tool (`*` for every tool), the plugin's own server under its plugin name. */
const mcpRule = (rule: string): { server: string; tool: string } | null => {
  const own = new RegExp(`^mcp__plugin_${pluginName()}_[^_]+__(.+)$`).exec(rule);
  if (own?.[1]) {
    return { server: pluginName(), tool: own[1] };
  }
  const other = /^mcp__([^_]+(?:_[^_]+)*?)(?:__(.+))?$/.exec(rule);
  return other?.[1] ? { server: other[1], tool: other[2] ?? '*' } : null;
};

/** Whether an allow rule grants this tool: named whole, or by its whole server. A narrower pattern grants nothing here. */
const grantsMcp = (rules: string[], server: string, tool: string): boolean =>
  rules
    .map(mcpRule)
    .some((rule) => rule !== null && rule.server === server && (rule.tool === '*' || rule.tool === tool));

/** Whether an ask or a deny rule covers this tool, the agent's own under either name a rule can give its server. */
const holdsMcp = (rules: string[], server: string, tool: string): boolean =>
  [`mcp__${server}__${tool}`, ...(server === pluginName() ? [`${MCP_PREFIX}${tool}`] : [])].some((name) =>
    rules.some((rule) => coversTool(rule, name))
  );

/** A command as typed, then as each wrapper in front of it runs it, the command itself last. */
const layersOf = (words: string[]): string[][] => {
  const [first = '', ...rest] = words;
  const name = commandName(first);
  if (!WRAPPERS.has(name.toLowerCase())) {
    return [[name, ...rest]];
  }
  const start = rest.findIndex((word) => !WRAPPER_ARGUMENT.test(word));
  return [[name, ...rest], ...(start < 0 ? [[]] : layersOf(rest.slice(start)))];
};

const commandText = (words: string[]): string[] => layersOf(words).at(-1) ?? [];

/** Each command as Claude's rules read it: the command word's base name, wrappers dropped, git's options skipped. */
const normalized = (commands: ShellCommand[]): string[] =>
  commands.flatMap((command) => {
    const words = commandText(plainTexts(command));
    const inner = innerScript(words);
    if (inner !== undefined) {
      return normalized(scanShell(inner.script, inner.dialect));
    }
    const { sub, args } = gitParts(command);
    return [(sub === undefined ? words : ['git', sub, ...args]).join(' ')];
  });

/** Each command with its wrappers, for a rule that names one, such as `sudo *`. */
const asTyped = (commands: ShellCommand[]): string[] =>
  commands.flatMap((command) => {
    const layers = layersOf(plainTexts(command));
    const inner = innerScript(layers.at(-1) ?? []);
    return [...layers.map((words) => words.join(' ')), ...(inner ? asTyped(scanShell(inner.script, inner.dialect)) : [])];
  });

/** `Bash(x:*)` is a prefix; any other body is a glob whose `*` spans spaces. PowerShell ignores case. */
const matchesCommand = (body: string, command: string, ignoreCase: boolean): boolean => {
  const [rule, text] = ignoreCase ? [body.toLowerCase(), command.toLowerCase()] : [body, command];
  if (rule.endsWith(':*')) {
    const prefix = rule.slice(0, -2);
    return text === prefix || text.startsWith(`${prefix} `);
  }
  const pattern = new RegExp(
    `^${rule
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`
  );
  return pattern.test(text);
};

/** Every word of every command, redirection targets included: the paths a shell command could read. */
const pathWords = (commands: ShellCommand[], dialect: ShellDialect): string[] =>
  commands.flatMap((command) => {
    const inner = innerScript(commandText(plainTexts(command)));
    return inner !== undefined
      ? pathWords(scanShell(inner.script, inner.dialect), inner.dialect)
      : commandWords(command)
          .filter((word) => !word.operator)
          .map((word) => fromUserHome(word.text, dialect));
  });

/** The bodies of the rules one list holds for shell commands. */
const shellRules = (settings: Json, list: 'ask' | 'deny', powershell: boolean): string[] => {
  const rules = rulesOf(settings, list);
  return [...bodies(rules, 'Bash', '*'), ...(powershell ? bodies(rules, 'PowerShell', '*') : [])];
};

/** What the shell reads as more than words, once quoted text that expands nothing is taken out. */
const BEYOND_WORDS: Record<ShellDialect, RegExp> = {
  posix: /[$`"'\\(){}<>&\n#~*?[\]]/,
  powershell: /[$`"'(){}<>&\n#~*?[\]@]/
};
const isWordsOnly = (command: string, dialect: ShellDialect): boolean =>
  !BEYOND_WORDS[dialect].test(
    command
      .trim()
      .replace(/'[^']*'|"[^"$`\\]*"/g, '')
      .replaceAll('&&', '')
  );

/**
 * Why a command is refused on a host whose own rules read only a command's first words, and only in a line of plain
 * words: one the home denies, however it is spelled, or one it asks about, spelled so the host's rule can't see it
 * (`git -C x push`, `( cd x && git push )`, `git push > log`). Spelled plainly, an ask is left to that rule.
 */
export const unseenByFirstWords = (command: string, settings: Json, dialect: ShellDialect): string | undefined => {
  const powershell = dialect === 'powershell';
  const [denies, asks] = [shellRules(settings, 'deny', powershell), shellRules(settings, 'ask', powershell)];
  const holds = (rules: string[], text: string): boolean => rules.some((body) => matchesCommand(body, text, powershell));
  const commands = scanShell(command, dialect);
  const readings = commands.map((each) => ({
    typed: each.words.map((word) => word.text).join(' '),
    texts: [...normalized([each]), ...asTyped([each])]
  }));
  const denied = [command.trim(), ...readings.flatMap(({ texts }) => texts)].find((text) => holds(denies, text));
  if (denied !== undefined) {
    return `Blocked: \`${denied.slice(0, 120)}\` is denied in this home.`;
  }
  const isPlain = isWordsOnly(command, dialect);
  const hidden = readings
    .filter(({ typed }) => !(isPlain && holds(asks, typed)))
    .flatMap(({ texts }) => texts)
    .find((text) => holds(asks, text));
  return (
    hidden &&
    `Blocked: this home asks about \`${hidden.slice(0, 120)}\`, and the rule that does can't see it written this way. ` +
      'Run it as a command of its own that starts with those words, with the folder it works in as the working directory ' +
      '(`workdir`), and no variables, brackets or redirects.'
  );
};

const shellDecision = (command: string, bypass: boolean, context: PolicyContext, scope: Scope): PolicyDecision => {
  const commands = scanShell(command, scope.dialect);
  const texts = normalized(commands);
  // A rule written across a pipe (`curl *|sh*`) reads the whole line; the rest read each command.
  const matched = [command.trim(), ...texts, ...asTyped(commands)];
  const powershell = scope.dialect === 'powershell';
  const denies = shellRules(context.settings, 'deny', powershell);
  const denied = matched.find((text) => denies.some((body) => matchesCommand(body, text, powershell)));
  if (denied !== undefined) {
    return { decision: 'deny', reason: `\`${denied}\` is denied in this home.` };
  }
  // A bare `Read` deny holds the file tools only: read into every command, it would refuse every command.
  const readDenied = pathMatcher(bodies(rulesOf(context.settings, 'deny'), 'Read'), scope);
  const secret = pathWords(commands, scope.dialect).find((word) => readDenied(scope.target(word)));
  if (secret !== undefined) {
    return { decision: 'deny', reason: `\`${secret}\` is a file this home denies reading.` };
  }
  const asks = shellRules(context.settings, 'ask', powershell);
  const asked = matched.find((text) => asks.some((body) => matchesCommand(body, text, powershell)));
  if (asked !== undefined) {
    return { decision: 'force_ask', reason: `${FROM_CLAUDE}: \`${asked}\`.` };
  }
  const sandbox = isRecord(context.settings.sandbox) ? context.settings.sandbox : {};
  const excluded = stringsOf(sandbox.excludedCommands);
  if (bypass && !(texts.length === 1 && excluded.some((rule) => matchesCommand(rule, texts[0] ?? '', powershell)))) {
    return { decision: 'force_ask', reason: 'This command asks to run outside the sandbox.' };
  }
  return null;
};

/**
 * An ask for a file outside the folders the home works in: the home, the plugin, the code folders its settings name, the
 * folders the sandbox may write, the temp folder and the host's own, as Claude Code keeps its tools to its working folders.
 */
const outsideBounds = (target: string, context: PolicyContext, scope: Scope): PolicyDecision => {
  const roots = [
    scope.home,
    PLUGIN_SOURCE_ROOT,
    tmpdir(),
    ...workRootsOf(scope.home, context.settings),
    ...sandboxWritesOf(context.settings),
    ...(context.hostFolders ?? [])
  ];
  return roots.some((root) => scope.within(target, scope.canonical(root)))
    ? null
    : {
        decision: 'force_ask',
        reason: `${target} is outside this home's folders (the home, its code folders and the plugin).`
      };
};

/** A search rooted at or above the secrets folder, or a folder a Read deny names without a glob. */
const reachesDenied = (target: string, context: PolicyContext, scope: Scope): boolean =>
  [
    scope.join(scope.home, RUNTIME_DIR, 'secrets'),
    ...bodies(rulesOf(context.settings, 'deny'), 'Read').map((rule) => absoluteGlob(rule, scope))
  ]
    .filter((anchor) => !/[*?[{]/.test(anchor))
    .some((anchor) => scope.within(scope.canonical(nativeForm(anchor, scope.platform)), target));

const pathDecision = (
  kind: 'read' | 'write' | 'search',
  path: string,
  context: PolicyContext,
  scope: Scope
): PolicyDecision => {
  const target = scope.target(path);
  const writing = kind === 'write';
  const covers = (list: 'allow' | 'ask' | 'deny'): boolean => {
    const rules = rulesOf(context.settings, list);
    return pathMatcher(
      (writing ? WRITE_TOOLS[list] : ['Read']).flatMap((tool) => bodies(rules, tool, ANY_PATH)),
      scope
    )(target);
  };
  if (covers('deny')) {
    return { decision: 'deny', reason: `${writing ? 'Writing ' : ''}${target} is denied in this home.` };
  }
  if (kind === 'search' && reachesDenied(target, context, scope)) {
    return { decision: 'deny', reason: 'This search would reach a folder the home denies; search a narrower folder.' };
  }
  if (writing && inWiring(target, scope)) {
    return {
      decision: 'deny',
      reason: `${target} holds the home's rules or wiring, which only the operator changes: write it with the agent's ${WIRING_WRITE} tool, which asks them first.`
    };
  }
  if (covers('ask')) {
    return { decision: 'force_ask', reason: `${FROM_CLAUDE}: ${writing ? 'writing' : 'reading'} ${target}.` };
  }
  return covers('allow') ? null : outsideBounds(target, context, scope);
};

const mcpDecision = (server: string, tool: string, context: PolicyContext): PolicyDecision => {
  if (holdsMcp(rulesOf(context.settings, 'deny'), server, tool)) {
    return { decision: 'deny', reason: `${server}/${tool} is denied in this home.` };
  }
  if (server === pluginName() && tool === WIRING_WRITE) {
    return {
      decision: 'force_ask',
      reason: "This changes the home's rules or wiring: check the file's path and its new content before allowing it."
    };
  }
  if (server === pluginName() && tool === SETUP_ANSWERS) {
    return {
      decision: 'force_ask',
      reason: "This saves these answers in the agent's settings, and lets it write the folder your code is in."
    };
  }
  if (holdsMcp(rulesOf(context.settings, 'ask'), server, tool)) {
    return { decision: 'force_ask', reason: `${FROM_CLAUDE}: ${server}/${tool}.` };
  }
  // The agent's own tools run unless asked or denied, as Codex runs them; another server's need an allow rule.
  return server === pluginName() || grantsMcp(rulesOf(context.settings, 'allow'), server, tool)
    ? { decision: 'auto_approve' }
    : null;
};

/** What the home's rules decide for this call; null leaves it to the host's own permissions. */
export const policyDecision = (call: ToolCall, context: PolicyContext): PolicyDecision => {
  switch (call.kind) {
    case 'shell':
      return shellDecision(call.command, call.bypass === true, context, scopeOf(context));
    case 'read':
    case 'write':
    case 'search':
      return pathDecision(call.kind, call.path, context, scopeOf(context));
    case 'mcp':
      return mcpDecision(call.server, call.tool, context);
    default:
      return null;
  }
};
