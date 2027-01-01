import { NO_HOST_SEARCH_FLAG } from '@/browser/web-search';
import { FOLDERS, MCP_PREFIX, staticContextFiles } from '@/config';
import { decideForHome } from '@/hooks/home-rules';
import type {
  EngineContent,
  EngineEnd,
  EngineRun,
  EngineSandbox,
  EngineTool,
  HostAdapter,
  ToolCall
} from '@/hosts/contract';
import { valueAt } from '@/shared/json-block';
import { openPeer, type Peer } from '@/shared/json-lines';
import { log as baseLog } from '@/shared/log';
import { bunFlags, PLUGIN_SOURCE_ROOT, pluginName, pluginVersion } from '@/shared/naming';
import { isReadableUnasked } from '@/shared/readable';
import { readTextIfExists } from '@/shared/text';
import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { ENGINE_TOOLS } from '../../../mods/heartbeat/beat';
import { judge, type Surroundings } from '../../../mods/heartbeat/policy';
import type { Run } from '../../../mods/types';
import { HAND_TOOLS } from './tools';

const log = baseLog.with('heartbeat');

const LOCK_LOST = "This runner no longer holds the heartbeat's lock, so its jobs stop here.";
const TIMED_OUT = 'This run is past its deadline, so it has timed out.';
const NOT_THIS_JOBS = "That tool isn't one of this job's.";
const NEEDS_A_PERSON =
  'This home asks the operator about this, and nobody is here to answer; name what you needed in your report.';
const NO_RULE = "Nothing in this home's settings allows this.";

const PROTOCOL = '2025-06-18';

// It starts in the home, which an agent can write, so nothing Bun finds there is obeyed.
const OWN_SERVER: readonly [string, ...string[]] = [
  process.execPath,
  ...bunFlags(),
  resolve(PLUGIN_SOURCE_ROOT, 'src', 'server.ts'),
  NO_HOST_SEARCH_FLAG
];

export interface JobDeps {
  readonly host: HostAdapter;
  /** Whether the heartbeat is still this runner's. */
  readonly holds: () => boolean;
  readonly now: () => number;
  /** Starts the plugin's own server; a test gives a stand-in. */
  readonly server?: readonly [string, ...string[]];
}

type Answer = Awaited<ReturnType<Parameters<NonNullable<HostAdapter['engine']>['start']>[1]['answer']>>;

const REFUSED = 'Refused: ';
const refuse = (why: string): Answer => ({ content: [{ type: 'text', text: `${REFUSED}${why}` }], ok: false });
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const look: Surroundings['look'] = async (path) => {
  try {
    lstatSync(path);
  } catch {
    return undefined;
  }
  try {
    return { realPath: realpathSync(path) };
  } catch {
    return {};
  }
};

const ownName = (tool: string): string | undefined =>
  tool.startsWith(MCP_PREFIX) ? tool.slice(MCP_PREFIX.length) : undefined;

const listTools = async (server: Peer, cursor?: string): Promise<unknown[]> => {
  const page = await server.ask('tools/list', cursor ? { cursor } : {});
  const [tools, next] = [valueAt(page, 'tools'), valueAt(page, 'nextCursor')];
  const here = Array.isArray(tools) ? tools : [];
  return typeof next === 'string' ? [...here, ...(await listTools(server, next))] : here;
};

const openServer = (command: readonly [string, ...string[]]): Peer =>
  openPeer({
    command,
    cwd: FOLDERS.HOME,
    env: { ...process.env, AGENT_HOME: FOLDERS.HOME, PLAYWRIGHT_BROWSERS_PATH: '0' },
    answer: async () => {
      throw new Error('nobody is here to answer');
    }
  });

const greet = async (server: Peer): Promise<void> => {
  await server.ask('initialize', {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: `${pluginName()}-heartbeat`, version: pluginVersion() }
  });
  server.tell('notifications/initialized');
};

