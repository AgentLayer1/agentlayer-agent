import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { ASK_OPERATOR_FLAG, WIRING_WRITE_FLAG } from '@/hooks/policy';
import { HOME_MARKER_FILES, PLUGIN_SOURCE_ROOT, RUNTIME_DIR, pluginName } from '@/shared/naming';

const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'ask-operator-')));
afterAll(() => rmSync(HOME, { recursive: true, force: true }));
mkdirSync(join(HOME, RUNTIME_DIR), { recursive: true });
mkdirSync(join(HOME, '.claude'));
writeFileSync(join(HOME, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
writeFileSync(
  join(HOME, '.claude', 'settings.json'),
  JSON.stringify({
    permissions: {
      ask: ['mcp__plugin_agentlayer_agent__task_*'],
      deny: ['mcp__plugin_agentlayer_agent__task_scan', 'mcp__plugin_agentlayer_agent__compile_*']
    }
  })
);

interface Message {
  id?: number | string;
  method?: string;
  params?: { message?: string };
  result?: { isError?: boolean; content?: { text?: string }[] };
}

/** One tool call through the real server, as a client that answers every question with `action`. */
const call = async (
  name: string,
  args: Record<string, unknown>,
  { action, flags = [ASK_OPERATOR_FLAG] }: { action?: string; flags?: string[] } = {}
): Promise<{ questions: string[]; text: string; isError: boolean }> => {
  const proc = Bun.spawn([process.execPath, resolve(PLUGIN_SOURCE_ROOT, 'src', 'server.ts'), WIRING_WRITE_FLAG, ...flags], {
    cwd: HOME,
    env: { PATH: dirname(process.execPath), HOME: join(HOME, 'user'), AGENT_HOME: HOME, PLAYWRIGHT_BROWSERS_PATH: '0' },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'ignore'
  });
  const send = (message: Record<string, unknown>): void => {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };
  const questions: string[] = [];
  const capabilities = action ? { elicitation: {} } : {};
  send({
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities, clientInfo: { name: 'acme-client', version: '1.0.0' } }
  });
  try {
    const reader = proc.stdout.getReader();
    let buffer = '';
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      const lines = `${buffer}${new TextDecoder().decode(chunk.value)}`.split('\n');
      buffer = lines.pop() ?? '';
      for (const message of lines.filter(Boolean).map((line) => JSON.parse(line) as Message)) {
        if (message.id === 1 && message.result) {
          send({ method: 'notifications/initialized' });
          send({ id: 2, method: 'tools/call', params: { name, arguments: args } });
        } else if (message.method === 'elicitation/create') {
          questions.push(message.params?.message ?? '');
          send({ id: message.id, result: { action, ...(action === 'accept' ? { content: {} } : {}) } });
        } else if (message.id === 2 && message.result) {
          return { questions, text: message.result.content?.[0]?.text ?? '', isError: message.result.isError === true };
        }
      }
    }
    throw new Error('the server closed its output');
  } finally {
    proc.kill();
  }
};

const write = (file: string) => ({ path: `.claude/rules/${file}`, content: '# Acme\n' });
const landed = (file: string): boolean => existsSync(join(HOME, '.claude', 'rules', file));

test('a write to the wiring waits for the operator, who sees what it would write, and lands only on a yes', async () => {
  const refused = await call('wiring_write', write('no.md'), { action: 'decline' });
  expect(refused.questions).toEqual(['Let the agent run wiring_write?\npath: .claude/rules/no.md\ncontent: # Acme\n']);
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain("didn't run");
  expect(landed('no.md')).toBe(false);

  const accepted = await call('wiring_write', write('yes.md'), { action: 'accept' });
  expect(accepted.isError).toBe(false);
  expect(landed('yes.md')).toBe(true);
}, 30_000);

test("a client that can't ask runs nothing", async () => {
  expect(await call('wiring_write', write('mute.md'))).toMatchObject({ questions: [], isError: true });
  expect(landed('mute.md')).toBe(false);
}, 30_000);

test('a tool the home denies never runs, by name or by pattern, and the operator isn’t asked', async () => {
  for (const name of ['task_scan', 'compile_status']) {
    const { questions, text, isError } = await call(name, {}, { action: 'accept' });
    expect({ questions, isError }, name).toEqual({ questions: [], isError: true });
    expect(text, name).toContain('denied in this home');
  }
}, 30_000);

test('asks about what the home asks about, patterns included, and about nothing else', async () => {
  expect((await call('task_query', {}, { action: 'decline' })).questions).toHaveLength(1);
  expect((await call('ping', {}, { action: 'decline' })).questions).toEqual([]);
  expect((await call('task_query', {}, { action: 'decline', flags: [] })).questions, 'a host that asks for itself').toEqual([]);
}, 30_000);
