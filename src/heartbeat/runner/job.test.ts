import { FILES, FOLDERS, hostChoiceOf, MCP_PREFIX } from '@/config';
import { codexEngine } from '@/hosts/adapters/codex/engine';
import type { FakeScript } from '../../../test/codex/fake';
import { codexHost } from '@/hosts/adapters/codex/host';
import type { EngineJob, EngineSandbox, HostAdapter } from '@/hosts/contract';
import { valueAt } from '@/shared/json-block';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Run } from '../../../mods/types';
import { startJob, type JobDeps } from './job';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'runner-job-')));
const note = (name: string): string => join(FOLDERS.HOME, 'notes', name);
const SETTINGS = join(FOLDERS.HOME, '.claude', 'settings.json');

beforeAll(() => {
  [dirname(note('x')), dirname(SETTINGS)].forEach((folder) => mkdirSync(folder, { recursive: true }));
  writeFileSync(note('open.md'), 'first\nsecond\nthird');
  writeFileSync(note('closed.md'), 'a secret');
  symlinkSync(note('closed.md'), note('link.md'));
  writeFileSync(FILES.SOUL, 'You are Nova, who likes figs.');
  writeFileSync(
    SETTINGS,
    JSON.stringify({
      permissions: {
        deny: ['Read(./notes/closed.md)', 'Skill(agentlayer:seo)'],
        ask: [`${MCP_PREFIX}capture`, 'Bash(echo asked)']
      }
    })
  );
});
afterAll(() => {
  [ROOT, dirname(note('x')), SETTINGS, FILES.SOUL].forEach((path) => rmSync(path, { recursive: true, force: true }));
});

const runOf = (tools: string[], more: Partial<Run> = {}): Run => ({
  id: 'tidy-1',
  job: 'tidy',
  kind: 'agent',
  deadlineAt: new Date(Date.now() + 60_000).toISOString(),
  runner: 'r',
  agent: { type: 'agentlayer:resp-tidy', register: { name: 'resp-tidy', description: '', prompt: 'You tidy.', tools } },
  prompt: 'Tidy the notes.',
  policy: { tools, shell: 'none', commands: [], writes: [], answersDialogs: true },
  ...more
});

// A plugin server that says which tool it was asked for.
const SERVER = `
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    const names = ['task_query', 'capture', 'proposal_add'];
    const result = method === 'tools/list'
      ? { tools: names.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })) }
      : method === 'tools/call' ? { content: [{ type: 'text', text: 'ran ' + params.name }] } : {};
    console.log(JSON.stringify({ id, result }));
  });
`;

interface Said {
  readonly text: string;
  readonly ok: boolean;
}

// Runs what it is given as it is: what the real sandbox refuses is Codex's to enforce, and its own check's to prove.
const ran: (readonly string[])[] = [];
const sandbox: EngineSandbox = {
  run: async (command) => {
    ran.push(command);
    const { exitCode, stdout, stderr } = Bun.spawnSync([...command], { cwd: FOLDERS.HOME });
    return { code: exitCode, out: stdout.toString(), err: stderr.toString() };
  }
};

/** Starts a run whose engine makes `calls`, and returns what each was told and what the job was given. */
const play = async (run: Run, calls: [string, object][], deps: Partial<JobDeps> = {}) => {
  const given: EngineJob[] = [];
  const said: Said[] = [];
  const host: HostAdapter = {
    ...codexHost,
    engine: {
      start: (_home, job) => {
        given.push(job);
        const ended = calls
          .reduce(async (before, [tool, input]) => {
            await before;
            const { content, ok } = await job.answer(tool, input, sandbox);
            said.push({ text: content.map((item) => (item.type === 'text' ? item.text : item.dataUrl)).join(), ok });
          }, Promise.resolve())
          .then(() => ({ reason: 'answer', answer: 'quiet: nothing' }));
        return { ended, stop: () => undefined };
      }
    }
  };
  const end = await startJob(run, {
    host,
    holds: () => true,
    now: Date.now,
    server: [process.execPath, '-e', SERVER],
    ...deps
  }).ended;
  return { end, said, job: given[0] };
};

const own = (name: string): string => `${MCP_PREFIX}${name}`;

