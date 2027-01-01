import { expect, test } from 'bun:test';
import { googleParams } from './web-search';

test('a search for Google carries its window, sites and country the way Google reads them', () => {
  expect(googleParams({ query: 'acme news' })).toEqual({ q: 'acme news', num: '10' });
  expect(
    googleParams({ query: 'acme', max_results: 5, recency: 'week', domains: ['a.example', 'b.example'], country: 'MY' })
  ).toEqual({ q: 'acme (site:a.example OR site:b.example)', num: '5', tbs: 'qdr:w', gl: 'my' });
});
