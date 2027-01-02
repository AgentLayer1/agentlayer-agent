import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { ASK_OPERATOR_FLAG, SETUP_ANSWERS_FLAG, WIRING_WRITE_FLAG } from '@/hooks/policy';
import { HOME_MARKER_FILES, PLUGIN_SOURCE_ROOT, RUNTIME_DIR, pluginName } from '@/shared/naming';

const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'ask-operator-')));
afterAll(() => rmSync(HOME, { recursive: true, force: true }));
mkdirSync(join(HOME, RUNTIME_DIR), { recursive: true });
mkdirSync(join(HOME, '.claude'));
writeFileSync(join(HOME, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
const SETTINGS = join(HOME, '.claude', 'settings.json');
const PERMISSIONS = {
  ask: ['mcp__plugin_agentlayer_agent__task_*'],
  deny: ['mcp__plugin_agentlayer_agent__task_scan', 'mcp__plugin_agentlayer_agent__compile_*']
};
const reset = (): void => writeFileSync(SETTINGS, JSON.stringify({ permissions: PERMISSIONS }));
reset();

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
  expect(refused.questions).toEqual(['Let the agent change its own settings?\npath: .claude/rules/no.md\ncontent: # Acme\n']);
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain("didn't run");
  expect(landed('no.md')).toBe(false);

  const accepted = await call('wiring_write', write('yes.md'), { action: 'accept' });
  expect(accepted.isError).toBe(false);
  expect(landed('yes.md')).toBe(true);
}, 30_000);

test('the setup answers are asked about in plain words, the folder the agent may change included', async () => {
  const args = { agent_name: 'Nova', home_timezone: 'Asia/Kuala_Lumpur', code_path: '/Users/ada/acme', writable_folder: '/Users/ada' };
  const { questions } = await call('setup_answers', args, { action: 'decline', flags: [ASK_OPERATOR_FLAG, SETUP_ANSWERS_FLAG] });
  expect(questions).toEqual([
    [
      'Save your setup answers in the agent’s settings?',
      'Agent’s name: Nova',
      'Home time zone: Asia/Kuala_Lumpur',
      'Your main code folder: /Users/ada/acme',
      'Folder the agent may change files in: /Users/ada'
    ].join('\n')
  ]);
}, 30_000);

test('a change to the settings is asked about by what it takes out and puts in, however long the file', async () => {
  const [denied, pattern] = PERMISSIONS.deny;
  const padding = Array.from({ length: 200 }, (_, index) => `Bash(acme ${index})`);
  writeFileSync(SETTINGS, JSON.stringify({ permissions: { ...PERMISSIONS, allow: padding } }));
  const content = JSON.stringify({ permissions: { ...PERMISSIONS, allow: [...padding, denied], deny: [pattern] } }, null, 2);
  const { questions } = await call('wiring_write', { path: '.claude/settings.json', content }, { action: 'decline' });
  reset();
  expect(questions).toEqual([
    [
      'Let the agent change its own settings?',
      'path: .claude/settings.json',
      `- permissions.deny[]: "${denied}"`,
      `+ permissions.allow[]: "${denied}"`
    ].join('\n')
  ]);
}, 30_000);

test('a rule switched off by its shape alone is shown', async () => {
  const [denied, pattern] = PERMISSIONS.deny;
  const shapes = [
    { permissions: { ...PERMISSIONS, deny: [[denied, pattern]] } },
    { permissions: { ask: PERMISSIONS.ask }, 'permissions.deny': PERMISSIONS.deny }
  ];
  for (const shape of shapes) {
    const args = { path: '.claude/settings.json', content: JSON.stringify(shape) };
    expect((await call('wiring_write', args, { action: 'decline' })).questions[0]).toContain(`- permissions.deny[]: "${denied}"`);
  }
  writeFileSync(SETTINGS, JSON.stringify({ permissions: { deny: [denied] } }));
  const args = { path: '.claude/settings.json', content: JSON.stringify({ permissions: { deny: denied } }) };
  const { questions } = await call('wiring_write', args, { action: 'decline' });
  reset();
  expect(questions[0]).toContain(`- permissions.deny[]: "${denied}"\n+ permissions.deny: "${denied}"`);
}, 30_000);

test('a wiring file that is not settings is shown whole', async () => {
  const content = `${'# Acme\n'.repeat(200)}the last line`;
  const { questions } = await call('wiring_write', { path: '.claude/rules/long.md', content }, { action: 'decline' });
  expect(questions[0]).toEndWith('the last line');
}, 30_000);

test("settings that don't parse stop every tool but the one that says so and the one that repairs them", async () => {
  writeFileSync(SETTINGS, '{ "permissions": {}, }');
  expect((await call('ping', {})).isError).toBe(false);
  expect(await call('task_query', {}, { action: 'accept' })).toMatchObject({ questions: [], isError: true });
  const repair = { path: '.claude/settings.json', content: JSON.stringify({ permissions: PERMISSIONS }) };
  const repaired = await call('wiring_write', repair, { action: 'accept' });
  expect(repaired).toMatchObject({ questions: [expect.stringContaining('task_scan')], isError: false });
  expect((await call('task_scan', {}, { action: 'accept' })).text).toContain('denied in this home');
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
