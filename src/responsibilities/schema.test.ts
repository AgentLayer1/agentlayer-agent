import { afterAll, describe, expect, test } from 'bun:test';
import { durationMinutes, LAYER, readLayerFile, scheduleProblem, validate, type Fields } from '@/responsibilities/schema';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'responsibility-schema-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ACTIVE: Fields = {
  title: 'Comments on my PRs',
  owns: 'Every review comment on my open PRs gets a verified answer within a working day',
  status: 'active',
  schedule: '0 9,13,17 * * 1-5',
  review: '2027-01-10',
  'done-when': 'Every owed thread has a draft reply'
};
const BODY = 'Run the GitHub sweep for each repo.';

const errorsOf = (fields: Fields, body = BODY): readonly string[] => {
  const loaded = validate('my-prs', fields, body, []);
  return loaded.kind === 'invalid' ? loaded.errors : [];
};

describe('validate', () => {
  test('a complete active responsibility is valid, with defaults filled and extra keys kept as settings', () => {
    const loaded = validate('my-prs', { ...ACTIVE, repos: ['acme/web', 'acme/api'], created: '2026-12-10' }, BODY, []);
    expect(loaded.kind).toBe('valid');
    if (loaded.kind !== 'valid') {
      return;
    }
    expect(loaded.agreement.engage).toBe('on-change');
    expect(loaded.agreement.context).toBe('home');
    expect(loaded.agreement.runsPerDay).toBe(4);
    expect(loaded.agreement.timeoutMinutes).toBe(15);
    expect(loaded.agreement.staleAfterMinutes).toBe(3 * 24 * 60);
    expect(loaded.agreement.settings).toEqual({ repos: ['acme/web', 'acme/api'] });
  });

  test('a proposed responsibility needs no schedule, done-when, review or body', () => {
    expect(errorsOf({ title: 'Later', owns: 'Something later' }, '')).toEqual([]);
  });

  test('running needs a schedule, a done-when and instructions; active also needs a review date', () => {
    expect(errorsOf({ title: 't', owns: 'o', status: 'active' }, '')).toEqual([
      'schedule: required to run',
      'done-when: required to run',
      'instructions: the file needs a body saying how to do the job',
      'review: required while active (a date to look at it again)'
    ]);
  });

  test('a pilot runs without a review date', () => {
    const { review: _review, ...pilot } = ACTIVE;
    expect(errorsOf({ ...pilot, status: 'pilot' })).toEqual([]);
  });

  test('an unknown grant, engage, context, model or notify adapter is refused by name', () => {
    expect(
      errorsOf({ ...ACTIVE, grants: ['git-push'], engage: 'loud', context: 'full', model: 'gpt', notify: ['slack'] })
    ).toEqual([
      'engage: one of silent, on-change, always',
      'context: one of home, lean',
      'model: one of haiku, sonnet, opus',
      'notify: "slack" isn\'t one of cmux, mac',
      'grants: "git-push" isn\'t a grant the guard knows (git-commit-in-worktree, github_review_draft)'
    ]);
  });

  test('a bad name, date, timeout or count is refused', () => {
    const loaded = validate('My PRs', { ...ACTIVE, review: 'next week', timeout: '2h', 'runs-per-day': 0 }, BODY, []);
    expect(loaded.kind === 'invalid' ? loaded.errors : []).toEqual([
      'name: "My PRs" must be lowercase letters, digits and hyphens',
      'review: an ISO date (2027-01-10)',
      'timeout: between 1 and 60 minutes',
      'runs-per-day: a whole number of at least 1'
    ]);
  });
});

describe('scheduleProblem', () => {
  test('five cron fields and every-durations of at least 15 minutes are accepted', () => {
    expect(scheduleProblem('0 9 * * 1-5')).toBeNull();
    expect(scheduleProblem('*/30 8-18 * * *')).toBeNull();
    expect(scheduleProblem('every 2h')).toBeNull();
    expect(scheduleProblem('every 15m')).toBeNull();
  });

  test('a short every, a wrong field count or words are refused', () => {
    expect(scheduleProblem('every 5m')).toBe('schedule: every runs at most every 15 minutes');
    expect(scheduleProblem('0 9 * *')).toContain('five cron fields');
    expect(scheduleProblem('weekdays at nine')).toContain('five cron fields');
  });
});

describe('durationMinutes', () => {
  test('reads minutes, hours and days, and nothing else', () => {
    expect(durationMinutes('90m')).toBe(90);
    expect(durationMinutes('2h')).toBe(120);
    expect(durationMinutes('3d')).toBe(4320);
    expect(durationMinutes('soon')).toBeNull();
  });
});

describe('readLayerFile', () => {
  test('reads flat frontmatter and the body, leaving empty keys out', () => {
    const path = join(dir, 'flat.md');
    writeFileSync(path, '---\ntitle: Flat\nuntil:\nrepos: [acme/web]\nruns-per-day: 2\n---\n\nDo the job.\n');
    const file = readLayerFile(path, LAYER.home);
    expect(file.errors).toEqual([]);
    expect(file.fields).toEqual({ title: 'Flat', repos: ['acme/web'], 'runs-per-day': 2 });
    expect(file.body).toBe('Do the job.');
  });

  test('a nested map is refused, since frontmatter stays flat', () => {
    const path = join(dir, 'nested.md');
    writeFileSync(path, '---\ntitle: Nested\nsettings:\n  repos: [acme/web]\n---\nBody\n');
    expect(readLayerFile(path, LAYER.home).errors).toEqual([
      'settings: frontmatter values are flat (text, numbers, booleans or a list of them)'
    ]);
  });

  test('broken YAML and a missing file are reported, not thrown', () => {
    const path = join(dir, 'broken.md');
    writeFileSync(path, '---\ntitle: [unclosed\n---\nBody\n');
    expect(readLayerFile(path, LAYER.home).errors[0]).toStartWith("frontmatter isn't valid YAML");
    expect(readLayerFile(join(dir, 'absent.md'), LAYER.home).errors[0]).toStartWith("can't read absent.md");
  });
});
