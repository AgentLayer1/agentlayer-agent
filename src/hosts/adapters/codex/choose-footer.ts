/**
 * Turns the agent's status line on in Codex. Codex ignores the choice in a home's config, so it goes in the operator's
 * own, saved by Codex's app server, which keeps the rest of the file. A choice already made, Codex's default included,
 * is left alone.
 */
import type { StatusLineChoice } from '@/hosts/contract';
import { CODEX_FOOTER } from '@/hosts/adapters/codex/footer';
import { STATUS_LINE_CODEX } from '@/hosts/adapters/codex/host';
import { envWithoutSecrets } from '@/shared/env';
import { isRecord, valueAt } from '@/shared/json-block';
import { compareSemver } from '@/upgrade/version';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';

const TIMEOUT_MS = 30_000;
const KEY = ['tui', 'status_line_provider'] as const;

type Ask = (method: string, params: Record<string, unknown>) => Promise<unknown>;

const choose = async (hello: unknown, ask: Ask): Promise<StatusLineChoice> => {
  const version = /\/(\d+\.\d+\.\d+)/.exec(String(valueAt(hello, 'userAgent')))?.[1];
  if (!version || compareSemver(version, STATUS_LINE_CODEX) < 0) {
    return { status: 'unavailable', detail: `it needs Codex ${STATUS_LINE_CODEX} or later` };
  }
  const choice = valueAt(await ask('config/read', {}), 'config', ...KEY);
  if (choice !== undefined && choice !== null) {
    return { status: 'kept' };
  }
  const servers = valueAt(
    await ask('mcpServerStatus/list', { serverName: CODEX_FOOTER.server, detail: 'toolsAndAuthOnly' }),
    'data'
  );
  const [server] = Array.isArray(servers) ? servers : [];
  if (valueAt(server, 'tools', CODEX_FOOTER.tool) === undefined) {
    return {
      status: 'unavailable',
      detail: server
        ? "Codex could not start the plugin's status line server"
        : 'Codex has no copy of the plugin that carries it'
    };
  }
  await ask('config/value/write', { keyPath: KEY.join('.'), value: CODEX_FOOTER, mergeStrategy: 'replace' });
  return { status: 'chosen' };
};

export const chooseFooter = async (): Promise<StatusLineChoice> => {
  const codex = spawn('codex', ['app-server', '--stdio'], {
    cwd: tmpdir(),
    env: envWithoutSecrets(),
    stdio: ['pipe', 'pipe', 'ignore'],
    timeout: TIMEOUT_MS
  });
  // A Codex that dies early ends its output, which `ask` reports; the failed write says nothing more.
  codex.stdin.on('error', () => undefined);
  try {
    await once(codex, 'spawn');
    const lines = createInterface({ input: codex.stdout })[Symbol.asyncIterator]();
    const send = (message: Record<string, unknown>): boolean => codex.stdin.write(`${JSON.stringify(message)}\n`);
    /** The answer to `id`, past the notifications Codex sends in between. */
    const answerTo = async (id: string): Promise<unknown> => {
      const { value, done } = await lines.next();
      if (done) {
        throw new Error('Codex stopped before it answered');
      }
      const reply: unknown = JSON.parse(value);
      if (valueAt(reply, 'id') !== id) {
        return answerTo(id);
      }
      if (isRecord(reply) && reply.error) {
        throw new Error(String(valueAt(reply.error, 'message')));
      }
      return valueAt(reply, 'result');
    };
    // Each method is asked once, so its name is its id.
    const ask: Ask = (method, params) => {
      send({ id: method, method, params });
      return answerTo(method);
    };
    const hello = await ask('initialize', { clientInfo: { name: 'agentlayer', version: '1' } });
    send({ method: 'initialized' });
    return await choose(hello, ask);
  } catch (err) {
    return { status: 'unavailable', detail: err instanceof Error ? err.message : String(err) };
  } finally {
    codex.kill();
  }
};
