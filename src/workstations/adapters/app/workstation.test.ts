import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import { decideByIds } from '@/messages/command';
import { EMPTY_LEDGER, readProposalLedger, updateProposals } from '@/proposals/ledger';
import { addProposals } from '@/proposals/rules';
import { sendAlert } from '@/responsibilities/alerts';
import { appWorkstation } from './workstation';

const dir = mkdtempSync(join(tmpdir(), 'app-workstation-'));
const heard = join(dir, 'heard');

// A stand-in for the app's executable: it writes down what it was asked and answers as told.
const standIn = (body: string): void => {
  const program = join(dir, 'Oppi');
  writeFileSync(program, `#!/bin/sh\n{ for word in "$@"; do printf '%s\\n' "$word"; done; cat; } > '${heard}'\n${body}\n`);
  chmodSync(program, 0o755);
  process.env.AGENTLAYER_APP = program;
};

const propose = (title: string): string => {
  const { ledger, added } = addProposals(
    readProposalLedger(),
    [{ source: `task:${title}`, title, trigger: '', quote: '', detail: '', reach: '', estimate: '5m', due: '', prompt: 'Draft it, and send nothing.' }],
    new Date()
  );
  updateProposals(() => ({ next: ledger, result: undefined }));
  return added[0]?.id ?? '';
};
const states = (): string[] => readProposalLedger().proposals.map(({ state }) => state);
const start = (...ids: string[]) => decideByIds('start', ids, [{ isHere: appWorkstation.isHere, start: appWorkstation.start ?? (() => '') }]);

afterEach(() => {
  delete process.env.AGENTLAYER_APP;
  rmSync(FILES.PROPOSALS, { force: true });
});

test('a Start is handed to the app with the home, the prompt’s text and a title, and stays started once it opened', () => {
  standIn('echo "Opened in cmux."');
  updateProposals(() => ({ next: EMPTY_LEDGER, result: undefined }));
  const id = propose('Reply to the review');
  expect(start(id)).toEqual({ status: 'applied', line: 'Started: Reply to the review. Opened in cmux.' });
  expect(states()).toEqual(['started']);
  expect(readFileSync(heard, 'utf8').trimEnd().split('\n')).toEqual([
    'open-session', '--home', FOLDERS.HOME, '--launcher', 'claude', '--title', 'Reply to the review', 'Draft it, and send nothing.'
  ]);
});

test('a Start the app couldn’t open says why and leaves every item it took waiting', () => {
  standIn('echo "cmux only takes commands from programs it started." >&2; exit 1');
  updateProposals(() => ({ next: EMPTY_LEDGER, result: undefined }));
  const ids = [propose('Reply to the review'), propose('Fix the build')];
  const said = start(...ids);
  expect(said.status).toBe('failed');
  expect(said.line).toContain('cmux only takes commands from programs it started.');
  expect(states()).toEqual(['waiting', 'waiting']);
});

test('an app from before it could start Codex says to update it', () => {
  standIn('echo "Oppi starts only agent or claude." >&2; exit 1');
  const open = (): string => appWorkstation.start?.({ home: '/home/ada', prompt: 'x', launcher: 'codex', title: 'x' }) ?? '';
  expect(open).toThrow('Update Oppi for Mac, then try again.');
  standIn('echo "cmux is closed." >&2; exit 1');
  expect(open).toThrow(/^cmux is closed\.$/);
});

test('outside the app it reaches nothing, so the command to run is handed back', () => {
  expect(appWorkstation.isHere({})).toBe(false);
  expect(appWorkstation.isHere({ AGENTLAYER_APP: join(dir, 'Gone.app') }), 'the app was moved or deleted since').toBe(false);
  updateProposals(() => ({ next: EMPTY_LEDGER, result: undefined }));
  expect(start(propose('Reply to the review')).status).toBe('requested');
  expect(states()).toEqual(['waiting']);
});

test('a notification is the app’s to show, and one it was never allowed to goes out as the Mac’s plain kind', async () => {
  const plain: string[] = [];
  const mac = { name: 'mac', available: () => true, deliver: (title: string) => void plain.push(title) };
  const alerts = appWorkstation.alert ? [appWorkstation.alert, mac] : [];
  expect(await sendAlert(alerts, 'Oppi · Note', 'no app here')).toBe('mac');
  standIn('exit 0');
  expect(await sendAlert(alerts, 'Oppi · 2 proposals', 'Reply to Ada; Fix the build')).toBe('app');
  expect(readFileSync(heard, 'utf8').trimEnd().split('\n')).toEqual([
    'notify', '--home', FOLDERS.HOME, '--title', 'Oppi · 2 proposals', 'Reply to Ada; Fix the build'
  ]);
  standIn('echo "not allowed yet" >&2; exit 1');
  expect(await sendAlert(alerts, 'Oppi · Morning brief', 'ready')).toBe('mac');
  expect(plain).toEqual(['Oppi · Note', 'Oppi · Morning brief']);
});

test('a file is shown by the app, and one it won’t show says why', () => {
  standIn('exit 0');
  appWorkstation.openFile?.('/home/ada', '/home/ada/plan.md');
  expect(readFileSync(heard, 'utf8').trimEnd().split('\n')).toEqual(['open-file', '--home', '/home/ada', '--path', '/home/ada/plan.md']);
  standIn('echo "run.sh isn’t a document Oppi opens." >&2; exit 1');
  expect(() => appWorkstation.openFile?.('/home/ada', '/home/ada/run.sh')).toThrow('run.sh isn’t a document Oppi opens.');
});
