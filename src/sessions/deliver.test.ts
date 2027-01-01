import { FOLDERS } from '@/config';
import { endLive, writeLive } from '@/live/live';
import type { StartInput } from '@/sessions/launch';
import { secretsReadBlocked } from '@/shared/sandbox-probe';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { deliver } from './deliver';

const ID = '0a1b2c3d-0000-4000-8000-000000000001';
const QUESTION = 'Want me to delete it?';
const ANSWER = { id: ID, question: QUESTION, answer: 'yes' };
const opened: StartInput[] = [];
const context = { home: FOLDERS.HOME, env: {}, now: new Date(), adapters: [{ isHere: () => true, start: (input: StartInput) => (opened.push(input), 'Opened in Rex.') }] };
const waiting = (): string[] => (existsSync(FOLDERS.ANSWERS) ? readdirSync(FOLDERS.ANSWERS) : []);

const asked = (id: string): string | undefined => (id === ID ? QUESTION : undefined);

afterEach(() => {
  opened.length = 0;
  endLive('claude', ID);
  rmSync(FOLDERS.ANSWERS, { recursive: true, force: true });
});
test('an answer goes nowhere once the session has moved on, or for words it never asked', () => {
  expect(deliver({ ...ANSWER, question: 'You may push now?' }, context, { waitMs: 0, asked })).toEqual({ movedOn: true });
  expect(deliver({ ...ANSWER, id: '../x; rm' }, context, { waitMs: 0, asked: () => QUESTION })).toEqual({ movedOn: true });
  expect(deliver(ANSWER, context, { waitMs: 0, asked: () => 'Should I push?' })).toEqual({ movedOn: true });
  expect([opened, waiting()]).toEqual([[], []]);
});

// Where answers wait is closed to an agent's shell, this suite's included when one runs it.
describe.skipIf(secretsReadBlocked())('an answer to the question a session still asks', () => {
  test('opens a closed one again on it, and leaves no file behind', () => {
    expect(deliver(ANSWER, context, { waitMs: 0, asked })).toEqual({ where: 'Opened in Rex.' });
    expect(opened[0]).toMatchObject({ resume: ID, prompt: `On your question "${QUESTION}": yes` });
    expect(waiting()).toEqual([]);
  });

  test('goes to an open one that takes it, and opens nothing', () => {
    writeLive('claude', ID, 'idle');
    // Another process stands in for the session: this one blocks while it waits.
    const taker = Bun.spawn(['/bin/sh', '-c', `while [ ! -e "$1" ]; do sleep 0.05; done; rm "$1"`, 'sh', resolve(FOLDERS.ANSWERS, `${ID}.json`)]);
    expect(deliver(ANSWER, context, { waitMs: 5_000, asked })).toEqual({ where: 'Sent to the open session.' });
    expect(opened).toEqual([]);
    taker.kill();
  });

  test('never opens a second program on a conversation that looks open, nor interrupts one at work', () => {
    writeLive('claude', ID, 'idle');
    expect(deliver(ANSWER, context, { waitMs: 0, asked })).toMatchObject({ error: expect.stringContaining('looks open') });
    writeLive('claude', ID, 'working');
    expect(deliver(ANSWER, context, { waitMs: 0, asked })).toMatchObject({ error: expect.stringContaining('busy') });
    expect([opened, waiting()]).toEqual([[], []]);
  });
});
