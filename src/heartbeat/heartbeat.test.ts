import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import * as sweep from '@/github/sweep';
import { SyncKind, takeSyncLock } from '@/shared/sync-lock';
import { lookBrief } from './brief';
import { runHeartbeatCommand, syncCard } from './command';
import { parseHeartbeat, readHeartbeat, type Heartbeat } from './ledger';
import { lastRefreshed, parseEvery, refreshReason, released } from './rules';

const NOW = new Date('2026-11-20T10:00:00+08:00');

const quietly = <T>(run: () => T): { result: T; lines: string[] } => {
  const said = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const result = run();
    return { result, lines: said.mock.calls.map(([line]) => String(line)) };
  } finally {
    said.mockRestore();
  }
};

const quietlyAsync = async (run: () => number | Promise<number>): Promise<{ result: number; lines: string[] }> => {
  const said = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const result = await run();
    return { result, lines: said.mock.calls.map(([line]) => String(line)) };
  } finally {
    said.mockRestore();
  }
};

test('intervals read as minutes, within 5 minutes and a day', () => {
  expect(['15m', '15 mins', '1h', '2 hours', '90 minutes'].map(parseEvery)).toEqual([15, 15, 60, 120, 90]);
  expect(parseEvery('2m')).toBeInstanceOf(Error);
  expect(parseEvery('25h')).toBeInstanceOf(Error);
  expect(parseEvery('soon')).toBeInstanceOf(Error);
});

test('a refresh is due six hours after the later of the last sync and the last refresh, and at once when neither ran', () => {
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();
  expect(lastRefreshed(hoursAgo(9), hoursAgo(2))).toBe(hoursAgo(2));
  expect(lastRefreshed(hoursAgo(1), undefined)).toBe(hoursAgo(1));
  expect(lastRefreshed(undefined, undefined)).toBe('');
});

test('a refresh comes early for a capture, feedback or a few sessions, at most hourly; else six hours on; never with nothing to compile', () => {
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();
  const none = { sessions: 0, feedback: 0, inbox: 0 };
  expect(refreshReason('', NOW, none)).toBe('');
  expect(refreshReason('', NOW, { ...none, sessions: 1 })).toBe('never refreshed');
  expect(refreshReason(hoursAgo(2), NOW, { ...none, inbox: 2 })).toBe('2 inbox captures');
  expect(refreshReason(hoursAgo(0.5), NOW, { ...none, inbox: 2 })).toBe('');
  expect(refreshReason(hoursAgo(2), NOW, { ...none, feedback: 1 })).toBe('new feedback');
  expect(refreshReason(hoursAgo(2), NOW, { ...none, sessions: 3 })).toBe('3 sessions');
  expect(refreshReason(hoursAgo(2), NOW, { ...none, sessions: 2 })).toBe('');
  expect(refreshReason(hoursAgo(5.99), NOW, { ...none, sessions: 1 })).toBe('');
  expect(refreshReason(hoursAgo(6), NOW, { ...none, sessions: 1 })).toBe('6h since the last refresh');
});

test('the full-sync card comes once the last sync is three days old, never before', () => {
  const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
  expect(syncCard(daysAgo(2.9), NOW)).toBeNull();
  expect(syncCard(daysAgo(3), NOW)).toMatchObject({ source: 'sync', trigger: 'The last full sync ran 3 days ago' });
  expect(syncCard('', NOW)?.trigger).toBe('No full sync has run yet');
});

test('a heartbeat read back keeps the places it can use, and an exiting one releases only the claim it still holds', () => {
  const beat = parseHeartbeat({
    owner: 's-1',
    everyMinutes: 55,
    places: [{ adapter: 'cmux', surfaceId: 'a', workspaceId: 'b' }, 7]
  });
  expect(beat).toEqual({
    owner: 's-1',
    everyMinutes: 55,
    places: [{ adapter: 'cmux', surfaceId: 'a', workspaceId: 'b' }]
  });
  expect(parseHeartbeat('nonsense')).toBeNull();
  expect(released(beat, 's-1')).toBeNull();
  expect(released(beat, 's-2')).toBe(beat);
});

