import { expect, test } from 'bun:test';
import { parseThreads } from './threads';

test('a thread gives its title without ids, where it stands, what is next, and the tasks it names', () => {
  const index = [
    '# Memory',
    '',
    '## Active Threads',
    '',
    '- **🚀 Checkout rewrite (ab-012, ab-113)** — `v2` is merged, not pushed. Next: Ada reviews; then a release. → [[concepts/checkout]]',
    '- **Books (Acme)** — all paid. → [[concepts/a]] · [[concepts/b]]',
    '- **Refunds** [[ab-014-refunds|ab-014]] — waiting on the bank.',
    '- a line of another shape',
    '',
    '## Recent Decisions',
    '- **2026-01-01** — not a thread. Next: nothing.'
  ].join('\n');
  expect(parseThreads(index)).toEqual([
    { title: '🚀 Checkout rewrite', state: 'V2 is merged, not pushed.', next: 'Ada reviews; then a release.', tasks: ['ab-012', 'ab-113'] },
    { title: 'Books (Acme)', state: 'All paid.', next: '', tasks: [] },
    { title: 'Refunds', state: 'Waiting on the bank.', next: '', tasks: ['ab-014'] }
  ]);
  expect(parseThreads('# Memory\n')).toEqual([]);
});
