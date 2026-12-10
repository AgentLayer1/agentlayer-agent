import { describe, expect, test } from 'claude-code/testing';

import { fakeHost, machine } from './fake-host';

const reports = (argv: string[][]): string[] =>
  argv.map((args) => args.slice(2).join(' ')).filter((line) => line.startsWith('session-state '));

describe('live sessions', () => {
  test('each change in what the session does reaches the home, as working, needs-permission, waiting-input or idle', async ($, on) => {
    const host = fakeHost(on);
    on('session.state', (_$, e) => ({ status: e.status }));
    await $.session.state({ status: 'busy' });
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' });
    await $.session.state({ status: 'waiting', waitingFor: 'input needed' });
    await $.session.state({ status: 'idle' });
    await host.clock.settle();
    expect(reports(host.argv)).toEqual([
      `session-state --session-id=${host.sessionId} --state=working`,
      `session-state --session-id=${host.sessionId} --state=needs-permission`,
      `session-state --session-id=${host.sessionId} --state=waiting-input`,
      `session-state --session-id=${host.sessionId} --state=idle`
    ]);
  });

  test('a long turn keeps saying it is working; idle stops the beat', async ($, on) => {
    const host = fakeHost(on);
    on('session.state', (_$, e) => ({ status: e.status }));
    await $.session.state({ status: 'busy' });
    await host.clock.advance(11 * 60_000);
    expect(reports(host.argv).filter((line) => line.endsWith('working'))).toHaveLength(3);
    await $.session.state({ status: 'idle' });
    await host.clock.advance(11 * 60_000);
    expect(reports(host.argv)).toHaveLength(4);
  });

  test('a session outside a home reports nothing', async ($, on) => {
    const host = fakeHost(on, machine({ files: {} }));
    on('session.state', (_$, e) => ({ status: e.status }));
    await $.session.state({ status: 'busy' });
    await host.clock.settle();
    expect(reports(host.argv)).toEqual([]);
  });
});