test('binding a new owner says it replaced the one before; rebinding the same owner, or one released, does not', () => {
  rmSync(FILES.HEARTBEAT, { force: true });
  try {
    const { lines } = quietly(() => {
      runHeartbeatCommand('bind', ['--owner=first']);
      runHeartbeatCommand('bind', ['--owner=first', '--every=15m']);
      runHeartbeatCommand('bind', ['--owner=second']);
      runHeartbeatCommand('release', ['--owner=first']);
      expect(readHeartbeat()?.owner, 'first no longer holds it').toBe('second');
      runHeartbeatCommand('release', ['--owner=second']);
      expect(readHeartbeat(), 'released, the file is gone').toBeNull();
      runHeartbeatCommand('bind', ['--owner=third']);
    });
    expect(lines.map((line) => line.includes('replaced an earlier heartbeat'))).toEqual([false, false, true, false]);
    expect(readHeartbeat()?.owner).toBe('third');
    quietly(() => runHeartbeatCommand('off', []));
    expect(readHeartbeat()).toBeNull();
  } finally {
    rmSync(FILES.HEARTBEAT, { force: true });
  }
});

test('the status a tick reads holds the heartbeat, the brain, the proposals showing and the room for notes', async () => {
  rmSync(FILES.HEARTBEAT, { force: true });
  try {
    quietly(() => runHeartbeatCommand('bind', ['--owner=t', '--every=15m']));
    const { result, lines } = await quietlyAsync(() => runHeartbeatCommand('status', ['--json']));
    expect(result).toBe(0);
    const status = JSON.parse(lines[0] ?? '');
    expect(status.heartbeat).toMatchObject({ owner: 't', everyMinutes: 15 });
    expect(Object.keys(status).toSorted()).toEqual([
      'heartbeat',
      'notes',
      'proposals',
      'refreshDue',
      'refreshWhy',
      'refreshedAt',
      'timezone'
    ]);
    expect(Object.keys(status.proposals).toSorted()).toEqual(['showing']);
    expect(Object.keys(status.notes).toSorted()).toEqual(['cap', 'room', 'scout', 'today', 'web']);
    const before = process.env.AGENT_NOTES_SCOUT;
    const scoutWith = async (value: string | undefined): Promise<unknown> => {
      if (value === undefined) {
        delete process.env.AGENT_NOTES_SCOUT;
      } else {
        process.env.AGENT_NOTES_SCOUT = value;
      }
      return JSON.parse((await quietlyAsync(() => runHeartbeatCommand('status', ['--json']))).lines[0] ?? '').notes.scout;
    };
    try {
      expect(await scoutWith(undefined), 'off until the home turns it on').toBe(false);
      expect(await scoutWith('false')).toBe(false);
      expect(await scoutWith('true')).toBe(true);
    } finally {
      if (before === undefined) {
        delete process.env.AGENT_NOTES_SCOUT;
      } else {
        process.env.AGENT_NOTES_SCOUT = before;
      }
    }
  } finally {
    rmSync(FILES.HEARTBEAT, { force: true });
  }
});

