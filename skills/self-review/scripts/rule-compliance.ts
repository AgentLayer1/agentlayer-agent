#!/usr/bin/env bun
/**
 * How well a home's sessions followed two rules that can be counted, week by week, from its Claude Code
 * transcripts: commit messages passed with `-F`, and shell calls that open with a bare `cd`. Also the median
 * tokens a session started with, and the operator's corrections per 1,000 replies, counted from the dated,
 * keyed entries the compile records in the feedback log. A week with enough calls that falls outside a
 * threshold is listed as a regression, so a change to the manual can be checked against the weeks before it.
 * Also the rules the self-review watermark lists under `counted` (a graduated rule a tool call shows), and the
 * retry loops: a third call to the same tool or program after two that failed in a row, which no one reports.
 * Read-only, and it reads only a record's timestamp, model, token usage, tool name and input, and whether a
 * tool's result was an error or a denial.
 *
 * Usage: rule-compliance.ts [--home <dir>] [--transcripts <dir>] [--feedback <file>] [--review <file>]
 *        [--since YYYY-MM-DD]
 *        (--home: else the agent's home variable, else the cwd; --since: else eight weeks ago;
 *         --transcripts without --feedback counts no corrections, and without --review no counted rules)
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { keyedEntries, NO_SESSION } from '../../../src/knowledge/feedback-keys';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined =>
  args.indexOf(`--${name}`) === -1 ? undefined : args[args.indexOf(`--${name}`) + 1];

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const THRESHOLDS = { fileShareMin: 0.88, cdPer1000Max: 12, minCommits: 20, minShellCalls: 200 } as const;

const homeFlag = flag('home');
if (homeFlag) {
  process.env.AGENT_HOME = resolve(homeFlag);
}

const transcriptsFor = async (): Promise<string> => {
  const { agentHomePath, isAgentHome } = await import('../../../src/shared/env');
  const home = agentHomePath();
  if (!isAgentHome(home)) {
    console.error(`not an agent home: ${home}`);
    process.exit(2);
  }
  // Claude Code names a transcript folder after the launch folder, with every other character flattened to "-".
  return join(homedir(), '.claude', 'projects', home.replace(/[^A-Za-z0-9-]/g, '-'));
};

const transcriptsFlag = flag('transcripts');
const feedbackFlag = flag('feedback');
const reviewFlag = flag('review');
const homeFeedback = async (): Promise<string | null> =>
  transcriptsFlag ? null : (await import('../../../src/config')).FILES.FEEDBACK;
const homeReview = async (): Promise<string | null> =>
  transcriptsFlag ? null : join((await import('../../../src/config')).FOLDERS.DATA, 'review.json');

const transcripts = transcriptsFlag ? resolve(transcriptsFlag) : await transcriptsFor();
const feedback = feedbackFlag ? resolve(feedbackFlag) : await homeFeedback();
const review = reviewFlag ? resolve(reviewFlag) : await homeReview();
const since = flag('since') ?? new Date(Date.now() - 8 * WEEK_MS).toISOString().slice(0, 10);

interface Usage {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}
interface Block {
  type?: string;
  id?: string;
  name?: string;
  input?: { command?: unknown };
  tool_use_id?: string;
  is_error?: boolean;
}
interface Row {
  type?: string;
  isSidechain?: boolean;
  timestamp?: string;
  toolDenialKind?: string;
  message?: { id?: string; model?: string; usage?: Usage; content?: Block[] | string };
}
interface Call {
  id: string;
  at: string;
  name: string;
  text: string;
  key: string;
}
interface CountedRule {
  slug?: unknown;
  tool?: unknown;
  when?: unknown;
  match?: unknown;
  since?: unknown;
}
interface Week {
  sessions: Set<string>;
  shellCalls: number;
  leadingCd: number;
  commits: number;
  commitsWithFile: number;
  firstTurns: number[];
  replies: Set<string>;
  corrections: number;
}

const mondayOf = (stamp: string): string => {
  const day = new Date(`${stamp.slice(0, 10)}T00:00:00Z`);
  return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
};

const parse = (line: string): Row | null => {
  try {
    return JSON.parse(line) as Row;
  } catch {
    return null;
  }
};

const isGitCommitCall = (command: string): boolean =>
  /\bgit(\s+-[Cc]\s+\S+|\s+--[\w-]+(=\S+)?)*\s+commit\b/.test(command) && !/commit\s+--help/.test(command);
const usesMessageFile = (command: string): boolean => /commit\b[^|;&]*\s(-F|--file)\b/.test(command);
const blocksOf = (row: Row): Block[] => (Array.isArray(row.message?.content) ? row.message.content : []);
const programOf = (command: string): string =>
  command
    .replace(/^[(\s]+/, '')
    .replace(/^cd\s+("[^"]*"|'[^']*'|\S+)\s*&&\s*/, '')
    .replace(/^(\w+=\S*\s+)+/, '')
    .split(/\s+/)[0]
    .split('/')
    .pop() ?? '';
