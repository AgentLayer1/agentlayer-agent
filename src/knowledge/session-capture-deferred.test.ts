import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { HOME_MARKER_FILES, PLUGIN_SOURCE_ROOT, RUNTIME_DIR, pluginName } from '@/shared/naming';

/**
 * Codex kills a SessionEnd hook after 3 seconds. A capture that cannot take the
 * lock in time must not be lost and must not write unlocked: it is queued, and the
 * next capture to hold the lock runs it.
 */
const HOME = mkdtempSync(resolve(tmpdir(), 'capture-deferred-'));
const PRELOAD_HOME = process.env.AGENT_HOME;
process.env.AGENT_HOME = HOME;

const DATA = resolve(HOME, RUNTIME_DIR);
const SESSIONS = resolve(HOME, 'knowledge', 'raw', 'sessions');
const CAPTURE = resolve(DATA, 'live', 'capture');
const LOCK = resolve(CAPTURE, 'capture.lock');
const PENDING = resolve(CAPTURE, 'capture-pending.jsonl');

let captureSession: typeof import('@/knowledge/session-capture').captureSession;
let drainDeferredCaptures: typeof import('@/knowledge/session-capture').drainDeferredCaptures;

const transcript = (name: string, turns: number): string => {
  const path = resolve(HOME, `${name}.jsonl`);
  const lines = Array.from({ length: turns }, (_unused, index) =>
    JSON.stringify({ message: { role: index % 2 === 0 ? 'user' : 'assistant', content: `${name} turn ${index + 1}` } })
  );
  writeFileSync(path, lines.join('\n'), 'utf-8');
  return path;
};
const dayFile = (): string => {
  const file = (require('node:fs').readdirSync(SESSIONS) as string[]).find((name) => name.endsWith('.md'));
  return file ? readFileSync(resolve(SESSIONS, file), 'utf-8') : '';
};

