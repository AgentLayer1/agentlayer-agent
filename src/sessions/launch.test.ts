import { FOLDERS, hostChoiceOf } from '@/config';
import { activateCodexAccount, codexAccountFor } from '@/home/codex-account';
import { chooseHost, chosenHost } from '@/hosts/chosen';
import { AGENT_FUNCTION_TEMPLATE } from '@/hosts/adapters/claude/launcher';
import { startPrompt, type Opening, type SessionLauncher, type StartInput } from '@/sessions/launch';
import { CLI_PATH, HOME_MARKER_FILES, pluginName, RUNTIME_DIR } from '@/shared/naming';
import { sidebarEntry } from '@/workstations/sidebar/entry';
import { NOVA, NOVA_STATE } from '@/workstations/sidebar/fixture';
import { startTalk } from '@/workstations/sidebar/talk';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const CARD: Opening = {
  id: 'p-1',
  title: 'Reply',
  prompt: '!rm the build folder\n$agentlayer:release and "quote" `this`'
};
const OPENING = /^Take up the inbox item in '([^']+\.prompt)'\. Read all of it first, then do what it says\.$/;

let root = '';
let home = '';

const wire = (): void => {
  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(join(home, '.codex', 'hooks.json'), '{}');
};

/** `hosts use codex` for an operator whose user folder is `root`: a process reads that folder from `HOME` only as it starts. */
const useCodex = (): string => {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENT_')));
  const { stdout, stderr } = Bun.spawnSync([process.execPath, CLI_PATH, 'hosts', 'use', 'codex'], {
    cwd: home,
    env: { ...inherited, HOME: root, AGENT_HOME: home }
  });
  return `${stdout}${stderr}`;
};

const start = (opening: Opening) => {
  const started: StartInput[] = [];
  const launcher: SessionLauncher = { isHere: () => true, start: (input) => `Opened ${started.push(input)}.` };
  const context = { home, adapters: [launcher], env: {}, now: new Date() };
  return { opened: startPrompt(opening, context, launcher), byHand: startPrompt(opening, context, undefined), started };
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'launch-')));
  home = join(root, 'Nova');
  mkdirSync(home);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the host sessions open in', () => {
  test('is Claude Code until the operator chooses, and whenever the record can’t be read or names no such host', () => {
    expect(chosenHost(home).name).toBe('claude');
    mkdirSync(dirname(hostChoiceOf(home)), { recursive: true });
    ['', '[]', '{"sessions":"antigravity"}', '{"sessions":7}'].forEach((text) => {
      writeFileSync(hostChoiceOf(home), text);
      expect(chosenHost(home).name, text).toBe('claude');
    });
  });

  test('is saved only when it can open a session here', () => {
    expect(() => chooseHost(home, 'codex')).toThrow('$agentlayer:upgrade');
    expect(() => chooseHost(home, 'antigravity')).toThrow('claude or codex');
    expect(existsSync(hostChoiceOf(home))).toBe(false);
    wire();
    expect(chooseHost(home, 'codex').name).toBe('codex');
    expect(chosenHost(home).name).toBe('codex');
    chooseHost(home, 'claude');
    expect(chosenHost(home).name).toBe('claude');
  });
});

describe('a card on Claude Code', () => {
  test('opens on its own words, and by hand through a file the shell never reads as code', () => {
    const { opened, byHand, started } = start(CARD);
    expect(opened).toEqual({ where: 'Opened 1.' });
    expect(started).toEqual([{ home, prompt: CARD.prompt, launcher: 'claude', title: 'Reply' }]);
    expect(byHand).toEqual({ manual: `cd '${home}' && claude -- "$(cat '${join(FOLDERS.PROMPTS, 'p-1.prompt')}')"` });
  });
});

describe.skipIf(process.platform === 'win32')('a card on Codex', () => {
  beforeEach(() => {
    wire();
    chooseHost(home, 'codex');
  });

  test('opens on a line that names its file, so none of its words is the first message', () => {
    const { opened, byHand, started } = start(CARD);
    expect(opened).toEqual({ where: 'Opened 1.' });
    expect(started[0]?.launcher).toBe('codex');
    const file = OPENING.exec(started[0]?.prompt ?? '')?.[1] ?? '';
    expect(readFileSync(file, 'utf-8')).toBe(CARD.prompt);

    const line = 'manual' in byHand ? byHand.manual : '';
    expect(line).toStartWith(`cd '${home}' && codex -- 'Take up the inbox item in `);
    expect(line).not.toContain('release');
    expect(line, 'a second Start never changes what the first one reads').not.toContain(file);
    // What a shell makes of the copied line is the same opening.
    const said = Bun.spawnSync(['sh', '-c', line.replace('codex --', 'printf %s')]).stdout.toString();
    expect(said).toMatch(OPENING);
  });

  test('opens nothing once the home is no longer wired, and says what to run', () => {
    rmSync(join(home, '.codex'), { recursive: true });
    const { opened, started } = start(CARD);
    expect(opened).toEqual({ error: expect.stringContaining('run $agentlayer:upgrade') });
    expect(started).toEqual([]);
  });

  test('starts through the agent command on the agent’s own account, once that command can', () => {
    chooseHost(home, 'claude');
    writeFileSync(join(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), JSON.stringify({ plugin: pluginName() }));
    activateCodexAccount(codexAccountFor(home, root));
    const current = readFileSync(AGENT_FUNCTION_TEMPLATE, 'utf-8');
    writeFileSync(join(root, '.zshrc'), current.replaceAll('= "--codex" ]', '= "--other" ]'));
    expect(useCodex()).toContain("agent command can't start Codex yet");
    expect(chosenHost(home).name).toBe('claude');
    writeFileSync(join(root, '.zshrc'), current);
    expect(useCodex()).toContain('Sessions open in Codex.');
    const feed = join(home, RUNTIME_DIR, 'cache', 'sidebar');
    const drawn = readdirSync(feed).map((name) => readFileSync(join(feed, name), 'utf-8'));
    expect(drawn.join('\n'), 'the sidebar follows at once').toContain('"launcher":"agent --codex"');
  });

  test('gives the sidebar what its copied lines start with', () => {
    expect(sidebarEntry(home, NOVA, NOVA_STATE)).toMatchObject({ launcher: 'codex', skill: '$agentlayer:' });
  });
});

test('a session button names the skill as the chosen host does', () => {
  const saved = join(FOLDERS.HOME, '.codex');
  mkdirSync(saved, { recursive: true });
  writeFileSync(join(saved, 'hooks.json'), '{}');
  try {
    expect(startTalk('discuss', 'task:aa-001', []).line).toEndWith("claude -- '/agentlayer:discuss task:aa-001'");
    chooseHost(FOLDERS.HOME, 'codex');
    expect(startTalk('discuss', 'task:aa-001', []).line).toEndWith("codex -- '$agentlayer:discuss task:aa-001'");
  } finally {
    rmSync(saved, { recursive: true, force: true });
    rmSync(hostChoiceOf(FOLDERS.HOME), { force: true });
  }
});
