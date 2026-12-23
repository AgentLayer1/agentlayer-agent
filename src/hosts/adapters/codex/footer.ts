/**
 * The agent's status line in Codex: a small MCP server the Codex plugin ships, whose one resource Codex reads about once
 * a second while the operator has it chosen in `/statusline`. Each read names the session's folder, so one server serves
 * every home. It speaks the protocol itself because Codex runs it from an installed copy that may have no node_modules.
 */
import { pluginVersion } from '@/shared/naming';
import { renderStatusLine, type StatusLinePayload } from '@/statusline/render';
import { currentBranch, identityEmoji, readHeartbeat } from '@/statusline/run';
import { terminalTheme } from '@/statusline/theme';
import { createInterface } from 'node:readline';

/** The names Codex saves when the line is chosen: the server in the Codex plugin's manifest, and its one tool. */
export const CODEX_FOOTER = { server: 'agentlayer-statusline', tool: 'statusline' } as const;
const FOOTER_URI = 'ui://agentlayer/statusline';
const SNAPSHOT_KEY = 'com.openai/codex-statusline-state';

const FIVE_HOURS = 300;
const SEVEN_DAYS = 10_080;

interface LimitWindow {
  used_percent: number;
  window_minutes: number | null;
  resets_at: number | null;
}

/** The parts of Codex's snapshot of the session that the status line reads. */
export interface CodexSnapshot {
  account?: { rate_limits?: { primary_limit: LimitWindow | null; secondary_limit: LimitWindow | null }[] };
  thread?: {
    model?: { display_name?: string; reasoning_level?: string };
    workspace?: { cwd?: string };
    usage?: { context?: { used_percentage?: number }; cost?: { total_cost_usd?: number } };
  };
}

interface TextNode {
  type: 'text';
  props: { color?: string; preserveWhitespace?: boolean; maxLines?: number };
  children: (string | TextNode)[];
}

/** Codex's names for the renderer's colours; it has no dim or bright ones, so dim is a grey. */
const COLORS: Record<string, string> = {
  '2': '#808080',
  '31': 'red',
  '32': 'green',
  '33': 'yellow',
  '34': 'blue',
  '36': 'cyan',
  '37': 'white',
  '94': 'blue',
  '96': 'cyan'
};

/** A painted line as Codex text. Codex links only to web pages, so a folder's link keeps just its name. */
export const codexText = (line: string): TextNode => ({
  type: 'text',
  props: { preserveWhitespace: true, maxLines: 1 },
  children: [...line.replace(/\x1b\]8;;.*?\x1b\\/g, '').matchAll(/\x1b\[([0-9;]+)m([^\x1b]*)|[^\x1b]+/g)]
    .map(([whole, code, run = whole]) => ({ run, color: COLORS[code ?? ''] }))
    .filter(({ run }) => run !== '')
    .map(({ run, color }) => (color ? { type: 'text' as const, props: { color }, children: [run] } : run))
});

export const payloadOf = ({ account, thread }: CodexSnapshot): StatusLinePayload => {
  const windows = (account?.rate_limits ?? []).flatMap((item) => [item.primary_limit, item.secondary_limit]);
  const limit = (minutes: number) => {
    const found = windows.find((window) => window?.window_minutes === minutes);
    return found ? { used_percentage: found.used_percent, resets_at: found.resets_at ?? undefined } : undefined;
  };
  return {
    model: { display_name: thread?.model?.display_name },
    effort: { level: thread?.model?.reasoning_level },
    cwd: thread?.workspace?.cwd,
    cost: { total_cost_usd: thread?.usage?.cost?.total_cost_usd },
    context_window: { used_percentage: thread?.usage?.context?.used_percentage ?? 0 },
    rate_limits: { five_hour: limit(FIVE_HOURS), seven_day: limit(SEVEN_DAYS) }
  };
};

/** What the folder says, kept a few seconds: Codex reads every second, and these start processes. */
const FOLDER_TTL_MS = 5_000;
const kept = new Map<string, { at: number; value: ReturnType<typeof readFolder> }>();
const readFolder = (dir: string) => ({
  branch: currentBranch(dir),
  emoji: identityEmoji(dir),
  theme: terminalTheme(dir),
  heartbeat: readHeartbeat(dir)
});
const folderOf = (dir: string): ReturnType<typeof readFolder> => {
  const hit = kept.get(dir);
  if (hit && Date.now() - hit.at < FOLDER_TTL_MS) {
    return hit.value;
  }
  const value = readFolder(dir);
  kept.set(dir, { at: Date.now(), value });
  return value;
};

const footer = (snapshot: CodexSnapshot): TextNode | null => {
  const dir = snapshot.thread?.workspace?.cwd;
  return dir ? codexText(renderStatusLine(payloadOf(snapshot), { ...folderOf(dir), oneRow: true })) : null;
};

interface Request {
  id?: string | number;
  method?: string;
  params?: { protocolVersion?: string; uri?: string; _meta?: Record<string, unknown> };
}

const TOOL = {
  name: CODEX_FOOTER.tool,
  title: 'AgentLayer',
  description: "The agent's status line, drawn by Codex.",
  inputSchema: { type: 'object', properties: {} },
  // `app` alone keeps the tool out of what the model sees.
  _meta: {
    'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: FOOTER_URI }] },
    ui: { visibility: ['app'] }
  }
};

/** The result for one request, or undefined for a method this server doesn't have. */
export const answer = ({ method, params }: Request): unknown => {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: CODEX_FOOTER.server, version: pluginVersion() }
      };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: [TOOL] };
    case 'resources/list':
      return { resources: [{ name: 'statusline', uri: FOOTER_URI, mimeType: 'application/json' }] };
    case 'resources/templates/list':
      return { resourceTemplates: [] };
    case 'resources/read':
      return params?.uri === FOOTER_URI
        ? {
            contents: [
              {
                uri: FOOTER_URI,
                mimeType: 'application/json',
                text: JSON.stringify(footer((params._meta?.[SNAPSHOT_KEY] ?? {}) as CodexSnapshot))
              }
            ]
          }
        : undefined;
    default:
      return undefined;
  }
};

if (import.meta.main) {
  createInterface({ input: process.stdin }).on('line', (line) => {
    const request = JSON.parse(line) as Request;
    if (request.id === undefined) {
      return;
    }
    const result = answer(request);
    const reply = result === undefined ? { error: { code: -32601, message: 'Not found' } } : { result };
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, ...reply })}\n`);
  });
}
