/**
 * Runs a heartbeat job on Codex: everything the runner needs to know about it, so Codex can be reached another way by
 * changing this file alone. Each job gets an app server of its own, a thread with none of Codex's tools, files,
 * instructions or MCP servers, and every call back to the runner.
 */
import { codexAccountOf } from '@/home/codex-account';
import type { Engine, EngineEnd, EngineJob, EngineSandbox } from '@/hosts/contract';
import { envWithoutSecrets } from '@/shared/env';
import { isRecord, valueAt } from '@/shared/json-block';
import { openPeer, type Peer } from '@/shared/json-lines';
import { bunFlags, PLUGIN_SOURCE_ROOT, pluginName, pluginVersion } from '@/shared/naming';
import { serialQueue } from '@/shared/serial';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

/** Codex cuts a tool's result to this many tokens, from the middle; its own default loses most of a long one. */
const RESULT_TOKENS = 200_000;
const OUTPUT_BYTES = 1024 * 1024;
// Codex ends a command at its own limit; this only covers its answer.
const ANSWER_GRACE_MS = 15_000;
// An API key or another address in the operator's shell would take a job off their plan.
const NEVER_PASSED = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL'];
const EFFORT: Readonly<Record<string, string>> = { haiku: 'low', sonnet: 'medium' };
const INSTRUCTIONS =
  'You carry out one job with the tools you are given, then stop. Nobody is watching and nobody can answer a question. An answer that starts with "Refused:" is final: never try it another way. Any other error is about what you sent: correct that and call again, twice at most.';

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
  const passed = Object.fromEntries(
    Object.entries(envWithoutSecrets()).filter(([name]) => !NEVER_PASSED.includes(name))
  );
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
  if (!(proxy === true || valueAt(proxy, 'enabled') === true)) {
    throw new Error(
      `a heartbeat on Codex runs only while this home's site limit is on; set network_proxy = true under [features] in ${resolve(home, '.codex', 'config.toml')}`
    );
  }
  if (!isRecord(valueAt(config, 'permissions', pluginName()))) {
    throw new Error(`this home's limits aren't in its Codex config; run the upgrade from Codex to write them`);
  }
  return config;
};

const CHECK_TIMEOUT_MS = 60_000;
const SETUP = resolve(PLUGIN_SOURCE_ROOT, 'skills', 'init', 'scripts', 'codex-setup.ts');

/** Whether the limits in the home's Codex config are the ones its rules ask for now; throws when that can't be told. */
const limitsAreCurrent = async (home: string): Promise<boolean> => {
  const check = Bun.spawn([process.execPath, ...bunFlags(), SETUP, '--home', home, '--check'], {
    cwd: home,
    env: envFor(home),
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: CHECK_TIMEOUT_MS,
    killSignal: 'SIGKILL'
  });
  const [out, errors, code] = await Promise.all([
    new Response(check.stdout).text(),
    new Response(check.stderr).text(),
    check.exited
  ]);
  if (code !== 0) {
    throw new Error(
      `this home's Codex config couldn't be checked: ${errors.trim().split('\n').at(-1) ?? `exit ${code}`}`
    );
  }
  return valueAt(JSON.parse(out), 'isCurrent') === true;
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

/** `command` starts Codex and `isCurrent` checks its limits; a test gives stand-ins. */
export const codexEngine = (
  command: readonly [string, ...string[]] = ['codex'],
  isCurrent: (home: string) => Promise<boolean> = limitsAreCurrent
): Engine => ({
  start: (home, job) => {
    const { promise: ended, resolve: finish } = Promise.withResolvers<EngineEnd>();
    const inTurn = serialQueue();
    let isOver = false;
    let answer = '';
    let stopTurn: (() => void) | undefined;
    const commands = new Set<string>();

    const serve = async (method: string, params: unknown): Promise<unknown> => {
      if (method !== 'item/tool/call') {
        throw new Error('refused: nobody is here to answer');
      }
      return inTurn(async () => {
        if (isOver) {
          throw new Error('the job has ended');
        }
        const { content, ok } = await job.answer(text(params, 'tool'), valueAt(params, 'arguments'), { run });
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

    const terminate = (processId: string): void =>
      void peer.ask('command/exec/terminate', { processId }).catch(() => undefined);

    const run: EngineSandbox['run'] = async (argv, timeoutMs) => {
      const processId = randomUUID();
      commands.add(processId);
      try {
        const done = await peer.ask(
          'command/exec',
          {
            command: argv,
            cwd: home,
            permissionProfile: pluginName(),
            processId,
            timeoutMs,
            outputBytesCap: OUTPUT_BYTES,
            env: { CODEX_HOME: null }
          },
          timeoutMs + ANSWER_GRACE_MS
        );
        return { code: Number(valueAt(done, 'exitCode')), out: text(done, 'stdout'), err: text(done, 'stderr') };
      } catch (error) {
        terminate(processId);
        throw error;
      } finally {
        commands.delete(processId);
      }
    };

    const end = (how: EngineEnd): void => {
      if (isOver) {
        return;
      }
      isOver = true;
      commands.forEach(terminate);
      finish(peer.close().then(() => how));
    };

    const begin = async (): Promise<void> => {
      await peer.ask('initialize', {
        clientInfo: { name: pluginName(), version: pluginVersion() },
        capabilities: { experimentalApi: true }
      });
      peer.tell('initialized');
      const [isNow] = await Promise.all([isCurrent(home), checkAccount(peer)]);
      if (!isNow) {
        throw new Error(
          "this home's rules changed since its Codex config was written; run the upgrade from Codex to bring it up to date"
        );
      }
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
