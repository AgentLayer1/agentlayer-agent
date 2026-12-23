/**
 * Turns the agent's status line on in Codex. Codex ignores the choice in a home's config, so it goes in the operator's
 * own, saved by Codex's app server, which keeps the rest of the file. A choice already made, Codex's default included,
 * is left alone.
 */
import type { StatusLineChoice } from '@/hosts/contract';
import { CODEX_FOOTER } from '@/hosts/adapters/codex/footer';
import { envWithoutSecrets } from '@/shared/env';
import { isRecord, valueAt } from '@/shared/json-block';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';

/** The first Codex that draws a plugin's status line without an experimental switch. */
const MIN_CODEX = '0.178.0';
const TIMEOUT_MS = 30_000;
const KEY = ['tui', 'status_line_provider'] as const;

type Ask = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;

const choose = async (ask: Ask): Promise<StatusLineChoice> => {
  const { userAgent } = await ask('initialize', { clientInfo: { name: 'agentlayer', version: '1' } });
  const version = /\/(\d+\.\d+\.\d+)/.exec(String(userAgent))?.[1];
  if (!version || Bun.semver.order(version, MIN_CODEX) < 0) {
    return { status: 'unavailable', detail: `it needs Codex ${MIN_CODEX} or later` };
  }
  const { layers } = await ask('config/read', { includeLayers: true });
  const choices = (Array.isArray(layers) ? layers : [])
    .map((layer) => (isRecord(layer) && isRecord(layer.config) ? valueAt(layer.config, ...KEY) : undefined))
    .filter((choice) => choice !== undefined && choice !== null);
  if (choices.length > 0) {
    const [first] = choices;
    return { status: isRecord(first) && first.server === CODEX_FOOTER.server ? 'current' : 'kept' };
  }
  const { data } = await ask('mcpServerStatus/list', { serverName: CODEX_FOOTER.server, detail: 'toolsAndAuthOnly' });
  const [server] = Array.isArray(data) ? data : [];
  if (!isRecord(server) || !isRecord(server.tools) || !(CODEX_FOOTER.tool in server.tools)) {
    return { status: 'unavailable', detail: "Codex could not start the plugin's status line server" };
  }
  await ask('config/value/write', { keyPath: KEY.join('.'), value: CODEX_FOOTER, mergeStrategy: 'replace' });
  return { status: 'chosen' };
};

export const chooseFooter = (): Promise<StatusLineChoice> =>
  new Promise((settle) => {
    const codex = spawn('codex', ['app-server', '--stdio'], {
      cwd: tmpdir(),
      env: envWithoutSecrets(),
      stdio: ['pipe', 'pipe', 'ignore']
    });
    const waiting = new Map<
      number,
      { resolve: (result: Record<string, unknown>) => void; reject: (err: Error) => void }
    >();
    const finish = (choice: StatusLineChoice): void => {
      clearTimeout(timer);
      codex.kill();
      settle(choice);
    };
    const fail = (detail: string): void => finish({ status: 'unavailable', detail });
    const timer = setTimeout(() => fail(`Codex did not answer within ${TIMEOUT_MS / 1_000} s`), TIMEOUT_MS);
    codex.on('error', (err) => fail(err.message));
    codex.on('exit', () => fail('Codex stopped before it answered'));
    codex.stdin.on('error', () => undefined);
    createInterface({ input: codex.stdout }).on('line', (line) => {
      const reply: unknown = JSON.parse(line);
      const request = isRecord(reply) && typeof reply.id === 'number' ? waiting.get(reply.id) : undefined;
      if (!request || !isRecord(reply)) {
        return;
      }
      if (isRecord(reply.error)) {
        request.reject(new Error(String(reply.error.message)));
        return;
      }
      request.resolve(isRecord(reply.result) ? reply.result : {});
    });
    const send = (message: Record<string, unknown>): boolean => codex.stdin.write(`${JSON.stringify(message)}\n`);
    const ask: Ask = (method, params) =>
      new Promise((resolve, reject) => {
        const id = waiting.size + 1;
        waiting.set(id, { resolve, reject });
        send({ id, method, params });
        if (method === 'initialize') {
          send({ method: 'initialized' });
        }
      });
    choose(ask).then(finish, (err: unknown) => fail(err instanceof Error ? err.message : String(err)));
  });
