import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { FOLDERS } from '@/config';
import { EMPTY_BOOK } from '@/responsibilities/ledger';
import { gatherCards } from '@/responsibilities/status';

const base = mkdtempSync(join(tmpdir(), 'responsibility-status-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const scoutLine = (): string | undefined =>
  gatherCards({ home: join(base, 'home'), plugins: [], builtin: resolve(FOLDERS.ROOT, 'responsibilities') }, new Date(), EMPTY_BOOK).find(
    (card) => card.name === 'scout'
  )?.line;

describe('gatherCards', () => {
  test('the scout says it waits for notes while they are off, and runs as usual once they are on', () => {
    const before = process.env.AGENT_NOTES_SCOUT;
    try {
      delete process.env.AGENT_NOTES_SCOUT;
      expect(scoutLine()).toBe('waits for notes: /agentlayer:configure-skills → Notes turns them on');
      process.env.AGENT_NOTES_SCOUT = 'true';
      expect(scoutLine()).toBe('not run yet');
    } finally {
      if (before === undefined) {
        delete process.env.AGENT_NOTES_SCOUT;
      } else {
        process.env.AGENT_NOTES_SCOUT = before;
      }
    }
  });
});
