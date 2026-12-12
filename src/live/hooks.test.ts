import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readLive } from '@/live/live';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';

// A throwaway home the hooks run in, as a host runs them: the CLI in its own process, the payload on stdin.
const HOME = mkdtempSync(join(tmpdir(), 'live-hooks-'));
mkdirSync(join(HOME, '.state'), { recursive: true });
writeFileSync(join(HOME, '.state', 'version.json'), JSON.stringify({ plugin: 'agentlayer', templateVersion: '1.3.1' }));
afterAll(() => rmSync(HOME, { recursive: true, force: true }));

const cli = (args: string[], stdin = '') =>
  Bun.spawnSync([process.execPath, 'src/cli.ts', ...args], {
    cwd: PLUGIN_SOURCE_ROOT,
    stdin: new TextEncoder().encode(stdin),
    env: { PATH: dirname(process.execPath), HOME: join(HOME, 'user'), AGENT_HOME: HOME }
  });

const live = () => readLive(new Date(), join(HOME, '.state', 'live', 'sessions')).map(({ host, sessionId, state }) => `${host}:${sessionId}:${state}`);

describe("a session's own hooks report what it is doing", () => {
  test('Claude reports through session-state, and its end takes it off the list', () => {
    expect(cli(['session-state', '--session-id=c1', '--state=needs-permission']).exitCode).toBe(0);
    expect(live()).toContain('claude:c1:needs-permission');
    cli(['session-state', '--session-id=c1', '--state=ended']);
    expect(live().filter((row) => row.startsWith('claude:c1'))).toEqual([]);
    expect(cli(['session-state', '--session-id=c1', '--state=asleep']).exitCode).toBe(2);
  });

  test("Codex's shell guard says working", () => {
    const call = (session: string, transcript = `/x/sessions/${session}.jsonl`) =>
      JSON.stringify({ session_id: session, cwd: HOME, transcript_path: transcript, tool_name: 'Bash', tool_input: { command: 'ls' } });
    cli(['guard', '--hook-protocol=codex', `--home=${HOME}`], call('x1'));
    expect(live()).toContain('codex:x1:working');
  });
});
