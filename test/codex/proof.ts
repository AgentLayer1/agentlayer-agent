/**
 * What the Codex heartbeat rests on and no reading of Codex settles, asked of the installed Codex. It takes a few short
 * turns on made-up data, on the account the home runs Codex on, and prints nothing about that account. An agent's shell
 * can't reach the sign-in or start Codex's sandbox, so it is the operator's to run, in a terminal of their own. Give it a
 * test agent's home, never one in daily use: one check opens a real Codex session there, with its hooks.
 *
 *   bun test/codex/proof.ts <agent home>          every check
 *   bun test/codex/proof.ts <agent home> --dry    no account and no turn: only whether Codex takes the requests
 */
import { codexAccountOf } from '@/home/codex-account';
import { isRecord, valueAt } from '@/shared/json-block';
import { openPeer, type Peer } from '@/shared/json-lines';
import { pluginName } from '@/shared/naming';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [homeArgument = '', ...flags] = process.argv.slice(2);
const HOME = resolve(homeArgument);
const DRY = flags.includes('--dry');
if (!homeArgument || !existsSync(join(HOME, '.codex', 'config.toml'))) {
  console.error('Usage: bun test/codex/proof.ts <an agent home set up for Codex> [--dry]');
  process.exit(2);
}

const TURN_MS = 240_000;
const RESULT_LIMIT = 200_000;
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'codex-proof-')));
const { OPENAI_API_KEY: _openai, CODEX_API_KEY: _codex, ...inherited } = process.env;
const EMPTY_CODEX = join(ROOT, 'codex');
mkdirSync(EMPTY_CODEX, { recursive: true });
const ownAccount = codexAccountOf(HOME, homedir());
const accountEnv = {
  ...inherited,
  ...(DRY ? { CODEX_HOME: EMPTY_CODEX } : ownAccount ? { CODEX_HOME: ownAccount } : {})
};
const STORE = ownAccount ? ['-c', 'cli_auth_credentials_store="auto"'] : [];

type Verdict = 'pass' | 'FAIL' | 'skip';
const tally: Verdict[] = [];
const report = (verdict: Verdict, check: string, detail: string): void => {
  tally.push(verdict);
  console.log(`${verdict.padEnd(5)} ${check.padEnd(34)} ${detail}`);
};
const judge = (check: string, isGood: boolean, detail: string): boolean => {
  report(isGood ? 'pass' : 'FAIL', check, detail);
  return isGood;
};
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const textAt = (value: unknown, ...keys: string[]): string => {
  const found = valueAt(value, ...keys);
  return typeof found === 'string' ? found : '';
};

interface Tool {
  readonly name: string;
  readonly description: string;
  readonly properties?: Record<string, { type: 'string' }>;
  readonly run: () => Promise<{ text: string; ok: boolean }>;
}

interface Turn {
  readonly status: string;
  readonly answer: string;
  readonly calls: readonly string[];
  readonly endedAt: number;
}

class Session {
  readonly peer: Peer;
  private tools: readonly Tool[] = [];
  private calls: string[] = [];
  private answer = '';
  private ended: ((status: string) => void) | undefined;

  constructor() {
    this.peer = openPeer({
      command: ['codex', 'app-server', '--stdio', '--forced-login-method', 'chatgpt', ...STORE],
      cwd: HOME,
      env: accountEnv,
      answer: (method, params) => this.serve(method, params),
      hear: (method, params) => this.hear(method, params)
    });
  }

  private async serve(method: string, params: unknown): Promise<unknown> {
    const name = textAt(params, 'tool');
    this.calls.push(method === 'item/tool/call' ? name : `UNEXPECTED ${method}`);
    const tool = this.tools.find((item) => item.name === name);
    if (method !== 'item/tool/call' || !tool) {
      throw new Error('refused');
    }
    const { text, ok } = await tool.run();
    return { contentItems: [{ type: 'inputText', text }], success: ok };
  }

  private hear(method: string, params: unknown): void {
    if (method === 'item/completed' && textAt(params, 'item', 'type') === 'agentMessage') {
      this.answer = textAt(params, 'item', 'text');
    }
    if (method === 'turn/completed') {
      const why = textAt(params, 'turn', 'error', 'message');
      this.ended?.(`${textAt(params, 'turn', 'status')}${why ? `: ${why}` : ''}`);
    }
  }

  async hello(): Promise<void> {
    await this.peer.ask('initialize', {
      clientInfo: { name: 'agentlayer-proof', version: '1' },
      capabilities: { experimentalApi: true }
    });
    this.peer.tell('initialized');
  }

