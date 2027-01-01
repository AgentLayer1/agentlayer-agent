import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import { HOME_MARKER_FILES, RUNTIME_DIR, pluginName } from '@/shared/naming';
import { raiseEvent, runHeartbeatCommand } from './command';
import { consumeEvents, emitEvent, EVENT_MAX_BYTES, readInbox, type HeartbeatEvent } from './inbox';

const base = mkdtempSync(join(tmpdir(), 'heartbeat-inbox-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const inboxIn = (name: string): string => mkdtempSync(join(base, `${name}-`));

const EVENT: HeartbeatEvent = {
  v: 1,
  id: 'gh-8f3a',
  kind: 'github.pull_request.review_requested',
  source: 'github-webhook',
  at: '2026-12-11T12:00:00Z',
  job: 'pr-reviews',
  data: { repo: 'acme/web', number: 412, draft: false, label: null }
};

const drop = (folder: string, name: string, content: string, mtime?: Date): void => {
  writeFileSync(join(folder, name), content);
  if (mtime) {
    utimesSync(join(folder, name), mtime, mtime);
  }
};

describe('the inbox', () => {
  test('an event written in reads back whole, leaving nothing staged', () => {
    const inbox = inboxIn('round-trip');
    const file = emitEvent(EVENT, inbox);
    expect(dirname(file)).toBe(inbox);
    expect(readInbox({ limit: 10, folder: inbox })).toEqual([{ event: EVENT, file }]);
    expect(readdirSync(join(inbox, '.tmp'))).toEqual([]);
  });

  test('an event that breaks the contract is never written', () => {
    const inbox = inboxIn('refused');
    expect(() => emitEvent({ ...EVENT, kind: 'GitHub.Push' }, inbox)).toThrow('not a heartbeat event: kind');
    expect(() => emitEvent({ ...EVENT, data: { body: 'x'.repeat(EVENT_MAX_BYTES) } }, inbox)).toThrow('over 64 KB');
    expect(readdirSync(inbox).filter((name) => name.endsWith('.json'))).toEqual([]);
  });

  test('each invalid file moves to rejected/ with its reason beside it, and the valid ones still come through', () => {
    const inbox = inboxIn('invalid');
    const valid = JSON.stringify(EVENT);
    const bad: Record<string, string> = {
      'not-json.json': '{ "v": 1,',
      'too-big.json': JSON.stringify({ ...EVENT, id: 'too-big', pad: 'x'.repeat(EVENT_MAX_BYTES) }),
      'version.json': JSON.stringify({ ...EVENT, id: 'version', v: 2 }),
      'bad-id.json': JSON.stringify({ ...EVENT, id: 'github:123' }),
      'bad-kind.json': JSON.stringify({ ...EVENT, id: 'bad-kind', kind: 'GitHub.Push' }),
      'no-source.json': JSON.stringify({ ...EVENT, id: 'no-source', source: undefined }),
      'nested.json': JSON.stringify({ ...EVENT, id: 'nested', data: { pr: { number: 412 } } }),
      'list.json': JSON.stringify([EVENT])
    };
    Object.entries(bad).forEach(([name, content]) => drop(inbox, name, content));
    drop(inbox, 'good.json', valid);
    expect(readInbox({ limit: 10, folder: inbox }).map(({ event }) => event.id)).toEqual(['gh-8f3a']);
    const rejected = join(inbox, 'rejected');
    const reasons = Object.fromEntries(
      readdirSync(rejected)
        .filter((name) => name.endsWith('.reason.txt'))
        .map((name) => {
          const [original = '', ...why] = readFileSync(join(rejected, name), 'utf-8').trim().split(': ');
          return [original, why.join(': ')];
        })
    );
    expect(reasons).toEqual({
      'not-json.json': 'not JSON',
      'too-big.json': 'over 64 KB',
      'version.json': 'v: must be 1',
      'bad-id.json': 'id: 1 to 128 of A-Z a-z 0-9 . _ -',
      'bad-kind.json': 'kind: 1 to 128 of a-z 0-9 . _ : -',
      'no-source.json': 'missing: source',
      'nested.json': 'data: a flat object of strings, numbers, booleans or null',
      'list.json': 'not a JSON object'
    });
    expect(readdirSync(rejected).filter((name) => name.endsWith('.json'))).toHaveLength(Object.keys(bad).length);
    expect(Object.keys(bad).some((name) => existsSync(join(inbox, name)))).toBe(false);
    expect(readInbox({ limit: 10, folder: inbox }).map(({ event }) => event.id)).toEqual(['gh-8f3a']);
  });

  test('a file still being written under .tmp/ is never read', () => {
    const inbox = inboxIn('staged');
    mkdirSync(join(inbox, '.tmp'));
    drop(join(inbox, '.tmp'), 'half.json', JSON.stringify(EVENT));
    expect(readInbox({ limit: 10, folder: inbox })).toEqual([]);
    expect(existsSync(join(inbox, '.tmp', 'half.json'))).toBe(true);
  });

  test('takes at most the limit, oldest first, and a consumed event is gone for the next read', () => {
    const inbox = inboxIn('limit');
    const at = (minutes: number): Date => new Date(Date.UTC(2026, 11, 11, 12, minutes));
    drop(inbox, 'c.json', JSON.stringify({ ...EVENT, id: 'c' }), at(1));
    drop(inbox, 'a.json', JSON.stringify({ ...EVENT, id: 'a' }), at(3));
    drop(inbox, 'b.json', JSON.stringify({ ...EVENT, id: 'b' }), at(2));
    const first = readInbox({ limit: 2, folder: inbox });
    expect(first.map(({ event }) => event.id)).toEqual(['c', 'b']);
    consumeEvents(first);
    expect(readInbox({ limit: 2, folder: inbox }).map(({ event }) => event.id)).toEqual(['a']);
  });

  test('the limit counts the files it examines, rejects included, so a flood of bad files waits for later reads', () => {
    const inbox = inboxIn('flood');
    Array.from({ length: 105 }, (_, i) => drop(inbox, `broken-${i}.json`, '{', new Date(Date.UTC(2026, 11, 11, 12, 0, i))));
    drop(inbox, 'late.json', JSON.stringify({ ...EVENT, id: 'late' }), new Date(Date.UTC(2026, 11, 11, 13)));
    expect(readInbox({ limit: 100, folder: inbox })).toEqual([]);
    expect(readdirSync(join(inbox, 'rejected')).filter((name) => name.endsWith('.json'))).toHaveLength(100);
    expect(readInbox({ limit: 100, folder: inbox }).map(({ event }) => event.id)).toEqual(['late']);
  });
});

describe('heartbeat emit', () => {
  const preload = process.env.AGENT_HOME;
  const homeOf = (upgraded: boolean): string => {
    const home = mkdtempSync(join(base, 'home-'));
    mkdirSync(join(home, RUNTIME_DIR), { recursive: true });
    writeFileSync(join(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), JSON.stringify({ plugin: pluginName() }));
    process.env.AGENT_HOME = home;
    if (upgraded) {
      mkdirSync(join(home, RUNTIME_DIR, 'ledger'), { recursive: true });
      writeFileSync(FILES.LAYOUT, '{"layout":2}\n');
    }
    return home;
  };
  const beating = (tickedAt: Date): void => {
    mkdirSync(dirname(FILES.HEARTBEAT_VIEW), { recursive: true });
    writeFileSync(FILES.HEARTBEAT_VIEW, JSON.stringify({ v: 1, tickedAt: tickedAt.toISOString(), today: {}, jobs: { 'needs-you': [], on: [], off: [] }, running: [], waiting: [], next: [] }));
  };
  const said = (stream: 'log' | 'error', args: readonly string[]): { code: number; lines: string[] } => {
    const spy = spyOn(console, stream).mockImplementation(() => {});
    try {
      const code = runHeartbeatCommand('emit', args);
      return { code: typeof code === 'number' ? code : -1, lines: spy.mock.calls.map(([line]) => String(line)) };
    } finally {
      spy.mockRestore();
    }
  };

  test('writes one valid event from the command line', () => {
    try {
      homeOf(true);
      beating(new Date());
      const { code } = said('log', ['github.push', '--job=pr-reviews', '--data', 'repo=acme/web', 'number=412']);
      expect(code).toBe(0);
      const [entry] = readInbox({ limit: 10 });
      expect(entry?.event).toMatchObject({
        v: 1,
        kind: 'github.push',
        source: 'cli',
        job: 'pr-reviews',
        data: { repo: 'acme/web', number: '412' }
      });
      expect(entry?.event.id).toStartWith('cli-');
      expect(Number.isFinite(Date.parse(entry?.event.at ?? ''))).toBe(true);
    } finally {
      process.env.AGENT_HOME = preload;
    }
  });

  test("plugin code raises an event only while a heartbeat ticks to take it, so none waits unread", () => {
    try {
      homeOf(true);
      expect(raiseEvent('sync.completed', 'sync'), 'no heartbeat ticks yet').toBe(false);
      expect(readInbox({ limit: 10 })).toEqual([]);
      beating(new Date());
      expect(raiseEvent('sync.completed', 'sync')).toBe(true);
      const [entry] = readInbox({ limit: 10 });
      expect(entry?.event).toMatchObject({ v: 1, kind: 'sync.completed', source: 'sync' });
      expect(entry?.event.data).toBeUndefined();
    } finally {
      process.env.AGENT_HOME = preload;
    }
  });

  test('refuses a bad kind or a stray --data, writing nothing', () => {
    try {
      homeOf(true);
      beating(new Date());
      expect(said('error', ['Not.A.Kind']).code).toBe(1);
      expect(said('error', ['wake', '--data', 'oops']).lines[0]).toStartWith('--data takes key=value');
      expect(readInbox({ limit: 10 })).toEqual([]);
    } finally {
      process.env.AGENT_HOME = preload;
    }
  });

  test("takes an event between an idle runner's five-minute ticks", () => {
    try {
      homeOf(true);
      beating(new Date(Date.now() - 6 * 60_000));
      expect(said('log', ['wake']).code).toBe(0);
      expect(readInbox({ limit: 10 })).toHaveLength(1);
    } finally {
      process.env.AGENT_HOME = preload;
    }
  });

  test('refuses with no heartbeat ticking: none ever, or its last tick over seven minutes ago', () => {
    try {
      homeOf(true);
      const refusal = 'No heartbeat is running: run /heartbeat in a Claude Code tab, or add the cron line.';
      expect(said('error', ['wake']).lines).toEqual([refusal]);
      beating(new Date(Date.now() - 8 * 60_000));
      expect(said('error', ['wake']).lines).toEqual([refusal]);
      expect(readInbox({ limit: 10 })).toEqual([]);
    } finally {
      process.env.AGENT_HOME = preload;
    }
  });

  test('refuses on a home still on the old layout, saying to upgrade', () => {
    try {
      homeOf(false);
      const { code, lines } = said('error', ['wake']);
      expect(code).toBe(1);
      expect(lines).toEqual([`This home's state is on the old layout; run /${pluginName()}:upgrade first.`]);
      expect(existsSync(FOLDERS.INBOX)).toBe(false);
    } finally {
      process.env.AGENT_HOME = preload;
    }
  });
});

describe('inbox file names', () => {
  test('two ids differing only in case stay two events, on any disk', () => {
    const inbox = inboxIn('case');
    emitEvent({ ...EVENT, id: 'caseTest' }, inbox);
    emitEvent({ ...EVENT, id: 'casetest' }, inbox);
    expect(readInbox({ limit: 10, folder: inbox }).map(({ event }) => event.id).sort()).toEqual(['caseTest', 'casetest']);
  });

  test('an invalid file with a name near the limit goes aside, and the batch carries on', () => {
    const inbox = inboxIn('long-name');
    const long = `${'x'.repeat(245)}.json`;
    drop(inbox, long, 'not json');
    drop(inbox, 'good.json', JSON.stringify(EVENT));
    expect(readInbox({ limit: 10, folder: inbox }).map(({ event }) => event.id)).toEqual([EVENT.id]);
    const reasons = readdirSync(join(inbox, 'rejected')).filter((name) => name.endsWith('.reason.txt'));
    expect(readFileSync(join(inbox, 'rejected', reasons[0] ?? ''), 'utf-8').trim()).toBe(`${long}: not JSON`);
  });
});
