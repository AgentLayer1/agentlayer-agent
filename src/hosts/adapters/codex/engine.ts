/**
 * Runs a heartbeat job on Codex: everything the runner needs to know about it, so Codex can be reached another way by
 * changing this file alone. Each job gets an app server of its own, a thread with none of Codex's tools, files,
 * instructions or MCP servers, and every call back to the runner.
 */
import { codexAccountOf } from '@/home/codex-account';
import type { Engine, EngineEnd, EngineJob } from '@/hosts/contract';
import { isRecord, valueAt } from '@/shared/json-block';
import { openPeer, type Peer } from '@/shared/json-lines';
import { pluginName, pluginVersion } from '@/shared/naming';
import { serialQueue } from '@/shared/serial';

/** Codex cuts a tool's result to this many tokens, from the middle; its own default loses most of a long one. */
const RESULT_TOKENS = 200_000;
// An API key or another address in the operator's shell would take a job off their plan.
const NEVER_PASSED = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL'];
const EFFORT: Readonly<Record<string, string>> = { haiku: 'low', sonnet: 'medium' };
const INSTRUCTIONS =
  'You carry out one job with the tools you are given, then stop. Nobody is watching and nobody can answer a question. A refused call is final: never try it another way.';

const text = (value: unknown, ...keys: string[]): string => {
  const found = valueAt(value, ...keys);
  return typeof found === 'string' ? found : '';
};
const list = (value: unknown, ...keys: string[]): unknown[] => {
  const found = valueAt(value, ...keys);
  return Array.isArray(found) ? found : [];
};
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const envFor = (home: string): NodeJS.ProcessEnv => {
  const account = codexAccountOf(home);
  const passed = Object.fromEntries(Object.entries(process.env).filter(([name]) => !NEVER_PASSED.includes(name)));
  return account ? { ...passed, CODEX_HOME: account } : passed;
};

/** Where the job's tokens would go: a ChatGPT plan, at OpenAI's own address. Throws when it is anywhere else. */
const checkAccount = async (peer: Peer): Promise<void> => {
  const kind = text(await peer.ask('account/read'), 'account', 'type');
  if (kind !== 'chatgpt') {
    throw new Error(
      kind
        ? 'Codex is signed in with an API key, and a heartbeat runs only on a ChatGPT plan'
        : "Codex isn't signed in on this agent's account"
    );
  }
  const openai = list(await peer.ask('modelProvider/list'), 'data').find((item) => text(item, 'id') === 'openai');
  if (!openai || text(openai, 'baseUrl')) {
    throw new Error("Codex is set to send its work to another address than OpenAI's own");
  }
};

/** The home's Codex config, once Codex says it holds the home's limits; throws when it doesn't. */
const configInForce = async (peer: Peer, home: string): Promise<unknown> => {
  const read = await peer.ask('config/read', { cwd: home, includeLayers: true });
  const off = list(read, 'layers')
    .map((layer) => text(layer, 'disabledReason'))
    .find(Boolean);
  if (off) {
    throw new Error(`Codex isn't using this home's settings: ${off}`);
  }
  const config = valueAt(read, 'config');
  const proxy = valueAt(config, 'features', 'network_proxy');
  if (
    !isRecord(valueAt(config, 'permissions', pluginName())) ||
    !(proxy === true || valueAt(proxy, 'enabled') === true)
  ) {
    throw new Error(`this home's limits aren't in its Codex config; run the upgrade from Codex to write them`);
  }
  return config;
};

/** The plugin's tools the operator turned off in Codex, or set to ask, which nobody is here to answer. */
const isHeldBack = (config: unknown, tool: string): boolean => {
  const server = valueAt(config, 'mcp_servers', pluginName());
  const only = valueAt(server, 'enabled_tools');
  const mode = text(server, 'tools', tool, 'approval_mode') || text(server, 'default_tools_approval_mode');
  return (
    valueAt(server, 'enabled') === false ||
    (Array.isArray(only) && !only.includes(tool)) ||
    list(server, 'disabled_tools').includes(tool) ||
    mode === 'prompt'
  );
};