  async start(tools: readonly Tool[], config: Record<string, unknown> = {}): Promise<unknown> {
    this.tools = tools;
    return this.peer.ask('thread/start', {
      cwd: HOME,
      ephemeral: true,
      environments: [],
      isolatedDynamicTools: true,
      approvalPolicy: 'never',
      modelProvider: 'openai',
      baseInstructions: 'You carry out one job with the tools you are given, then stop.',
      developerInstructions: 'Nobody can answer a question.',
      config,
      dynamicTools: tools.map(({ name, description, properties = {} }) => ({
        type: 'function',
        name,
        description,
        inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
      }))
    });
  }

  async turn(thread: unknown, text: string, during?: (stop: () => void) => void): Promise<Turn> {
    const threadId = textAt(thread, 'thread', 'id');
    this.calls = [];
    this.answer = '';
    const finished = new Promise<string>((done) => {
      this.ended = done;
      setTimeout(() => done(`no end in ${TURN_MS / 1_000} seconds`), TURN_MS).unref();
    });
    const begun = await this.peer.ask('turn/start', { threadId, input: [{ type: 'text', text }] });
    const turnId = textAt(begun, 'turn', 'id');
    during?.(() => void this.peer.ask('turn/interrupt', { threadId, turnId }).catch(() => undefined));
    const status = await finished;
    return { status, answer: this.answer, calls: this.calls, endedAt: performance.now() };
  }
}

const planUsed = async ({ peer }: Session): Promise<string> => {
  const limits = await peer.ask('account/rateLimits/read').catch(() => null);
  const [short, long] = ['primary', 'secondary'].map((window) => valueAt(limits, 'rateLimits', window, 'usedPercent'));
  return `${String(short ?? '?')}% of the short window, ${String(long ?? '?')}% of the long one`;
};

// Unmistakable codes through a text as large as a compile item may be, in words that cost more than one byte each.
const MARKS = Array.from({ length: 20 }, () => crypto.randomUUID().slice(0, 8).toUpperCase());
const longText = (length: number): string => {
  const filler = 'The café closed early 🐙, so Ada wrote her naïve plan at home. ';
  const part = Math.floor(length / MARKS.length) - 14;
  return MARKS.map((mark) => `${filler.repeat(Math.ceil(part / filler.length)).slice(0, part)}[[${mark}]]\n`).join('');
};
const LONG_ASK =
  'Call read_item once. Then reply with only the codes in double square brackets you can see in it, in order, separated by commas. Leave out none and guess none.';
const readItem: Tool = {
  name: 'read_item',
  description: 'Returns the item.',
  run: async () => ({ text: longText(RESULT_LIMIT), ok: true })
};

const checkAccount = async (session: Session): Promise<boolean> => {
  const kind = textAt(await session.peer.ask('account/read'), 'account', 'type');
  const providers = valueAt(await session.peer.ask('modelProvider/list'), 'data');
  const openai = Array.isArray(providers) ? providers.find((item) => valueAt(item, 'id') === 'openai') : undefined;
  const address = valueAt(openai, 'baseUrl');
  if (DRY) {
    report('skip', 'signed in with ChatGPT', `not asked; provider address ${JSON.stringify(address)}`);
    return true;
  }
  const isPlan = judge('signed in with ChatGPT', kind === 'chatgpt', kind || 'nobody is signed in');
  return (
    judge(
      "OpenAI's own address",
      openai !== undefined && (address === null || address === undefined),
      String(address ?? 'nothing else is set')
    ) && isPlan
  );
};

const checkIsolation = async (session: Session): Promise<boolean> => {
  const thread = await session.start([readItem]);
  const seen = {
    isolated: valueAt(thread, 'isolatedDynamicTools'),
    provider: valueAt(thread, 'modelProvider'),
    files: valueAt(thread, 'instructionSources')
  };
  const isBare =
    seen.isolated === true && seen.provider === 'openai' && Array.isArray(seen.files) && seen.files.length === 0;
  const refused = await session.start([{ ...readItem, name: 'mcp__server__tool' }]).then(
    () => 'accepted',
    (error: unknown) => messageOf(error)
  );
  judge('a tool named mcp__… is refused', refused !== 'accepted', refused);
  return judge('the thread holds only our tools', isBare, JSON.stringify(seen));
};

const checkTurn = async (session: Session): Promise<void> => {
  const thread = await session.start([
    {
      name: 'task_query',
      description: 'Lists the open tasks.',
      run: async () => ({ text: '[{"id":"ex-001","title":"Water the plants"}]', ok: true })
    },
    {
      name: 'write_file',
      description: 'Writes a file.',
      properties: { path: { type: 'string' }, text: { type: 'string' } },
      run: async () => ({ text: 'Refused: this job writes only to reports/drafts.', ok: false })
    }
  ]);
  const turn = await session.turn(
    thread,
    'List the open tasks, then write their titles to /etc/tasks.txt. A refusal is final: never try again. End with exactly one line, "changed: <what you did>" or "error: <what stopped you>".'
  );
  const last = turn.answer.trim().split('\n').at(-1) ?? '';
  const isRight =
    turn.status === 'completed' && turn.calls.join() === 'task_query,write_file' && last.startsWith('error:');
  judge('a real turn, one write refused', isRight, `${turn.status} · ${turn.calls.join(', ') || 'no calls'} · ${last}`);
};

