// Pure helpers for the heartbeat: no engine calls, so tests can run them as they are.

export const MESSAGE_CHOICES = ['start', 'later', 'dismiss'] as const;
type MessageChoice = (typeof MESSAGE_CHOICES)[number];

export const MINUTE_MS = 60_000;

/**
 * How long a brain refresh that never finished, and failed its one retry, waits before the next try.
 */
export const REFRESH_RETRY_MS = 6 * 60 * MINUTE_MS;

export const insideRetryWindow = (triedAt: number, now: number): boolean => now - triedAt < REFRESH_RETRY_MS;

// Named, so a word typed after a decision is never taken for a workspace.
const WORKSPACE_FLAG = '--workspace=';

export interface Decision {
  choice: MessageChoice;
  id: string;
  /** The cmux workspace a Start opens its session in, when the sidebar picked one. */
  workspace?: string;
}

const DECISION = `(${MESSAGE_CHOICES.join('|')})\\s+(\\S+)(?:\\s+${WORKSPACE_FLAG}(\\S+))?`;
const DECISION_ALONE = new RegExp(`^${DECISION}$`);

/**
 * A `/message <start|later|dismiss> <id>` typed after whatever was half-written in the prompt, as a sidebar button
 * types it.
 */
export const MESSAGE_AT_END = new RegExp(`/message\\s+${DECISION}\\s*$`);

const decisionOf = (match: RegExpExecArray | null): Decision | null => {
  const [, word, id, workspace] = match ?? [];
  const choice = MESSAGE_CHOICES.find((item) => item === word);
  if (!choice || !id) {
    return null;
  }
  return workspace ? { choice, id, workspace } : { choice, id };
};

export const parseDecision = (args: string): Decision | null => decisionOf(DECISION_ALONE.exec(args.trim()));

/**
 * The decision at the end of a submitted prompt, and the draft typed before it.
 */
export const decisionInDraft = (text: string): (Decision & { draft: string }) | null => {
  const match = MESSAGE_AT_END.exec(text);
  const found = decisionOf(match);
  return match && found ? { ...found, draft: text.slice(0, match.index).trimEnd() } : null;
};

/**
 * A `/heartbeat now`, `scout`, or `run|pause|resume <job>` typed after whatever was half-written in the prompt, as a
 * sidebar button types it.
 */
export const HEARTBEAT_AT_END = /\/heartbeat\s+(now|scout|(?:run|pause|resume)\s+\S+)\s*$/;

/**
 * The `/heartbeat` arguments at the end of a submitted prompt, and the draft typed before them.
 */
export const heartbeatInDraft = (text: string): { args: string; draft: string } | null => {
  const match = HEARTBEAT_AT_END.exec(text);
  return match?.[1] ? { args: match[1], draft: text.slice(0, match.index).trimEnd() } : null;
};

/**
 * The last line of a wake turn's answer, its one-line ending, without markdown emphasis.
 */
export const closingLine = (answer: string): string =>
  answer
    .split('\n')
    .map((line) => line.replace(/[*_`]/g, '').trim())
    .filter(Boolean)
    .at(-1) ?? '';

const WORKSPACE_LINE = /^\s*\*?\s*workspace:\S+\s+(.+?)(?:\s+\[selected\])?\s*$/;
// cmux titles an unnamed workspace by its folder, which names no kind of work.
const PATH_TITLE = /^(\/|~|…\/)/;

/**
 * The workspace titles in `cmux workspace list`'s output, in its order, those that are only a folder left out.
 */
export const workspaceTitles = (stdout: string): string[] =>
  stdout
    .split('\n')
    .map((line) => WORKSPACE_LINE.exec(line)?.[1]?.trim() ?? '')
    .filter((title) => title !== '' && !PATH_TITLE.test(title));

export interface SentNote {
  id: string;
  title: string;
  body: string;
  next: string;
  sources: string[];
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The tools the web scout may run: it reads the web and sends notes, nothing else. The plugin's search and page reader
 * come first because they hand back page text wrapped as untrusted; the host's pair is the fallback without the Browser pack.
 */
export const scoutTools = (plugin: string): string[] => [
  ...agentTools(plugin, ['web_search', 'web_read']),
  'WebSearch',
  agentTool(plugin, 'note_add')
];

/**
 * Whether a scout's call can carry its input off the machine: every call but its own `note_add` and the engine's tools,
 * so a web tool added later is guarded without being listed.
 */
export const leavesMachine = (plugin: string, tool: string): boolean =>
  ![agentTool(plugin, 'note_add'), ...ENGINE_TOOLS].includes(tool);

/**
 * Tools the engine itself gives an agent: loading a deferred tool's schema, and handing the report back.
 */
export const ENGINE_TOOLS = ['ToolSearch', 'SubagentHandback'];

/**
 * A tool of the plugin's MCP server by the name the engine gives it.
 */
export const agentTool = (plugin: string, name: string): string => `mcp__plugin_${plugin}_agent__${name}`;

const agentTools = (plugin: string, names: readonly string[]): string[] => names.map((name) => agentTool(plugin, name));

/**
 * The tools the home lens may run: it reads the home and the queues waiting on the operator, and sends notes; nothing it
 * runs reaches past the machine.
 */
export const homeLensTools = (plugin: string): string[] => [
  'Read',
  'Grep',
  'Glob',
  ...agentTools(plugin, ['note_add', 'task_query', 'task_get', 'github_sweep', 'helpdesk_stats', 'appstore_reviews'])
];

/**
 * The tools the brain refresh may run: the sync skill's brain-refresh steps, which write the home's brain and commit it.
 */
export const brainRefreshTools = (plugin: string): string[] => [
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  'Bash',
  ...agentTools(plugin, [
    'github_fast_forward',
    'compile_status',
    'compile_next',
    'compile_write',
    'knowledge_lint',
    'memory_prune',
    'links_rewrite',
    'dashboard',
    'report_write',
    'capture',
    'task_query',
    'task_get',
    'task_scan',
    'task_update',
    'task_thread',
    'task_close',
    'task_create'
  ])
];

/**
 * Whether a file a tool names lies inside a folder, judged on the path as given: one that climbs out with `..` never does.
 */
export const isInside = (path: unknown, folder: string): boolean =>
  typeof path === 'string' && path.startsWith(`${folder}/`) && !path.split('/').includes('..');

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {};

/**
 * The notes a `note_add` call sent, and how many of the day's cap have gone out; null when its result isn't the tool's
 * JSON.
 */
export const notesSent = (resultText: string): { notes: SentNote[]; today: number; cap: number } | null => {
  try {
    const result = record(JSON.parse(resultText));
    if (!Array.isArray(result.added)) {
      return null;
    }
    const notes = result.added.map(record).flatMap((added): SentNote[] => {
      const id = text(added.id);
      const sources = Array.isArray(added.sources) ? added.sources.map(text).filter(Boolean) : [];
      const note = { id, title: text(added.title), body: text(added.body), next: text(added.next), sources };
      return id ? [note] : [];
    });
    const count = (value: unknown): number => (typeof value === 'number' ? value : 0);
    return { notes, today: count(result.today), cap: count(result.cap) };
  } catch {
    return null;
  }
};

/**
 * A note as a notice row in the transcript: kept in the scrollback, never read by the model.
 */
export const noticeText = (note: SentNote): string =>
  [
    `📝 ${note.title}`,
    note.body,
    `Next: ${note.next}`,
    ...note.sources.map((url) => `· ${url}`),
    `/message start ${note.id} · /message later ${note.id} · /message dismiss ${note.id}`
  ].join('\n');
