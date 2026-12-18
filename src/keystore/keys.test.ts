import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { deleteKey, moveToFile, plainValues, saveInFile, setLine, storeKeys, valueInFile } from '@/keystore/keys';
import { ADAPTERS } from '@/shared/keystore/adapter';

// The preload stands in an in-memory store for Bun.secrets, so these never reach the real secret store.
const store = ADAPTERS.system;
const originalSet = store.set;
afterEach(() => {
  store.set = originalSet;
});

const envFile = (content: string): string => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), 'agentlayer-keys-')), '.env');
  writeFileSync(file, content, { mode: 0o600 });
  return file;
};

const fingerprint = (file: string, key: string): string => resolve(dirname(file), 'fingerprints', key);

describe('setLine', () => {
  const lines = ['# keys', 'A=1', 'export B="two"', '', 'A=3', ''];

  test('sets a key on its first line, drops its duplicates, and touches no other line', () => {
    expect(setLine(lines, 'A', 'x')).toEqual(['# keys', 'A=x', 'export B="two"', '', '']);
  });

  test('appends a new key before the final newline', () => {
    expect(setLine(lines, 'C', 'y')).toEqual(['# keys', 'A=1', 'export B="two"', '', 'A=3', 'C=y', '']);
    expect(setLine([''], 'C', 'y')).toEqual(['C=y', '']);
  });
});

describe('storeKeys', () => {
  test('stores the value under this home, leaves only a reference and a fingerprint, and keeps the file owner-only', async () => {
    const file = envFile('# mine\nGITHUB_TOKEN=ghp_plainvalue1234\n');
    const result = await storeKeys(file, '/acme', { AGENT_DB_TEST: 'postgres://u:secretpw@localhost/app' });
    expect(result).toEqual({ moved: ['AGENT_DB_TEST'], failed: [] });
    expect(readFileSync(file, 'utf-8')).toBe('# mine\nGITHUB_TOKEN=ghp_plainvalue1234\nAGENT_DB_TEST=@secret:system\n');
    expect(await store.get('/acme', 'AGENT_DB_TEST')).toBe('postgres://u:secretpw@localhost/app');
    expect(await store.get('/other', 'AGENT_DB_TEST')).toBeUndefined();
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(fingerprint(file, 'AGENT_DB_TEST'), 'utf-8')).not.toContain('secretpw');
    expect(statSync(fingerprint(file, 'AGENT_DB_TEST')).mode & 0o777).toBe(0o600);
  });

  test('a key already pointing at the store is updated where it points', async () => {
    const file = envFile('API_KEY=@secret:system\n');
    await storeKeys(file, '/acme', { API_KEY: 'new-value-1234' });
    expect(await store.get('/acme', 'API_KEY')).toBe('new-value-1234');
    expect(readFileSync(file, 'utf-8')).toBe('API_KEY=@secret:system\n');
  });

  test('a key that fails keeps its plain line and the store keeps what it held, the rest move, and no value reaches the result', async () => {
    const file = envFile('A_KEY=alpha-value-1234\nB_KEY=beta-value-1234\n');
    await originalSet('/acme', 'B_KEY', 'b-before-1234');
    store.set = async (home, path, value) =>
      originalSet(home, path, path === 'B_KEY' && value === 'beta-value-1234' ? 'mangled' : value);
    const { values } = plainValues(file, ['A_KEY', 'B_KEY']);
    const result = await storeKeys(file, '/acme', values);
    expect(result.moved).toEqual(['A_KEY']);
    expect(result.failed).toEqual(["B_KEY: it didn't read back as stored"]);
    expect(readFileSync(file, 'utf-8')).toBe('A_KEY=@secret:system\nB_KEY=beta-value-1234\n');
    expect(await store.get('/acme', 'B_KEY')).toBe('b-before-1234');
    expect(JSON.stringify(result)).not.toContain('value-1234');
  });
});

