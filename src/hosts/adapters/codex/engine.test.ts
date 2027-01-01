import type { EngineJob } from '@/hosts/contract';
import { valueAt } from '@/shared/json-block';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { codexEngine } from './engine';
import type { FakeScript } from '../../../../test/codex/fake';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'codex-engine-')));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const tool = (name: string, isPlugins = true) => ({
  name,
  description: name,
  inputSchema: { type: 'object' },
  isPlugins
});

const run = (script: FakeScript, job: Partial<EngineJob> = {}) => {
  const heardAt = join(ROOT, crypto.randomUUID());
  const calls: string[] = [];
  const engine = codexEngine([
    process.execPath,
    resolve(import.meta.dir, '../../../../test/codex/fake.ts'),
    JSON.stringify(script),
    heardAt
  ]);
  const started = engine.start(ROOT, {
    brief: 'Do it.',
    tools: [tool('task_query')],
    answer: async (name) => {
      calls.push(name);
      return { content: [{ type: 'text', text: 'done' }], ok: true };
    },
    ...job
  });
  const heard = (): unknown[] =>
    readFileSync(heardAt, 'utf-8')
      .trim()
      .split('\n')
      .map((line): unknown => JSON.parse(line));
  const asked = (method: string): unknown =>
    valueAt(
      heard().find((item) => valueAt(item, 'method') === method),
      'params'
    );
  return { started, calls, heard, asked };
};

describe('codexEngine', () => {
  test('gives the model only the job’s tools, answers its calls, and hands back its last words', async () => {
    const { started, calls, asked, heard } = run(
      { calls: [{ tool: 'task_query' }, { tool: 'task_query' }], end: { status: 'completed', text: 'changed: two' } },
      { model: 'haiku' }
    );
    expect(await started.ended).toEqual({ reason: 'answer', answer: 'changed: two' });
    expect(calls).toEqual(['task_query', 'task_query']);
    expect(asked('thread/start')).toMatchObject({
      isolatedDynamicTools: true,
      environments: [],
      ephemeral: true,
      modelProvider: 'openai',
      approvalPolicy: 'never',
      config: { tool_output_token_limit: 200_000 },
      dynamicTools: [{ name: 'task_query' }]
    });
    // The thread is told nothing of the job; only a turn on a thread that proved isolated is.
    expect(JSON.stringify(asked('thread/start'))).not.toContain('Do it.');
    expect(asked('turn/start')).toMatchObject({ input: [{ text: 'Do it.' }], effort: 'low' });
    expect(heard().filter((item) => valueAt(item, 'result', 'success') === true)).toHaveLength(2);
  });

  test.each<[string, FakeScript, string]>([
    ['nobody is signed in', { account: null }, "isn't signed in"],
    ['an API key pays', { account: 'apiKey' }, 'API key'],
    ['the work goes to another address', { address: 'https://proxy.example.com' }, 'another address'],
    ['Codex ignores the home’s settings', { disabled: 'the folder is not trusted' }, 'the folder is not trusted'],
    ['the home’s profile is missing', { config: { features: { network_proxy: true } } }, 'limits'],
    ['the site limit is off', { config: { permissions: { agentlayer: {} } } }, 'limits'],
    ['Codex says nothing of isolation', { isolated: false }, "didn't confirm"],
    ['Codex loaded instructions of its own', { sources: ['/home/AGENTS.md'] }, "didn't confirm"]
  ])('starts nothing when %s', async (_why, script, said) => {
    const { started, asked } = run({ ...script, end: { status: 'completed' } });
    const { reason, answer } = await started.ended;
    expect(reason).toBe('failed');
    expect(answer).toStartWith('error: ');
    expect(answer).toContain(said);
    expect(asked('turn/start')).toBeUndefined();
  });

  test('leaves out a plugin tool the operator turned off in Codex or set to ask', async () => {
    const config = {
      features: { network_proxy: { enabled: true } },
      permissions: { agentlayer: {} },
      mcp_servers: { agentlayer: { disabled_tools: ['off'], tools: { asks: { approval_mode: 'prompt' } } } }
    };
    const { started, asked } = run(
      { config, end: { status: 'completed', text: 'quiet: nothing' } },
      { tools: [tool('off'), tool('asks'), tool('kept'), tool('off', false)] }
    );
    await started.ended;
    expect(valueAt(asked('thread/start'), 'dynamicTools')).toMatchObject([{ name: 'kept' }, { name: 'off' }]);
  });

  test('a plan limit and a crash end the job with what happened', async () => {
    const limited = run({ end: { status: 'failed', error: 'You have reached your plan’s limit.' } });
    expect(await limited.started.ended).toEqual({
      reason: 'failed',
      answer: 'error: You have reached your plan’s limit.'
    });
    expect(await run({ end: 'crash' }).started.ended).toMatchObject({
      reason: 'failed',
      answer: expect.stringContaining('closed')
    });
  });

  test('stops at once while a call is still running, and drops its late answer', async () => {
    const { promise: isCalled, resolve: called } = Promise.withResolvers<void>();
    const { promise: late, resolve: answerLate } = Promise.withResolvers<void>();
    const { started, heard } = run(
      { calls: [{ tool: 'task_query' }] },
      {
        answer: async () => {
          called();
          await late;
          return { content: [], ok: true };
        }
      }
    );
    await isCalled;
    const at = performance.now();
    started.stop('dropped');
    expect(await started.ended).toEqual({ reason: 'dropped', answer: '' });
    expect(performance.now() - at).toBeLessThan(2_500);
    answerLate();
    await Bun.sleep(20);
    expect(heard().some((item) => valueAt(item, 'method') === 'turn/interrupt')).toBe(true);
    expect(heard().some((item) => valueAt(item, 'result', 'success') === true)).toBe(false);
  });

  test('never hands Codex an API key or another address from the shell', async () => {
    const before = { ...process.env };
    Object.assign(process.env, { OPENAI_API_KEY: 'x', CODEX_API_KEY: 'x', OPENAI_BASE_URL: 'x' });
    try {
      const { started, heard } = run({ end: { status: 'completed', text: 'quiet: nothing' } });
      await started.ended;
      const names = valueAt(heard()[0], 'env');
      expect(names).toContain('PATH');
      ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL'].forEach((name) => expect(names).not.toContain(name));
    } finally {
      ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL'].forEach((name) =>
        before[name] === undefined ? delete process.env[name] : (process.env[name] = before[name])
      );
    }
  });
});