const tokensOf = (usage: Usage): number =>
  (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);

const weeks = new Map<string, Week>();
const weekFor = (stamp: string): Week => {
  const key = mondayOf(stamp);
  const found = weeks.get(key);
  if (found) {
    return found;
  }
  const made: Week = {
    sessions: new Set(),
    shellCalls: 0,
    leadingCd: 0,
    commits: 0,
    commitsWithFile: 0,
    firstTurns: [],
    replies: new Set(),
    corrections: 0
  };
  weeks.set(key, made);
  return made;
};

// A third call to the same key after two failures in a row closes a loop; one streak counts once, however long.
const loopsIn = (calls: Call[], failed: Set<string>): Call[] =>
  calls.reduce<{ key: string; failures: number; counted: boolean; loops: Call[] }>(
    (state, call) => {
      const same = call.key === state.key;
      const closes = same && state.failures >= 2 && !state.counted;
      const failure = failed.has(call.id);
      return {
        key: call.key,
        failures: failure ? (same ? state.failures : 0) + 1 : 0,
        counted: failure && same && (state.counted || closes),
        loops: closes ? [...state.loops, call] : state.loops
      };
    },
    { key: '', failures: 0, counted: false, loops: [] }
  ).loops;

const sessionCalls: Call[][] = [];
const sessionLoops: { session: string; call: Call }[] = [];

const files = existsSync(transcripts)
  ? readdirSync(transcripts)
      .filter((name) => name.endsWith('.jsonl'))
      .filter((name) => statSync(join(transcripts, name)).mtimeMs >= Date.parse(since))
  : [];