describe('storeKeys with a value that is blank once trimmed, or a file it cannot write', () => {
  test('refuses a blank value and stores a padded one trimmed, as every reader trims it', async () => {
    const file = envFile('');
    expect(await storeKeys(file, '/acme', { BLANK_KEY: '   ', PADDED_KEY: '  padded-value-1234 ' })).toEqual({
      moved: ['PADDED_KEY'],
      failed: ['BLANK_KEY: its value is empty']
    });
    expect(await store.get('/acme', 'PADDED_KEY')).toBe('padded-value-1234');
  });

  test("a rotation leaves a key's line as written", async () => {
    const file = envFile('export API_KEY="@secret:system"\n');
    await storeKeys(file, '/acme', { API_KEY: 'rotated-value-1234' });
    expect(readFileSync(file, 'utf-8')).toBe('export API_KEY="@secret:system"\n');
  });

  test('takes new items back out when the file cannot be written', async () => {
    const file = envFile('NEW_KEY=plain-value-1234\n');
    chmodSync(dirname(file), 0o500);
    try {
      await expect(storeKeys(file, '/acme', { NEW_KEY: 'plain-value-1234' })).rejects.toThrow();
    } finally {
      chmodSync(dirname(file), 0o700);
    }
    expect(await store.get('/acme', 'NEW_KEY')).toBeUndefined();
    expect(readFileSync(file, 'utf-8')).toBe('NEW_KEY=plain-value-1234\n');
  });
});

describe('plainValues', () => {
  test('takes the plain values of the keys named, and says why each other name has none', () => {
    const file = envFile('A_KEY=a-value\nB_KEY=@secret:system\nC_KEY=\nD_KEY=d-value\n');
    expect(plainValues(file, ['D_KEY', 'B_KEY', 'C_KEY', 'TYPO_KEY'])).toEqual({
      values: { D_KEY: 'd-value' },
      failed: [
        'B_KEY: its line already points at a secret store',
        'C_KEY: its line is empty',
        'TYPO_KEY: it has no line in .env'
      ]
    });
  });
});

describe('moveToFile', () => {
  test('writes the stored value back as plain text, then removes the item and its fingerprint', async () => {
    const file = envFile('# mine\nPLAIN_KEY=p\n');
    await storeKeys(file, '/acme', { API_KEY: 'api # value 1234 ' });
    expect(await moveToFile(file, '/acme', ['API_KEY', 'PLAIN_KEY'])).toEqual({
      moved: ['API_KEY'],
      failed: ['PLAIN_KEY: its value is already in the file']
    });
    expect(readFileSync(file, 'utf-8')).toBe("# mine\nPLAIN_KEY=p\nAPI_KEY='api # value 1234'\n");
    expect(await store.get('/acme', 'API_KEY')).toBeUndefined();
    expect(existsSync(fingerprint(file, 'API_KEY'))).toBe(false);
  });

  test('refuses a value no .env line reads back the same, and keeps it stored', async () => {
    const file = envFile('');
    await storeKeys(file, '/acme', { LINES_KEY: 'first\nsecond-line', MARKER_KEY: '@secret:system' });
    const result = await moveToFile(file, '/acme', ['LINES_KEY', 'MARKER_KEY']);
    expect(result.moved).toEqual([]);
    expect(result.failed).toEqual([
      "LINES_KEY: its value can't be one .env line",
      "MARKER_KEY: its value can't be one .env line"
    ]);
    expect(await store.get('/acme', 'LINES_KEY')).toBe('first\nsecond-line');
  });

  test('names a stored copy it could not remove', async () => {
    const file = envFile('');
    await storeKeys(file, '/acme', { LOCKED_KEY: 'locked-value-1234' });
    const originalDelete = store.delete;
    store.delete = () => Promise.reject(new Error('locked'));
    try {
      const result = await moveToFile(file, '/acme', ['LOCKED_KEY']);
      expect(result.moved).toEqual(['LOCKED_KEY']);
      expect(result.failed).toEqual([
        "LOCKED_KEY: now in .env, but its stored copy in system couldn't be removed: locked"
      ]);
    } finally {
      store.delete = originalDelete;
    }
  });
});

