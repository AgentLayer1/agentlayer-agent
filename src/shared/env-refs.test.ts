import { describe, expect, spyOn, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { configuredDatabases } from '../database/fork';
import { tokenFor } from '../github/reads';
import { connectors, resolveConnector } from '../helpdesk/registry';
import { dbConnections, env, envWithoutSecrets, isDeclared, scrubValues, secret, secretStatus } from './env';
import { ADAPTERS } from '../keystore/registry';
import { writeFingerprint } from '../keystore/fingerprints';
import { log } from './log';
import { HOME_MARKER_FILES, RUNTIME_DIR, pluginName } from './naming';
import { secretsReadBlocked } from './sandbox-probe';

// The preload stands in an in-memory store for Bun.secrets, so these never reach the real secret store.
const system = ADAPTERS.system;

const homeWith = (content: string, parent = mkdtempSync(resolve(tmpdir(), 'agentlayer-refs-'))): string => {
  const home = resolve(parent, 'acme');
  mkdirSync(resolve(home, RUNTIME_DIR, 'secrets'), { recursive: true });
  writeFileSync(resolve(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
  writeFileSync(resolve(home, RUNTIME_DIR, 'secrets', '.env'), content);
  return home;
};

const inHome = async (home: string, run: () => Promise<void>): Promise<void> => {
  const original = process.env.AGENT_HOME;
  process.env.AGENT_HOME = home;
  try {
    await run();
  } finally {
    process.env.AGENT_HOME = original;
  }
};

const DB_URL = 'postgres://u:storedpw@localhost/app';

describe.skipIf(secretsReadBlocked())('@secret: references in secrets/.env', () => {
  test('a reference is declared but never in the environment, read only by secret(), and env() refuses it', async () => {
    const home = homeWith('PLAIN_KEY=plain-value-1234\nAGENT_DB_REF=@secret:system\n');
    await system.set(home, 'AGENT_DB_REF', DB_URL);
    await inHome(home, async () => {
      expect(() => env('AGENT_DB_REF')).toThrow("await secret('AGENT_DB_REF')");
      expect(env('PLAIN_KEY')).toBe('plain-value-1234');
      expect(isDeclared('AGENT_DB_REF')).toBe(true);
      expect(dbConnections()).toEqual([{ name: 'ref', envKey: 'AGENT_DB_REF' }]);
      expect(secretStatus()).toEqual([
        { name: 'PLAIN_KEY', location: 'file' },
        { name: 'AGENT_DB_REF', location: 'system' }
      ]);
      expect(await secret('AGENT_DB_REF')).toBe(DB_URL);
      expect(await secret('PLAIN_KEY')).toBe('plain-value-1234');
      expect(await secret('NOT_A_KEY')).toBeUndefined();
      expect(envWithoutSecrets().AGENT_DB_REF).toBeUndefined();
      expect(scrubValues(`error: ${DB_URL} failed`)).toBe('error: <REDACTED:AGENT_DB_REF> failed');
    });
  });

  test('every caller shares one read of a key, and a failed read is tried again', async () => {
    const home = homeWith('API_KEY=@secret:system\n');
    await system.set(home, 'API_KEY', 'api-value-1234567');
    const original = system.get;
    const reads: string[] = [];
    let failNext = true;
    system.get = (from, path) => {
      reads.push(path);
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error('the user cancelled the dialog'));
      }
      return original(from, path);
    };
    try {
      await inHome(home, async () => {
        await expect(secret('API_KEY')).rejects.toThrow('the user cancelled the dialog');
        expect(await Promise.all([secret('API_KEY'), secret('API_KEY'), secret('API_KEY')])).toEqual([
          'api-value-1234567',
          'api-value-1234567',
          'api-value-1234567'
        ]);
        expect(await secret('API_KEY')).toBe('api-value-1234567');
        expect(reads).toEqual(['API_KEY', 'API_KEY']);
      });
    } finally {
      system.get = original;
    }
  });

  test("a line planted in one home's file can't reach another home's items, even one with the same folder name", async () => {
    const other = homeWith('');
    await system.set(other, 'GITHUB_TOKEN', 'other-home-token-1234');
    const home = homeWith('GITHUB_TOKEN=@secret:system\n');
    await inHome(home, async () => {
      await expect(secret('GITHUB_TOKEN')).rejects.toThrow('has no value in the system secret store');
    });
  });

  test('a broken reference, an empty slot and a failing store each reject with the reason, never a value', async () => {
    const original = system.get;
    system.get = (from, path) => (path === 'LOCKED_KEY' ? Promise.reject(new Error('locked')) : original(from, path));
    process.env.LOCKED_KEY = 'inherited-from-the-shell';
    try {
      await inHome(
        homeWith('LOST_KEY=@secret:system\nBAD_KEY=@secret:vault/x-secretish\nLOCKED_KEY=@secret:system\n'),
        async () => {
          await expect(secret('LOST_KEY')).rejects.toThrow('keys set LOST_KEY');
          await expect(secret('BAD_KEY')).rejects.toThrow('known adapter');
          await expect(secret('BAD_KEY')).rejects.not.toThrow('x-secretish');
          await expect(secret('LOCKED_KEY')).rejects.toThrow('locked');
          expect(secretStatus().find(({ name }) => name === 'BAD_KEY')?.problem).toContain('known adapter');
        }
      );
    } finally {
      system.get = original;
      delete process.env.LOCKED_KEY;
    }
  });

  test('a stored value read once is redacted by its fingerprint in a process that never reads the store', async () => {
    const value = 'pa"ss\\word-1234567';
    const home = homeWith('DB_PASSWORD_KEY=@secret:system\n');
    await system.set(home, 'DB_PASSWORD_KEY', value);
    await inHome(home, async () => {
      expect(await secret('DB_PASSWORD_KEY')).toBe(value);
    });
    await inHome(homeWith(''), async () => {
      expect(scrubValues(value)).toBe(value);
    });
    const original = system.get;
    system.get = () => Promise.reject(new Error('a hook must not read the store'));
    try {
      await inHome(home, async () => {
        expect(scrubValues(`raw ${value} and json ${JSON.stringify(value)}`)).toBe(
          'raw <REDACTED:DB_PASSWORD_KEY> and json "<REDACTED:DB_PASSWORD_KEY>"'
        );
      });
    } finally {
      system.get = original;
    }
  });

  test("a known value inside a longer stored one never breaks the longer one's fingerprint match", async () => {
    const long = 'abcdefghijkl-private-tail';
    const home = homeWith('SHORT_KEY=abcdefghijkl\nLONG_KEY=@secret:system\n');
    await system.set(home, 'LONG_KEY', long);
    await inHome(home, async () => {
      expect(await secret('LONG_KEY')).toBe(long);
    });
    await inHome(homeWith(''), async () => {
      expect(scrubValues(long)).toBe(long);
    });
    await inHome(home, async () => {
      expect(scrubValues(`x ${long} y abcdefghijkl`)).toBe('x <REDACTED:LONG_KEY> y <REDACTED:SHORT_KEY>');
    });
  });

  test('a value read from the store is masked in the log too', async () => {
    const home = homeWith('SERPAPI_KEY=@secret:system\n');
    await system.set(home, 'SERPAPI_KEY', 'stored-serpapi-value-1234');
    const lines: string[] = [];
    const write = spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      await inHome(home, async () => {
        await secret('SERPAPI_KEY');
        log.with('probe').error('capture stored-serpapi-value-1234', { note: 'stored-serpapi-value-1234' });
      });
    } finally {
      write.mockRestore();
    }
    expect(lines.join('')).not.toContain('stored-serpapi-value-1234');
  });

  test('a rotated stored key is redacted by its new fingerprint while the old value is still in use', async () => {
    const home = homeWith('ROTATED_KEY=@secret:system\n');
    await system.set(home, 'ROTATED_KEY', 'old-rotated-value-1234');
    await inHome(home, async () => {
      expect(await secret('ROTATED_KEY')).toBe('old-rotated-value-1234');
      writeFingerprint(resolve(home, RUNTIME_DIR, 'secrets', 'fingerprints'), 'ROTATED_KEY', 'new-rotated-value-1234');
      expect(scrubValues('old-rotated-value-1234 new-rotated-value-1234')).toBe(
        '<REDACTED:ROTATED_KEY> <REDACTED:ROTATED_KEY>'
      );
    });
  });

  test('a key added to the file after the process loaded it is still redacted', async () => {
    const home = homeWith('FIRST_KEY=first-value-1234\n');
    await inHome(home, async () => {
      expect(scrubValues('first-value-1234')).toBe('<REDACTED:FIRST_KEY>');
      appendFileSync(resolve(home, RUNTIME_DIR, 'secrets', '.env'), 'ADDED_KEY=added-later-1234\n');
      expect(scrubValues('added-later-1234')).toBe('<REDACTED:ADDED_KEY>');
    });
  });

  test('a value inside a longer one is redacted after it, so no tail of the longer one shows', async () => {
    await inHome(homeWith('SHORT_KEY=abcdefghijkl\nLONG_KEY=abcdefghijkl-and-more\n'), async () => {
      expect(scrubValues('x abcdefghijkl-and-more y abcdefghijkl')).toBe(
        'x <REDACTED:LONG_KEY> y <REDACTED:SHORT_KEY>'
      );
    });
  });

  test("moving to another home drops the first home's read values", async () => {
    const first = homeWith('MOVED_KEY=@secret:system\n');
    await system.set(first, 'MOVED_KEY', 'first-home-value-1234');
    await inHome(first, async () => {
      expect(await secret('MOVED_KEY')).toBe('first-home-value-1234');
    });
    await inHome(homeWith('OTHER_KEY=other-value-1234\n'), async () => {
      expect(await secret('MOVED_KEY')).toBeUndefined();
      expect(scrubValues('first-home-value-1234')).toBe('first-home-value-1234');
    });
  });
});