const schemaOf = (value: unknown): Record<string, unknown> =>
  z.record(z.string(), z.unknown()).catch({ type: 'object' }).parse(value);

/** The job's tools by the plain names an engine accepts, or the first one that can't run here. */
const toolsFor = (run: Run, listed: readonly unknown[]): { tools: EngineTool[] } | { missing: string } => {
  const wanted = run.policy.tools.filter((tool) => !ENGINE_TOOLS.includes(tool));
  const canSearch = wanted.includes(`${MCP_PREFIX}web_search`);
  const found = wanted
    .filter((tool) => tool !== 'WebSearch' || !canSearch)
    .map((tool): EngineTool | string => {
      const own = ownName(tool);
      const ours = own === undefined ? undefined : listed.find((item) => valueAt(item, 'name') === own);
      if (own !== undefined && ours !== undefined) {
        return {
          name: own,
          description: String(valueAt(ours, 'description') ?? ''),
          inputSchema: schemaOf(valueAt(ours, 'inputSchema')),
          isPlugins: true
        };
      }
      const hand = HAND_TOOLS[tool];
      return hand
        ? { name: tool, description: hand.description, inputSchema: z.toJSONSchema(hand.inputSchema), isPlugins: false }
        : tool;
    });
  const missing = found.find((tool) => typeof tool === 'string');
  return missing === undefined ? { tools: found.filter((tool) => typeof tool !== 'string') } : { missing };
};

const GLOSSARY = [
  '# How to read what follows',
  'It is written for another host. Here:',
  `- \`${MCP_PREFIX}<name>\` is your tool \`<name>\`.`,
  '- `AskUserQuestion`: nobody can answer, so decide within your task or name what you need in your last line.',
  '- `WebSearch` is your `web_search`, when you have one.'
].join('\n');

/**
 * The home's manual and identity, as a session there would load them, less any file its settings block or ask about; none
 * for a job that must not know them.
 */
const homeText = (): string =>
  [resolve(FOLDERS.HOME, 'AGENTS.md'), ...staticContextFiles()]
    .filter(isReadableUnasked)
    .map((path) => ({ path, text: readTextIfExists(path).trim() }))
    .filter(({ text }) => text)
    .map(({ path, text }) => `<!-- ${path} -->\n${text}`)
    .join('\n\n');

const briefOf = ({ agent: { register }, prompt = '' }: Run): string =>
  [GLOSSARY, ...(register?.omitClaudeMd ? [] : [homeText()]), register?.prompt ?? '', '# Your task', prompt]
    .filter(Boolean)
    .join('\n\n');

const contentOf = (result: unknown): EngineContent[] => {
  const items = valueAt(result, 'content');
  return (Array.isArray(items) ? items : []).map((item): EngineContent => {
    const [data, type] = [valueAt(item, 'data'), valueAt(item, 'mimeType')];
    return valueAt(item, 'type') === 'image' && typeof data === 'string' && typeof type === 'string'
      ? { type: 'image', dataUrl: `data:${type};base64,${data}` }
      : { type: 'text', text: String(valueAt(item, 'text') ?? '') };
  });
};

const callOf = (tool: string, input: unknown): ToolCall => {
  const own = ownName(tool);
  return own === undefined
    ? (HAND_TOOLS[tool]?.asks(input) ?? { kind: 'other' })
    : { kind: 'mcp', server: pluginName(), tool: own };
};

