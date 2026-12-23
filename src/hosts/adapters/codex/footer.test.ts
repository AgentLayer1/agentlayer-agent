import { describe, expect, test } from 'bun:test';
import { answer, CODEX_FOOTER, codexText, payloadOf, type CodexSnapshot } from '@/hosts/adapters/codex/footer';

const URI = 'ui://agentlayer/statusline';

type Drawn = string | { children: Drawn[] };
const plain = (node: Drawn): string => (typeof node === 'string' ? node : node.children.map(plain).join(''));

const read = (snapshot: CodexSnapshot): Drawn | null => {
  const result = answer({
    method: 'resources/read',
    params: { uri: URI, _meta: { 'com.openai/codex-statusline-state': snapshot } }
  }) as { contents: { text: string }[] };
  return JSON.parse(result.contents[0]?.text ?? 'null');
};

describe('the Codex status line', () => {
  test('offers one status line, hidden from the model', () => {
    const { tools } = answer({ method: 'tools/list' }) as { tools: { name: string; _meta: Record<string, unknown> }[] };
    expect(tools.map((tool) => tool.name)).toEqual([CODEX_FOOTER.tool]);
    expect(tools[0]?._meta).toEqual({
      'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: URI }] },
      ui: { visibility: ['app'] }
    });
  });

  test("draws one row from Codex's snapshot, with no cost when Codex reports none", () => {
    const drawn = read({
      account: {
        rate_limits: [
          { primary_limit: { used_percent: 27, window_minutes: 10_080, resets_at: null }, secondary_limit: null }
        ]
      },
      thread: {
        model: { display_name: 'GPT-6.3-Astra', reasoning_level: 'high' },
        workspace: { cwd: '/nowhere/Scout' },
        usage: { context: { used_percentage: 25 } }
      }
    });
    expect(drawn && plain(drawn)).toBe('🤖 GPT-6.3-Astra high │ 📁 Scout │ ███⣿⣿⣿⣿⣿⣿⣿⣿⣿ 25% │ ⏳ 7d 27%');
  });

  test('draws nothing before Codex names a folder', () => {
    expect(read({})).toBeNull();
  });

  test('sorts the limits by their window, whichever slot Codex puts them in', () => {
    const { rate_limits: limits } = payloadOf({
      account: {
        rate_limits: [
          {
            primary_limit: { used_percent: 55, window_minutes: 10_080, resets_at: 2 },
            secondary_limit: { used_percent: 12, window_minutes: 300, resets_at: 1 }
          }
        ]
      }
    });
    expect(limits).toEqual({
      five_hour: { used_percentage: 12, resets_at: 1 },
      seven_day: { used_percentage: 55, resets_at: 2 }
    });
  });

  test('turns escapes into Codex colours and leaves none behind', () => {
    expect(codexText('a \x1b[32m██\x1b[2m⣿\x1b[0m \x1b]8;;file:///x\x1b\\x\x1b]8;;\x1b\\').children).toEqual([
      'a ',
      { type: 'text', props: { color: 'green' }, children: ['██'] },
      { type: 'text', props: { color: '#808080' }, children: ['⣿'] },
      ' x'
    ]);
  });

  test('refuses what it does not have', () => {
    expect(answer({ method: 'tools/call' })).toBeUndefined();
    expect(answer({ method: 'resources/read', params: { uri: 'ui://other' } })).toBeUndefined();
  });
});