describe('deleteKey', () => {
  test('removes the line, the fingerprint and the value it points at, or just a plain line', async () => {
    const file = envFile('PLAIN_KEY=plain-value\n');
    await storeKeys(file, '/acme', { STORED_KEY: 'stored-value-1234' });
    expect(await deleteKey(file, '/acme', 'STORED_KEY')).toBe(true);
    expect(await store.get('/acme', 'STORED_KEY')).toBeUndefined();
    expect(existsSync(fingerprint(file, 'STORED_KEY'))).toBe(false);
    expect(await deleteKey(file, '/acme', 'PLAIN_KEY')).toBe(false);
    expect(readFileSync(file, 'utf-8')).toBe('');
    await expect(deleteKey(file, '/acme', 'NOT_THERE')).rejects.toThrow('no line');
  });

  test('keeps the line when the store refuses to delete, so running delete again still finds it', async () => {
    const file = envFile('');
    await storeKeys(file, '/acme', { LOCKED_KEY: 'locked-value-1234' });
    const originalDelete = store.delete;
    store.delete = () => Promise.reject(new Error('locked'));
    try {
      await expect(deleteKey(file, '/acme', 'LOCKED_KEY')).rejects.toThrow('locked');
    } finally {
      store.delete = originalDelete;
    }
    expect(readFileSync(file, 'utf-8')).toBe('LOCKED_KEY=@secret:system\n');
    expect(await deleteKey(file, '/acme', 'LOCKED_KEY')).toBe(true);
  });
});

describe('the Claude token in .env.claude.json', () => {
  const TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';
  const claudeFile = (settings?: unknown): string => {
    const file = resolve(mkdtempSync(resolve(tmpdir(), 'agentlayer-claude-')), '.env.claude.json');
    if (settings !== undefined) {
      writeFileSync(file, JSON.stringify(settings), { mode: 0o600 });
    }
    return file;
  };
  const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf-8'));

  test('stores the token and points the file at it, keeping its other settings, and moves it back', async () => {
    const file = claudeFile({ model: 'opus', env: { [TOKEN]: 'sk-ant-plain-1234', AGENT_SUBSCRIPTION: '1' } });
    const { values } = plainValues(file, [TOKEN]);
    expect(await storeKeys(file, '/acme', values)).toEqual({ moved: [TOKEN], failed: [] });
    expect(read(file)).toEqual({ model: 'opus', env: { [TOKEN]: '@secret:system', AGENT_SUBSCRIPTION: '1' } });
    expect(await store.get('/acme', TOKEN)).toBe('sk-ant-plain-1234');
    expect(await moveToFile(file, '/acme', [TOKEN])).toEqual({ moved: [TOKEN], failed: [] });
    expect(read(file)).toEqual({ model: 'opus', env: { [TOKEN]: 'sk-ant-plain-1234', AGENT_SUBSCRIPTION: '1' } });
    expect(await store.get('/acme', TOKEN)).toBeUndefined();
  });

  test('a token set in a home without the file creates it, owner-only and marked as billed to the agent', async () => {
    const file = claudeFile();
    expect(await storeKeys(file, '/acme', { [TOKEN]: 'sk-ant-new-1234' })).toEqual({ moved: [TOKEN], failed: [] });
    expect(read(file)).toEqual({ env: { AGENT_SUBSCRIPTION: '1', [TOKEN]: '@secret:system' } });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test('deleting the token removes the file with it, and the stored value it pointed at', async () => {
    const file = claudeFile();
    await storeKeys(file, '/acme', { [TOKEN]: 'sk-ant-gone-1234' });
    expect(await deleteKey(file, '/acme', TOKEN)).toBe(true);
    expect([existsSync(file), await store.get('/acme', TOKEN)]).toEqual([false, undefined]);
  });

  test('never rewrites a file that is not JSON', async () => {
    const file = claudeFile();
    writeFileSync(file, '{ "env": ');
    await expect(storeKeys(file, '/acme', { [TOKEN]: 'sk-ant-new-1234' })).rejects.toThrow();
    expect([readFileSync(file, 'utf-8'), await store.get('/acme', TOKEN)]).toEqual(['{ "env": ', undefined]);
  });

  test('saveInFile writes a plain token, owner-only, marked as billed to the agent, keeping other settings', () => {
    const file = claudeFile({ model: 'opus', env: { [TOKEN]: 'sk-ant-old-1234' } });
    saveInFile(file, TOKEN, 'sk-ant-new-1234');
    expect(read(file)).toEqual({ model: 'opus', env: { AGENT_SUBSCRIPTION: '1', [TOKEN]: 'sk-ant-new-1234' } });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf-8')).toBe(
      `{\n  "model": "opus",\n  "env": {\n    "AGENT_SUBSCRIPTION": "1",\n    "${TOKEN}": "sk-ant-new-1234"\n  }\n}\n`
    );
    expect(valueInFile(file, TOKEN)).toBe('sk-ant-new-1234');
    expect(valueInFile(claudeFile(), TOKEN)).toBeUndefined();
  });
});
