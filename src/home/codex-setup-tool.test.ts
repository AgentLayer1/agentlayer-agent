import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, resolve } from 'node:path';
import { HOME_MARKER_FILES, RUNTIME_DIR, pluginName } from '@/shared/naming';

/** Its own throwaway home, pinned before the tool resolves paths, so nothing lands in a real checkout. */
const HOME = mkdtempSync(resolve(tmpdir(), 'codex-setup-tool-'));
const PRELOAD_HOME = process.env.AGENT_HOME;
process.env.AGENT_HOME = HOME;

let tools: typeof import('@/home/tool').tools;

beforeAll(async () => {
  mkdirSync(resolve(HOME, RUNTIME_DIR), { recursive: true });
  writeFileSync(resolve(HOME, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
  ({ tools } = await import('@/home/tool'));
});

afterAll(() => {
  rmSync(HOME, { recursive: true, force: true });
  if (PRELOAD_HOME === undefined) delete process.env.AGENT_HOME;
  else process.env.AGENT_HOME = PRELOAD_HOME;
});

describe('codex_setup tool', () => {
  test('runs the generator against this home and returns its report', async () => {
    const tool = tools.find((item) => item.name === 'codex_setup');
    if (!tool) {
      throw new Error('codex_setup is not registered');
    }
    const result = (await tool.handler({})) as {
      ok: boolean;
      report?: { entries: number; hooks: { path: string } };
    };
    expect(result.ok).toBe(true);
    expect(result.report?.entries).toBe(5);
    expect(result.report?.hooks.path).toBe(resolve(HOME, '.codex', 'hooks.json'));
    expect(existsSync(resolve(HOME, '.codex', 'rules', `${pluginName()}.rules`))).toBe(true);
    expect(readFileSync(resolve(HOME, '.codex', 'config.toml'), 'utf-8')).toContain(`AGENT_HOME = "${HOME}"`);
  });

  describe("with a stale copy of the plugin in Codex's data folder", () => {
    const CODEX = mkdtempSync(resolve(tmpdir(), 'codex-setup-tool-codex-'));
    const BIN = resolve(CODEX, 'bin');
    const LOG = resolve(CODEX, 'calls.log');
    const id = `${pluginName()}@market`;
    const saved = { path: process.env.PATH, codexHome: process.env.CODEX_HOME };

    beforeAll(() => {
      mkdirSync(BIN, { recursive: true });
      // A stand-in codex that logs each call and fails an add while a FAIL file sits beside it.
      writeFileSync(
        resolve(BIN, 'codex'),
        `#!/bin/sh\necho "$*" >> '${LOG}'\necho "$CODEX_HOME" >> '${LOG}.folders'\n[ "$2" = add ] && [ -f '${CODEX}/FAIL' ] && { echo 'add failed' >&2; exit 1; }\nexit 0\n`
      );
      chmodSync(resolve(BIN, 'codex'), 0o755);
      writeFileSync(resolve(CODEX, 'config.toml'), `[plugins."${id}"]\nenabled = true\n`);
      mkdirSync(resolve(CODEX, 'plugins', 'cache', 'market', pluginName(), '0.0.1'), { recursive: true });
      process.env.PATH = [BIN, saved.path].join(delimiter);
      process.env.CODEX_HOME = CODEX;
    });

    afterAll(() => {
      process.env.PATH = saved.path;
      if (saved.codexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = saved.codexHome;
      rmSync(CODEX, { recursive: true, force: true });
    });

    const setup = async (input: { refreshPluginCopy?: boolean } = { refreshPluginCopy: true }) => {
      const tool = tools.find((item) => item.name === 'codex_setup');
      if (!tool) {
        throw new Error('codex_setup is not registered');
      }
      rmSync(LOG, { force: true });
      return (await tool.handler(input)) as {
        ok: boolean;
        message: string;
        copyRefresh?: { command: string; status: string }[];
      };
    };

    test('leaves the copy alone unless the caller asks for the refresh, as a pack walk does', async () => {
      const result = await setup({});
      expect(result.ok).toBe(true);
      expect(existsSync(LOG)).toBe(false);
      expect(result.copyRefresh).toBeUndefined();
    });

    test('removes and adds the plugin again, and says so', async () => {
      const result = await setup();
      expect(result.ok).toBe(true);
      expect(readFileSync(LOG, 'utf-8')).toBe(`plugin remove ${id}\nplugin add ${id}\n`);
      expect(result.copyRefresh?.map((step) => step.status)).toEqual(['ok', 'ok']);
      expect(result.message).toContain('was refreshed');
    });

    test("from an agent's own account it works on the operator's folder, which the account only links to", async () => {
      const account = resolve(CODEX, 'Documents-Agents-Nova.codex');
      mkdirSync(account);
      writeFileSync(resolve(account, 'agent-home'), HOME);
      symlinkSync(resolve(CODEX, 'config.toml'), resolve(account, 'config.toml'));
      rmSync(`${LOG}.folders`, { force: true });
      process.env.CODEX_HOME = account;
      try {
        expect((await setup()).copyRefresh?.map((step) => step.status)).toEqual(['ok', 'ok']);
      } finally {
        process.env.CODEX_HOME = CODEX;
      }
      expect(readFileSync(`${LOG}.folders`, 'utf-8')).toBe(`${CODEX}\n${CODEX}\n`);
    });

    test('a step that fails stops the rest, and the message names every command left to run', async () => {
      writeFileSync(resolve(CODEX, 'FAIL'), '');
      const result = await setup();
      expect(result.ok).toBe(true);
      expect(result.copyRefresh?.map((step) => [step.command, step.status])).toEqual([
        [`codex plugin remove ${id}`, 'ok'],
        [`codex plugin add ${id}`, 'failed']
      ]);
      expect(result.message).toContain(`run \`codex plugin add ${id}\` yourself`);
    });

    test('a step after a failed one is listed as skipped, never run', async () => {
      writeFileSync(
        resolve(CODEX, 'config.toml'),
        `[marketplaces.market]\nsource_type = "git"\nsource = "acme/plugins"\n\n[plugins."${id}"]\nenabled = true\n`
      );
      writeFileSync(
        resolve(BIN, 'codex'),
        `#!/bin/sh\necho "$*" >> '${LOG}'\n[ "$2" = marketplace ] && exit 1\nexit 0\n`
      );
      const result = await setup();
      expect(readFileSync(LOG, 'utf-8')).toBe('plugin marketplace upgrade market\n');
      expect(result.copyRefresh?.map((step) => step.status)).toEqual(['failed', 'skipped', 'skipped']);
      expect(result.message).toContain(`then \`codex plugin add ${id}\` yourself`);
    });
  });
});
