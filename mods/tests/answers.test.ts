import { describe, expect, test } from 'claude-code/testing';

import { fakeHost, HOME, machine } from './fake-host';

const receiptFor = (id: string): string => `${HOME}/.state/secrets/answers/${id}.said.json`;
const fileFor = (id: string): string => `${HOME}/.state/secrets/answers/${id}.json`;

describe('an answer given in the inbox', () => {
  const setUp = (on: Parameters<typeof fakeHost>[0]) => {
    const host = fakeHost(on, machine());
    const said: string[] = [];
    on('session.state', (_$, e) => ({ status: e.status }));
    on('prompt.submit', (_$, e) => {
      said.push(e.origin.kind === 'plugin' && e.origin.asUser ? e.text : `framed: ${e.text}`);
      return { text: e.text };
    });
    return { host, said };
  };

  test('reaches the resting session once, as the operator’s own message', async ($, on) => {
    const { host, said } = setUp(on);
    await $.session.state({ status: 'idle' });
    host.files[fileFor(host.sessionId)] = JSON.stringify({ press: 'p1', text: 'yes, go ahead' });
    host.files[fileFor('another')] = JSON.stringify({ text: 'not for here' });
    await host.clock.advance(10_000);
    expect(said).toEqual(['yes, go ahead']);
    expect(host.files[fileFor(host.sessionId)]).toBeUndefined();
    expect(JSON.parse(host.files[receiptFor(host.sessionId)] ?? '')).toEqual({ press: 'p1', taken: true });
    expect(host.files[fileFor('another')]).toBeDefined();
  });

  test('is reported as refused when the session won’t take it, so the sender says so', async ($, on) => {
    const host = fakeHost(on, machine());
    on('session.state', (_$, e) => ({ status: e.status }));
    on('prompt.submit', () => ({ drop: 'interrupted' }));
    await $.session.state({ status: 'idle' });
    host.files[fileFor(host.sessionId)] = JSON.stringify({ press: 'p1', text: 'yes' });
    await host.clock.advance(4_000);
    expect(JSON.parse(host.files[receiptFor(host.sessionId)] ?? '')).toEqual({ press: 'p1', taken: false });
  });

  test('is left alone when the sender, or another tab on the conversation, took it first', async ($, on) => {
    const { host, said } = setUp(on);
    const file = fileFor(host.sessionId);
    host.onRead = (path) => {
      if (path === file) {
        host.versions[file] = (host.versions[file] ?? 1) + 1;
      }
    };
    await $.session.state({ status: 'idle' });
    host.files[file] = JSON.stringify({ press: 'p1', text: 'yes' });
    await host.clock.advance(4_000);
    expect(said).toEqual([]);
  });

  test('is asked about once while it rests, and a no is asked again at the next rest', async ($, on) => {
    const { host, said } = setUp(on);
    const marker = `${HOME}/.state/version.json`;
    const kept = host.files[marker] ?? '';
    delete host.files[marker];
    await $.session.state({ status: 'idle' });
    await host.clock.advance(4_000);
    host.files[marker] = kept;
    host.files[fileFor(host.sessionId)] = JSON.stringify({ press: 'p1', text: 'yes' });
    await host.clock.advance(10_000);
    expect(said).toEqual([]);
    await $.session.state({ status: 'idle' });
    await host.clock.advance(4_000);
    expect(said).toEqual(['yes']);
  });

  test('is never read outside a home, nor on Windows, where a shell could have left it', async ($, on) => {
    const { host, said } = setUp(on);
    host.files[fileFor(host.sessionId)] = JSON.stringify({ press: 'p1', text: 'push it' });
    host.env.OS = 'Windows_NT';
    await $.session.state({ status: 'idle' });
    await host.clock.advance(4_000);
    host.env.OS = undefined;
    delete host.files[`${HOME}/.state/version.json`];
    await $.session.state({ status: 'idle' });
    await host.clock.advance(4_000);
    expect(said).toEqual([]);
    expect(host.files[fileFor(host.sessionId)]).toBeDefined();
  });

  test('waits while the session works or stands at a dialog', async ($, on) => {
    const { host, said } = setUp(on);
    host.files[fileFor(host.sessionId)] = JSON.stringify({ text: 'yes' });
    await $.session.state({ status: 'busy' });
    await host.clock.advance(10_000);
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' });
    await host.clock.advance(10_000);
    expect(said).toEqual([]);
    await $.session.state({ status: 'idle' });
    await host.clock.advance(4_000);
    expect(said).toEqual(['yes']);
  });
});
