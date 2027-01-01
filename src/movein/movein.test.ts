import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { FOLDERS } from '@/config';
import type { SessionStores } from '@/hosts/sessions';
import { importHistory } from '@/movein/import';
import { tierSessions, type RenderedSession } from '@/movein/render';
import { scanHistory } from '@/movein/scan';
import { readMoveIn, stateFile, writeMoveIn } from '@/movein/state';
import { BUDGET } from '@/movein/tiers';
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
import { join } from 'node:path';

const NOW = new Date('2026-12-13T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const FAKE_KEY = ['sk', 'proj', 'x'.repeat(30)].join('-');

const jsonl = (records: unknown[]): string => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;

const write = (path: string, body: string, at?: Date): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, body);
  if (at) {
    utimesSync(path, at, at);
  }
};

const encode = (path: string): string => path.replace(/[^A-Za-z0-9-]/g, '-');

let root = '';
let user = '';
let tempRoot = '';
let stores: SessionStores;
let codexBefore: string | undefined;
const paths = {
  acme: '',
  web: '',
  billing: '',
  oldWorktree: '',
  notes: '',
  nova: '',
  formerHome: '',
  probe: ''
};

const claudeSession = (cwd: string, id: string, at: Date, prompt: string, reply: string): void =>
  write(
    join(stores.claude, encode(cwd), `${id}.jsonl`),
    jsonl([
      { type: 'user', cwd, timestamp: at.toISOString(), message: { role: 'user', content: prompt } },
      {
        type: 'assistant',
        cwd,
        timestamp: at.toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: reply }] }
      }
    ]),
    at
  );

const scan = () => scanHistory({ stores, userHome: user, tempRoots: [tempRoot] });
const run = (mode: 'save' | 'estimate' | 'run', folders: string[], memory: string[] = []) =>
  importHistory({ folders, memory, mode, now: NOW, stores, userHome: user, tempRoots: [tempRoot] });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'move-in-'));
  user = join(root, 'u');
  tempRoot = join(root, 'tmp');
  stores = {
    claude: join(user, '.claude', 'projects'),
    codex: join(user, '.codex'),
    antigravity: join(user, '.gemini', 'antigravity-cli')
  };
  codexBefore = process.env.CODEX_HOME;
  process.env.CODEX_HOME = stores.codex;

  paths.acme = join(user, 'dev', 'acme');
  paths.web = join(paths.acme, 'web');
  paths.billing = join(user, 'dev', 'acme-billing');
  paths.oldWorktree = join(user, 'dev', 'acme-old');
  paths.notes = join(user, 'notes');
  paths.nova = join(user, 'Agents', 'Nova');
  paths.formerHome = join(user, 'Agents', 'Kev');
  paths.probe = join(tempRoot, 'probe');

  mkdirSync(join(paths.acme, '.git', 'worktrees', 'billing'), { recursive: true });
  mkdirSync(paths.web, { recursive: true });
  write(join(paths.billing, '.git'), `gitdir: ${join(paths.acme, '.git', 'worktrees', 'billing')}\n`);
  mkdirSync(paths.notes, { recursive: true });
  write(join(paths.nova, '.state', 'version.json'), '{"plugin":"agentlayer"}\n');

  const recent = new Date(NOW.getTime() - 2 * DAY);
  claudeSession(paths.acme, 'a1', recent, `ship the invoice export, key ${FAKE_KEY}`, 'Shipped the export.');
  claudeSession(paths.web, 'a2', new Date(NOW.getTime() - 3 * DAY), 'fix the header', 'Fixed it.');
  claudeSession(paths.oldWorktree, 'a3', new Date(NOW.getTime() - 40 * DAY), 'try the old idea', 'Tried it.');
  claudeSession(paths.notes, 'n1', new Date(NOW.getTime() - 5 * DAY), 'plan my week', 'Here is the plan.');
  claudeSession(paths.nova, 'h1', recent, 'brief me', 'Your brief.');
  claudeSession(paths.formerHome, 'k1', recent, 'old agent work', 'Done.');
  claudeSession(paths.probe, 't1', recent, 'probe', 'ok');
  claudeSession(FOLDERS.HOME, 'self', recent, 'set me up', 'Setting up.');
  write(join(stores.claude, encode(paths.acme), 'memory', 'feedback.md'), 'Always use pnpm.\n');

  write(
    join(stores.codex, 'sessions', '2026', '12', '10', 'rollout-2026-12-10T08-00-00-c1.jsonl'),
    jsonl([
      {
        timestamp: '2026-12-10T08:00:00Z',
        type: 'session_meta',
        payload: { id: 'c1', cwd: paths.billing, thread_source: 'user' }
      },
      {
        timestamp: '2026-12-10T08:00:02Z',
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'add the invoice total' }] }
      }
    ]),
    new Date('2026-12-10T08:00:02Z')
  );
  write(join(stores.codex, 'AGENTS.md'), 'Prefer short answers.\n');
  write(join(user, '.claude', 'CLAUDE.md'), 'I work at Acme.\n');
});