files.forEach((name) => {
  const seenCalls = new Set<string>();
  const lines = readFileSync(join(transcripts, name), 'utf-8').split('\n');
  const all = lines
    .filter((line) => line.includes('"assistant"') && (line.includes('"tool_use"') || line.includes('"usage"')))
    .map(parse)
    .filter((row): row is Row => row !== null && row.type === 'assistant' && row.isSidechain !== true)
    .filter((row) => typeof row.timestamp === 'string');
  // A denied call is the operator's or a rule's answer, not the tool failing.
  const failed = new Set(
    lines
      .filter((line) => line.includes('"is_error":true'))
      .map(parse)
      .filter((row): row is Row => row !== null && row.type === 'user' && row.isSidechain !== true && !row.toolDenialKind)
      .flatMap((row) => blocksOf(row))
      .filter((block) => block.type === 'tool_result' && block.is_error === true)
      .map((block) => block.tool_use_id ?? '')
  );
  const inWindow = (row: Row): boolean => (row.timestamp ?? '').slice(0, 10) >= since;
  const rows = all.filter(inWindow);

  const sessionFirstTurn = all.find((row) => row.message?.usage && row.message.model !== '<synthetic>');
  if (
    sessionFirstTurn?.timestamp &&
    inWindow(sessionFirstTurn) &&
    sessionFirstTurn.message?.usage &&
    tokensOf(sessionFirstTurn.message.usage) > 0
  ) {
    weekFor(sessionFirstTurn.timestamp).firstTurns.push(tokensOf(sessionFirstTurn.message.usage));
  }

  const calls = [
    ...new Map(
      rows.flatMap((row) =>
        blocksOf(row)
          .filter((block) => block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string')
          .map((block): [string, Call] => {
            const name = block.name ?? '';
            const text = name === 'Bash' ? String(block.input?.command ?? '').trim() : JSON.stringify(block.input ?? {});
            const id = block.id ?? '';
            return [id, { id, at: row.timestamp ?? '', name, text, key: name === 'Bash' ? `Bash ${programOf(text)}` : name }];
          })
      )
    ).values()
  ];
  sessionCalls.push(calls);
  loopsIn(calls, failed).forEach((call) => sessionLoops.push({ session: name, call }));

  rows.forEach((row) => {
    const week = weekFor(row.timestamp ?? '');
    if (row.message?.id && row.message.model !== '<synthetic>') {
      week.replies.add(row.message.id);
    }
    blocksOf(row)
      .filter((block) => block.type === 'tool_use' && block.name === 'Bash' && typeof block.id === 'string')
      .filter((block) => !seenCalls.has(block.id ?? ''))
      .forEach((block) => {
        seenCalls.add(block.id ?? '');
        const command = String(block.input?.command ?? '').trim();
        week.sessions.add(name);
        week.shellCalls += 1;
        week.leadingCd += /^cd\s+\S/.test(command) ? 1 : 0;
        const commits = isGitCommitCall(command);
        week.commits += commits ? 1 : 0;
        week.commitsWithFile += commits && usesMessageFile(command) ? 1 : 0;
      });
  });
});

const recorded =
  feedback && existsSync(feedback)
    ? keyedEntries(readFileSync(feedback, 'utf-8'))
        .filter((entry) => entry.session !== NO_SESSION)
        .map((entry) => entry.day)
    : [];
const correctionsRecorded = recorded.length > 0;
recorded
  .filter((day) => day >= since)
  .forEach((day) => {
    weekFor(day).corrections += 1;
  });

const median = (values: number[]): number | null =>
  values.length === 0 ? null : [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const report = [...weeks.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([week, tally]) => ({
    week,
    sessions: tally.sessions.size,
    shellCalls: tally.shellCalls,
    leadingCd: tally.leadingCd,
    cdPer1000: tally.shellCalls === 0 ? null : Math.round((tally.leadingCd / tally.shellCalls) * 10_000) / 10,
    commits: tally.commits,
    commitsWithFile: tally.commitsWithFile,
    fileShare: tally.commits === 0 ? null : Math.round((tally.commitsWithFile / tally.commits) * 100) / 100,
    firstTurnMedian: median(tally.firstTurns),
    replies: tally.replies.size,
    corrections: correctionsRecorded ? tally.corrections : null,
    correctionsPer1000:
      correctionsRecorded && tally.replies.size > 0
        ? Math.round((tally.corrections / tally.replies.size) * 10_000) / 10
        : null
  }));

const regressions = report.flatMap((week) => [
  ...(week.commits >= THRESHOLDS.minCommits && week.fileShare !== null && week.fileShare < THRESHOLDS.fileShareMin
    ? [{ week: week.week, rule: 'commit -F', value: week.fileShare }]
    : []),
  ...(week.shellCalls >= THRESHOLDS.minShellCalls && week.cdPer1000 !== null && week.cdPer1000 > THRESHOLDS.cdPer1000Max
    ? [{ week: week.week, rule: 'leading cd', value: week.cdPer1000 }]
    : [])
]);

const retryLoops = Object.entries(
  sessionLoops.reduce<Record<string, { loops: number; sessions: Set<string>; last: string }>>((tally, { session, call }) => {
    const entry = tally[call.key] ?? { loops: 0, sessions: new Set<string>(), last: '' };
    entry.sessions.add(session);
    return {
      ...tally,
      [call.key]: { loops: entry.loops + 1, sessions: entry.sessions, last: call.at > entry.last ? call.at : entry.last }
    };
  }, {})
)
  .map(([call, entry]) => ({ call, loops: entry.loops, sessions: entry.sessions.size, last: entry.last.slice(0, 10) }))
  .sort((a, b) => b.loops - a.loops || a.call.localeCompare(b.call));

const pattern = (source: unknown): RegExp | null => {
  if (typeof source !== 'string' || source === '') {
    return null;
  }
  try {
    return new RegExp(source);
  } catch {
    return null;
  }
};
const countedRules: CountedRule[] = (() => {
  if (!review || !existsSync(review)) {
    return [];
  }
  try {
    const counted = (JSON.parse(readFileSync(review, 'utf-8')) as { counted?: unknown }).counted;
    return Array.isArray(counted) ? (counted as CountedRule[]) : [];
  } catch {
    return [];
  }
})();
const allCalls = sessionCalls.flat();
const counted = countedRules.map((rule) => {
  const slug = String(rule.slug ?? '');
  const match = pattern(rule.match);
  const when = rule.when === undefined ? undefined : pattern(rule.when);
  if (!slug || !match || when === null) {
    return { slug, error: 'needs a slug and a valid match pattern (and when, if given)', regressions: [] };
  }
  const tool = typeof rule.tool === 'string' ? rule.tool : 'Bash';
  const from = typeof rule.since === 'string' ? rule.since : null;
  const considered = allCalls.filter((call) => call.name === tool && (when ? when.test(call.text) : true));
  const breaks = (call: Call): boolean => (when ? !match.test(call.text) : match.test(call.text));
  const byWeek = considered.reduce<Record<string, { calls: number; violations: number }>>((tally, call) => {
    const week = mondayOf(call.at);
    const entry = tally[week] ?? { calls: 0, violations: 0 };
    return { ...tally, [week]: { calls: entry.calls + 1, violations: entry.violations + (breaks(call) ? 1 : 0) } };
  }, {});
  const after = from ? considered.filter((call) => call.at.slice(0, 10) >= from && breaks(call)) : [];
  return {
    slug,
    tool,
    since: from,
    weeks: Object.entries(byWeek)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([week, entry]) => ({ week, ...entry })),
    violationsSince: from ? after.length : null,
    regressions: Object.entries(
      after.reduce<Record<string, number>>(
        (tally, call) => ({ ...tally, [mondayOf(call.at)]: (tally[mondayOf(call.at)] ?? 0) + 1 }),
        {}
      )
    )
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([week, value]) => ({ week, rule: slug, value }))
  };
});
const rules = counted.map(({ regressions: _weeks, ...rule }) => rule);
const ruleRegressions = counted.flatMap((rule) => rule.regressions);

process.stdout.write(
  `${JSON.stringify(
    {
      transcripts,
      since,
      thresholds: THRESHOLDS,
      weeks: report,
      regressions: [...regressions, ...ruleRegressions],
      rules,
      retryLoops
    },
    null,
    2
  )}\n`
);
