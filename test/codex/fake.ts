/**
 * A stand-in for `codex app-server` in tests: answers as the script in its first argument says, and writes down what it
 * was asked in the file its second names. It is here so no test ever needs an account.
 */
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

export interface FakeScript {
  readonly account?: string | null;
  readonly address?: string | null;
  readonly config?: object;
  readonly disabled?: string | null;
  readonly isolated?: boolean;
  readonly sources?: readonly string[];
  /** The tools the model calls, one after another. */
  readonly calls?: readonly { readonly tool: string; readonly arguments?: object }[];
  /** What a sandboxed command answers; absent for one that never ends. */
  readonly command?: { readonly exitCode: number; readonly stdout: string };
  /** How the turn ends once every call is answered; absent for a turn that never does. */
  readonly end?: { readonly status: string; readonly text?: string; readonly error?: string } | 'crash';
}

if (import.meta.main) {
  const [script, heard = ''] = process.argv.slice(2);
  const {
    account = 'chatgpt',
    address = null,
    config,
    disabled = null,
    isolated = true,
    sources = [],
    calls = [],
    command,
    end
  }: FakeScript = JSON.parse(script ?? '{}');
  const say = (message: object): void => void process.stdout.write(`${JSON.stringify(message)}\n`);
  const note = (what: object): void => appendFileSync(heard, `${JSON.stringify(what)}\n`);
  note({ env: Object.keys(process.env), args: process.argv.slice(4) });

  const finish = (): void => {
    if (end === 'crash') {
      process.exit(3);
    }
    if (end) {
      say({ method: 'item/completed', params: { item: { type: 'agentMessage', text: end.text ?? '' } } });
      say({
        method: 'turn/completed',
        params: { turn: { id: 'turn', status: end.status, error: end.error ? { message: end.error } : null } }
      });
    }
  };
  const call = (index: number): void => {
    const next = calls[index];
    if (next) {
      say({ id: `call-${index}`, method: 'item/tool/call', params: { callId: String(index), ...next } });
    } else {
      finish();
    }
  };
  const answers: Readonly<Record<string, () => object>> = {
    initialize: () => ({}),
    'account/read': () => ({ account: account === null ? null : { type: account } }),
    'modelProvider/list': () => ({ data: [{ id: 'openai', baseUrl: address }] }),
    'config/read': () => ({
      config: config ?? { features: { network_proxy: true }, permissions: { agentlayer: {} } },
      layers: [{ disabledReason: disabled }]
    }),
    'thread/start': () => ({
      thread: { id: 'thread' },
      isolatedDynamicTools: isolated,
      modelProvider: 'openai',
      instructionSources: sources
    }),
    'turn/start': () => ({ turn: { id: 'turn' } }),
    'turn/interrupt': () => ({})
  };
  createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line);
    note(message);
    if (typeof message.method !== 'string') {
      call(Number(String(message.id).split('-')[1]) + 1);
      return;
    }
    if (message.method === 'command/exec') {
      if (command) {
        say({ id: message.id, result: { stderr: '', ...command } });
      }
      return;
    }
    if (message.id !== undefined) {
      say({ id: message.id, result: answers[message.method]?.() ?? {} });
    }
    if (message.method === 'turn/start') {
      call(0);
    }
  });
}
