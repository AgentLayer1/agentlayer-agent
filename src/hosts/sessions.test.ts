import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { claudeSessionsOf, inScope, locateSession, readSessions, scanSessions, type SessionStores } from '@/hosts/sessions';
import { questionLeft } from '@/sessions/question-left';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PROJECT = '/work/acme';
const OTHER = '/work/other';
const SINCE = Date.parse('2026-06-09T12:00:00Z');

const jsonl = (records: unknown[]): string => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;

const write = (path: string, body: string): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, body);
};

let root = '';
let stores: SessionStores;

test("a home's own sessions are those started in it, and a closed one still ends on its question", () => {
  const store = join(root, 'own');
  const asks = (cwd: string) => [
    { type: 'user', cwd, timestamp: '2026-06-10T09:00:00Z', message: { role: 'user', content: 'tidy up' } },
    { type: 'assistant', cwd, timestamp: '2026-06-10T09:01:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Done. Push it?' }] } },
    { type: 'user', cwd, timestamp: '2026-06-10T09:02:00Z', message: { role: 'user', content: '<command-name>/exit</command-name>' } },
    { type: 'user', cwd, timestamp: '2026-06-10T09:02:00Z', message: { role: 'user', content: '<local-command-stdout>Bye!</local-command-stdout>' } }
  ];
  write(join(store, '-work-acme', 'aaaa1111.jsonl'), jsonl(asks(PROJECT)));
  write(join(store, '-work-acme', 'cccc3333.jsonl'), jsonl(asks('/work.acme')));
  write(join(store, '-work-acme-labs', 'bbbb2222.jsonl'), jsonl(asks('/work/acme-labs')));
  write(join(store, '-work-acme-src', 'dddd4444.jsonl'), jsonl(asks('/work/acme/src')));
  const moved = jsonl(asks('/work-acme')) + jsonl(asks(PROJECT));
  write(join(store, '-work-acme', 'eeee5555.jsonl'), moved);
  const own = claudeSessionsOf(PROJECT, { since: SINCE }, store);
  expect(own.map(({ id }) => id)).toEqual(['aaaa1111']);
  const [byId] = claudeSessionsOf(PROJECT, { id: 'aaaa1111' }, store);
  expect([own[0] && questionLeft(own[0]), byId && questionLeft(byId)]).toEqual(Array(2).fill({ question: 'Push it?', context: 'Done.', turn: 1, hasChoices: false }));
  expect(claudeSessionsOf(PROJECT, { id: 'bbbb2222' }, store)).toEqual([]);
  const answered = { type: 'user', cwd: PROJECT, timestamp: '2026-06-10T09:03:00Z', message: { role: 'user', content: '<decision>no</decision>' } };
  write(join(store, '-work-acme', 'aaaa1111.jsonl'), jsonl([...asks(PROJECT), answered]));
  const [later] = claudeSessionsOf(PROJECT, { id: 'aaaa1111' }, store);
  expect(later && questionLeft(later), 'an answer in tags is an answer').toBeNull();
});

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'host-sessions-'));
  stores = { claude: join(root, 'claude'), codex: join(root, 'codex'), antigravity: join(root, 'antigravity') };

  const claudeRecords = (cwd: string, at: string) => [
    { type: 'ai-title', aiTitle: 'Fix the exporter' },
    {
      type: 'user',
      cwd,
      gitBranch: 'ada/exporter',
      timestamp: '2026-06-10T09:00:00Z',
      message: { content: 'fix the exporter' }
    },
    {
      type: 'assistant',
      cwd,
      timestamp: at,
      message: { content: [{ type: 'text', text: 'Fixed and tested.' }] }
    }
  ];
  write(join(stores.claude, '-work-acme', 'aaaa1111.jsonl'), jsonl(claudeRecords(PROJECT, '2026-06-10T10:00:00Z')));
  write(join(stores.claude, '-work-other', 'bbbb2222.jsonl'), jsonl(claudeRecords(OTHER, '2026-06-10T10:00:00Z')));
  write(
    join(stores.claude, '-work-acme', 'agent-cccc3333.jsonl'),
    jsonl(claudeRecords(PROJECT, '2026-06-10T10:00:00Z'))
  );

  const codexRecords = (id: string, threadSource: unknown, at: string) => [
    {
      timestamp: '2026-06-10T08:00:00Z',
      type: 'session_meta',
      payload: {
        id,
        timestamp: '2026-06-10T08:00:00Z',
        cwd: `${PROJECT}-billing`,
        thread_source: threadSource,
        git: { branch: 'ada/billing' }
      }
    },
    { timestamp: '2026-06-10T08:00:01Z', type: 'turn_context', payload: { model: 'gpt-test' } },
    {
      timestamp: '2026-06-10T08:00:02Z',
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'add the invoice total' }] }
    },
    {
      timestamp: at,
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Added it.' }] }
    }
  ];
  const day = join(stores.codex, 'sessions', '2026', '06', '10');
  write(
    join(day, 'rollout-2026-06-10T08-00-00-dddd4444.jsonl'),
    jsonl(codexRecords('dddd4444', 'user', '2026-06-10T11:00:00Z'))
  );
  write(
    join(day, 'rollout-2026-06-10T08-05-00-eeee5555.jsonl'),
    jsonl(codexRecords('eeee5555', { subagent: { thread_spawn: { depth: 1 } } }, '2026-06-10T11:30:00Z'))
  );
  write(
    join(stores.codex, 'session_index.jsonl'),
    jsonl([
      { id: 'dddd4444', thread_name: 'Old name', updated_at: '2026-06-10T08:00:00Z' },
      { id: 'dddd4444', thread_name: 'Invoice total', updated_at: '2026-06-10T09:00:00Z' }
    ])
  );

  write(
    join(stores.antigravity, 'brain', 'ffff6666', '.system_generated', 'logs', 'transcript_full.jsonl'),
    jsonl([
      { type: 'USER_INPUT', created_at: '2026-06-10T07:00:00Z', content: '<USER_REQUEST>\nwho am i\n</USER_REQUEST>' },
      { type: 'PLANNER_RESPONSE', created_at: '2026-06-10T07:30:00Z', content: 'You are Ada.', model: 'gemini-test' }
    ])
  );
  write(
    join(stores.antigravity, 'history.jsonl'),
    jsonl([{ display: 'who am i', timestamp: 1, workspace: PROJECT, conversationId: 'ffff6666' }])
  );

  mkdirSync(join(stores.antigravity, 'brain', 'gggg7777'), { recursive: true });

  const summaries = new Database(join(stores.antigravity, 'conversation_summaries.db'));
  summaries.run(
    'create table conversation_summaries (conversation_id text primary key, title text not null default "")'
  );
  summaries.run("insert into conversation_summaries values ('ffff6666', 'Who Ada is'), ('gggg7777', '')");
  summaries.close();
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('readSessions', () => {
  test("every host's in-scope sessions come back newest first, each with its own resume command", () => {
    const sessions = readSessions({ since: SINCE, scopes: [PROJECT], stores });
    expect(sessions.map((session) => [session.host, session.id, session.resume])).toEqual([
      ['codex', 'dddd4444', 'codex resume dddd4444'],
      ['claude', 'aaaa1111', 'claude --resume aaaa1111'],
      ['antigravity', 'ffff6666', 'agy --resume ffff6666']
    ]);
  });

  test("sessions on the agent's own Codex account are read beside the operator's, and resume on that account", () => {
    const codexAccount = join(root, 'account');
    const day = join(codexAccount, 'sessions', '2026', '06', '10');
    mkdirSync(day, { recursive: true });
    const [own] = new Bun.Glob('sessions/**/*dddd4444.jsonl').scanSync(stores.codex);
    const file = join(day, 'rollout-2026-06-10T10-00-00-cccc9999.jsonl');
    writeFileSync(file, readFileSync(join(stores.codex, own ?? ''), 'utf-8').replaceAll('dddd4444', 'cccc9999'));
    const both = { ...stores, codexAccount };
    const resumes = readSessions({ since: SINCE, scopes: [PROJECT], hosts: ['codex'], stores: both }).map(
      ({ resume }) => resume
    );
    expect(resumes.toSorted()).toEqual(['agent --codex resume cccc9999', 'codex resume dddd4444']);
    expect(locateSession('cccc', both)).toEqual({
      host: 'codex',
      id: 'cccc9999',
      file,
      resume: 'agent --codex resume cccc9999'
    });
    expect(locateSession('dddd', both)?.resume).toBe('codex resume dddd4444');
  });

  test('each host fills in its folder, branch, title and turns from its own store', () => {
    const byHost = new Map(
      readSessions({ since: SINCE, scopes: [PROJECT], stores }).map((session) => [session.host, session])
    );
    expect(byHost.get('claude')).toMatchObject({ cwd: PROJECT, branch: 'ada/exporter', title: 'Fix the exporter' });
    expect(byHost.get('codex')).toMatchObject({
      cwd: `${PROJECT}-billing`,
      branch: 'ada/billing',
      title: 'Invoice total'
    });
    expect(byHost.get('antigravity')).toMatchObject({ cwd: PROJECT, branch: null, title: 'Who Ada is' });
    expect(byHost.get('antigravity')?.turns.map((turn) => turn.text)).toEqual(['who am i', 'You are Ada.']);
    expect(byHost.get('codex')?.turns.map((turn) => turn.role)).toEqual(['user', 'assistant']);
  });

  test('a session last active before the window is left out, however recent its file', () => {
    const late = Date.parse('2026-06-10T10:30:00Z');
    expect(readSessions({ since: late, scopes: [PROJECT], stores }).map((session) => session.id)).toEqual(['dddd4444']);
  });

  test('no scope reads every folder; subagent threads and transcripts never count', () => {
    const ids = readSessions({ since: SINCE, scopes: null, stores }).map((session) => session.id);
    expect(ids.sort()).toEqual(['aaaa1111', 'bbbb2222', 'dddd4444', 'ffff6666']);
  });

  test('with no window, a conversation folder holding no transcript yet is skipped', () => {
    const ids = readSessions({ since: 0, scopes: null, stores, hosts: ['antigravity'] }).map((session) => session.id);
    expect(ids).toEqual(['ffff6666']);
  });

  test('a host with no store on this machine contributes nothing', () => {
    const missing = { ...stores, codex: join(root, 'absent'), antigravity: join(root, 'absent') };
    expect(readSessions({ since: SINCE, scopes: null, stores: missing }).map((session) => session.host)).toEqual([
      'claude',
      'claude'
    ]);
  });
});

