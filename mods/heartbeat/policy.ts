import { carriesEmail, carriesPrivateName, namesPrivateWord } from '../shared/private-names';
import type { Run, RunKind } from '../types';
import { SCOUT } from './agents';
import { ENGINE_TOOLS, SHELL_RULE, agentTool, isInside, leavesMachine, searchesWeb } from './beat';

/**
 * What a run may do, whichever engine carries it out: pure, so the Claude guard and any other runner hold a run to the
 * same rules. Whether the run is still live, and whose lock it is, is the runner's to know.
 */

const NOT_OWN_TOOL = 'A responsibility runs only the tools its agreement allows.';
const WRITE_OUTSIDE = 'A responsibility writes only to its reports and scratch folders, never into a .git folder.';
const COMMAND_REFUSED = `A responsibility runs only the shell commands its agreement names, plus git that reads (git -C <repo> <verb>); it never changes a repository. It runs ${SHELL_RULE}.`;
const REPO_OF_ITS_OWN = "A responsibility reads git only in a repository named by its full path, and never in a folder it can write, whose config could run a program.";
const NOT_OWN_NAME = 'A responsibility proposes under its own name.';
const HOST_TOOL_WRITES = "A responsibility's host tools only read; its writes go through Write and Edit, inside its own folders.";
const OWN_TOOLS_ONLY = 'A heartbeat agent runs its own tools only.';
const NO_EMAIL = "The scout's searches and fetches never carry an email address.";
const NO_PRIVATE_NAME = "The scout's searches and fetches never carry a name from the operator's private folders.";
const SEARCH_EMAIL = 'A web search never carries an email address. Search in general terms, without it.';
const SEARCH_NAME =
  "A web search never carries a name from the operator's private folders. Search in general terms, without it. A name the operator lets out is a line in knowledge/public.md, which only they add.";
const HOME_ONLY = "The brain refresh writes inside the home only, never into a .git folder, the home's own state or its extensions, which say what runs may do.";

export type Verdict = { decision: 'allow' } | { decision: 'deny'; reason: string };
/** `engine` passes the call on: the rules here have nothing against it, and the engine's own check still decides. */
export type Ruling = Verdict | 'engine';

const allow: Verdict = { decision: 'allow' };
export const deny = (reason: string): Verdict => ({ decision: 'deny', reason });

export interface Call {
  readonly tool: string;
  readonly input: unknown;
  /** The engine says the tool only reads. */
  readonly isReadOnly?: boolean;
}

/** What the rules can't know by themselves. */
export interface Surroundings {
  readonly plugin: string;
  /** The agent's home. */
  readonly home: string;
  /** One look at a path: where it really is, through its links; undefined when nothing is there. */
  readonly look: (path: string) => Promise<{ readonly realPath?: string } | undefined>;
}

const textField = (value: unknown, key: string): string | undefined => {
  const field: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
  return typeof field === 'string' ? field : undefined;
};

const commandOf = (input: unknown): string => (textField(input, 'command') ?? '').trim();

const pathOf = (input: unknown): string => textField(input, 'file_path') ?? '';

// Git runs in one shape only, judged on the words the shell passes, never on the text: a read in a named repo. Reads
// write no ref, index or tree; the options that would write a file or run a program from a repo's config are refused
// whatever the subcommand.
const READ_VERBS: readonly string[] = ['log', 'diff', 'show', 'blame', 'status', 'merge-base', 'rev-parse', 'rev-list', 'range-diff', 'ls-files'];
const WRITING_OPTION = /^--(output|no-index|ext-diff|textconv)\b/;

/**
 * The words the shell passes for a command `chains` already let through: bare text and quoted text, nothing expanded.
 */
