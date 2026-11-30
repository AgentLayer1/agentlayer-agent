import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { pluginName } from '../../../src/shared/naming';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, 'list_sessions.ts');

let home = '';

const prompt = (content: string, minutesAgo: number) => ({
  type: 'user',
  cwd: '/work/acme',
  timestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  message: { content }
});

const command = (name: string, args = '') =>
  `<command-message>${name.replace(/^\//, '')}</command-message>\n<command-name>${name}</command-name>${
    args ? `\n<command-args>${args}</command-args>` : ''
  }`;

const session = (id: string, records: unknown[]): void => {
  const folder = join(home, '.claude', 'projects', '-work-acme');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${id}.jsonl`), `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
};

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'list-sessions-'));
  const look = command(`/${pluginName()}:proposals`, 'workspaces: ["Agent Ada"]');
  session('beat0001', [
    prompt(command('/clear'), 30),
    prompt(look, 29),
    prompt(command(`/${pluginName()}:sync`, 'brain'), 20)
  ]);
  session('work0001', [prompt('fix the exporter', 10), prompt(command('/clear'), 5)]);
  session('ask00001', [prompt(command(`/${pluginName()}:ask`, 'why did gold move today'), 8)]);
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

describe('list_sessions', () => {
  test("a session holding only the heartbeat's looks, refreshes and clears is left off the radar; work and an ask stay", () => {
    const run = Bun.spawnSync(['bun', SCRIPT, '--hours', '24', '--scope', 'all'], {
      env: { ...process.env, HOME: home }
    });
    expect(run.exitCode).toBe(0);
    const { sessions } = JSON.parse(run.stdout.toString()) as { sessions: { session_id: string }[] };
    expect(sessions.map((entry) => entry.session_id).sort()).toEqual(['ask00001', 'work0001']);
  });
});
