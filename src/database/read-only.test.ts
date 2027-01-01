import { afterEach, expect, spyOn, test } from 'bun:test';
import pg from 'pg';
import { z } from 'zod';
import { tools } from './query';

const KEY = 'AGENT_DB_READONLY';

afterEach(() => {
  delete process.env[KEY];
});

// Only the extended protocol refuses a second statement, so `COMMIT; DELETE …` can't leave the read-only transaction.
test('database_query sends SQL that holds no parameters by the one-statement protocol too', async () => {
  process.env[KEY] = 'postgres://ada@localhost/app';
  const sent: unknown[] = [];
  const client = {
    query: async (query: unknown) => {
      sent.push(query);
      return { rowCount: 0, fields: [], rows: [] };
    },
    release: () => undefined
  } as unknown as pg.PoolClient;
  const connect = spyOn(pg.Pool.prototype, 'connect').mockImplementation(async () => client);
  try {
    const tool = tools.find(({ name }) => name === 'database_query');
    const sql = 'COMMIT; DELETE FROM orders';
    await tool?.handler(z.object(tool.inputSchema).parse({ connection: 'readonly', sql }));
    expect(sent.find((each) => typeof each === 'object')).toMatchObject({ text: sql, queryMode: 'extended' });
  } finally {
    connect.mockRestore();
  }
});
