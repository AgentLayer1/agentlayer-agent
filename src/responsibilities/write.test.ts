import { afterAll, describe, expect, test } from 'bun:test';
import { loadOne, type Roots } from '@/responsibilities/load';
import { asProposed, setStatus, writeHome } from '@/responsibilities/write';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = mkdtempSync(join(tmpdir(), 'responsibility-write-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const rootsFor = (name: string): Roots => {
  const roots = { home: join(base, name, 'home'), plugins: [], builtin: join(base, name, 'builtin') };
  [roots.home, roots.builtin].forEach((dir) => mkdirSync(dir, { recursive: true }));
  return roots;
};

const NEW_JOB = {
  title: 'Comments on my PRs',
  owns: 'Every comment on my PRs gets an answer',
  status: 'pilot',
  schedule: '0 9 * * 1-5',
  'done-when': 'Every thread has a draft reply'
};
const NOW = new Date('2026-12-10T01:00:00Z');

describe('writeHome on a job a plugin ships', () => {
  test('tunes its knobs here, and refuses to change what it does, pointing at a copy', () => {
    const roots = rootsFor('shipped');
    writeFileSync(join(roots.builtin, 'tasks.md'), '---\ntitle: Tasks\nowns: Tasks move\nstatus: active\nschedule: every 2h\ndone-when: moved\nreview: 2027-01-10\n---\nShipped.\n');
    expect(writeHome(roots, 'tasks', { set: { status: 'paused', repos: ['acme/web'] } }, NOW).ok).toBe(true);
    const changed = writeHome(roots, 'tasks', { set: { owns: 'Something else' }, body: 'Mine.' }, NOW);
    expect(changed.ok ? null : changed.errors[0]).toStartWith('tasks ships with a plugin, so owns, its instructions stay the plugin');
    expect(writeHome(roots, 'my-tasks', { set: { ...NEW_JOB, title: 'My tasks' }, body: 'Mine.' }, NOW).ok, 'a copy under a new name is free').toBe(true);
  });

  test('a proposed card job switches straight on: no agent runs, so there is no pilot', () => {
    const roots = rootsFor('card');
    writeFileSync(
      join(roots.builtin, 'weekly-goals.md'),
      '---\ntitle: Weekly goals\nowns: The week gets goals\nstatus: proposed\nhandler: card\nschedule: "0 8 * * 1"\ndone-when: the card is up\ncard: Set the goals\nprompt: Run goals.\n---\nPosts a card.\n'
    );
    expect(setStatus(roots, 'weekly-goals', 'active').ok).toBe(true);
    const loaded = loadOne(roots, 'weekly-goals');
    expect(loaded?.kind === 'valid' ? loaded.agreement.status : null).toBe('active');
  });

  test('a job the heartbeat runs with an agent still goes through its pilot', () => {
    const roots = rootsFor('tasks-pilot');
    writeFileSync(
      join(roots.builtin, 'tasks.md'),
      '---\ntitle: Tasks\nowns: Tasks move\nstatus: proposed\nhandler: tasks\nschedule: heartbeat\ndone-when: moved\n---\nShipped.\n'
    );
    const skipped = setStatus(roots, 'tasks', 'active');
    expect(skipped.ok ? null : skipped.errors[0]).toContain("proposed can't move to active");
  });
});

describe('a job paused a week past its review', () => {
  test('switches back on only with a new review date', () => {
    const roots = rootsFor('review-pause');
    writeHome(roots, 'my-prs', { set: NEW_JOB, body: 'Run the sweep.' }, NOW);
    writeHome(roots, 'my-prs', { set: { status: 'active', review: '2026-12-20' } }, NOW);
    writeHome(roots, 'my-prs', { set: { status: 'paused' } }, NOW);
    const late = new Date('2027-01-05T01:00:00Z');
    const refused = writeHome(roots, 'my-prs', { set: { status: 'active' } }, late);
    expect(refused.ok ? null : refused.errors).toEqual(['review: 2026-12-20 is over a week past; set a new review date to switch it on']);
    expect(writeHome(roots, 'my-prs', { set: { status: 'active', review: '2027-02-01' } }, late).ok).toBe(true);
  });
});

describe('writeHome', () => {
  test('creates a pilot, then moves it to active with a review date, keeping the body', () => {
    const roots = rootsFor('create');
    const created = writeHome(roots, 'my-prs', { set: NEW_JOB, body: 'Run the sweep.' }, NOW);
    expect(created.ok && created.created).toBe(true);
    const activated = writeHome(roots, 'my-prs', { set: { status: 'active', review: '2027-01-10' } }, NOW);
    expect(activated.ok).toBe(true);
    const loaded = loadOne(roots, 'my-prs');
    expect(loaded?.kind === 'valid' ? [loaded.agreement.status, loaded.agreement.instructions] : null).toEqual(['active', 'Run the sweep.']);
  });

  test('refuses a new job that starts active, and a move the lifecycle skips', () => {
    const roots = rootsFor('moves');
    expect(writeHome(roots, 'my-prs', { set: { ...NEW_JOB, status: 'active', review: '2027-01-10' }, body: 'x' }, NOW)).toEqual({
      ok: false,
      errors: ['status: a new responsibility starts as proposed or pilot (a short job may start active)']
    });
    writeHome(roots, 'later', { set: { title: 'Later', owns: 'Later' } }, NOW);
    const skipped = writeHome(roots, 'later', { set: { ...NEW_JOB, status: 'active', review: '2027-01-10' }, body: 'x' }, NOW);
    expect(skipped.ok ? null : skipped.errors[0]).toContain("proposed can't move to active");
  });

  test('refuses grants outside the grant path, and refuses an edit that would make it invalid, writing nothing', () => {
    const roots = rootsFor('guards');
    writeHome(roots, 'my-prs', { set: NEW_JOB, body: 'Run the sweep.' }, NOW);
    const before = readFileSync(join(roots.home, 'my-prs.md'), 'utf-8');
    expect(writeHome(roots, 'my-prs', { set: { grants: ['github_review_draft'] } }, NOW).ok).toBe(false);
    expect(writeHome(roots, 'my-prs', { unset: ['grants'] }, NOW).ok).toBe(false);
    expect(writeHome(roots, 'my-prs', { set: { schedule: 'whenever' } }, NOW).ok).toBe(false);
    expect(readFileSync(join(roots.home, 'my-prs.md'), 'utf-8')).toBe(before);
  });

  test('the grant path sets grants the guard knows', () => {
    const roots = rootsFor('grant');
    writeHome(roots, 'my-prs', { set: NEW_JOB, body: 'Run the sweep.' }, NOW);
    expect(writeHome(roots, 'my-prs', { grants: ['github_review_draft'] }, NOW).ok).toBe(true);
    const loaded = loadOne(roots, 'my-prs');
    expect(loaded?.kind === 'valid' ? loaded.agreement.grants : null).toEqual(['github_review_draft']);
  });

  test('commands change only on the grant path; a hand-written list keeps working', () => {
    const roots = rootsFor('commands');
    writeHome(roots, 'my-prs', { set: NEW_JOB, body: 'Run the sweep.' }, NOW);
    expect(writeHome(roots, 'my-prs', { set: { commands: ['bun'] } }, NOW)).toEqual({
      ok: false,
      errors: ['commands: changed only through responsibility_grant, which asks the operator']
    });
    expect(writeHome(roots, 'my-prs', { unset: ['commands'] }, NOW).ok).toBe(false);
    expect(writeHome(roots, 'my-prs', { grants: [], commands: ['pnpm test'] }, NOW).ok).toBe(true);
    const granted = loadOne(roots, 'my-prs');
    expect(granted?.kind === 'valid' ? granted.agreement.commands : null).toEqual(['pnpm test']);
    expect(writeHome(roots, 'my-prs', { grants: [] }, NOW).ok).toBe(true);
    const kept = loadOne(roots, 'my-prs');
    expect(kept?.kind === 'valid' ? kept.agreement.commands : null, 'a grant call without commands keeps them').toEqual(['pnpm test']);
    writeFileSync(join(roots.home, 'by-hand.md'), '---\ntitle: T\nowns: O\ncommands: [pnpm lint]\n---\n');
    expect(writeHome(roots, 'by-hand', { set: { title: 'Lint' } }, NOW).ok).toBe(true);
    const byHand = loadOne(roots, 'by-hand');
    expect(byHand?.kind === 'valid' ? byHand.agreement.commands : null).toEqual(['pnpm lint']);
  });

  test('a short job may start active, but only ending within 14 days', () => {
    const roots = rootsFor('short');
    const job = { title: 'Watch the deploy', owns: 'Tell me when prod is green', status: 'active', schedule: 'every 30m', review: '2026-12-11', 'done-when': 'Prod is green' };
    expect(writeHome(roots, 'deploy', { set: job, body: 'Check prod.', short: true }, NOW)).toMatchObject({
      ok: false,
      errors: ['until: a short job needs an end date within 14 days']
    });
    expect(writeHome(roots, 'deploy', { set: { ...job, until: '2027-02-01' }, body: 'Check prod.', short: true }, NOW).ok).toBe(false);
    expect(writeHome(roots, 'deploy', { set: { ...job, until: '2026-12-11' }, body: 'Check prod.', short: true }, NOW).ok).toBe(true);
    const { review: _review, ...noReview } = job;
    expect(writeHome(roots, 'release', { set: { ...noReview, until: '2026-12-11' }, body: 'Check prod.', short: true }, NOW).ok, 'its end is its review').toBe(true);
    // Its limits hold on every later write, and it ends after a day, never at a time.
    expect(writeHome(roots, 'release', { grants: ['github_review_draft'] }, NOW).ok, 'a short job carries no grants').toBe(false);
    expect(writeHome(roots, 'release', { set: { until: '2026-12-11T09:00:00Z' } }, NOW).ok).toBe(false);
  });

  test('a job written by hand with a far end can still be paused and retired, but not switched on', () => {
    const roots = rootsFor('far-end');
    writeFileSync(join(roots.home, 'launch.md'), '---\ntitle: Launch\nowns: The launch goes well\nstatus: active\nschedule: every 2h\ndone-when: launched\nreview: 2027-01-10\nuntil: 2027-04-01\n---\nWatch it.\n');
    expect(setStatus(roots, 'launch', 'paused').ok).toBe(true);
    expect(setStatus(roots, 'launch', 'active').ok, 'running again, its end is checked').toBe(false);
    expect(setStatus(roots, 'launch', 'retired').ok).toBe(true);
  });

  test('an active job whose work changes goes back to pilot', () => {
    const roots = rootsFor('repilot');
    writeHome(roots, 'my-prs', { set: NEW_JOB, body: 'Run the sweep.' }, NOW);
    writeHome(roots, 'my-prs', { set: { status: 'active', review: '2027-01-10' } }, NOW);
    expect(writeHome(roots, 'my-prs', { set: { status: 'pilot' }, body: 'Run the sweep twice.' }, NOW).ok).toBe(true);
  });

  test("a home file that doesn't parse is never rewritten from nothing", () => {
    const roots = rootsFor('broken-home');
    writeFileSync(join(roots.home, 'acme-job.md'), '---\ntitle: [unclosed\n---\nMy notes.\n');
    expect(writeHome(roots, 'acme-job', { set: { title: 'New' } }, NOW).ok).toBe(false);
    expect(readFileSync(join(roots.home, 'acme-job.md'), 'utf-8')).toContain('My notes.');
  });

  test('pausing a shipped responsibility writes a home override, leaving the shipped file alone', () => {
    const roots = rootsFor('override');
    const shipped = '---\ntitle: Digest\nowns: The digest stays current\nstatus: active\nschedule: every 6h\nreview: 2027-01-10\ndone-when: Nothing left to digest\n---\nRefresh the digest.\n';
    writeFileSync(join(roots.builtin, 'digest.md'), shipped);
    expect(setStatus(roots, 'digest', 'paused').ok).toBe(true);
    expect(readFileSync(join(roots.builtin, 'digest.md'), 'utf-8')).toBe(shipped);
    expect(readFileSync(join(roots.home, 'digest.md'), 'utf-8')).toContain('status: paused');
    const loaded = loadOne(roots, 'digest');
    expect(loaded?.kind === 'valid' ? [loaded.agreement.status, loaded.agreement.instructions] : null).toEqual(['paused', 'Refresh the digest.']);
  });
});

describe('asProposed', () => {
  test("a seeded file lands proposed, without the sender's grants, commands or session", () => {
    const landed = asProposed('---\ntitle: T\nowns: O\nstatus: active\ngrants: [github_review_draft]\ncommands: [bun]\nsession: abc\nrepos: [acme/web]\n---\nDo it.\n');
    expect(landed).toContain('status: proposed');
    expect(landed).not.toContain('grants');
    expect(landed).not.toContain('commands');
    expect(landed).not.toContain('session');
    expect(landed).toContain('acme/web');
    expect(asProposed('---\ntitle: [broken\n---\n')).toBeNull();
  });
});
