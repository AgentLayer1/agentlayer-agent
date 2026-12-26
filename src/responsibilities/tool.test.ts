import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import { tools } from '@/responsibilities/tool';

const team = mkdtempSync(join(tmpdir(), 'responsibility-tool-team-'));

beforeAll(() => {
  mkdirSync(FOLDERS.HOME_RESPONSIBILITIES, { recursive: true });
  mkdirSync(dirname(FILES.RESPONSIBILITY_ROOTS), { recursive: true });
  // A fresh roots cache, so the tool never lists the host CLIs' plugins.
  writeFileSync(FILES.RESPONSIBILITY_ROOTS, JSON.stringify({ at: Date.now(), plugins: [team] }));
  writeFileSync(
    join(team, 'acme-triage.md'),
    '---\ntitle: Triage\nowns: Tickets get sorted\nstatus: active\n---\nSort them.\n'
  );
});

afterAll(() => {
  rmSync(team, { recursive: true, force: true });
  rmSync(FOLDERS.HOME_RESPONSIBILITIES, { recursive: true, force: true });
  rmSync(FILES.RESPONSIBILITY_ROOTS, { force: true });
});

const write = (args: Record<string, unknown>): Promise<unknown> => {
  const tool = tools.find((item) => item.name === 'responsibility_write');
  if (!tool) {
    throw new Error('responsibility_write is not registered');
  }
  return tool.handler({ set: {}, unset: [], short: false, ...args });
};

describe('responsibility_write', () => {
  test("returns the merge's warnings beside the write, and none when there are none", async () => {
    expect(await write({ name: 'acme-triage', set: { repos: ['acme/web'] } })).toMatchObject({
      ok: true,
      warnings: [expect.stringContaining('a team plugin only proposes')]
    });
    const quiet = await write({ name: 'my-own', set: { title: 'Mine', owns: 'Something of mine' } });
    expect(quiet).toMatchObject({ ok: true, created: true });
    expect(quiet).not.toHaveProperty('warnings');
  });

  test('takes a notify name only when a workstation provides that alert, or stands in for one that did', async () => {
    expect(await write({ name: 'my-alerts', set: { title: 'Mine', owns: 'Something', notify: ['cmux', 'mac'] } })).toMatchObject({ ok: true });
    expect(await write({ name: 'my-alerts', set: { notify: ['mac', 'pager'] } })).toEqual({
      ok: false,
      errors: ['notify: "pager" isn\'t one of mac']
    });
  });
});
