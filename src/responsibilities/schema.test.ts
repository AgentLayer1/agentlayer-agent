import { afterAll, describe, expect, test } from 'bun:test';
import { durationMinutes, LAYER, matchesOn, readLayerFile, scheduleProblem, validate, type Fields } from '@/responsibilities/schema';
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

  test('the session that saved it is bookkeeping: neither part of the agreement nor a setting', () => {
    const loaded = validate('my-prs', { ...ACTIVE, session: 'abc-123' }, BODY, []);
    expect(loaded.kind === 'valid' ? ['session' in loaded.agreement, loaded.agreement.settings] : null).toEqual([false, {}]);
  });

  test('a handler names a built-in kind a file can name, never an agent or the brain', () => {
    const job = { ...ACTIVE, schedule: 'heartbeat' };
    expect(validate('tasks', { ...job, handler: 'tasks' }, BODY, []).kind).toBe('valid');
    expect(errorsOf({ ...job, handler: 'brain' })).toContain('handler: one of tasks, scout, card, check');
    expect(errorsOf({ ...job, handler: 'agent' })).toContain('handler: one of tasks, scout, card, check');
  });

  test('a proposed responsibility needs no schedule, done-when, review or body', () => {
    expect(errorsOf({ title: 'Later', owns: 'Something later' }, '')).toEqual([]);
  });

  test('running needs a schedule, a done-when and instructions; active also needs a review date', () => {
    expect(errorsOf({ title: 't', owns: 'o', status: 'active' }, '')).toEqual([
      'schedule: required to run, unless on: lists the events it runs on',
      'done-when: required to run',
      'instructions: the file needs a body saying how to do the job',
      'review: required while active (a date to look at it again)'
    ]);
  });

  test('a pilot runs without a review date', () => {
    const { review: _review, ...pilot } = ACTIVE;
    expect(errorsOf({ ...pilot, status: 'pilot' })).toEqual([]);
  });

  test('a known category is kept on the agreement, and none leaves it unset', () => {
    const categoryOf = (fields: Fields) => {
      const loaded = validate('my-prs', fields, BODY, []);
      return loaded.kind === 'valid' ? loaded.agreement.category : 'invalid';
    };
    expect(categoryOf({ ...ACTIVE, category: 'engineering' })).toBe('engineering');
    expect(categoryOf(ACTIVE)).toBeUndefined();
  });

  test('an unknown category, engage, context or model, or a notify name no alert has, is refused by name', () => {
    expect(
      errorsOf({ ...ACTIVE, category: 'news', engage: 'loud', context: 'full', model: 'gpt', notify: ['cmxu'] })
    ).toEqual([
      'category: one of engineering, planning, briefings, brain',
      'engage: one of silent, on-change, always',
      'context: one of home, lean',
      'model: one of haiku, sonnet, opus',
      'notify: "cmxu" isn\'t one of mac'
    ]);
  });

  test('writes may name a folder or file in the home, never the home itself, a dot folder or extensions/', () => {
    expect(errorsOf({ ...ACTIVE, writes: ['projects/TASKS.md', 'knowledge/raw/inbox'] })).toEqual([]);
    const refused = ['.', './', 'extensions', 'extensions/responsibilities', '.claude/settings.json', '.state', 'projects/../.codex'];
    expect(errorsOf({ ...ACTIVE, writes: refused }).filter((error) => error.includes('rewrite the home'))).toHaveLength(refused.length);
  });

  test('a job that runs a model is capped at 4 runs a day unless it says otherwise; one that posts from code only by its schedule', () => {
    const runsOf = (fields: Fields): number | null => {
      const loaded = validate(fields.handler === 'check' ? 'ci' : 'my-prs', fields, BODY, []);
      return loaded.kind === 'valid' ? loaded.agreement.runsPerDay : null;
    };
    expect(runsOf(ACTIVE)).toBe(4);
    expect(runsOf({ ...ACTIVE, handler: 'check', schedule: 'every 3h' })).toBe(96);
    expect(runsOf({ ...ACTIVE, handler: 'check', schedule: 'every 3h', 'runs-per-day': 2 })).toBe(2);
  });

  test('a tool that asks each time is refused, by its short name or its whole one', () => {
    const tools = ['Read', 'curl_run', 'mcp__plugin_agentlayer_agent__browser_home_flow'];
    expect(errorsOf({ ...ACTIVE, tools })).toEqual([
      'tools: curl_run asks you each time it runs, and nobody is there to answer a run',
      'tools: mcp__plugin_agentlayer_agent__browser_home_flow asks you each time it runs, and nobody is there to answer a run'
    ]);
  });

  test('a run never starts agents of its own, so Agent is refused in its tools', () => {
    expect(errorsOf({ ...ACTIVE, tools: ['Read', 'Agent'] })).toEqual(["tools: a run never starts agents of its own, so Agent isn't one"]);
    expect(errorsOf({ ...ACTIVE, tools: ['Read', 'Skill'] })).toEqual([]);
  });

  test('covers names only what sync hands over, and replaces names another job', () => {
    const loaded = validate('my-brief', { ...ACTIVE, covers: ['briefing-morning'], replaces: 'morning-brief' }, BODY, []);
    expect(loaded.kind === 'valid' ? [loaded.agreement.covers, loaded.agreement.replaces, loaded.agreement.settings] : null).toEqual([
      ['briefing-morning'],
      'morning-brief',
      {}
    ]);
    expect(errorsOf({ ...ACTIVE, covers: ['standup'], replaces: 'my-prs' })).toEqual([
      'covers: "standup" isn\'t one of goals-week, goals-month, self-review, briefing-morning, briefing-evening',
      'replaces: the name of the shipped job this one stands in for'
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

describe('on:', () => {
  const { schedule: _schedule, ...unscheduled } = ACTIVE;

  test('a job that runs on events needs no schedule, and keeps on: out of its settings', () => {
    const loaded = validate('my-prs', { ...unscheduled, on: ['github.pull_request.*', 'run'] }, BODY, []);
    expect(loaded.kind === 'valid' ? [loaded.agreement.on, loaded.agreement.schedule, loaded.agreement.settings] : loaded.errors).toEqual([
      ['github.pull_request.*', 'run'],
      '',
      {}
    ]);
  });

  test('a lone kind reads as a list of one, and a job with neither on: nor a schedule still has none to run on', () => {
    const loaded = validate('my-prs', { ...ACTIVE, on: 'wake' }, BODY, []);
    expect(loaded.kind === 'valid' ? loaded.agreement.on : []).toEqual(['wake']);
    expect(errorsOf(unscheduled)).toEqual(['schedule: required to run, unless on: lists the events it runs on']);
  });

  test('anything but a lowercase dotted kind or a prefix ending in .* is refused by name', () => {
    expect(errorsOf({ ...ACTIVE, on: ['GitHub.Push', 'github.*.opened', '*', '.*', 'github.pull_request.*'] })).toEqual(
      ['GitHub.Push', 'github.*.opened', '*', '.*'].map(
        (pattern) =>
          `on: "${pattern}" isn't an event kind (lowercase, dotted: github.pull_request.opened) or a prefix ending in .* (github.pull_request.*)`
      )
    );
  });
});

describe('matchesOn', () => {
  test('an exact kind matches only itself', () => {
    expect(matchesOn(['run'], 'run')).toBe(true);
    expect(matchesOn(['run'], 'runs')).toBe(false);
    expect(matchesOn(['github.push'], 'github.push.tag')).toBe(false);
  });

  test('a prefix matches every kind below it, not the prefix itself or a longer word', () => {
    const patterns = ['github.pull_request.*'];
    expect(matchesOn(patterns, 'github.pull_request.review_requested')).toBe(true);
    expect(matchesOn(patterns, 'github.pull_request.opened.draft')).toBe(true);
    expect(matchesOn(patterns, 'github.pull_request')).toBe(false);
    expect(matchesOn(patterns, 'github.pull_requests.opened')).toBe(false);
    expect(matchesOn(patterns, 'github.issue.opened')).toBe(false);
  });

  test('no patterns match nothing; any one matching is enough', () => {
    expect(matchesOn([], 'run')).toBe(false);
    expect(matchesOn(['wake', 'github.*'], 'github.push')).toBe(true);
  });
});

describe('scheduleProblem', () => {
  test('five cron fields and every-durations of at least 15 minutes are accepted', () => {
    expect(scheduleProblem('0 9 * * 1-5')).toBeNull();
    expect(scheduleProblem('*/30 8-18 * * *')).toBeNull();
    expect(scheduleProblem('every 2h')).toBeNull();
    expect(scheduleProblem('every 15m')).toBeNull();
    expect(scheduleProblem('heartbeat')).toBeNull();
    expect(scheduleProblem('0 9 * * MON-FRI'), 'day names, which croner reads').toBeNull();
  });

  test('a short every, a wrong field count, words or a field out of range are refused', () => {
    expect(scheduleProblem('every 5m')).toBe('schedule: every runs at most every 15 minutes');
    expect(scheduleProblem('0 9 * *')).toContain('five cron fields');
    expect(scheduleProblem('0 0 9 * * *'), 'a seconds field').toContain('five cron fields');
    expect(scheduleProblem('weekdays at nine')).toContain('five cron fields');
    expect(scheduleProblem('61 9 * * *')).toStartWith('schedule:');
  });

  test('validate refuses what scheduleProblem refuses', () => {
    expect(errorsOf({ ...ACTIVE, schedule: '61 9 * * *' })).toEqual([scheduleProblem('61 9 * * *') ?? 'a problem']);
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
