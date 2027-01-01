import { isRecord, valueAt } from '@/shared/json-block';
import { signalGroup, stopTree } from '@/shared/process-group';
import { startable } from '@/shared/programs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const ASK_MS = 60_000;
const CLOSE_MS = 3_000;
const REFUSED = -32_000;

export interface PeerOptions {
  readonly command: readonly [string, ...string[]];
  readonly cwd: string;
  /** The helper's whole environment. */
  readonly env: NodeJS.ProcessEnv;
  /** Answers what the helper asks; a throw goes back to it as an error. */
  readonly answer: (method: string, params: unknown) => Promise<unknown>;
  readonly hear?: (method: string, params: unknown) => void;
}

export interface Peer {
  /** The helper's result; rejects on its error, on no answer in time, and when it has gone. */
  readonly ask: (method: string, params?: object, timeoutMs?: number) => Promise<unknown>;
  readonly tell: (method: string, params?: object) => void;
  readonly exited: Promise<string>;
  /** Ends its input, then the process itself if it stays. */
  readonly close: () => Promise<void>;
}

interface Waiting {
  readonly done: (result: unknown) => void;
  readonly fail: (error: Error) => void;
}

const parsed = (line: string): Record<string, unknown> | null => {
  try {
    const message: unknown = JSON.parse(line);
    return isRecord(message) ? message : null;
  } catch {
    return null;
  }
};

/**
 * Starts a helper that speaks JSON-RPC over its stdin and stdout, one message a line, as Codex's app server and every
 * stdio MCP server do. Lines that aren't messages are ignored.
 */
export const openPeer = ({ command, cwd, env, answer, hear }: PeerOptions): Peer => {
  const [program, ...args] = startable(command);
  // In a group of its own, so a Ctrl-C in the terminal reaches only the one that started it, which then ends this one in
  // order. It still goes when that one dies: its input closes.
  const child = spawn(program, args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
    detached: process.platform !== 'win32'
  });
  // An npm-installed Codex is a wrapper around the real program, which must not outlive it.
  const stopAll = (): void => {
    if (process.platform === 'win32') {
      stopTree(child);
    } else if (child.pid !== undefined) {
      signalGroup(child.pid, 'SIGKILL');
    }
  };
  const waiting = new Map<number, Waiting>();
  let asked = 0;
  let hasExited = false;

  const gone = new Promise<string>((resolve) => {
    const end = (why: string): void => {
      hasExited = true;
      waiting.forEach(({ fail }) => fail(new Error(why)));
      waiting.clear();
      resolve(why);
    };
    child.once('error', (error) => end(`${program} couldn't start: ${error.message}`));
    child.once('exit', () => {
      if (process.platform !== 'win32') {
        stopAll();
      }
      end(`${program} has exited`);
    });
  });
  // A write to a helper that just went away; its exit says so to whoever is waiting.
  child.stdin.on('error', () => undefined);

  const send = (message: object): void => {
    if (!hasExited) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    }
  };

  const settle = (message: Record<string, unknown>): void => {
    const id = Number(message.id);
    const waiter = waiting.get(id);
    waiting.delete(id);
    if (message.error === undefined) {
      waiter?.done(message.result);
    } else {
      const said = valueAt(message, 'error', 'message');
      waiter?.fail(new Error(typeof said === 'string' ? said : JSON.stringify(message.error)));
    }
  };

  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = parsed(line);
    if (message === null) {
      return;
    }
    const { id, method, params } = message;
    if (typeof method !== 'string') {
      settle(message);
    } else if (id === undefined) {
      hear?.(method, params);
    } else {
      answer(method, params).then(
        (result) => send({ id, result }),
        (error: unknown) =>
          send({ id, error: { code: REFUSED, message: error instanceof Error ? error.message : String(error) } })
      );
    }
  });

  return {
    ask: (method, params = {}, timeoutMs = ASK_MS) =>
      new Promise((resolve, reject) => {
        if (hasExited) {
          reject(new Error(`${program} has exited`));
          return;
        }
        const id = ++asked;
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`${method} got no answer in ${timeoutMs / 1_000} seconds`));
        }, timeoutMs);
        waiting.set(id, {
          done: (result) => {
            clearTimeout(timer);
            resolve(result);
          },
          fail: (error) => {
            clearTimeout(timer);
            reject(error);
          }
        });
        send({ id, method, params });
      }),
    tell: (method, params = {}) => send({ method, params }),
    exited: gone,
    close: async () => {
      if (hasExited) {
        return;
      }
      child.stdin.end();
      const timer = setTimeout(stopAll, CLOSE_MS);
      await gone;
      clearTimeout(timer);
    }
  };
};
