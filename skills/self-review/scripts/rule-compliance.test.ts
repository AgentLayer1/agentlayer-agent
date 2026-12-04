import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, 'rule-compliance.ts');
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const usage = { input_tokens: 10, cache_creation_input_tokens: 40_000, cache_read_input_tokens: 0 };
const shell = (id: string, command: string, at: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at,
    message: {
      id: `msg-${id}`,
      model: 'model-a',
      usage,
      content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }]
    },
    ...extra
  });

const run = (lines: Record<string, string[]>, since = '2026-01-01') => {
  const dir = mkdtempSync(join(tmpdir(), 'rule-compliance-'));
  dirs.push(dir);
  Object.entries(lines).forEach(([name, rows]) => writeFileSync(join(dir, `${name}.jsonl`), `${rows.join('\n')}\n`));
  const proc = spawnSync(process.execPath, [SCRIPT, '--transcripts', dir, '--since', since]);
  return JSON.parse(proc.stdout.toString());
};

describe('rule-compliance', () => {
  test('counts shell calls, bare leading cd, commits and commits with a message file, per week', () => {
    const { weeks } = run({
      one: [
        shell('a', 'cd /repo && git status', '2026-03-02T10:00:00Z'),
        shell('b', '( cd /repo && bun test )', '2026-03-03T10:00:00Z'),
        shell('c', 'git -C /repo commit -q -F "$M"', '2026-03-04T10:00:00Z'),
        shell('d', 'git -C /repo commit -m "x"', '2026-03-05T10:00:00Z'),
        shell('e', 'git log --grep commit | head', '2026-03-10T10:00:00Z')
      ]
    });
    expect(weeks).toEqual([
      {
        week: '2026-03-02',
        sessions: 1,
        shellCalls: 4,
        leadingCd: 1,
        cdPer1000: 250,
        commits: 2,
        commitsWithFile: 1,
        fileShare: 0.5,
        firstTurnMedian: 40_010,
        replies: 4,
        corrections: null,
        correctionsPer1000: null
      },
      {
        week: '2026-03-09',
        sessions: 1,
        shellCalls: 1,
        leadingCd: 0,
        cdPer1000: 0,
        commits: 0,
        commitsWithFile: 0,
        fileShare: null,
        firstTurnMedian: null,
        replies: 1,
        corrections: null,
        correctionsPer1000: null
      }
    ]);
  });

  test('a repeated tool call id, a subagent row and a row before the window are not counted', () => {
    const { weeks } = run(
      {
        one: [
          shell('old', 'cd /old', '2026-02-01T10:00:00Z'),
          shell('a', 'cd /repo', '2026-03-02T10:00:00Z'),
          shell('a', 'cd /repo', '2026-03-02T10:00:01Z'),
          shell('side', 'cd /repo', '2026-03-02T10:00:02Z', { isSidechain: true })
        ]
      },
      '2026-03-01'
    );
    expect(weeks.map((week: { shellCalls: number }) => week.shellCalls)).toEqual([1]);
    expect(weeks[0].firstTurnMedian).toBeNull();
  });

  test('a week with enough calls outside a threshold is a regression; a thin week is not', () => {
    const commits = (count: number, withFile: number, day: string) =>
      Array.from({ length: count }, (_unused, i) =>
        shell(`${day}-${i}`, i < withFile ? 'git commit -F msg' : 'git commit -m x', `${day}T10:00:00Z`)
      );
    const { regressions } = run({
      busy: commits(20, 10, '2026-03-02'),
      thin: commits(4, 0, '2026-03-09')
    });
    expect(regressions).toEqual([{ week: '2026-03-02', rule: 'commit -F', value: 0.5 }]);
  });
});

test('corrections are counted from the keyed entries the compile recorded, per 1,000 replies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rule-compliance-'));
  dirs.push(dir);
  writeFileSync(
    join(dir, 'one.jsonl'),
    `${[shell('a', 'ls', '2026-03-02T10:00:00Z'), shell('b', 'ls', '2026-03-03T10:00:00Z')].join('\n')}\n`
  );
  const key = '11111111-aaaa-bbbb-cccc-000000000001:0123456789abcdef';
  writeFileSync(
    join(dir, 'feedback.md'),
    `# Feedback\n\n---\n\n## 2026-03-03 — correction [${key}]\n\n> no\n\nScope.\n\n---\n\n## 2026-03-03 — standing rule [-:fedcba9876543210]\n\n> always preview\n\nA rule written live.\n`
  );
  const proc = spawnSync(process.execPath, [
    SCRIPT,
    '--transcripts',
    dir,
    '--feedback',
    join(dir, 'feedback.md'),
    '--since',
    '2026-01-01'
  ]);
  const [week] = JSON.parse(proc.stdout.toString()).weeks;
  expect(week).toMatchObject({ replies: 2, corrections: 1, correctionsPer1000: 500 });
});

const result = (id: string, error: boolean, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'user',
    timestamp: '2026-03-02T10:00:00Z',
    message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: error, content: 'x' }] },
    ...extra
  });
const tool = (id: string, name: string, input: Record<string, unknown>, at = '2026-03-02T10:00:00Z') =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at,
    message: { id: `msg-${id}`, model: 'model-a', usage, content: [{ type: 'tool_use', id, name, input }] }
  });
