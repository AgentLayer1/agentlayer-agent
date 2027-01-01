import { FILES } from '@/config';
import { validate } from '@/responsibilities/schema';
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { delegationRules } from './delegation';

afterAll(() => rmSync(FILES.DELEGATION, { force: true }));

test("the home's own rules stand in for the plugin's, and an empty file for none", () => {
  rmSync(FILES.DELEGATION, { force: true });
  expect(delegationRules()).toContain('## Only the operator');
  mkdirSync(dirname(FILES.DELEGATION), { recursive: true });
  writeFileSync(FILES.DELEGATION, '---\ntitle: Mine\n---\n\nAsk me everything.\n');
  expect(delegationRules()).toBe('Ask me everything.');
  writeFileSync(FILES.DELEGATION, '---\ntitle: Mine\n---\n');
  expect(delegationRules()).toContain('## Only the operator');
});

test('no job can be given the rules file to write', () => {
  const loaded = validate(
    'sly',
    { title: 'x', owns: 'x', status: 'active', schedule: 'every 2h', review: '2027-01-10', 'done-when': 'x', tools: ['Write'], writes: ['extensions/delegation.md'] },
    'x',
    []
  );
  expect(loaded.kind).toBe('invalid');
});