describe.skipIf(secretsReadBlocked())('a stored secret that cannot be read', () => {
  const unreadable = 'GITHUB_TOKEN_ACME=@secret:system\nGITHUB_TOKEN=catch-all-token-1234\n';

  test('is never swapped for the catch-all GitHub token', async () => {
    await inHome(homeWith(unreadable), async () => {
      await expect(tokenFor('acme')).rejects.toThrow('GITHUB_TOKEN_ACME');
    });
  });

  test('stops a fork instead of leaving its database unprotected', async () => {
    await inHome(homeWith('AGENT_DB_PROD=@secret:system\n'), async () => {
      await expect(configuredDatabases()).rejects.toThrow('AGENT_DB_PROD');
    });
  });

  test('keeps its helpdesk connection the one a call resolves to, and fails there', async () => {
    const lines = [
      'SUPPORTCANDY_URL=https://help.acme.test',
      'SUPPORTCANDY_USERNAME=assistant',
      'SUPPORTCANDY_APP_PASSWORD=@secret:system',
      'SUPPORTCANDY_URL_OTHER=https://other.acme.test',
      'SUPPORTCANDY_USERNAME_OTHER=assistant',
      'SUPPORTCANDY_APP_PASSWORD_OTHER=other-password-1234'
    ];
    await inHome(homeWith(`${lines.join('\n')}\n`), async () => {
      const chosen = resolveConnector({ helpdesk: 'supportcandy' }, connectors());
      expect(chosen.connection).toBeUndefined();
      await expect(chosen.addNote('1', 'note')).rejects.toThrow('SUPPORTCANDY_APP_PASSWORD');
    });
  });
});

describe('the system adapter', () => {
  test('names one item per home however the home is written', async () => {
    const home = resolve(mkdtempSync(resolve(tmpdir(), 'agentlayer-adapter-')), 'acme');
    mkdirSync(home);
    await system.set(`${home}/`, 'ONE_KEY', 'one-value-1234');
    expect(await system.get(resolve(home, '..', 'acme'), 'ONE_KEY')).toBe('one-value-1234');
  });
});