describe('inScope', () => {
  test('a scope claims itself, folders beneath it and name-extending siblings, never a longer name', () => {
    expect(inScope('/work/acme', ['/work/acme'])).toBe(true);
    expect(inScope('/work/acme/web', ['/work/acme'])).toBe(true);
    expect(inScope('/work/acme-billing', ['/work/acme'])).toBe(true);
    expect(inScope('/work/acmeweb', ['/work/acme'])).toBe(false);
    expect(inScope('/work/acme.other', ['/work/acme'])).toBe(false);
    expect(inScope(null, ['/work/acme'])).toBe(false);
    expect(inScope(null, null)).toBe(true);
  });
});

describe('locateSession', () => {
  test('finds a session by the start of its id, and gives back the whole id', () => {
    expect(locateSession('aaaa', stores)).toMatchObject({ host: 'claude', id: 'aaaa1111' });
    expect(locateSession('ffff', stores)).toMatchObject({ host: 'antigravity', id: 'ffff6666' });
  });

  test('finds a session by id on whichever host ran it', () => {
    expect(locateSession('aaaa1111', stores)?.host).toBe('claude');
    expect(locateSession('dddd4444', stores)?.host).toBe('codex');
    expect(locateSession('ffff6666', stores)?.host).toBe('antigravity');
    expect(locateSession('9999aaaa', stores)).toBeNull();
  });

  test('an id carrying path characters is refused', () => {
    expect(locateSession('../aaaa1111', stores)).toBeNull();
  });
});