beforeAll(async () => {
  mkdirSync(SESSIONS, { recursive: true });
  mkdirSync(DATA, { recursive: true });
  writeFileSync(resolve(DATA, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
  ({ captureSession, drainDeferredCaptures } = await import('@/knowledge/session-capture'));
});

afterAll(() => {
  rmSync(HOME, { recursive: true, force: true });
  if (PRELOAD_HOME === undefined) delete process.env.AGENT_HOME;
  else process.env.AGENT_HOME = PRELOAD_HOME;
});

describe('deferred capture', () => {
  test('a held lock defers the capture to the pending file instead of writing unlocked or losing it', async () => {
    mkdirSync(LOCK, { recursive: true });
    writeFileSync(resolve(LOCK, 'owner'), 'someone-else', 'utf-8');
    const first = transcript('first', 2);
    const result = await captureSession({
      transcriptPath: first,
      cwd: HOME,
      sessionId: 'first-session',
      mode: 'session-end'
    });
    expect(result).toEqual({ saved: false, reason: 'deferred' });
    expect(JSON.parse(readFileSync(PENDING, 'utf-8').trim())).toMatchObject({ sessionId: 'first-session' });
    expect(dayFile()).toBe('');
    rmSync(LOCK, { recursive: true, force: true });
  });

  test('the next capture to hold the lock drains the queue before its own work', async () => {
    const second = transcript('second', 2);
    const result = await captureSession({
      transcriptPath: second,
      cwd: HOME,
      sessionId: 'second-session',
      mode: 'session-end'
    });
    expect(result.saved).toBe(true);
    expect(existsSync(PENDING)).toBe(false);
    const day = dayFile();
    expect(day).toContain('[first-session]');
    expect(day).toContain('[second-session]');
    expect(day.indexOf('[first-session]')).toBeLessThan(day.indexOf('[second-session]'));
    expect(day).toMatch(/\[first-session\][^\n]* · via session end, queued\n/);
    expect(day).toMatch(/\[second-session\][^\n]* · via session end\n/);
  });

  test('a session start drains too, and a drained capture is not repeated', async () => {
    mkdirSync(LOCK, { recursive: true });
    writeFileSync(resolve(LOCK, 'owner'), 'someone-else', 'utf-8');
    const third = transcript('third', 2);
    await captureSession({ transcriptPath: third, cwd: HOME, sessionId: 'third-session', mode: 'session-end' });
    rmSync(LOCK, { recursive: true, force: true });
    await drainDeferredCaptures();
    expect(existsSync(PENDING)).toBe(false);
    expect(dayFile().split('[third-session]').length).toBe(2);
    await drainDeferredCaptures();
    expect(dayFile().split('[third-session]').length).toBe(2);
  });

  test('a session start never waits for a held lock, and leaves the queue to its holder', async () => {
    const queued = {
      transcriptPath: transcript('fourth', 2),
      cwd: HOME,
      sessionId: 'fourth-session',
      mode: 'session-end'
    };
    writeFileSync(PENDING, `${JSON.stringify(queued)}\n`, 'utf-8');
    mkdirSync(LOCK, { recursive: true });
    writeFileSync(resolve(LOCK, 'owner'), 'someone-else', 'utf-8');
    const started = Date.now();
    await drainDeferredCaptures();
    expect(Date.now() - started).toBeLessThan(500);
    expect(existsSync(PENDING)).toBe(true);
    rmSync(LOCK, { recursive: true, force: true });
    await drainDeferredCaptures();
    expect(existsSync(PENDING)).toBe(false);
    expect(dayFile()).toContain('[fourth-session]');
  });

  test.skipIf(process.platform === 'win32')(
    'a drain killed mid-replay leaves its claimed queue, and the next drain finishes it',
    async () => {
      const claimed = () =>
        readdirSync(CAPTURE).filter((name) => name.startsWith('capture-pending.') && name !== 'capture-pending.jsonl');
      const stuck = resolve(HOME, 'stuck.jsonl');
      expect(Bun.spawnSync(['mkfifo', stuck]).exitCode).toBe(0);
      const queued = [
        { transcriptPath: stuck, cwd: HOME, sessionId: 'stuck-session', mode: 'session-end' },
        { transcriptPath: transcript('fifth', 2), cwd: HOME, sessionId: 'fifth-session', mode: 'session-end' }
      ];
      writeFileSync(PENDING, queued.map((line) => `${JSON.stringify(line)}\n`).join(''), 'utf-8');
      const module = resolve(PLUGIN_SOURCE_ROOT, 'src', 'knowledge', 'session-capture.ts');
      const drain = Bun.spawn(
        [process.execPath, '-e', `await (await import(${JSON.stringify(module)})).drainDeferredCaptures();`],
        { cwd: PLUGIN_SOURCE_ROOT, env: { ...process.env, AGENT_HOME: HOME }, stdout: 'ignore', stderr: 'ignore' }
      );
      const claimedBy = Date.now() + 5_000;
      while (claimed().length === 0 && Date.now() < claimedBy) {
        await Bun.sleep(20);
      }
      await Bun.sleep(200);
      drain.kill('SIGKILL');
      await drain.exited;
      expect(claimed()).toHaveLength(1);
      expect(dayFile()).not.toContain('[fifth-session]');

      rmSync(LOCK, { recursive: true, force: true });
      rmSync(stuck);
      transcript('stuck', 2);
      await drainDeferredCaptures();
      expect(claimed()).toEqual([]);
      expect(dayFile()).toContain('[stuck-session]');
      expect(dayFile()).toContain('[fifth-session]');
    },
    15_000
  );

  test('a queued capture whose save is refused stays queued, and one that can never succeed is dropped', async () => {
    const kept = resolve(HOME, 'sessions-kept');
    const outside = mkdtempSync(resolve(tmpdir(), 'capture-outside-'));
    const queued = { transcriptPath: transcript('sixth', 2), cwd: HOME, sessionId: 'sixth-session', mode: 'session-end' };
    writeFileSync(PENDING, ['not json', JSON.stringify({ ...queued, sessionId: 'folder-session', transcriptPath: HOME }), JSON.stringify(queued)].map((line) => `${line}\n`).join(''), 'utf-8');
    renameSync(SESSIONS, kept);
    symlinkSync(outside, SESSIONS);
    try {
      await drainDeferredCaptures();
      expect(readdirSync(outside)).toEqual([]);
      const [left = ''] = readdirSync(CAPTURE).filter((name) => name.startsWith('capture-pending'));
      expect(readFileSync(resolve(CAPTURE, left), 'utf-8')).toBe(`${JSON.stringify(queued)}\n`);
    } finally {
      rmSync(SESSIONS);
      renameSync(kept, SESSIONS);
      rmSync(outside, { recursive: true, force: true });
    }
    expect(dayFile()).not.toContain('[sixth-session]');
    await drainDeferredCaptures();
    expect(dayFile()).toContain('[sixth-session]');
    expect(readdirSync(CAPTURE).filter((name) => name.startsWith('capture-pending'))).toEqual([]);
  });
});
