import { describe, expect, test } from 'claude-code/testing';
import type { Engine } from 'claude-code/testing';

import { PLUGIN, fakeHost, machine, run } from './fake-host';

const PANE = {
  plugin: PLUGIN,
  component: 'Pane',
  requestId: 'responsibilities',
  surface: 'terminal',
  props: { title: 'Responsibilities', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} }
} as const;

const card = (name: string, group: string, fields: Record<string, unknown> = {}) => ({
  name,
  title: `Own ${name}`,
  group,
  dot: group === 'waiting' ? '◌' : '✓',
  line: group === 'waiting' ? 'waiting on CI on #214' : 'quiet',
  owns: `${name} is kept`,
  tools: ['Read'],
  commands: [],
  grants: [],
  history: [{ at: '2026-03-10T00:30:00Z', outcome: 'quiet', line: 'nothing new' }],
  files: [`/fixture/home/extensions/responsibilities/${name}.md`],
  ...fields
});

const CARDS = [card('pr-reviews', 'waiting', { grants: ['github_review_draft'] }), card('tasks', 'active', { handler: 'tasks' }), card('pr-replies', 'proposed')];

const texts = async ($: Engine): Promise<string> => {
  const ui = await $.ui.mount(PANE);
  const all = (await ui.findAll({ type: 'Text' })).map((node) => node.text).join('|');
  await ui.unmount();
  return all;
};

describe('the responsibilities pane', () => {
  test('/heartbeat responsibilities opens a pane on every job, needs you, on and off, with no model turn', async ($, on) => {
    const host = fakeHost(on, machine({ paneCards: CARDS }));
    expect(await run($, 'heartbeat', 'responsibilities')).toEqual({});
    expect(host.panes).toEqual(['responsibilities']);
    const drawn = await texts($);
    expect(drawn).toStartWith('Jobs the heartbeat keeps doing for you, on their own.|No heartbeat is running: /heartbeat in one tab starts it.');
    // Three groups; the lane is a word on the row, and a job simply on duty needs none.
    expect(drawn).toContain('|On · 2|◌|Own pr-reviews|waiting|waiting on CI on #214|✓|Own tasks|quiet|Off · 1|✓|Own pr-replies|available|');
    expect(drawn.indexOf('Own pr-reviews')).toBeLessThan(drawn.indexOf('Own tasks'));
    expect(drawn, 'a proposed one says how to switch it on, not its title again').toContain('|Own pr-replies|available|off until you switch it on: open it, then p');
  });

  test('a name or a prefix opens its card, plain first, the tools and grants behind Details; Back goes to the list', async ($, on) => {
    fakeHost(on, machine({ paneCards: CARDS }));
    await run($, 'heartbeat', 'responsibilities pr-rev');
    const drawn = await texts($);
    expect(drawn).toContain('Own pr-reviews|On · waiting · pr-reviews|pr-reviews is kept|now|waiting on CI on #214');
    expect(drawn).not.toContain('github_review_draft');
    const ui = await $.ui.mount(PANE);
    await ui.press({ key: 'resp:details' });
    await ui.unmount();
    expect(await texts($)).toContain('github_review_draft');
    const back = await $.ui.mount(PANE);
    await back.press({ key: 'resp:back' });
    await back.unmount();
    expect(await texts($)).toContain('|On · 2|');
  });

  test('a prefix that names two opens the list and says so', async ($, on) => {
    fakeHost(on, machine({ paneCards: CARDS }));
    await run($, 'heartbeat', 'responsibilities pr');
    expect(await texts($)).toContain('No single responsibility matches "pr".');
  });

  test("its card runs, pauses and talks; a heartbeat job has no Run now, its wake runs it", async ($, on) => {
    const host = fakeHost(on, machine({ paneCards: CARDS }));
    const filled: string[] = [];
    on('prompt.fill', (_$, e) => {
      filled.push(e.text);
      return { isFilled: true, text: e.text, cursor: e.text.length };
    });
    await run($, 'heartbeat', 'responsibilities pr-reviews');
    const ui = await $.ui.mount(PANE);
    await ui.press({ key: 'resp:run' });
    await ui.press({ key: 'resp:talk' });
    await ui.unmount();
    expect(host.argv.map((argv) => argv.slice(2).join(' '))).toContain('responsibility run pr-reviews');
    expect(filled).toContain('About the pr-reviews responsibility: ');
    expect(await texts($)).toContain('Asked the heartbeat to run pr-reviews');
    await run($, 'heartbeat', 'responsibilities tasks');
    const tasks = await $.ui.mount(PANE);
    expect(await tasks.find({ type: 'Button', key: 'resp:run' })).toBeUndefined();
    await tasks.unmount();
    // A job that's off has no Run now: the request would wait, then fire the moment it's switched on.
    await run($, 'heartbeat', 'responsibilities pr-replies');
    const proposed = await $.ui.mount(PANE);
    expect(await proposed.find({ type: 'Button', key: 'resp:run' })).toBeUndefined();
    expect(await proposed.find({ type: 'Button', key: 'resp:pause' })).toBeDefined();
    await proposed.unmount();
  });

  test('run, pause and resume work from the prompt too, in a line', async ($, on) => {
    fakeHost(on, machine({ paneCards: CARDS }));
    expect((await run($, 'heartbeat', 'responsibilities pause pr-reviews')).text).toBe('pr-reviews is paused.');
    expect((await run($, 'heartbeat', 'responsibilities run')).text).toBe('Usage: /heartbeat responsibilities run <name>');
  });

  test('the open pane reloads when the ledger changes, and only then', async ($, on) => {
    const host = fakeHost(on, machine({ paneCards: CARDS, ledgerChangedAt: 1 }));
    await run($, 'heartbeat', 'responsibilities');
    const lists = () => host.argv.filter((argv) => argv.slice(2).join(' ') === 'responsibility list --json').length;
    const before = lists();
    await host.clock.advance(6_000);
    expect(lists(), 'nothing changed').toBe(before);
    host.ledgerChangedAt = 2;
    host.paneCards = [card('pr-reviews', 'active')];
    await host.clock.advance(2_000);
    expect(lists()).toBe(before + 1);
    expect(await texts($)).toContain('|On · 1|');
  });

  test('a heartbeat bound or turned off in another tab reloads it', async ($, on) => {
    const host = fakeHost(on, machine({ paneCards: CARDS, ledgerChangedAt: 1, jobsChangedAt: 1 }));
    host.status.heartbeat = null;
    await run($, 'heartbeat', 'responsibilities');
    const lists = () => host.argv.filter((argv) => argv.slice(2).join(' ') === 'responsibility list --json').length;
    const before = lists();
    host.status.heartbeat = { owner: 'session-7@x', everyMinutes: 55 };
    await host.clock.advance(2_000);
    expect(lists(), 'bound').toBe(before + 1);
    host.status.heartbeat = null;
    await host.clock.advance(2_000);
    expect(lists(), 'turned off: a file gone counts too').toBe(before + 2);
  });

  test('a pause or a grant written to a job file reloads it too', async ($, on) => {
    const host = fakeHost(on, machine({ paneCards: CARDS, ledgerChangedAt: 1, jobsChangedAt: 1 }));
    await run($, 'heartbeat', 'responsibilities');
    const lists = () => host.argv.filter((argv) => argv.slice(2).join(' ') === 'responsibility list --json').length;
    const before = lists();
    host.jobsChangedAt = 3;
    await host.clock.advance(2_000);
    expect(lists()).toBe(before + 1);
  });
});