afterAll(() => {
  if (codexBefore === undefined) {
    delete process.env.CODEX_HOME;
  } else {
    process.env.CODEX_HOME = codexBefore;
  }
  rmSync(root, { recursive: true, force: true });
  rmSync(join(FOLDERS.INBOX_RAW, 'history'), { recursive: true, force: true });
  rmSync(stateFile(), { force: true });
});

describe('history scan', () => {
  test('folds subfolders, worktrees and a removed worktree into their repository', () => {
    const acme = scan().folders.find((row) => row.folder === paths.acme);
    expect(acme?.sessions).toBe(4);
    expect(acme?.hosts).toEqual(['claude', 'codex']);
    expect(acme?.git).toBe(true);
    expect(acme?.memory.map((path) => path.endsWith('feedback.md'))).toEqual([true]);
  });

  test('lists a plain folder on its own', () => {
    expect(scan().folders.map((row) => row.folder)).toEqual([paths.acme, paths.notes]);
  });

  test('leaves out agent homes, former homes, temporary folders and the home being set up', () => {
    const skipped = scan()
      .skipped.map((row) => `${row.reason}:${row.folder}`)
      .sort();
    expect(skipped).toEqual(
      [
        `agent home:${FOLDERS.HOME}`,
        `agent home:${paths.nova}`,
        `former agent home:${paths.formerHome}`,
        `temporary folder:${paths.probe}`
      ].sort()
    );
  });

  test("finds each host's global memory of the operator", () => {
    expect(
      scan()
        .memory.map((source) => source.host)
        .sort()
    ).toEqual(['claude', 'codex']);
  });
});