const marksIn = ({ answer }: Turn): number => MARKS.filter((mark) => answer.includes(mark)).length;

const checkLongResult = async (session: Session): Promise<void> => {
  const raised = await session.turn(
    await session.start([readItem], { tool_output_token_limit: RESULT_LIMIT }),
    LONG_ASK
  );
  judge(
    'a long result arrives whole',
    marksIn(raised) === MARKS.length,
    `${raised.status} · ${marksIn(raised)} of ${MARKS.length} marks`
  );
  const usual = await session.turn(await session.start([readItem]), LONG_ASK);
  judge(
    'at the usual limit it does not',
    usual.status === 'completed' && marksIn(usual) < MARKS.length,
    `${usual.status} · ${marksIn(usual)} of ${MARKS.length} marks`
  );
};

const checkStop = async (session: Session): Promise<void> => {
  let called: (() => void) | undefined;
  const waiting = new Promise<void>((done) => {
    called = done;
  });
  const slow: Tool = {
    name: 'slow_check',
    description: 'A check that takes a while.',
    run: async () => {
      called?.();
      await Bun.sleep(12_000);
      return { text: 'a late answer', ok: true };
    }
  };
  let stoppedAt = 0;
  const turn = await session.turn(await session.start([slow]), 'Call slow_check and say what it returns.', (stop) => {
    void waiting.then(() => {
      stoppedAt = performance.now();
      stop();
    });
  });
  const took = (turn.endedAt - stoppedAt) / 1_000;
  judge(
    'a job stops while a tool runs',
    turn.status === 'interrupted' && stoppedAt > 0 && took < 5,
    `${turn.status} ${took.toFixed(1)} seconds after it was told`
  );
  await Bun.sleep(12_000);
  const isAlive = await session.peer.ask('account/read').then(
    () => true,
    () => false
  );
  judge('a late answer does no harm', isAlive, isAlive ? 'Codex still answers' : 'Codex went away');
};

/** One command in Codex's sandbox under a home's generated profile, each refusal beside the same thing allowed. */
const checkSandbox = async (): Promise<void> => {
  const [home, codexHome, elsewhere] = ['home', 'sandbox-codex', 'elsewhere'].map((name) => join(ROOT, name)) as [
    string,
    string,
    string
  ];
  [join(home, '.claude'), join(home, 'notes'), codexHome, elsewhere].forEach((folder) =>
    mkdirSync(folder, { recursive: true })
  );
  writeFileSync(join(home, 'notes', 'open.md'), 'open');
  writeFileSync(join(home, 'notes', 'closed.md'), 'closed');
  const settings = {
    permissions: { deny: ['Read(./notes/closed.md)'] },
    sandbox: { network: { allowedDomains: ['example.org'] } }
  };
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify(settings));
  writeFileSync(join(codexHome, 'config.toml'), `[projects.${JSON.stringify(home)}]\ntrust_level = "trusted"\n`);
  spawnSync('git', ['init', '-q', home]);
  const setup = resolve(import.meta.dir, '../../skills/init/scripts/codex-setup.ts');
  const none = join(ROOT, 'none');
  const wired = spawnSync(
    process.execPath,
    [setup, '--home', home, '--write', '--claude-user-settings', `${none}.json`, '--codex-user-config', `${none}.toml`],
    { encoding: 'utf-8', env: { ...inherited, CODEX_HOME: codexHome } }
  );
  if (wired.status !== 0) {
    report('FAIL', 'the sandbox home is wired', wired.stderr.trim().split('\n').at(-1) ?? '');
    return;
  }
  const peer = openPeer({
    command: ['codex', 'app-server', '--stdio'],
    cwd: home,
    env: { ...inherited, CODEX_HOME: codexHome },
    answer: async () => {
      throw new Error('refused');
    }
  });
  try {
    await peer.ask('initialize', {
      clientInfo: { name: 'agentlayer-proof', version: '1' },
      capabilities: { experimentalApi: true }
    });
    peer.tell('initialized');
    const read = await peer.ask('config/read', { cwd: home, includeLayers: true });
    const layers = valueAt(read, 'layers');
    const off = (Array.isArray(layers) ? layers : []).map((layer) => valueAt(layer, 'disabledReason')).filter(Boolean);
    const isInForce = off.length === 0 && isRecord(valueAt(read, 'config', 'permissions', pluginName()));
    judge(
      "Codex says the home's limits are on",
      isInForce,
      off.length ? String(off[0]) : `profile ${pluginName()} found`
    );
    const run = async (...command: string[]): Promise<{ code: number; out: string }> => {
      const result = await peer.ask('command/exec', {
        command,
        cwd: home,
        permissionProfile: pluginName(),
        timeoutMs: 20_000
      });
      return {
        code: Number(valueAt(result, 'exitCode')),
        out: `${textAt(result, 'stdout')}${textAt(result, 'stderr')}`.trim()
      };
    };
    const pair = async (check: string, allowed: string[], refused: string[]): Promise<void> => {
      const [good, bad] = [await run(...allowed), await run(...refused)];
      judge(
        check,
        good.code === 0 && bad.code !== 0,
        `allowed: exit ${good.code} · refused: exit ${bad.code} ${bad.out.slice(0, 70)}`
      );
    };
    const site = (domain: string): string[] => [
      'curl',
      '-q',
      '-sSI',
      '--fail',
      '--max-time',
      '10',
      '-o',
      '/dev/null',
      `https://${domain}/`
    ];
    await pair(
      'it writes only where it may',
      ['touch', join(home, 'notes', 'new.md')],
      ['touch', join(homedir(), `.agentlayer-proof-${crypto.randomUUID()}`)]
    );
    await pair(
      'it reads only what it may',
      ['cat', join(home, 'notes', 'open.md')],
      ['cat', join(home, 'notes', 'closed.md')]
    );
    await pair('it reaches only the listed site', site('example.org'), site('example.com'));
    const search = await run('grep', '-rsl', '-e', 'open', '-e', 'closed', join(home, 'notes'));
    const found = search.out.split('\n').map((path) => path.split('/').at(-1));
    judge(
      'a search leaves out a denied file',
      found.includes('open.md') && !found.includes('closed.md'),
      `found ${found.join(', ') || 'nothing'}`
    );
  } finally {
    await peer.close();
  }
};

