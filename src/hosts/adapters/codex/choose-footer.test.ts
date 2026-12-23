import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chooseFooter } from '@/hosts/adapters/codex/choose-footer';
import { CODEX_FOOTER } from '@/hosts/adapters/codex/footer';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const BIN = mkdtempSync(join(tmpdir(), 'choose-footer-'));
const REPLIES = join(BIN, 'replies.json');
const WRITTEN = join(BIN, 'written.json');
const PATH = process.env.PATH;

beforeAll(() => {
  // A stand-in app server: it answers each method from replies.json and records what it is asked to write.
  writeFileSync(
    join(BIN, 'codex'),
    `#!${process.execPath}
import { createInterface } from 'node:readline';
const replies = await Bun.file('${REPLIES}').json();
createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'config/value/write') await Bun.write('${WRITTEN}', JSON.stringify(params));
  console.log(JSON.stringify({ method: 'a/notification', params: {} }));
  console.log(JSON.stringify({ id, ...(replies[method] ?? { result: {} }) }));
});
`
  );
  chmodSync(join(BIN, 'codex'), 0o755);
  process.env.PATH = [BIN, PATH].join(delimiter);
});

afterAll(() => {
  process.env.PATH = PATH;
  rmSync(BIN, { recursive: true, force: true });
});

const choose = async (choice: unknown, { version = '0.179.0', tools = { [CODEX_FOOTER.tool]: {} } as object } = {}) => {
  rmSync(WRITTEN, { force: true });
  writeFileSync(
    REPLIES,
    JSON.stringify({
      initialize: { result: { userAgent: `agentlayer/${version} (Mac OS)` } },
      'config/read': { result: { config: { tui: { status_line_provider: choice } } } },
      'mcpServerStatus/list': { result: { data: [{ name: CODEX_FOOTER.server, tools }] } }
    })
  );
  const { status } = await chooseFooter();
  return { status, written: existsSync(WRITTEN) ? JSON.parse(readFileSync(WRITTEN, 'utf-8')) : null };
};

describe("turning the agent's status line on in Codex", () => {
  test('saves it when nothing is chosen', async () => {
    expect(await choose(undefined)).toEqual({
      status: 'chosen',
      written: { keyPath: 'tui.status_line_provider', value: CODEX_FOOTER, mergeStrategy: 'replace' }
    });
  });

  test("leaves a choice alone: its own, another provider's, or Codex's default", async () => {
    expect(await choose(CODEX_FOOTER)).toEqual({ status: 'kept', written: null });
    expect(await choose({ server: 'mine', tool: 'line' })).toEqual({ status: 'kept', written: null });
    expect(await choose('default')).toEqual({ status: 'kept', written: null });
  });

  test("saves nothing when Codex is too old or can't start the plugin's server", async () => {
    expect(await choose(undefined, { version: '0.177.0' })).toEqual({ status: 'unavailable', written: null });
    expect(await choose(undefined, { tools: {} })).toEqual({ status: 'unavailable', written: null });
  });
});
