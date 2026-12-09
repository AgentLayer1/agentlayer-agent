import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { pluginName } from '../../../src/shared/naming';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, 'list_sessions.ts');

let home = '';

/**
 * A prompt as Claude Code records it; `by` stamps who started it, as Claude Code does since it began recording that.
 */
const prompt = (content: string, minutesAgo: number, by?: 'plugin' | 'human') => ({
  type: 'user',
  cwd: '/work/acme',
  timestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  message: { role: 'user', content },
  ...(by === 'plugin' ? { turnOrigin: 'system', origin: { kind: 'plugin', name: pluginName() } } : {}),
  ...(by === 'human' ? { turnOrigin: 'human', origin: { kind: 'human' } } : {})
});

const reply = (text: string, minutesAgo: number) => ({
  type: 'assistant',
  cwd: '/work/acme',
  timestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  message: { role: 'assistant', model: 'claude-test', content: [{ type: 'text', text }] }
});

const command = (name: string, args = '') =>
  `<command-message>${name.replace(/^\//, '')}</command-message>\n<command-name>${name}</command-name>${
    args ? `\n<command-args>${args}</command-args>` : ''
  }`;

/**
 * /clear as Claude Code records it: its invocation tags, name first, after a note that it ran locally.
 */
const clear = (minutesAgo: number) => [
  prompt('<local-command-caveat>The command below was run directly in Claude Code.</local-command-caveat>', minutesAgo),
  prompt(
    '<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>',
    minutesAgo
  )
];

const session = (id: string, records: unknown[]): void => {
  const folder = join(home, '.claude', 'projects', '-work-acme');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${id}.jsonl`), `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
};

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'list-sessions-'));
  const look = command(`/${pluginName()}:proposals`, 'workspaces: ["Agent Ada"]');
  session('beat0001', [
    ...clear(30),
    prompt(look, 29),
    reply('Nothing new.', 28),
    prompt(command(`/${pluginName()}:sync`, 'brain'), 20),
    reply('Brain refreshed.', 19)
  ]);
  session('beat0002', [prompt(look, 15, 'plugin'), reply('Two added.', 14)]);
  session('look0001', [prompt(look, 12, 'human'), reply('Two added.', 11)]);
  session('work0001', [prompt('fix the exporter', 10), reply('Fixed.', 9), ...clear(5)]);
  session('ask00001', [prompt(command(`/${pluginName()}:ask`, 'why did gold move today'), 8), reply('Rates fell.', 7)]);
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const radar = (): { session_id: string; first_user_msg: string | null; last_assistant_text: string | null }[] => {
  const run = Bun.spawnSync([process.execPath, SCRIPT, '--hours', '24', '--scope', 'all'], {
    env: { ...process.env, HOME: home }
  });
  expect(run.exitCode).toBe(0);
  return (JSON.parse(run.stdout.toString()) as { sessions: ReturnType<typeof radar> }).sessions;
};

describe('list_sessions', () => {
  test("what capture never keeps stays off the radar: the heartbeat's runs and an ask's exchange", () => {
    expect(
      radar()
        .map((entry) => entry.session_id)
        .sort()
    ).toEqual(['look0001', 'work0001']);
  });

  test('a look the operator started themselves stays, as capture keeps it', () => {
    const look = radar().find((entry) => entry.session_id === 'look0001');
    expect(look?.first_user_msg).toStartWith(`/${pluginName()}:proposals`);
    expect(look?.last_assistant_text).toBe('Two added.');
  });
});