test('no refresh is due while a sync or a refresh runs in another session, and one is due again once it ends', async () => {
  const cadence = existsSync(FILES.CADENCE) ? readFileSync(FILES.CADENCE, 'utf-8') : null;
  rmSync(FILES.CADENCE, { force: true });
  // Something to compile, or no refresh is ever due.
  const capture = resolve(FOLDERS.KNOWLEDGE, 'raw', 'inbox', 'heartbeat-test-capture.md');
  mkdirSync(dirname(capture), { recursive: true });
  writeFileSync(capture, '# A thought worth keeping\n');
  const due = async (): Promise<unknown> =>
    JSON.parse((await quietlyAsync(() => runHeartbeatCommand('status', ['--json']))).lines[0] ?? '').refreshDue;
  try {
    expect(takeSyncLock(SyncKind.Sync).taken).toBe(true);
    expect(await due()).toBe(false);
    rmSync(FILES.SYNC_LOCK, { force: true });
    expect(await due()).toBe(true);
  } finally {
    rmSync(capture, { force: true });
    rmSync(FILES.SYNC_LOCK, { force: true });
    if (cadence !== null) {
      writeFileSync(FILES.CADENCE, cadence);
    }
  }
});

test("a heartbeat file that won't parse fails the status and is never written over", async () => {
  mkdirSync(dirname(FILES.HEARTBEAT), { recursive: true });
  writeFileSync(FILES.HEARTBEAT, '{"owner": ');
  try {
    const failed = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runHeartbeatCommand('status', ['--json'])).toBe(1);
      expect(() => quietly(() => runHeartbeatCommand('bind', ['--owner=t']))).toThrow('is not valid JSON');
    } finally {
      failed.mockRestore();
    }
    expect(readFileSync(FILES.HEARTBEAT, 'utf-8')).toBe('{"owner": ');
  } finally {
    rmSync(FILES.HEARTBEAT, { force: true });
  }
});

test('proposals and notes know nothing of the heartbeat', () => {
  const offenders = ['proposals', 'notes'].flatMap((domain) => {
    const dir = resolve(import.meta.dir, '..', domain);
    return readdirSync(dir)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .filter((name) => readFileSync(resolve(dir, name), 'utf-8').includes("from '@/heartbeat/"))
      .map((name) => `${domain}/${name}`);
  });
  expect(offenders).toEqual([]);
});

test("a 1.0.9 home's heartbeat, kept in proposals.json, moves into its own file on the first read", () => {
  rmSync(FILES.HEARTBEAT, { force: true });
  mkdirSync(dirname(FILES.PROPOSALS), { recursive: true });
  const beat: Heartbeat = {
    owner: 'old@1',
    everyMinutes: 55,
    places: [{ adapter: 'cmux', surfaceId: 's', workspaceId: 'w' }]
  };
  writeFileSync(FILES.PROPOSALS, JSON.stringify({ heartbeat: beat, proposals: [] }));
  try {
    expect(readHeartbeat()).toEqual(beat);
    expect(JSON.parse(readFileSync(FILES.HEARTBEAT, 'utf-8')), 'now in its own file').toEqual(beat);
    expect(Object.keys(JSON.parse(readFileSync(FILES.PROPOSALS, 'utf-8'))), 'and gone from the proposals').toEqual([
      'proposals'
    ]);
    quietly(() => runHeartbeatCommand('off', []));
    expect(readHeartbeat(), 'off stays off').toBeNull();
  } finally {
    rmSync(FILES.HEARTBEAT, { force: true });
    rmSync(FILES.PROPOSALS, { force: true });
  }
});

test("a notes file that won't parse stops the scouting, never the looks: the status reads, with no room for notes", async () => {
  rmSync(FILES.HEARTBEAT, { force: true });
  mkdirSync(dirname(FILES.NOTES), { recursive: true });
  writeFileSync(FILES.NOTES, '{"notes": [');
  try {
    const { result, lines } = await quietlyAsync(() => runHeartbeatCommand('status', ['--json']));
    expect(result).toBe(0);
    expect(JSON.parse(lines[0] ?? '').notes.room).toBe(0);
  } finally {
    rmSync(FILES.NOTES, { force: true });
  }
});