const openThread = async (peer: Peer, home: string, { tools }: EngineJob): Promise<string> => {
  const config = await configInForce(peer, home);
  const thread = await peer.ask('thread/start', {
    cwd: home,
    ephemeral: true,
    environments: [],
    isolatedDynamicTools: true,
    approvalPolicy: 'never',
    modelProvider: 'openai',
    baseInstructions: INSTRUCTIONS,
    developerInstructions: INSTRUCTIONS,
    config: { tool_output_token_limit: RESULT_TOKENS },
    dynamicTools: tools
      .filter(({ name, isPlugins }) => !isPlugins || !isHeldBack(config, name))
      .map(({ name, description, inputSchema }) => ({ type: 'function', name, description, inputSchema }))
  });
  const isBare =
    valueAt(thread, 'isolatedDynamicTools') === true &&
    text(thread, 'modelProvider') === 'openai' &&
    Array.isArray(valueAt(thread, 'instructionSources')) &&
    list(thread, 'instructionSources').length === 0;
  const id = text(thread, 'thread', 'id');
  if (!isBare || !id) {
    throw new Error("Codex didn't confirm that the job has only its own tools, so it wasn't started");
  }
  return id;
};

/** `command` starts Codex; a test gives a stand-in. */
export const codexEngine = (command: readonly [string, ...string[]] = ['codex']): Engine => ({
  start: (home, job) => {
    const { promise: ended, resolve: finish } = Promise.withResolvers<EngineEnd>();
    const inTurn = serialQueue();
    let isOver = false;
    let answer = '';
    let stopTurn: (() => void) | undefined;

    const serve = async (method: string, params: unknown): Promise<unknown> => {
      if (method !== 'item/tool/call') {
        throw new Error('refused: nobody is here to answer');
      }
      return inTurn(async () => {
        if (isOver) {
          throw new Error('the job has ended');
        }
        const { content, ok } = await job.answer(text(params, 'tool'), valueAt(params, 'arguments'));
        const contentItems = content.map((item) =>
          item.type === 'text' ? { type: 'inputText', text: item.text } : { type: 'inputImage', imageUrl: item.dataUrl }
        );
        return { contentItems, success: ok };
      });
    };

    const hear = (method: string, params: unknown): void => {
      if (method === 'item/completed' && text(params, 'item', 'type') === 'agentMessage') {
        answer = text(params, 'item', 'text');
      }
      if (method === 'turn/completed') {
        const status = text(params, 'turn', 'status');
        end(
          status === 'completed'
            ? { reason: 'answer', answer }
            : {
                reason: status || 'failed',
                answer: `error: ${text(params, 'turn', 'error', 'message') || 'Codex stopped the job'}`
              }
        );
      }
    };

    const account = codexAccountOf(home) ? ['-c', 'cli_auth_credentials_store="auto"'] : [];
    const peer = openPeer({
      command: [...command, 'app-server', '--stdio', '--forced-login-method', 'chatgpt', ...account],
      cwd: home,
      env: envFor(home),
      answer: serve,
      hear
    });

    const end = (how: EngineEnd): void => {
      if (isOver) {
        return;
      }
      isOver = true;
      finish(peer.close().then(() => how));
    };

    const begin = async (): Promise<void> => {
      await peer.ask('initialize', {
        clientInfo: { name: pluginName(), version: pluginVersion() },
        capabilities: { experimentalApi: true }
      });
      peer.tell('initialized');
      await checkAccount(peer);
      const threadId = await openThread(peer, home, job);
      if (isOver) {
        return;
      }
      const effort = EFFORT[job.model ?? ''];
      const turn = await peer.ask('turn/start', {
        threadId,
        input: [{ type: 'text', text: job.brief }],
        ...(effort ? { effort } : {})
      });
      const turnId = text(turn, 'turn', 'id');
      stopTurn = () => void peer.ask('turn/interrupt', { threadId, turnId }).catch(() => undefined);
    };

    begin().catch((error: unknown) => end({ reason: 'failed', answer: `error: ${messageOf(error)}` }));
    void peer.exited.then(() => end({ reason: 'failed', answer: 'error: Codex closed before the job ended' }));
    return {
      ended,
      stop: (reason) => {
        stopTurn?.();
        end({ reason, answer: '' });
      }
    };
  }
});