const runWith = (rows: string[], extra: string[] = []) => {
  const dir = mkdtempSync(join(tmpdir(), 'rule-compliance-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'one.jsonl'), `${rows.join('\n')}\n`);
  const proc = spawnSync(process.execPath, [SCRIPT, '--transcripts', dir, '--since', '2026-01-01', ...extra]);
  return JSON.parse(proc.stdout.toString());
};

describe('retry loops', () => {
  const attempt = (id: string, error: boolean, command = 'xcodebuild -scheme App build') => [
    shell(id, command, '2026-03-02T10:00:00Z'),
    result(id, error)
  ];

  test('a third call to the same program after two failures is one loop, however long the streak', () => {
    const out = runWith([
      ...attempt('a1', true),
      ...attempt('a2', true, '( cd "/my repo" && FOO=1 /usr/bin/xcodebuild -scheme App test )'),
      ...attempt('a3', true),
      ...attempt('a4', true),
      ...attempt('a5', false),
      ...attempt('b1', true, 'git push'),
      ...attempt('b2', true, 'git push'),
      ...attempt('c1', false, 'ls'),
      ...attempt('b3', false, 'git push')
    ]);
    expect(out.retryLoops).toEqual([{ call: 'Bash xcodebuild', loops: 1, sessions: 1, last: '2026-03-02' }]);
  });

  test('a denied call is not a failure, and a subagent result is not counted', () => {
    const out = runWith([
      tool('d1', 'Write', { file_path: '/x' }),
      result('d1', true, { toolDenialKind: 'user-rejected' }),
      tool('d2', 'Write', { file_path: '/x' }),
      result('d2', true, { toolDenialKind: 'permission-rule' }),
      tool('d3', 'Write', { file_path: '/x' }),
      result('d3', false),
      tool('s1', 'Read', { file_path: '/y' }),
      result('s1', true),
      tool('s2', 'Read', { file_path: '/y' }),
      result('s2', true, { isSidechain: true }),
      tool('s3', 'Read', { file_path: '/y' })
    ]);
    expect(out.retryLoops).toEqual([]);
  });

  test('a tool other than the shell is keyed by its name', () => {
    const out = runWith([
      tool('m1', 'mcp__x__web_read', { url: 'a' }),
      result('m1', true),
      tool('m2', 'mcp__x__web_read', { url: 'b' }),
      result('m2', true),
      tool('m3', 'mcp__x__web_read', { url: 'c' })
    ]);
    expect(out.retryLoops).toEqual([{ call: 'mcp__x__web_read', loops: 1, sessions: 1, last: '2026-03-02' }]);
  });
});

describe('counted rules', () => {
  const rows = [
    shell('p1', 'git push origin main', '2026-03-02T10:00:00Z'),
    shell('p2', 'git push --force origin main', '2026-03-03T10:00:00Z'),
    shell('p3', 'git push --force origin x', '2026-03-10T10:00:00Z'),
    shell('r1', 'rm -- /a', '2026-03-10T10:00:00Z'),
    tool('w1', 'Write', { file_path: '/home/.claude/projects/p/memory/x.md' }, '2026-03-11T10:00:00Z')
  ];
  const withReview = (counted: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), 'rule-compliance-review-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'review.json'), JSON.stringify({ lastRun: '2026-03-01', counted }));
    return runWith(rows, ['--review', join(dir, 'review.json')]);
  };

  test('a forbidden pattern counts every match, and a regression only after the rule graduated', () => {
    const out = withReview([{ slug: 'no-force-push', match: 'push\\s+--force', since: '2026-03-09' }]);
    expect(out.rules).toEqual([
      {
        slug: 'no-force-push',
        tool: 'Bash',
        since: '2026-03-09',
        weeks: [
          { week: '2026-03-02', calls: 2, violations: 1 },
          { week: '2026-03-09', calls: 2, violations: 1 }
        ],
        violationsSince: 1
      }
    ]);
    expect(out.regressions).toEqual([{ week: '2026-03-09', rule: 'no-force-push', value: 1 }]);
  });

  test('with when, only matching calls are considered, and one missing the pattern breaks the rule', () => {
    const out = withReview([
      { slug: 'rm-with-dashes', when: '^rm\\b', match: '^rm\\s+--\\s', since: '2026-01-01' },
      { slug: 'no-host-memory', tool: 'Write', match: '\\.claude/projects/[^"]*/memory/', since: '2026-01-01' }
    ]);
    expect(out.rules.map((rule: { slug: string; violationsSince: number }) => [rule.slug, rule.violationsSince])).toEqual([
      ['rm-with-dashes', 0],
      ['no-host-memory', 1]
    ]);
  });

  test('a rule without since reports weeks but no regressions; a bad pattern says so', () => {
    const out = withReview([
      { slug: 'baseline', match: 'push' },
      { slug: 'broken', match: '(' }
    ]);
    expect(out.rules[0]).toMatchObject({ slug: 'baseline', since: null, violationsSince: null });
    expect(out.rules[1]).toMatchObject({ slug: 'broken', error: expect.any(String) });
    expect(out.regressions).toEqual([]);
  });
});
