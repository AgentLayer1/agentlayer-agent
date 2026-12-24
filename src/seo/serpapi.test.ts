import { expect, test } from 'bun:test';
import { trim } from './serpapi';

test('an AI overview names the pages it cites, and null when the response leaves them out', () => {
  const cited = { title: 'Guide', link: 'https://example.com/guide', snippet: 'dropped' };
  expect(trim({ ai_overview: { text_blocks: [{}], references: [cited] } }, 'q').ai_overview?.sources).toEqual([
    { title: 'Guide', link: 'https://example.com/guide' }
  ]);
  expect(trim({ ai_overview: {} }, 'q').ai_overview?.sources).toBeNull();
});