describe('history import', () => {
  test('refuses a folder the scan never listed', () => {
    expect(() => run('estimate', [paths.nova])).toThrow('Not in the history scan');
  });

  test('estimates without writing anything', () => {
    const outcome = run('estimate', [paths.acme]);
    expect(outcome.folders[0]?.sessions.full).toBe(4);
    expect(outcome.estimatedTokens).toBeGreaterThan(0);
    expect(outcome.large).toBe(false);
    expect(existsSync(join(FOLDERS.INBOX_RAW, 'history'))).toBe(false);
    expect(existsSync(stateFile())).toBe(false);
  });

  test('saves picks as pending', () => {
    run('save', [paths.acme, paths.notes]);
    expect(readMoveIn().pending?.folders).toEqual([paths.acme, paths.notes]);
  });

  test('writes the notes with secrets scrubbed, and settles the saved picks', () => {
    const claudeMemory = join(user, '.claude', 'CLAUDE.md');
    const outcome = run('run', [paths.acme], [claudeMemory]);
    const folder = join(FOLDERS.INBOX_RAW, 'history', 'acme');
    expect(readdirSync(folder).sort()).toEqual(['full-2026-12-13.md', 'memory-2026-12-13.md']);
    const full = readFileSync(join(folder, 'full-2026-12-13.md'), 'utf-8');
    expect(full).toContain('**You:** ship the invoice export');
    expect(full).toContain('**Agent:** Shipped the export.');
    expect(full).not.toContain(FAKE_KEY);
    expect(readFileSync(join(folder, 'memory-2026-12-13.md'), 'utf-8')).toContain('Always use pnpm.');
    expect(outcome.written.some((path) => path.endsWith(join('memory', 'claude-2026-12-13.md')))).toBe(true);
    expect(readMoveIn().pending).toBeNull();
  });

  test('a second run adds only newer sessions and unchanged memory is not copied again', () => {
    const outcome = run('run', [paths.acme]);
    expect(outcome.folders[0]?.sessions.alreadyImported).toBe(4);
    expect(outcome.folders[0]?.sessions.full).toBe(0);
    expect(outcome.written).toEqual([]);
  });

  test('a worktree kept away from its repository brings its sessions too', () => {
    const away = join(user, 'worktrees', 'x1');
    write(join(away, '.git'), `gitdir: ${join(paths.acme, '.git', 'worktrees', 'x1')}\n`);
    claudeSession(away, 'w1', new Date(NOW.getTime() - DAY), 'fix it in the worktree', 'Fixed there.');
    expect(run('estimate', [paths.acme]).folders[0]?.sessions).toMatchObject({ full: 1, alreadyImported: 4 });
  });

  test('an import from before those worktrees were read still gets their older sessions, once, and nothing it had', () => {
    const dotted = join(user, 'dev', 'acme.hotfix');
    write(join(dotted, '.git'), `gitdir: ${join(paths.acme, '.git', 'worktrees', 'hotfix')}\n`);
    claudeSession(dotted, 'd1', new Date(NOW.getTime() - 9 * DAY), 'patch it', 'Patched.');
    const state = readMoveIn();
    const { worktrees: _, ...before } = state.imported[paths.acme] ?? { through: 0, at: '' };
    writeMoveIn({ ...state, imported: { ...state.imported, [paths.acme]: { ...before, through: NOW.getTime() } } });
    expect(run('run', [paths.acme]).folders[0]?.sessions).toMatchObject({ full: 1, alreadyImported: 5 });
    expect(run('run', [paths.acme]).folders[0]?.sessions).toMatchObject({ full: 0, alreadyImported: 6 });
  });
});

describe('tiers', () => {
  const session = (id: string, ageDays: number, fullBytes: number, messageBytes = 100): RenderedSession => ({
    id,
    lastActive: NOW.getTime() - ageDays * DAY,
    full: 'f'.repeat(fullBytes),
    messages: 'm'.repeat(messageBytes)
  });
  const ids = (sessions: readonly RenderedSession[]) => sessions.map((item) => item.id);

  test('a folder that fits the full budget goes in whole, whatever its age', () => {
    const tiers = tierSessions([session('old', 400, 1_000), session('new', 1, 1_000)], NOW.getTime());
    expect(ids(tiers.full)).toEqual(['new', 'old']);
  });

  test('a large folder splits by age, and overflow falls a tier', () => {
    const big = BUDGET.FULL / 2;
    const tiers = tierSessions(
      [
        session('recent-1', 1, big),
        session('recent-2', 2, big),
        session('recent-3', 3, big),
        session('middle', 90, big),
        session('old', 300, big, BUDGET.MESSAGES),
        session('old-overflow', 310, big, BUDGET.MESSAGES),
        session('too-much', 320, big, BUDGET.SUMMARY)
      ],
      NOW.getTime()
    );
    expect(ids(tiers.full)).toEqual(['recent-1', 'recent-2']);
    expect(ids(tiers.summary)).toEqual(['recent-3', 'middle', 'old-overflow']);
    expect(ids(tiers.messages)).toEqual(['old']);
    expect(ids(tiers.dropped)).toEqual(['too-much']);
  });
});
