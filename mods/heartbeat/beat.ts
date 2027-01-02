// Pure helpers for the heartbeat: no engine calls, so tests can run them as they are.

export const MESSAGE_CHOICES = ['start', 'later', 'dismiss'] as const;
type MessageChoice = (typeof MESSAGE_CHOICES)[number];

export interface Decision {
  choice: MessageChoice;
  id: string;
}

const DECISION = new RegExp(`^(${MESSAGE_CHOICES.join('|')})\\s+(\\S+)$`);

export const parseDecision = (args: string): Decision | null => {
  const [, word, id] = DECISION.exec(args.trim()) ?? [];
  const choice = MESSAGE_CHOICES.find((item) => item === word);
  return choice && id ? { choice, id } : null;
};

interface SentNote {
  id: string;
  title: string;
  body: string;
  next: string;
  sources: string[];
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The tools the web scout may run: it reads the web and sends notes, nothing else. The plugin's search and page reader
 * come first because they hand back page text wrapped as untrusted; the host's search is the fallback without the Browser pack.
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

/** Whether a tool is a web search, whose words go to a company the operator never chose to tell. */
export const searchesWeb = (plugin: string, tool: string): boolean =>
  [agentTool(plugin, 'web_search'), agentTool(plugin, 'serpapi_search'), 'WebSearch'].includes(tool);

/**
 * Tools the engine itself gives an agent: loading a deferred tool's schema, and handing the report back.
 */
export const ENGINE_TOOLS = ['ToolSearch', 'SubagentHandback'];

/** The shell the guard lets a job run, as its brief and the guard's refusal both put it. */
export const SHELL_RULE =
  'one command at a time (no ; && | redirects or unquoted braces), with patterns in single quotes: \\, $ or ` inside double quotes is refused';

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
 * It reads what sessions and strangers said with nobody watching, so it has no shell and nothing that reaches a code folder.
 */
export const brainRefreshTools = (plugin: string): string[] => [
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  ...agentTools(plugin, [
    'brain_refresh_start',
    'compile_status',
    'compile_next',
    'compile_write',
    'knowledge_lint',
    'memory_prune',
    'links_rewrite',
    'report_write',
    'capture',
    'task_query',
    'task_get',
    'task_scan',
    'task_update',
    'task_thread',
    'task_close',
    'task_create',
    'brain_refresh_finish'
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
