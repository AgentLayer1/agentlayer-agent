import { describe, expect, test } from 'claude-code/testing';
import type { Engine } from 'claude-code/testing';

import { HOME, PAGE_URL, USER_HOME, fakeHost, machine } from './fake-host';
import type { FakeHost } from './fake-host';

const SIDEBAR = `${USER_HOME}/.config/cmux/dock.json`;
const REFRESH = ['workstations', 'sidebar', 'refresh', `--home=${HOME}`];

const refreshes = (host: FakeHost) => host.argv.filter((argv) => argv.slice(2).join(' ') === REFRESH.join(' '));

const write = ($: Engine, file_path: string) => $.tool.call({ tool: 'Write', file_path, content: 'x' });

const control = (url: string) => ({ id: 'agentlayer-ada', title: 'Ada', type: 'browser', url, chrome: false });
const withDock = (controls: unknown[]) => machine({ files: { ...machine().files, [SIDEBAR]: JSON.stringify({ controls }) } });
const withSidebar = () => withDock([{ id: 'git' }, control(PAGE_URL)]);

describe('sidebar refresh', () => {
  test("a file written in the home refreshes that home's sidebar page, from the home", async ($, on) => {
    const host = fakeHost(on, withSidebar());
    await write($, `${HOME}/projects/acme/README.md`);
    await host.clock.settle();
    expect(refreshes(host)).toHaveLength(1);
    expect(host.cwd.at(-1)).toBe(HOME);
  });

  test('an edit refreshes it too', async ($, on) => {
    const host = fakeHost(on, withSidebar());
    await $.tool.call({ tool: 'Edit', file_path: `${HOME}/USER.md`, old_string: 'a', new_string: 'b' });
    await host.clock.settle();
    expect(refreshes(host)).toHaveLength(1);
  });

  test('edits in a burst share refreshes instead of running one each', async ($, on) => {
    const host = fakeHost(on, withSidebar());
    await Promise.all(['a', 'b', 'c', 'd'].map((name) => write($, `${HOME}/reports/plans/${name}.md`)));
    await host.clock.settle();
    expect(refreshes(host).length).toBeGreaterThan(0);
    expect(refreshes(host).length).toBeLessThanOrEqual(2);
  });

  test('state, settings, raw inputs and files outside the home cost no process or filesystem call', async ($, on) => {
    const host = fakeHost(on, withSidebar());
    await write($, `${HOME}/.state/cache/lint.md`);
    await write($, `${HOME}/.claude/settings.local.json`);
    await write($, `${HOME}/knowledge/raw/sessions/2026-03-10.md`);
    await write($, '/elsewhere/app/index.ts');
    await host.clock.settle();
    expect(host.argv).toEqual([]);
    expect(host.fsCalls).toEqual([]);
  });

  test('a generated file in the home refreshes nothing', async ($, on) => {
    const host = fakeHost(on, withSidebar());
    await write($, `${HOME}/projects/TASKS.md`);
    await write($, `${HOME}/reports/index.md`);
    await host.clock.settle();
    expect(refreshes(host)).toHaveLength(0);
    expect(host.fsCalls, 'never looks for the sidebar').not.toContain(SIDEBAR);
  });

  test('without the sidebar in the Dock, a write in the home refreshes nothing, even with a Dock config', async ($, on) => {
    const host = fakeHost(on, withDock([{ id: 'git' }]));
    await write($, `${HOME}/projects/acme/README.md`);
    await host.clock.settle();
    expect(refreshes(host)).toHaveLength(0);
  });

  test("another agent's sidebar in the Dock refreshes nothing here", async ($, on) => {
    const host = fakeHost(on, withDock([control('file:///fixture/nova/dashboard.sidebar.html#host=cmux')]));
    await write($, `${HOME}/projects/acme/README.md`);
    await host.clock.settle();
    expect(refreshes(host)).toHaveLength(0);
  });

  test('with no Dock config, a write in the home refreshes nothing', async ($, on) => {
    const host = fakeHost(on, machine());
    await write($, `${HOME}/projects/acme/README.md`);
    await host.clock.settle();
    expect(refreshes(host)).toHaveLength(0);
  });
});