const wordsOf = (command: string): string[] =>
  (command.match(/(?:[^\s'"]+|'[^']*'|"[^"]*")+/g) ?? []).map((word) => word.replace(/'([^']*)'|"([^"]*)"/g, '$1$2'));
// A run never writes git's own files: a hook, a config or a gitdir pointer would run or redirect what git does next.
const DOT_GIT = /(^|\/)\.git(\/|$)/i;
// The plugin's records of a home (what runs, what was approved, which host opens), which its own tools write.
const DOT_STATE = /(^|\/)\.state(\/|$)/i;
// Tools that steer the run rather than act; anything else of the host's must say it only reads.
const FLOW_TOOLS: readonly string[] = ['Agent', 'Skill', 'TodoWrite'];
// How many folders deep a path is followed up before it counts as unplaceable.
const MAX_DEPTH = 64;
// A command is judged on its words as written, so anything that could start a second one, or turn one word into others, is
// refused outright: a control character or a brace outside quotes, an expansion inside double quotes, or a quote left open.
const CONTROL = /[;&|<>`$(){}\n\\]/;
const EXPANDS = /[`$\\]/;

const chains = (command: string): boolean =>
  [...command].reduce<'none' | 'single' | 'double' | 'chain'>((quote, char) => {
    if (quote === 'chain') {
      return quote;
    }
    if (quote === 'single') {
      return char === "'" ? 'none' : quote;
    }
    if (quote === 'double') {
      return char === '"' ? 'none' : EXPANDS.test(char) ? 'chain' : quote;
    }
    return char === "'" ? 'single' : char === '"' ? 'double' : CONTROL.test(char) ? 'chain' : 'none';
  }, 'none') !== 'none';

/** A Windows path with the slashes every check here reads; any other as it is. */
const slashed = (path: string): string => (/^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll('\\', '/') : path);

/**
 * Where a path really lands, through any symbolic link on the way, or undefined when it can't be placed: the path
 * itself when it exists, else the deepest folder above it that does, resolved, plus the names below it. A link that
 * leads nowhere, or a `..` below what exists, can't be placed.
 */
const placed = async (look: Surroundings['look'], spelled: string, depth = 0): Promise<string | undefined> => {
  const path = slashed(spelled);
  if (!/^(?:[A-Za-z]:)?\//.test(path) || depth > MAX_DEPTH) {
    return undefined;
  }
  const own = await look(path);
  if (own !== undefined) {
    return own.realPath === undefined ? undefined : slashed(own.realPath);
  }
  const cut = path.lastIndexOf('/');
  const name = path.slice(cut + 1);
  if (name === '' || name === '.' || name === '..') {
    return undefined;
  }
  const above = path.slice(0, cut);
  // A drive alone (`C:`) is the folder a program last used there, never its top.
  const folder = await placed(look, above === '' || above.endsWith(':') ? `${above}/` : above, depth + 1);
  return folder === undefined ? undefined : `${folder.replace(/\/$/, '')}/${name}`;
};

// Whether a resolved path is in the home's `extensions`: the agreements, and the operator's rules for what the agent does
// alone. A run that wrote one would widen the next, so a home that can't be placed refuses too. Compared without case,
// since a Mac's disk ignores it.
const isReserved = async ({ look, home }: Surroundings, target: string): Promise<boolean> => {
  const [folder, real] = await Promise.all([placed(look, home), placed(look, `${home}/extensions`)]);
  if (folder === undefined || real === undefined) {
    return true;
  }
  const path = target.toLowerCase();
  return [`${folder}/extensions`.toLowerCase(), real.toLowerCase()].some((place) => path === place || isInside(path, place));
};

/**
 * Whether a write to `path` lands inside one of `roots`, outside the home's `extensions`, and nowhere `never` names, by
 * its own spelling or its real one.
 */
const mayWrite = async (surroundings: Surroundings, path: string, roots: readonly string[], never: readonly RegExp[]): Promise<boolean> => {
  const { look } = surroundings;
  const [target, ...real] = await Promise.all([placed(look, path), ...roots.map((root) => placed(look, root))]);
  return (
    target !== undefined &&
    !(await isReserved(surroundings, target)) &&
    ![slashed(path), target].some((spelled) => never.some((pattern) => pattern.test(spelled))) &&
    real.some((root) => root !== undefined && (target === root || isInside(target, root)))
  );
};

/** Whether a repository is one a run could have made, or can't be told from one: the shell may read a pattern as any path. */
const isOwnRepo = async (look: Surroundings['look'], repo: string, roots: readonly string[]): Promise<boolean> => {
  if (/[*?[]/.test(repo)) {
    return true;
  }
  const [target, ...real] = await Promise.all([placed(look, repo), ...roots.map((root) => placed(look, root))]);
  return target === undefined || real.some((root) => root !== undefined && (target === root || isInside(target, root)));
};

const mayRun = (command: string, declared: readonly string[]): boolean => {
  if (chains(command)) {
    return false;
  }
  const words = wordsOf(command);
  const [program, flag, repo = '', verb = '', next = ''] = words;
  // A declared command never names git: git only reads.
  if (program === 'git') {
    return (
      flag === '-C' &&
      repo !== '' &&
      (READ_VERBS.includes(verb) || (verb === 'worktree' && next === 'list')) &&
      !words.some((word) => WRITING_OPTION.test(word))
    );
  }
  return declared.some((prefix) => {
    const declaredWords = wordsOf(prefix);
    return declaredWords.length > 0 && declaredWords.every((word, index) => words[index] === word);
  });
};

/**
 * An agreement's run: its tools only (the host's must only read), its writes inside its own folders through any link and
 * never into git's own files, its shell commands by declared prefix or git that reads, one at a time, its web searches
 * without an email or a private name, and proposals under its own name.
 */
const judgeAgreement = async (run: Run, { tool, input, isReadOnly }: Call, surroundings: Surroundings): Promise<Ruling> => {
  const { plugin, look } = surroundings;
  const { policy } = run;
  if (![...policy.tools, ...ENGINE_TOOLS].includes(tool)) {
    return deny(NOT_OWN_TOOL);
  }
  // It can read the whole home, so what it searches for is checked here, whatever its instructions say.
  if (searchesWeb(plugin, tool) && carriesEmail(input)) {
    return deny(SEARCH_EMAIL);
  }
  if (searchesWeb(plugin, tool) && namesPrivateWord(input, policy.privateNames ?? [])) {
    return deny(SEARCH_NAME);
  }
  if (tool === 'Write' || tool === 'Edit') {
    return (await mayWrite(surroundings, pathOf(input), policy.writes, [DOT_GIT])) ? allow : deny(WRITE_OUTSIDE);
  }
  if (tool === 'Bash') {
    const command = commandOf(input);
    if (!mayRun(command, policy.commands)) {
      return deny(COMMAND_REFUSED);
    }
    const [program, , repo = ''] = wordsOf(command);
    const isWriter = policy.tools.includes('Write') || policy.tools.includes('Edit');
    return program === 'git' && isWriter && (await isOwnRepo(look, repo, policy.writes)) ? deny(REPO_OF_ITS_OWN) : 'engine';
  }
  // A card's badge says which responsibility stands behind it, so a run proposes and retires under its own name only.
  const name = policy.proposesAs ?? run.job;
  if (tool === agentTool(plugin, 'proposal_add') && textField(input, 'responsibility') !== name) {
    return deny(`${NOT_OWN_NAME} Pass responsibility: "${name}".`);
  }
  const steers = tool.startsWith('mcp__') || FLOW_TOOLS.includes(tool) || ENGINE_TOOLS.includes(tool);
  return steers || isReadOnly === true ? allow : deny(HOST_TOOL_WRITES);
};

/**
 * The heartbeat's own runs (the brain refresh, the scouts): each agent its own tools; the scout's calls that leave the
 * machine never carry an email or a private name, and writes land inside the home. None has a shell.
 */
const judgeBuiltIn = async (run: Run, { tool, input }: Call, surroundings: Surroundings): Promise<Verdict> => {
  const { plugin } = surroundings;
  const { policy } = run;
  if (![...policy.tools, ...ENGINE_TOOLS].includes(tool)) {
    return deny(OWN_TOOLS_ONLY);
  }
  // Keyed on the agent, so a scout run whose policy lost its names still never sends an email off the machine.
  const isScout = run.agent.type === `${plugin}:${SCOUT}` || policy.privateNames !== undefined;
  const isOutbound = isScout && leavesMachine(plugin, tool);
  if (isOutbound && carriesEmail(input)) {
    return deny(NO_EMAIL);
  }
  if (isOutbound && carriesPrivateName(input, policy.privateNames ?? [])) {
    return deny(NO_PRIVATE_NAME);
  }
  if (tool === 'Edit' || tool === 'Write') {
    return (await mayWrite(surroundings, pathOf(input), policy.writes, [DOT_GIT, DOT_STATE])) ? allow : deny(HOME_ONLY);
  }
  return allow;
};

// An agreement's runs (an agent job's and the tasks job's) are held to their agreement; the heartbeat's own to theirs.
const AGREEMENT_KINDS: readonly RunKind[] = ['agent', 'tasks'];

/** Whether a live run may make a call, by the policy it was admitted with. */
export const judge = (run: Run, call: Call, surroundings: Surroundings): Promise<Ruling> =>
  (AGREEMENT_KINDS.includes(run.kind) ? judgeAgreement : judgeBuiltIn)(run, call, surroundings);
