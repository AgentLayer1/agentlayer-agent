import { NO_HOST_SEARCH_FLAG } from '@/browser/web-search';
import { FOLDERS, MCP_PREFIX, staticContextFiles } from '@/config';
import { decideForHome } from '@/hooks/home-rules';
import { chosenHost } from '@/hosts/chosen';
import type {
  EngineContent,
  EngineEnd,
  EngineJob,
  EngineRun,
  EngineSandbox,
  EngineTool,
  HostAdapter
} from '@/hosts/contract';
import { valueAt } from '@/shared/json-block';
import { openPeer, type Peer } from '@/shared/json-lines';
import { log as baseLog } from '@/shared/log';
import { bunFlags, PLUGIN_SOURCE_ROOT, pluginName, pluginVersion } from '@/shared/naming';
import { isReadableUnasked } from '@/shared/readable';
import { readTextIfExists } from '@/shared/text';
import { messageOf } from '@/shared/utils';
import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { ENGINE_TOOLS } from '../../../mods/heartbeat/beat';
import { judge, type Surroundings } from '../../../mods/heartbeat/policy';
import type { Run } from '../../../mods/types';
import { HAND_TOOLS, type HandTool } from './tools';

const log = baseLog.with('heartbeat');

const LOCK_LOST = "This runner no longer holds the heartbeat's lock, so its jobs stop here.";
const TIMED_OUT = 'This run is past its deadline, so it has timed out.';
const NOT_THIS_JOBS = "That tool isn't one of this job's.";
const NEEDS_A_PERSON =
  'This home asks the operator about this, and nobody is here to answer; name what you needed in your report.';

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

type Answer = Awaited<ReturnType<EngineJob['answer']>>;

/** What a call came to: its answer, and why when the runner refused it. */
interface Decided {
  readonly answer: Answer;
  readonly refusedFor?: string;
}

const refuse = (why: string): Decided => ({
  answer: { content: [{ type: 'text', text: `Refused: ${why}` }], ok: false },
  refusedFor: why
});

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

/** A tool as the job is offered it. */
interface Offered {
  readonly engine: EngineTool;
  /** Its name in the job's rules. */
  readonly tool: string;
  /** How the runner carries it out; absent for the plugin's own, which its server does. */
  readonly hand?: HandTool;
}

/** The job's tools by the plain names an engine accepts, or the first one that can't run here. */
const offeredTo = (run: Run, listed: readonly unknown[]): { offered: Offered[] } | { missing: string } => {
  const wanted = run.policy.tools.filter((tool) => !ENGINE_TOOLS.includes(tool));
  const canSearch = wanted.includes(`${MCP_PREFIX}web_search`);
  const found = wanted
    .filter((tool) => tool !== 'WebSearch' || !canSearch)
    .map((tool): Offered | string => {
      const own = ownName(tool);
      const ours = own === undefined ? undefined : listed.find((item) => valueAt(item, 'name') === own);
      if (own !== undefined && ours !== undefined) {
        const description = String(valueAt(ours, 'description') ?? '');
        const inputSchema = schemaOf(valueAt(ours, 'inputSchema'));
        return { engine: { name: own, description, inputSchema, isPlugins: true }, tool };
      }
      const hand = HAND_TOOLS[tool];
      return hand
        ? {
            engine: {
              name: tool,
              description: hand.description,
              inputSchema: z.toJSONSchema(hand.inputSchema),
              isPlugins: false
            },
            tool,
            hand
          }
        : tool;
    });
  const missing = found.find((tool) => typeof tool === 'string');
  return missing === undefined ? { offered: found.filter((tool) => typeof tool !== 'string') } : { missing };
};

const glossary = (): string =>
  [
    '# How to read what follows',
    'It is written for another host. Here:',
    `- \`${MCP_PREFIX}<name>\` is your tool \`<name>\`.`,
    '- `AskUserQuestion`: nobody can answer, so decide within your task or name what you need in your last line.',
    '- `WebSearch` is your `web_search`, when you have one.',
    `- \`/<skill>\` or \`/${pluginName()}:<skill>\` is what the operator types to start a skill. Wherever you tell them to, a template's own line included, write \`${chosenHost(FOLDERS.HOME).skill('<skill>')}\`, as in \`${chosenHost(FOLDERS.HOME).skill('goals')} day\`.`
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
  [glossary(), ...(register?.omitClaudeMd ? [] : [homeText()]), register?.prompt ?? '', '# Your task', prompt]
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

/** Starts one run the tick handed over, on the host's engine, with the plugin's own server beside it. */
export const startJob = (run: Run, { host, holds, now, server: command = OWN_SERVER }: JobDeps): EngineRun => {
  const { promise: stopped, resolve: stopWith } = Promise.withResolvers<EngineEnd>();
  let server: Peer | undefined;
  let running: EngineRun | undefined;
  let offered: readonly Offered[] = [];
  let isOver = false;

  const isLate = (): boolean => !(now() <= Date.parse(run.deadlineAt));

  const decide = async (name: string, input: unknown, sandbox: EngineSandbox): Promise<Decided> => {
    const found = offered.find(({ engine }) => engine.name === name);
    if (!found) {
      return refuse(NOT_THIS_JOBS);
    }
    const { tool, hand } = found;
    const ruling = await judge(run, { tool, input, isReadOnly: hand?.isReadOnly }, { plugin: pluginName(), home: FOLDERS.HOME, look });
    if (ruling !== 'engine' && ruling.decision === 'deny') {
      return refuse(ruling.reason);
    }
    const home = decideForHome(host, { call: hand ? hand.asks(input) : { kind: 'mcp', server: pluginName(), tool: name } });
    if (home?.decision === 'deny') {
      return refuse(home.reason);
    }
    // `engine` is a command the agreement itself names, approved with it; Claude's runner answers yes to those too.
    if (home?.decision === 'force_ask' && ruling !== 'engine') {
      return refuse(NEEDS_A_PERSON);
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
      if (hand) {
        return { answer: { content: await hand.run(input, { sandbox, leftMs }), ok: true } };
      }
      const result = await server?.ask('tools/call', { name, arguments: input ?? {} }, leftMs);
      return { answer: { content: contentOf(result), ok: valueAt(result, 'isError') !== true } };
    } catch (error) {
      return { answer: { content: [{ type: 'text', text: `Error: ${messageOf(error)}` }], ok: false } };
    }
  };

  // The log has the tool and, for one refused, why: never what it was given or gave back, which can be anything in the home.
  const answer: EngineJob['answer'] = async (name, input, sandbox) => {
    const said = await decide(name, input, sandbox);
    log.info(`${run.job} called ${name}${said.refusedFor ? ` · refused: ${said.refusedFor}` : said.answer.ok ? '' : ' · failed'}`);
    return said.answer;
  };

  const carryOut = async (): Promise<EngineEnd> => {
    const { engine } = host;
    if (!engine) {
      throw new Error(`${host.title} can't run a heartbeat's jobs`);
    }
    // Held before anything is awaited, so a stop in between still ends it.
    server = openServer(command);
    await greet(server);
    const usable = offeredTo(run, await listTools(server));
    if ('missing' in usable) {
      return {
        reason: 'answer',
        answer: `needs-you: this job uses ${usable.missing}, which it can't on ${host.title}`
      };
    }
    if (isOver) {
      return { reason: 'stopped', answer: '' };
    }
    offered = usable.offered;
    running = engine.start(FOLDERS.HOME, {
      brief: briefOf(run),
      tools: offered.map(({ engine: tool }) => tool),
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