describe('a job on another engine', () => {
  test('gets its tools by plain names, and runs the plugin’s own through its server', async () => {
    const { said, job, end } = await play(runOf([own('task_query'), 'Read', 'ToolSearch']), [['task_query', {}]]);
    expect(job?.tools.map(({ name }) => name)).toEqual(['task_query', 'Read']);
    expect(said).toEqual([{ text: 'ran task_query', ok: true }]);
    expect(end.reason).toBe('answer');
  });

  test('reads a file in parts, and nothing the home’s rules block, however it is named', async () => {
    const { said } = await play(runOf(['Read']), [
      ['Read', { file_path: note('open.md'), offset: 2, limit: 1 }],
      ['Read', { file_path: note('closed.md') }],
      ['Read', { file_path: note('link.md') }],
      ['Read', { file_path: join(FOLDERS.HOME, 'notes', '..', 'notes', 'closed.md') }],
      ['Read', { file_path: note('none.md') }]
    ]);
    expect(said[0]).toEqual({ text: 'second\n[Lines 2 to 2 of 3. Read on with offset 3.]', ok: true });
    expect(said.slice(1).map(({ ok }) => ok)).toEqual([false, false, false, false]);
    expect(JSON.stringify(said)).not.toContain('a secret');
  });

  test('finds files by name and by text, and never names one the home blocks', async () => {
    const { said } = await play(runOf(['Glob', 'Grep']), [
      ['Glob', { pattern: '**/*.md', path: join(FOLDERS.HOME, 'notes') }],
      ['Glob', { pattern: join(FOLDERS.HOME, 'notes', '*.md') }],
      ['Glob', { pattern: '../*.md', path: join(FOLDERS.HOME, 'notes') }],
      [
        'Grep',
        {
          pattern: 'SEC[a-z]+',
          path: join(FOLDERS.HOME, 'notes'),
          glob: '**/op*.md',
          output_mode: 'content',
          '-i': true
        }
      ],
      ['Grep', { pattern: 'nothing like it', path: join(FOLDERS.HOME, 'notes') }],
      ['Grep', { pattern: '--version', path: join(FOLDERS.HOME, 'notes') }]
    ]);
    expect(said.slice(0, 2)).toEqual([
      { text: note('open.md'), ok: true },
      { text: note('open.md'), ok: true }
    ]);
    expect(said[2]?.ok).toBe(false);
    expect(said[3]).toEqual({ text: `${note('open.md')}:2:second`, ok: true });
    expect(said.slice(4).map(({ text }) => text)).toEqual(['No matches.', 'No matches.']);
  });

  test('holds to the operator’s own settings too: a file they block never shows in a search, nor a skill they hold back', async () => {
    const before = process.env.CLAUDE_CONFIG_DIR;
    const theirs = join(ROOT, 'their-claude');
    mkdirSync(theirs, { recursive: true });
    writeFileSync(
      join(theirs, 'settings.json'),
      JSON.stringify({
        permissions: {
          deny: ['Read(**/vault/**)', 'Skill(tidy-up)'],
          ask: ['Read(**/diary/**)', `Read(/${FILES.SOUL})`]
        }
      })
    );
    process.env.CLAUDE_CONFIG_DIR = theirs;
    const vault = note('vault/x.md');
    const asks = note('diary/y.md');
    mkdirSync(dirname(asks), { recursive: true });
    writeFileSync(asks, 'first thing they ask about');
    const skills = join(FOLDERS.HOME, '.claude', 'skills');
    mkdirSync(dirname(vault), { recursive: true });
    writeFileSync(vault, 'first token');
    Object.entries({ 'tidy-up': '', mine: 'disable-model-invocation: true\n', anyone: '' }).forEach(([name, flag]) => {
      mkdirSync(join(skills, name), { recursive: true });
      writeFileSync(join(skills, name, 'SKILL.md'), `---\nname: ${name}\n${flag}---\nDo ${name}.\n`);
    });
    try {
      const path = join(FOLDERS.HOME, 'notes');
      const { said, job } = await play(runOf(['Grep', 'Skill', 'Glob']), [
        ['Grep', { pattern: 'first', path }],
        ['Grep', { pattern: 'first', path, output_mode: 'content' }],
        ['Grep', { pattern: 'first', path, glob: '*.{txt,md}' }],
        ['Grep', { pattern: 'first', path: note('open.md'), output_mode: 'content' }],
        ['Skill', { skill: 'tidy-up' }],
        ['Skill', { skill: 'mine' }],
        ['Skill', { skill: 'anyone' }],
        ['Skill', { skill: 'agentlayer:anyone' }],
        ['Glob', { pattern: '**/*.md', path }],
        ['Grep', { pattern: 'first', path: `${path}-mistyped` }]
      ]);
      expect(job?.brief, 'nor is a file they ask about sent with the task').not.toContain('likes figs');
      const open = note('open.md');
      const heard = said.map(({ text }) => text);
      expect(heard.slice(0, 4)).toEqual([open, `${open}:1:first`, open, `${open}:1:first`]);
      expect(heard[4]).toContain('Only the operator starts tidy-up');
      expect(heard[5]).toContain('Only the operator starts mine');
      expect(heard[6]).toContain('Do anyone.');
      expect(heard[7], 'the plugin has no such skill, whatever the home calls one').toContain('no skill named');
      expect(heard[8]?.split('\n')).toEqual([open]);
      expect(heard[9], 'a folder that isn’t there is never an empty search').toContain('ENOENT');
    } finally {
      if (before === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
      } else {
        process.env.CLAUDE_CONFIG_DIR = before;
      }
      [skills, dirname(vault), dirname(asks)].forEach((folder) => rmSync(folder, { recursive: true, force: true }));
    }
  });

  test('searches no folder outside the home and its code', async () => {
    const { said } = await play(runOf(['Glob', 'Grep']), [
      ['Glob', { pattern: '/etc/*' }],
      ['Grep', { pattern: 'root', path: '/etc' }]
    ]);
    expect(said.map(({ ok }) => ok)).toEqual([false, false]);
  });

  test('writes and edits only in its own folders, through no link, and never the home’s rules', async () => {
    const drafts = join(FOLDERS.HOME, 'notes', 'drafts');
    const draft = join(drafts, 'new', 'one.md');
    const run = runOf(['Write', 'Edit']);
    const policy = { ...run.policy, writes: [drafts, join(FOLDERS.HOME, '.claude')] };
    mkdirSync(drafts, { recursive: true });
    symlinkSync(ROOT, join(drafts, 'out'));
    const { said } = await play({ ...run, policy }, [
      ['Write', { file_path: draft, content: 'a b a' }],
      ['Edit', { file_path: draft, old_string: 'a', new_string: '$&' }],
      ['Edit', { file_path: draft, old_string: 'a', new_string: '$&', replace_all: true }],
      ['Edit', { file_path: draft, old_string: 'zzz', new_string: 'x' }],
      ['Write', { file_path: note('open.md'), content: 'x' }],
      ['Write', { file_path: join(drafts, 'out', 'x.md'), content: 'x' }],
      ['Write', { file_path: SETTINGS, content: '{}' }]
    ]);
    expect(said.map(({ ok }) => ok)).toEqual([true, false, true, false, false, false, false]);
    expect(readFileSync(draft, 'utf-8')).toBe('$& b $&');
    expect(existsSync(join(ROOT, 'x.md'))).toBe(false);
    expect(readFileSync(SETTINGS, 'utf-8')).toContain('closed.md');
    rmSync(drafts, { recursive: true, force: true });
  });

  test('runs only the commands its agreement names, one at a time, and answers yes to those the home asks about', async () => {
    const run = runOf(['Bash']);
    const policy = { ...run.policy, shell: 'declared' as const, commands: ['echo', 'cat', 'false'] };
    ran.length = 0;
    const { said } = await play({ ...run, policy }, [
      ['Bash', { command: 'echo hi' }],
      ['Bash', { command: 'echo hi; echo there' }],
      ['Bash', { command: 'ls' }],
      ['Bash', { command: `cat ${note('closed.md')}` }],
      ['Bash', { command: 'echo asked' }],
      ['Bash', { command: 'false' }]
    ]);
    expect(said.map(({ ok }) => ok)).toEqual([true, false, false, false, true, true]);
    expect(said[0]?.text).toBe('hi');
    expect(said[5]?.text).toBe('[exit 1]');
    expect(ran.map((command) => command.at(-1))).toEqual(['echo hi', 'echo asked', 'false']);
  });

  test('gets a skill’s text, except one only the operator starts or the home holds back', async () => {
    const { said } = await play(runOf(['Skill']), [
      ['Skill', { skill: 'agentlayer:briefing', args: 'morning' }],
      ['Skill', { skill: '/agentlayer:release' }],
      ['Skill', { skill: 'seo' }],
      ['Skill', { skill: '../init' }]
    ]);
    expect(said.map(({ ok }) => ok)).toEqual([true, false, false, false]);
    expect(said[0]?.text).toContain('ARGUMENTS: morning');
    expect(said[0]?.text).not.toContain('${CLAUDE_PLUGIN_ROOT}');
  });

  test('is refused what isn’t its own, what the home asks about, and another job’s name on a card', async () => {
    const run = runOf([own('capture'), own('proposal_add')]);
    const { said } = await play(run, [
      ['task_query', {}],
      ['capture', {}],
      ['proposal_add', { responsibility: 'other' }],
      ['proposal_add', { responsibility: 'tidy' }]
    ]);
    expect(said.map(({ ok }) => ok)).toEqual([false, false, false, true]);
    expect(said[1]?.text).toContain('nobody is here to answer');
  });

  test('is refused everything once the lock is lost or its time is up', async () => {
    const lost = await play(runOf([own('task_query')]), [['task_query', {}]], { holds: () => false });
    expect(lost.said[0]?.text).toContain('no longer holds');
    const late = runOf([own('task_query')], { deadlineAt: new Date(Date.now() - 1).toISOString() });
    expect((await play(late, [['task_query', {}]])).said[0]?.text).toContain('deadline');
  });

  test('ends at once, naming it, when it needs a tool that can’t run here', async () => {
    const { end, job } = await play(runOf([own('task_query'), 'mcp__linear__search']), []);
    expect(end).toEqual({
      reason: 'answer',
      answer: "needs-you: this job uses mcp__linear__search, which it can't on Codex"
    });
    expect(job).toBeUndefined();
  });

  test('is told who the agent is, unless the job must not know', async () => {
    expect((await play(runOf([own('task_query')]), [])).job?.brief).toContain('likes figs');
    const register = { name: 'scout', description: '', prompt: 'You scout.', tools: [], omitClaudeMd: true };
    const { job } = await play(runOf([own('task_query')], { agent: { type: 'agentlayer:scout', register } }), []);
    expect(job?.brief).toContain('You scout.');
    expect(job?.brief).not.toContain('likes figs');
  });

  test('names a skill the way the host the operator opens sessions in starts one', async () => {
    const briefWith = async (sessions: string): Promise<string | undefined> => {
      mkdirSync(dirname(hostChoiceOf(FOLDERS.HOME)), { recursive: true });
      writeFileSync(hostChoiceOf(FOLDERS.HOME), JSON.stringify({ sessions }));
      try {
        return (await play(runOf([own('task_query')]), [])).job?.brief;
      } finally {
        rmSync(hostChoiceOf(FOLDERS.HOME));
      }
    };
    expect(await briefWith('codex')).toContain('`$agentlayer:goals day`');
    expect(await briefWith('claude')).toContain('`/agentlayer:goals day`');
  });

  test('stops its helpers when it is told to stop before it began', async () => {
    const job = startJob(runOf([own('task_query')]), {
      host: codexHost,
      holds: () => true,
      now: Date.now,
      server: [process.execPath, '-e', 'setInterval(() => {}, 1000)']
    });
    job.stop('off');
    expect(await job.ended).toEqual({ reason: 'off', answer: '' });
  });
});

test('with the plugin’s real server, a job lists the tasks and reads one file', async () => {
  const heardAt = join(ROOT, 'heard');
  const script: FakeScript = {
    calls: [
      { tool: 'task_query', arguments: {} },
      { tool: 'Read', arguments: { file_path: note('open.md') } }
    ],
    end: { status: 'completed', text: 'quiet: read both' }
  };
  const fake = resolve(import.meta.dir, '../../../test/codex/fake.ts');
  const host = {
    ...codexHost,
    engine: codexEngine([process.execPath, fake, JSON.stringify(script), heardAt], async () => true)
  };
  const { ended } = startJob(runOf([own('task_query'), 'Read']), { host, holds: () => true, now: Date.now });
  expect(await ended).toEqual({ reason: 'answer', answer: 'quiet: read both' });
  expect(existsSync(heardAt)).toBe(true);
  const results = readFileSync(heardAt, 'utf-8')
    .trim()
    .split('\n')
    .map((line): unknown => valueAt(JSON.parse(line), 'result'))
    .filter(Boolean);
  expect(results).toMatchObject([
    { success: true },
    { success: true, contentItems: [{ text: 'first\nsecond\nthird' }] }
  ]);
}, 30_000);
