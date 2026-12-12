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
import { decideMessage } from './decide';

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

test('two Starts on one card pressed at once, from two processes, open one session', async () => {
  const id = seed();
  const user = mkdtempSync(join(tmpdir(), 'decide-user-'));
  const lock = `${FILES.PROPOSALS}.lock`;
  // Held while both start, so both wait on the deck and decide the moment it frees.
  writeFileSync(lock, 'held-by-the-test');
  try {
    const presses = [0, 1].map(() =>
      Bun.spawn([process.execPath, CLI_PATH, 'messages', 'decide', 'start', id], {
        cwd: PLUGIN_SOURCE_ROOT,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: { PATH: process.env.PATH ?? '', HOME: user, TZ: 'UTC', AGENT_HOME: FOLDERS.HOME }
      })
    );
    await Bun.sleep(1_000);
    rmSync(lock, { force: true });
    expect(await Promise.all(presses.map((press) => press.exited))).toEqual([0, 0]);
    const said = (await Promise.all(presses.map((press) => new Response(press.stdout).text()))).map((text) => text.trim());
    expect(said.filter((line) => line.startsWith('Started: Reply to the review.'))).toHaveLength(1);
    expect(said.filter((line) => line === 'Reply to the review: already started.')).toHaveLength(1);
    expect(readProposalLedger().proposals[0]?.state).toBe('started');
  } finally {
    rmSync(lock, { force: true });
    rmSync(user, { recursive: true, force: true });
  }
}, 30_000);

test('with no adapter that can reach this session, Start says what to run, and the prompt stays in its file', () => {
  const id = seed();
  const { adapter, started } = fakeAdapter(false);
  const message = decideMessage(proposalMessages, id, 'start', context([adapter]))?.line;
  expect(started).toHaveLength(0);
  expect(message).toStartWith(`Started: Reply to the review. To start it, run from ${FOLDERS.HOME}: `);
  expect(message).not.toContain('PR 12');
  expect(readdirSync(FOLDERS.PROMPTS)).toContain(`${id}.prompt`);
  expect(decideMessage(proposalMessages, seed(), 'start', context([]))?.line).toContain('To start it, run from');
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