/** Starts one run the tick handed over, on the host's engine, with the plugin's own server beside it. */
export const startJob = (run: Run, { host, holds, now, server: command = OWN_SERVER }: JobDeps): EngineRun => {
  const { promise: stopped, resolve: stopWith } = Promise.withResolvers<EngineEnd>();
  let server: Peer | undefined;
  let running: EngineRun | undefined;
  let isOver = false;

  const isLate = (): boolean => !(now() <= Date.parse(run.deadlineAt));

  const decide = async (name: string, input: unknown, sandbox: EngineSandbox): Promise<Answer> => {
    const tool = run.policy.tools.find((item) => (ownName(item) ?? item) === name);
    if (!tool) {
      return refuse(NOT_THIS_JOBS);
    }
    const isReadOnly = HAND_TOOLS[tool]?.isReadOnly === true;
    const ruling = await judge(run, { tool, input, isReadOnly }, { plugin: pluginName(), look });
    if (ruling !== 'engine' && ruling.decision === 'deny') {
      return refuse(ruling.reason ?? NO_RULE);
    }
    const isOwn = ownName(tool) !== undefined;
    const home = decideForHome(host, { call: callOf(tool, input) });
    if (home?.decision === 'deny') {
      return refuse(home.reason);
    }
    // A command the agreement itself names was approved with it, and Claude's runner answers yes to it too.
    const isAgreed = tool === 'Bash' && ruling === 'engine' && run.policy.answersDialogs;
    if (home?.decision === 'force_ask' && !isAgreed) {
      return refuse(NEEDS_A_PERSON);
    }
    // The home's rules answer for every tool of the plugin's; should one ever go unanswered, it stays shut.
    if (isOwn && home === null) {
      return refuse(NO_RULE);
    }
    // Last, so nothing awaited above leaves a gap between the look and the act.
    if (isOver || isLate()) {
      return refuse(TIMED_OUT);
    }
    if (!holds()) {
      return refuse(LOCK_LOST);
    }
    const leftMs = Math.max(1, Date.parse(run.deadlineAt) - now());
    try {
      if (!isOwn) {
        return { content: (await HAND_TOOLS[tool]?.run(input, { sandbox, leftMs })) ?? [], ok: true };
      }
      const result = await server?.ask('tools/call', { name, arguments: input ?? {} }, leftMs);
      return { content: contentOf(result), ok: valueAt(result, 'isError') !== true };
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${messageOf(error)}` }], ok: false };
    }
  };

  // The tool and, for one refused, why: never what it was given or gave back, which can be anything in the home.
  const answer: typeof decide = async (name, input, sandbox) => {
    const said = await decide(name, input, sandbox);
    const [first] = said.content;
    const isRefusal = first?.type === 'text' && first.text.startsWith(REFUSED);
    const why = said.ok ? '' : ` · ${isRefusal ? first.text : 'failed'}`;
    log.info(`${run.job} called ${name}${why}`);
    return said;
  };

  const carryOut = async (): Promise<EngineEnd> => {
    const { engine } = host;
    if (!engine) {
      throw new Error(`${host.title} can't run a heartbeat's jobs`);
    }
    // Held before anything is awaited, so a stop in between still ends it.
    server = openServer(command);
    await greet(server);
    const usable = toolsFor(run, await listTools(server));
    if ('missing' in usable) {
      return {
        reason: 'answer',
        answer: `needs-you: this job uses ${usable.missing}, which it can't on ${host.title}`
      };
    }
    if (isOver) {
      return { reason: 'stopped', answer: '' };
    }
    running = engine.start(FOLDERS.HOME, {
      brief: briefOf(run),
      tools: usable.tools,
      answer,
      ...(run.agent.register?.model ? { model: run.agent.register.model } : {})
    });
    return running.ended;
  };

  const ended = (async (): Promise<EngineEnd> => {
    const how = await Promise.race([
      carryOut().catch((error: unknown): EngineEnd => ({ reason: 'failed', answer: `error: ${messageOf(error)}` })),
      stopped
    ]);
    isOver = true;
    running?.stop(how.reason);
    await Promise.all([running?.ended, server?.close()]);
    log.info(`${run.job} ended (${how.reason})`);
    return how;
  })();

  return {
    ended,
    stop: (reason) => {
      isOver = true;
      stopWith({ reason, answer: '' });
    }
  };
};
