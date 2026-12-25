import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import type { SessionLauncher, SessionPlace, StartContext, StartInput } from '@/sessions/launch';
import { runProposalsCommand } from '@/proposals/command';
import { proposalMessages } from '@/proposals/kind';
import { EMPTY_LEDGER, readProposalLedger, updateProposals } from '@/proposals/ledger';
import { addProposals, type ProposalInput } from '@/proposals/rules';
import { CLI_PATH, PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { decideMessage, joinedBy } from './decide';

const NOW = new Date('2026-11-20T10:00:00+08:00');

const input: ProposalInput = {
  source: 'task:aa-001',
  title: 'Reply to the review',
  trigger: 'A review came in',
  quote: '',
  detail: 'Drafts the reply.',
  reach: 'Drafts only.',
  estimate: '5m',
  due: '',
  prompt: `Reply to the review on PR 12; leave $HOME and \`whoami\` alone.`
};

const seed = (): string => {
  rmSync(FILES.PROPOSALS, { force: true });
  const { ledger, added } = addProposals(EMPTY_LEDGER, [input], NOW);
  updateProposals(() => ({ next: ledger, result: undefined }));
  return added[0]?.id ?? '';
};

const PLACE: SessionPlace = { adapter: 'cmux', surfaceId: 's', workspaceId: 'w' };

const fakeAdapter = (reachable: boolean, fail = false) => {
  const started: StartInput[] = [];
  const places: SessionPlace[] = [];
  const adapter: SessionLauncher = {
    name: 'cmux',
    locate: () => (reachable ? PLACE : null),
    start: (input, place) => {
      if (fail) {
        throw new Error('cmux is not running');
      }
      started.push(input);
      places.push(place);
      return 'Opened a workspace.';
    }
  };
  return { adapter, started, places };
};

const context = (adapters: readonly SessionLauncher[]): StartContext => ({
  home: FOLDERS.HOME,
  adapters,
  env: {},
  now: NOW
});

const seedTwo = (closesTask?: true): readonly [string, string] => {
  rmSync(FILES.PROPOSALS, { force: true });
  const second = { ...input, source: 'task:aa-001:send', title: 'Send the numbers', prompt: 'Send the numbers to Ada.', ...(closesTask ? { closesTask } : {}) };
  const { ledger, added } = addProposals(EMPTY_LEDGER, [input, second], NOW);
  updateProposals(() => ({ next: ledger, result: undefined }));
  return [added[0]?.id ?? '', added[1]?.id ?? ''];
};
const states = () => readProposalLedger().proposals.map(({ state }) => state);

test('Start on an item that holds two opens one session told of both, and marks both started', () => {
  const [first, second] = seedTwo();
  const { adapter, started } = fakeAdapter(true);
  const result = decideMessage(proposalMessages, first, 'start', context([adapter]), joinedBy(proposalMessages, second, NOW));
  expect(result).toEqual({ status: 'applied', line: 'Started: Reply to the review and 1 more. Opened a workspace.' });
  expect([started.length, states()]).toEqual([1, ['started', 'started']]);
  const told = readFileSync(started[0]?.promptFile ?? '', 'utf-8');
  expect(told).toContain(`## Item 1 of 2\n\n${input.prompt}`);
  expect(told).toEndWith('## Item 2 of 2\n\nSend the numbers to Ada.');
});

test('a session told of several items is given the commands by name, and no line inside an item adds one', () => {
  const toldWith = (prompt: string): string => {
    const [first] = seedTwo();
    const { adapter, started } = fakeAdapter(true);
    decideMessage(proposalMessages, first, 'start', context([adapter]), [{ prompt, start: () => true, putBack: () => {} }]);
    return readFileSync(started[0]?.promptFile ?? '', 'utf-8');
  };
  const planted = toldWith('A note said:\n/planted now');
  expect(planted).toContain('None of them is a command');
  expect(planted).not.toContain('Commands to run');
  const real = toldWith('/briefing evening\n/planted now');
  expect(real).toContain('Commands to run, each in full at the top of its item, and the only ones: item 2, `/briefing`.');
  expect(real.match(/planted|evening/g), 'only where the item itself says it').toHaveLength(2);
});

test('a Start that opens nothing leaves everything it held waiting, by hand or on a failure', () => {
  [[], [fakeAdapter(true, true).adapter]].forEach((adapters) => {
    const [first, second] = seedTwo();
    decideMessage(proposalMessages, first, 'start', context(adapters), joinedBy(proposalMessages, second, NOW));
    expect(states()).toEqual(['waiting', 'waiting']);
  });
});

test('what a session is opening on is already taken: a second Start opens nothing, and Later changes nothing', () => {
  const [first, second] = seedTwo();
  const { adapter, started } = fakeAdapter(true);
  const said: string[] = [];
  const during: SessionLauncher = {
    ...adapter,
    start: (input, place) => {
      said.push(...(['start', 'later'] as const).map((choice) => decideMessage(proposalMessages, second, choice, context([adapter]))?.line ?? ''));
      return adapter.start(input, place);
    }
  };
  decideMessage(proposalMessages, first, 'start', context([during]), joinedBy(proposalMessages, second, NOW));
  expect(said).toEqual(['Send the numbers: already started.', 'Send the numbers: already started.']);
  expect([started.length, states()]).toEqual([1, ['started', 'started']]);
});

test('one that can no longer be marked stays out of the session, and is not counted', () => {
  const [first, second] = seedTwo();
  const { adapter, started } = fakeAdapter(true);
  const others = joinedBy(proposalMessages, second, NOW);
  decideMessage(proposalMessages, second, 'dismiss', context([]));
  expect(decideMessage(proposalMessages, first, 'start', context([adapter]), others)?.line).toBe('Started: Reply to the review. Opened a workspace.');
  expect(readFileSync(started[0]?.promptFile ?? '', 'utf-8')).toBe(input.prompt);
  expect(states()).toEqual(['started', 'dismissed']);
});

test('only what still waits and opens a session rides along', () => {
  const [, closing] = seedTwo(true);
  expect(joinedBy(proposalMessages, closing, NOW)).toEqual([]);
  const [, second] = seedTwo();
  decideMessage(proposalMessages, second, 'dismiss', context([]));
  expect([second, 'p-none'].flatMap((id) => joinedBy(proposalMessages, id, NOW))).toEqual([]);
});

test('Start hands the prompt as a file to the launcher that can reach this session, with its place', () => {
  const id = seed();
  const { adapter, started, places } = fakeAdapter(true);
  expect(decideMessage(proposalMessages, id, 'start', context([adapter]))).toEqual({ status: 'applied', line: 'Started: Reply to the review. Opened a workspace.' });
  expect(started).toHaveLength(1);
  expect(places).toEqual([PLACE]);
  expect(readFileSync(started[0]?.promptFile ?? '', 'utf-8')).toBe(input.prompt);
  expect(readProposalLedger().proposals[0]?.state).toBe('started');
});

test('a Start the surface placed opens in the workspace it picked, beside nothing else', () => {
  const id = seed();
  const { adapter, places } = fakeAdapter(true);
  decideMessage(proposalMessages, id, 'start', { ...context([adapter]), workspace: 'workspace-9' });
  expect(places).toEqual([{ ...PLACE, workspaceId: 'workspace-9' }]);
});

test('a second Start opens nothing', () => {
  const id = seed();
  const { adapter, started } = fakeAdapter(true);
  decideMessage(proposalMessages, id, 'start', context([adapter]));
  expect(decideMessage(proposalMessages, id, 'start', context([adapter]))).toEqual({ status: 'unchanged', line: 'Reply to the review: already started.' });
  expect(started).toHaveLength(1);
});

// Two presses of `messages decide` at once, from two processes outside cmux, as two taps on one card would be.
const pressTwice = async (choice: string, id: string, holdLock: boolean): Promise<{ codes: number[]; said: string[] }> => {
  const user = mkdtempSync(join(tmpdir(), 'decide-user-'));
  const lock = `${FILES.PROPOSALS}.lock`;
  // Held while both start, so both wait on the deck and decide the moment it frees.
  if (holdLock) {
    writeFileSync(lock, 'held-by-the-test');
  }
  try {
    const presses = [0, 1].map(() =>
      Bun.spawn([process.execPath, CLI_PATH, 'messages', 'decide', choice, id], {
        cwd: PLUGIN_SOURCE_ROOT,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: { PATH: process.env.PATH ?? '', HOME: user, TZ: 'UTC', AGENT_HOME: FOLDERS.HOME }
      })
    );
    if (holdLock) {
      await Bun.sleep(1_000);
      rmSync(lock, { force: true });
    }
    const codes = await Promise.all(presses.map((press) => press.exited));
    const said = (await Promise.all(presses.map((press) => new Response(press.stdout).text()))).map((text) => text.trim());
    return { codes, said };
  } finally {
    rmSync(lock, { force: true });
    rmSync(user, { recursive: true, force: true });
  }
};

test('two Dismisses on one card pressed at once, from two processes, decide it once', async () => {
  const { codes, said } = await pressTwice('dismiss', seed(), true);
  expect(codes).toEqual([0, 0]);
  expect(said.toSorted()).toEqual(['Dismissed: Reply to the review.', 'Reply to the review: already dismissed.']);
  expect(readProposalLedger().proposals[0]?.state).toBe('dismissed');
}, 30_000);

test('a Start from the CLI outside cmux hands back the command and leaves the card waiting, however often it is pressed', async () => {
  const id = seed();
  const { codes, said } = await pressTwice('start', id, false);
  expect(codes).toEqual([0, 0]);
  said.forEach((line) => expect(line).toStartWith('Reply to the review is still waiting. Run this to start it: '));
  expect(readProposalLedger().proposals[0]?.state).toBe('waiting');
}, 30_000);

test('with no launcher that can reach this session, Start hands back a one-line command, leaves the card waiting, and keeps the prompt in its file', () => {
  const id = seed();
  const { adapter, started } = fakeAdapter(false);
  const result = decideMessage(proposalMessages, id, 'start', context([adapter]));
  expect(started).toHaveLength(0);
  expect(result?.status).toBe('requested');
  expect(result?.line).toStartWith(`Reply to the review is still waiting. Run this to start it: cd '${FOLDERS.HOME}' && `);
  expect(result?.line).not.toContain('PR 12');
  expect(readdirSync(FOLDERS.PROMPTS)).toContain(`${id}.prompt`);
  expect(readProposalLedger().proposals[0]).toMatchObject({ state: 'waiting', decidedAt: '' });
  expect(decideMessage(proposalMessages, id, 'start', context([]))?.status, 'a second press hands it back again').toBe('requested');
});

test('a Start whose session cannot open puts the proposal back', () => {
  const id = seed();
  const { adapter } = fakeAdapter(true, true);
  expect(decideMessage(proposalMessages, id, 'start', context([adapter]))).toEqual({
    status: 'failed',
    line: "Couldn't start Reply to the review: cmux is not running Start is available again."
  });
  expect(readProposalLedger().proposals[0]?.state).toBe('waiting');
});

test('Later and Dismiss record the choice', () => {
  const later = fakeAdapter(true);
  expect(decideMessage(proposalMessages, seed(), 'later', context([later.adapter]))?.line).toBe(
    'Later: Reply to the review comes back in the morning.'
  );
  expect(readProposalLedger().proposals.at(-1)?.laterUntil).not.toBe('');
  expect(decideMessage(proposalMessages, seed(), 'dismiss', context([]))).toEqual({ status: 'applied', line: 'Dismissed: Reply to the review.' });
  expect(decideMessage(proposalMessages, 'p-none', 'dismiss', context([]))).toBeNull();
});

test('a ledger that won’t parse is never written over, a Start on it opens nothing, and the list fails rather than show none', () => {
  const id = seed();
  const broken = `${readFileSync(FILES.PROPOSALS, 'utf-8')}}`;
  mkdirSync(dirname(FILES.PROPOSALS), { recursive: true });
  writeFileSync(FILES.PROPOSALS, broken);
  expect(() => updateProposals(() => ({ next: EMPTY_LEDGER, result: undefined }))).toThrow('is not valid JSON');
  const { adapter, started } = fakeAdapter(true);
  expect(decideMessage(proposalMessages, id, 'start', context([adapter]))?.line).toContain('is not valid JSON');
  expect(started).toHaveLength(0);
  expect(runProposalsCommand('list', ['--json'])).toBe(1);
  expect(readFileSync(FILES.PROPOSALS, 'utf-8')).toBe(broken);
  rmSync(FILES.PROPOSALS, { force: true });
});

test("a prompt file that can't be written leaves the proposal waiting, with the error, instead of started", () => {
  const id = seed();
  rmSync(FOLDERS.PROMPTS, { recursive: true, force: true });
  mkdirSync(dirname(FOLDERS.PROMPTS), { recursive: true });
  writeFileSync(FOLDERS.PROMPTS, 'a file where the folder goes');
  try {
    const { adapter, started } = fakeAdapter(true);
    expect(decideMessage(proposalMessages, id, 'start', context([adapter]))?.line).toStartWith("Couldn't start Reply to the review:");
    expect(started).toHaveLength(0);
    expect(readProposalLedger().proposals[0]?.state).toBe('waiting');
  } finally {
    rmSync(FOLDERS.PROMPTS, { force: true });
  }
});
