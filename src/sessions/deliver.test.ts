import { FOLDERS } from '@/config';
import { secretsReadBlocked } from '@/shared/sandbox-probe';
import { endLive, writeLive } from '@/live/live';
import type { StartInput } from '@/sessions/launch';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { deliver } from './deliver';

const ID = '0a1b2c3d-0000-4000-8000-000000000001';
const opened: StartInput[] = [];
const context = { home: FOLDERS.HOME, env: {}, now: new Date(), adapters: [{ isHere: () => true, start: (input: StartInput) => (opened.push(input), 'Opened in Rex.') }] };
const waiting = (): string[] => (existsSync(FOLDERS.ANSWERS) ? readdirSync(FOLDERS.ANSWERS) : []);

afterEach(() => {
  opened.length = 0;
  endLive('claude', ID);
  rmSync(FOLDERS.ANSWERS, { recursive: true, force: true });
});

// Where answers wait is closed to an agent's shell, this suite's included when one runs it.
describe.skipIf(secretsReadBlocked())('an answer for a session', () => {
  test('opens a closed one again on it, and leaves no file behind', () => {
    expect(deliver({ id: ID, title: 'Delete it?' }, 'yes', context, 0)).toEqual({ where: 'Opened in Rex.' });
    expect(opened[0]).toMatchObject({ resume: ID, prompt: 'yes' });
    expect(waiting()).toEqual([]);
  });

  test('goes to an open one that takes it, and opens nothing', () => {
    writeLive('claude', ID, 'idle');
    // Another process stands in for the session: this one blocks while it waits.
    const taker = Bun.spawn(['/bin/sh', '-c', `while [ ! -e "$1" ]; do sleep 0.05; done; rm "$1"`, 'sh', resolve(FOLDERS.ANSWERS, `${ID}.json`)]);
    expect(deliver({ id: ID, title: 'Delete it?' }, 'yes', context, 5_000)).toEqual({ where: 'Sent to the open session.' });
    expect(opened).toEqual([]);
    taker.kill();
  });

  test('never opens a second program on a conversation that looks open, nor interrupts one at work', () => {
    writeLive('claude', ID, 'idle');
    expect(deliver({ id: ID, title: 'x' }, 'yes', context, 0)).toMatchObject({ error: expect.stringContaining('looks open') });
    writeLive('claude', ID, 'working');
    expect(deliver({ id: ID, title: 'x' }, 'yes', context, 0)).toMatchObject({ error: expect.stringContaining('busy') });
    expect([opened, waiting()]).toEqual([[], []]);
  });

  test('takes no id that could be more than one', () => {
    expect(deliver({ id: '../x; rm', title: 'x' }, 'yes', context, 0)).toEqual({ error: 'the card names no session' });
  });
});