// The session lister reads the user's Claude folder and the sweep reads the configured repos; neither is this test's.
const withoutTheMachine = async (run: () => Promise<void>): Promise<void> => {
  const kept = { HOME: process.env.HOME, AGENT_GIT_REPOS: process.env.AGENT_GIT_REPOS, AGENT_CODE_PATH: process.env.AGENT_CODE_PATH };
  process.env.HOME = mkdtempSync(resolve(tmpdir(), 'heartbeat-brief-'));
  delete process.env.AGENT_GIT_REPOS;
  delete process.env.AGENT_CODE_PATH;
  try {
    await run();
  } finally {
    Object.entries(kept).forEach(([key, value]) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    });
  }
};

const lookBriefNow = async (args: string[] = []) =>
  JSON.parse((await quietlyAsync(() => runHeartbeatCommand('brief', ['--kind=look', ...args]))).lines[0] ?? '');

test("a look's brief carries the proposals skill's method and what the code gathered; a refresh's names the sync skill", () =>
  withoutTheMachine(async () => {
    const { kind, prompt } = await lookBriefNow(['--workspaces=["Code Reviews"]', '--refreshed=🧠 Brain refreshed: stalled 1, ab-012 (9d).']);
    expect(kind).toBe('look');
    expect(prompt).toStartWith('# Heartbeat: keep Proposals full');
    expect(prompt, 'a link the agent can open').toContain(`](${resolve(FOLDERS.ROOT, 'skills', 'proposals', 'references', 'sources.md')})`);
    expect(prompt).not.toContain('disable-model-invocation');
    expect(prompt).toContain('The tasks summary is missing: write it first');
    expect(prompt).toContain('### Proposals now\n\n0 showing');
    expect(prompt).toContain('### Workspaces open now\n\n- Code Reviews');
    expect(prompt).toContain('### The brain refresh that just ran\n\n🧠 Brain refreshed: stalled 1, ab-012 (9d).');
    const refresh = JSON.parse((await quietlyAsync(() => runHeartbeatCommand('brief', ['--kind=refresh']))).lines[0] ?? '');
    expect(refresh.prompt).toContain(resolve(FOLDERS.ROOT, 'skills', 'sync', 'SKILL.md'));
    expect((await quietlyAsync(() => runHeartbeatCommand('brief', ['--kind=other']))).result).toBe(1);
    expect(prompt).toContain('No full sync has run yet.');
    expect(prompt, 'no repo configured and no project naming one').not.toContain('### Waiting on GitHub');
  }));

test("a look's brief says when the last full sync ran and counts what waits in every project's issues repo", () =>
  withoutTheMachine(async () => {
    const readme = resolve(FOLDERS.PROJECTS, 'acme', 'README.md');
    mkdirSync(resolve(FOLDERS.PROJECTS, 'acme', 'tasks'), { recursive: true });
    writeFileSync(readme, '---\nhue: 210\nissues_repo: acme/widgets\n---\n# Acme\n');
    writeFileSync(FILES.CADENCE, JSON.stringify({ sync: '2026-03-08T21:00:00+08:00' }));
    const swept = spyOn(sweep, 'sweepRepo').mockRejectedValue(new Error('no network in tests'));
    try {
      const looked = await lookBriefNow();
      expect(looked.prompt).toContain('The last full sync ran 2026-03-08T21:00:00+08:00.');
      expect(looked.prompt).toContain("### Waiting on GitHub\n\n- acme/widgets: couldn't be swept");
      expect(swept.mock.calls.map(([input]) => input), "the fingerprint sweeps the project's repo").toEqual([{ repo: 'acme/widgets' }]);
      const again = await lookBriefNow([`--github=${looked.github}`]);
      expect(swept, 'a reused digest sweeps nothing').toHaveBeenCalledTimes(1);
      expect(again.fingerprint, 'and leaves the fingerprint where it was').toBe(looked.fingerprint);
    } finally {
      swept.mockRestore();
      rmSync(resolve(FOLDERS.PROJECTS, 'acme'), { recursive: true, force: true });
      rmSync(FILES.CADENCE, { force: true });
    }
  }));

