import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getNextId } from './scan';

const preload = process.env.AGENT_HOME;
let home = '';

const write = (path: string): void => {
  const file = join(home, 'projects', path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '');
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'task-ids-'));
  process.env.AGENT_HOME = home;
});

afterEach(() => {
  process.env.AGENT_HOME = preload;
  rmSync(home, { recursive: true, force: true });
});

test("a project's first task, before it has a tasks folder, never takes another project's prefix", () => {
  write('agent-layer/tasks/al-001-original.md');
  write('acme-labs/README.md');
  expect(getNextId('acme-labs')).toBe('al2-001');
  expect(getNextId('agent-layer')).toBe('al-002');
});

test('tasks in place keep their prefix over a project that only archived its own', () => {
  write('alpha/tasks/archive/zz-001-one.md');
  write('zulu-zone/tasks/zz-007-one.md');
  expect(getNextId('zulu-zone')).toBe('zz-008');
  expect(getNextId('alpha')).toBe('zz2-001');
});

test('a project whose tasks are all archived keeps its prefix and its count', () => {
  write('homestead/tasks/archive/hd-007-fence.md');
  write('agent-layer/tasks/archive/al-001-original.md');
  write('acme-labs/tasks/README.md');
  expect(getNextId('homestead')).toBe('hd-008');
  expect(getNextId('agent-layer')).toBe('al-002');
  expect(getNextId('acme-labs')).toBe('al2-001');
});
