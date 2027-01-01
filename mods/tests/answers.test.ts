import { describe, expect, test } from 'claude-code/testing';

import { fakeHost, HOME, machine } from './fake-host';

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
    host.files[fileFor(host.sessionId)] = JSON.stringify({ text: 'yes, go ahead' });
    host.files[fileFor('another')] = JSON.stringify({ text: 'not for here' });
    await host.clock.advance(10_000);
    expect(said).toEqual(['yes, go ahead']);
    expect(host.files[fileFor(host.sessionId)]).toBeUndefined();
    expect(host.files[fileFor('another')]).toBeDefined();
  });

  test('stays where it is when the session won’t take it, so the sender says so', async ($, on) => {
    const host = fakeHost(on, machine());
    on('session.state', (_$, e) => ({ status: e.status }));
    on('prompt.submit', () => ({ drop: 'interrupted' }));
    await $.session.state({ status: 'idle' });
    host.files[fileFor(host.sessionId)] = JSON.stringify({ text: 'yes' });
    await host.clock.advance(4_000);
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