test("a look's fingerprint holds while nothing it reads changes, and moves when a task does", () =>
  withoutTheMachine(async () => {
    const first = await lookBriefNow();
    expect((await lookBriefNow(['--workspaces=["Another"]'])).fingerprint, 'workspaces only place a card').toBe(first.fingerprint);
    const task = resolve(FOLDERS.PROJECTS, 'acme', 'tasks', 'ac-001-fixture.md');
    mkdirSync(dirname(task), { recursive: true });
    writeFileSync(task, '---\nid: ac-001\ntitle: Fixture\nstatus: open\npriority: P1\nproject: acme\n---\n\n## Description\n\nx\n');
    try {
      const after = await lookBriefNow();
      expect(after.fingerprint).not.toBe(first.fingerprint);
      expect(after.prompt, 'a task never updated is dormant, so the audit offers it').toContain(
        '### One thing to tidy'
      );
      expect(after.prompt).toContain('"source": "tidy:task:ac-001"');
      expect(first.prompt, 'an empty home has nothing to tidy').not.toContain('### One thing to tidy');
    } finally {
      rmSync(resolve(FOLDERS.PROJECTS, 'acme'), { recursive: true, force: true });
    }
  }));

test('the brief counts what waits in a repo with numbers only, own PRs failing CI included, and says when there is nothing', () => {
  const counts = { replies: 2, newReplies: 1, fromBots: 0, reviews: 1, reReviews: 0, pendingReviews: 0, drafted: 0, conflicts: 0 };
  const quiet = { ...counts, replies: 0, newReplies: 0, reviews: 0 };
  const prompt = lookBrief({
    now: new Date('2026-03-10T09:00:00+08:00'),
    proposals: '',
    sessions: '',
    workspaces: [],
    summaryWrittenAt: '',
    extension: '',
    refreshed: '',
    tidy: null,
    lastSync: '',
    github: [
      { repo: 'acme/app', counts, failingCi: [] },
      { repo: 'acme/site', counts: quiet, failingCi: [] },
      { repo: 'acme/api', counts: quiet, failingCi: [12, 15] }
    ]
  });
  expect(prompt).toContain(
    '- acme/app: replies owed 2, reviews asked 1\n- acme/site: nothing waiting\n- acme/api: own PRs failing CI #12 #15'
  );
});

test("only the operator's own PRs get their checks read, and a failing one is counted in the brief", () =>
  withoutTheMachine(async () => {
    const readme = resolve(FOLDERS.PROJECTS, 'acme', 'README.md');
    mkdirSync(resolve(FOLDERS.PROJECTS, 'acme', 'tasks'), { recursive: true });
    writeFileSync(readme, '---\nissues_repo: acme/widgets\n---\n# Acme\n');
    const pr = (number: number, mine: boolean, failingChecks: { name: string; link: string }[] = []) => ({
      number,
      title: `PR ${number}`,
      url: `https://github.com/acme/widgets/pull/${number}`,
      author: mine ? 'ada' : 'ace',
      mine,
      draft: false,
      mergeable: 'MERGEABLE',
      reviewDecision: null,
      head: `branch-${number}`,
      base: 'main',
      issues: [],
      review: 'none' as const,
      owed: [],
      drafted: 0,
      failingChecks
    });
    const swept = spyOn(sweep, 'sweepRepo').mockResolvedValue({
      login: 'ada',
      repo: 'acme/widgets',
      fetchedAt: '2026-03-10T01:00:00.000Z',
      since: null,
      prs: [pr(7, true, [{ name: 'test', link: '' }]), pr(8, false)],
      issues: [],
      truncated: [],
      checksNote: ''
    });
    try {
      const { prompt } = await lookBriefNow();
      expect(prompt).toContain('- acme/widgets: own PRs failing CI #7');
    } finally {
      swept.mockRestore();
      rmSync(resolve(FOLDERS.PROJECTS, 'acme'), { recursive: true, force: true });
    }
  }));