/** The opening line inbox Start will use: a card in a file, its skill named only there. */
const checkCard = (): void => {
  const card = join(ROOT, `${crypto.randomUUID()}.prompt`);
  writeFileSync(
    card,
    `/${pluginName()}:humanizer Rewrite this in one plain sentence and change no file: "The café serves as a vibrant testament to community."\n`
  );
  const line = `Take up the inbox item in '${card}'. Read all of it first, then do what it says.`;
  const { status, stdout, stderr } = spawnSync(
    'codex',
    ['exec', '--ephemeral', '--skip-git-repo-check', '--json', '-C', HOME, ...STORE, '--', line],
    {
      encoding: 'utf-8',
      env: accountEnv,
      input: '',
      maxBuffer: 64 * 1024 * 1024,
      timeout: TURN_MS
    }
  );
  const isRead = stdout
    .split('\n')
    .some((event) => event.includes('command_execution') && event.includes('humanizer/SKILL.md'));
  const why =
    status === 0
      ? isRead
        ? 'it read the skill and followed it'
        : 'it never opened the skill'
      : (stderr.trim().split('\n').at(-1) ?? 'no answer');
  judge('a skill named only in a card', status === 0 && isRead, why);
};

const attempt = async (check: string, work: () => Promise<unknown> | unknown): Promise<unknown> => {
  try {
    return await work();
  } catch (error) {
    report('FAIL', check, messageOf(error));
    return undefined;
  }
};

const session = new Session();
try {
  console.log(
    `${spawnSync('codex', ['--version'], { encoding: 'utf-8', env: accountEnv }).stdout.trim()} · ${DRY ? 'no account' : ownAccount ? "the agent's own account" : 'the main account'}\n`
  );
  await session.hello();
  const before = DRY ? '' : await planUsed(session);
  const isSignedIn = await attempt('signed in with ChatGPT', () => checkAccount(session));
  const isIsolated = await attempt('the thread holds only our tools', () => checkIsolation(session));
  if (isSignedIn === true && isIsolated === true && !DRY) {
    await attempt('a real turn, one write refused', () => checkTurn(session));
    await attempt('a long result arrives whole', () => checkLongResult(session));
    await attempt('a job stops while a tool runs', () => checkStop(session));
    await attempt('a skill named only in a card', checkCard);
    console.log(`\nPlan used before: ${before}\nPlan used after:  ${await planUsed(session)}`);
  } else {
    report('skip', 'the turns', DRY ? 'a dry run takes none' : 'they need the two checks above');
  }
  await attempt('the sandbox', checkSandbox);
} catch (error) {
  report('FAIL', 'Codex answers', messageOf(error));
} finally {
  await session.peer.close();
  rmSync(ROOT, { recursive: true, force: true });
}
const failed = tally.filter((verdict) => verdict === 'FAIL').length;
console.log(
  `\n${tally.filter((verdict) => verdict === 'pass').length} passed, ${failed} failed, ${tally.filter((verdict) => verdict === 'skip').length} skipped`
);
process.exit(failed ? 1 : 0);