describe('files that are not read as sessions', () => {
  let odd = '';
  let oddStores: SessionStores;

  beforeAll(() => {
    odd = mkdtempSync(join(tmpdir(), 'host-sessions-odd-'));
    oddStores = { claude: join(odd, 'claude'), codex: join(odd, 'codex'), antigravity: join(odd, 'antigravity') };
    const day = join(oddStores.codex, 'sessions', '2026', '06', '10');
    write(
      join(day, 'rollout-2026-06-10T08-00-00-aaaa0001.jsonl'),
      jsonl([{ type: 'session_meta', payload: { id: 'aaaa0001', cwd: PROJECT, thread_source: 'cli' } }])
    );
    write(join(day, 'rollout-2026-06-10T08-00-00-aaaa0002.jsonl'), 'not json\n');
    write(
      join(day, 'rollout-2026-06-10T08-00-00-aaaa0003.jsonl'),
      jsonl([{ type: 'session_meta', payload: { id: 'aaaa0003', cwd: PROJECT, thread_source: 'subagent' } }])
    );
    write(
      join(oddStores.antigravity, 'history.jsonl'),
      jsonl([{ display: 'hi', timestamp: 1, workspace: PROJECT, conversationId: 'bbbb0001' }])
    );
    // A transcript path that is a folder can't be read, as a file deleted after it was listed can't.
    mkdirSync(join(oddStores.antigravity, 'brain', 'bbbb0001', '.system_generated', 'logs', 'transcript_full.jsonl'), {
      recursive: true
    });
    write(
      join(oddStores.antigravity, 'brain', 'bbbb0002', '.system_generated', 'logs', 'transcript_full.jsonl'),
      jsonl([
        { type: 'USER_INPUT', created_at: '2026-06-10T07:00:00Z', content: '<USER_REQUEST>\nhello\n</USER_REQUEST>' }
      ])
    );
  });

  afterAll(() => {
    rmSync(odd, { recursive: true, force: true });
  });

  test('an unreadable file or an unknown thread source is reported with its reason, and none stops the read', () => {
    const { sessions, unread } = scanSessions({ since: SINCE, scopes: null, stores: oddStores });
    expect(sessions).toEqual([]);
    expect(unread.map((entry) => [entry.host, entry.reason]).sort()).toEqual([
      ['antigravity', 'unreadable'],
      ['codex', 'thread_source is "cli", not "user"'],
      ['codex', 'unreadable']
    ]);
  });

  test("a subagent's thread and a conversation the prompt history never saw (a headless run) are not sessions or warnings", () => {
    const { unread } = scanSessions({ since: SINCE, scopes: null, stores: oddStores });
    expect(unread.map((entry) => entry.file).filter((file) => /aaaa0003|bbbb0002/.test(file))).toEqual([]);
  });

  test('readSessions returns the readable sessions and only logs the rest', () => {
    expect(readSessions({ since: SINCE, scopes: null, stores: oddStores })).toEqual([]);
  });
});

describe('what a scoped or windowed read leaves alone', () => {
  let extra = '';
  let extraStores: SessionStores;
  const CODEX_ID = '01a2c0de-0000-7000-8000-000000000001';
  const OUTSIDE_ID = '01a2c0de-0000-7000-8000-000000000002';

  beforeAll(() => {
    extra = mkdtempSync(join(tmpdir(), 'host-sessions-extra-'));
    extraStores = {
      claude: join(extra, 'claude'),
      codex: join(extra, 'codex'),
      antigravity: join(extra, 'antigravity')
    };
    const day = join(extraStores.codex, 'sessions', '2026', '06', '10');
    write(
      join(day, `rollout-2026-06-10T08-00-00-${CODEX_ID}.jsonl`),
      jsonl([
        {
          timestamp: '2026-06-10T08:00:00Z',
          type: 'session_meta',
          payload: { id: CODEX_ID, cwd: PROJECT, source: 'cli' }
        },
        {
          timestamp: '2026-06-10T09:00:00Z',
          type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'rename the export' }] }
        }
      ])
    );
    // Out of scope and unreadable as a session: a scoped read must skip it without opening its turns or warning.
    write(
      join(day, `rollout-2026-06-10T08-00-00-${OUTSIDE_ID}.jsonl`),
      jsonl([
        {
          timestamp: '2026-06-10T08:00:00Z',
          type: 'session_meta',
          payload: { id: OUTSIDE_ID, cwd: OTHER, thread_source: 'user' }
        }
      ])
    );
  });

  afterAll(() => {
    rmSync(extra, { recursive: true, force: true });
  });

  test("a Codex rollout from before thread_source existed is the operator's own session", () => {
    const { sessions } = scanSessions({ since: SINCE, scopes: [PROJECT], stores: extraStores });
    expect(sessions.map((session) => session.id)).toEqual([CODEX_ID]);
  });

  test('a session outside the scope is neither read nor reported', () => {
    const { sessions, unread } = scanSessions({ since: SINCE, scopes: [PROJECT], stores: extraStores });
    expect(sessions.map((session) => session.id)).not.toContain(OUTSIDE_ID);
    expect(unread).toEqual([]);
  });

  test('a Codex session is located by the start of its id at any age', () => {
    expect(locateSession('01a2c0de-0000-7000-8000-00000000000', extraStores)?.host).toBe('codex');
    expect(locateSession(CODEX_ID.slice(0, 8), extraStores)?.id).toBe(CODEX_ID);
  });
});
