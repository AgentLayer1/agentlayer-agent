import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearEnvOverride,
  configuredDatabases,
  connectionHost,
  deriveForkName,
  isLocalHost,
  quoteIdent,
  readEnvLine,
  removeEnvLine,
  tools,
  upsertEnvLine
} from '@/database/fork';
import { z } from 'zod';

describe('quoteIdent', () => {
  test('wraps a plain name in double quotes', () => {
    expect(quoteIdent('acme-db')).toBe('"acme-db"');
    expect(quoteIdent('app_fork')).toBe('"app_fork"');
  });

  test('doubles embedded quotes — the complete identifier escape rule', () => {
    expect(quoteIdent('we"ird')).toBe('"we""ird"');
    expect(quoteIdent('a""b')).toBe('"a""""b"');
  });
});

describe('deriveForkName', () => {
  test('slugifies the branch and prefixes the source DB', () => {
    expect(deriveForkName('acme', 'alex/ac-002-shared-db')).toBe('acme_alex_ac_002_shared_db');
  });

  test('keeps a hyphenated source name verbatim in the prefix', () => {
    expect(deriveForkName('acme-db', 'alex/feature-redemption')).toBe('acme-db_alex_feature_redemption');
  });

  test('collapses runs of non-alphanumerics and trims edges', () => {
    expect(deriveForkName('app', 'feat//Foo--Bar__')).toBe('app_feat_foo_bar');
  });

  test('falls back to _fork when the branch slugifies to nothing', () => {
    expect(deriveForkName('app', '---')).toBe('app_fork');
  });

  test('clamps to the 63-char Postgres identifier limit', () => {
    expect(deriveForkName('app', 'x'.repeat(80)).length).toBe(63);
  });
});

describe('upsertEnvLine', () => {
  test('appends the override when absent, with a trailing newline', () => {
    expect(upsertEnvLine('', 'DATABASE_URL', 'postgres://h/fork')).toBe('DATABASE_URL="postgres://h/fork"\n');
    expect(upsertEnvLine('FOO=bar\n', 'DATABASE_URL', 'x')).toBe('FOO=bar\nDATABASE_URL="x"\n');
  });

  test('replaces an existing line in place, leaving others untouched', () => {
    const out = upsertEnvLine('DATABASE_URL="old"\nFOO=bar\n', 'DATABASE_URL', 'new');
    expect(out).toBe('DATABASE_URL="new"\nFOO=bar\n');
  });

  test('writes a value holding $& or $1 as is', () => {
    const value = 'postgres://u:pa$&ss$1@localhost/app_fork';
    expect(upsertEnvLine('DATABASE_URL="old"\n', 'DATABASE_URL', value)).toBe(`DATABASE_URL="${value}"\n`);
  });
});

describe('connectionHost', () => {
  test("is the host node-postgres will reach, ?host= and an empty host's PGHOST included", () => {
    expect(isLocalHost(connectionHost('postgres://u:p@localhost/app?host=prod.example.com'))).toBe(false);
    expect(isLocalHost(connectionHost('postgres://u:p@localhost/app?host=/var/run/postgresql'))).toBe(true);
    expect(isLocalHost(connectionHost('postgres://u:p@[::1]:5432/app'))).toBe(true);
    const pgHost = process.env.PGHOST;
    process.env.PGHOST = 'remote.example.com';
    try {
      expect(isLocalHost(connectionHost('postgres:///app'))).toBe(false);
    } finally {
      if (pgHost === undefined) delete process.env.PGHOST;
      else process.env.PGHOST = pgHost;
    }
  });
});

describe('the .env.local line writers', () => {
  test('read, replace and remove a shell-style export line instead of adding a second one', () => {
    const content = 'export DATABASE_URL="old"\nFOO=bar\n';
    expect(readEnvLine(content, 'DATABASE_URL')).toBe('old');
    expect(upsertEnvLine(content, 'DATABASE_URL', 'new')).toBe('DATABASE_URL="new"\nFOO=bar\n');
    expect(removeEnvLine(content, 'DATABASE_URL')).toBe('FOO=bar\n');
  });
});

describe('isLocalHost', () => {
  test('accepts loopback hosts and an empty (unix-socket) host', () => {
    for (const host of ['', 'localhost', '127.0.0.1', '::1', '[::1]']) {
      expect(isLocalHost(host)).toBe(true);
    }
  });

  test('refuses remote hosts, including ones that merely look local', () => {
    for (const host of ['db.example.com', 'localhost.evil.com', '10.0.0.5', '0.0.0.0', 'rds.amazonaws.com']) {
      expect(isLocalHost(host)).toBe(false);
    }
  });
});

describe('readEnvLine', () => {
  test('returns the current value with surrounding quotes stripped', () => {
    expect(readEnvLine('DATABASE_URL="postgres://h/db"\n', 'DATABASE_URL')).toBe('postgres://h/db');
    expect(readEnvLine('FOO=bar\n', 'FOO')).toBe('bar');
  });

  test('returns null when the var is absent', () => {
    expect(readEnvLine('FOO=bar\n', 'DATABASE_URL')).toBeNull();
    expect(readEnvLine('', 'DATABASE_URL')).toBeNull();
  });
});

describe('removeEnvLine', () => {
  test('removes the line and returns null when nothing else remains', () => {
    expect(removeEnvLine('DATABASE_URL="x"\n', 'DATABASE_URL')).toBeNull();
  });

  test('keeps other lines when present', () => {
    expect(removeEnvLine('FOO=bar\nDATABASE_URL="x"\n', 'DATABASE_URL')).toBe('FOO=bar\n');
  });

  test('removes a CRLF line whole and leaves the file its own line endings', () => {
    expect(removeEnvLine('DATABASE_URL="x"\r\nFOO=bar\r\n', 'DATABASE_URL')).toBe('FOO=bar\r\n');
  });
});

describe('clearEnvOverride', () => {
  test("removes the line it wrote, and leaves the developer's own, one naming a like-named database elsewhere included", () => {
    const dir = mkdtempSync(join(tmpdir(), 'fork-env-'));
    const path = join(dir, '.env.local');
    const fork = 'postgres://ada@localhost:5432/app_fork';
    try {
      writeFileSync(path, 'DATABASE_URL="postgres://ada@localhost:5433/app_fork"\n');
      expect(clearEnvOverride(dir, 'DATABASE_URL', fork)).toBeNull();
      expect(readFileSync(path, 'utf8')).toContain(':5433/app_fork');
      writeFileSync(path, upsertEnvLine('', 'DATABASE_URL', fork));
      expect(clearEnvOverride(dir, 'DATABASE_URL', fork)).toBe(path);
      expect(existsSync(path)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('configuredDatabases', () => {
  const added: string[] = [];
  const setEnv = (key: string, value: string) => {
    added.push(key);
    process.env[key] = value;
  };
  beforeEach(() => {
    added.length = 0;
  });
  afterEach(() => {
    for (const key of added) delete process.env[key];
  });

  test('collects the pinned database of every configured connection', async () => {
    setEnv('AGENT_DB_APP', 'postgres://u:p@localhost:5432/app');
    setEnv('AGENT_DB_ANALYTICS', 'postgres://u:p@remote:5432/analytics');
    const dbs = await configuredDatabases();
    expect(dbs.has('app')).toBe(true);
    expect(dbs.has('analytics')).toBe(true);
  });

  test('skips a connection that pins no database', async () => {
    setEnv('AGENT_DB_NODB', 'postgres://u:p@localhost:5432');
    expect((await configuredDatabases()).has('')).toBe(false);
  });
});

// Both refusals come before the client connects, so no Postgres is needed: without them the call would reach a server.
describe('database_fork refuses before connecting', () => {
  const forkTool = tools.find((tool) => tool.name === 'database_fork');
  const call = (args: Record<string, unknown>): Promise<unknown> => {
    if (!forkTool) {
      throw new Error('database_fork is not registered');
    }
    return forkTool.handler(z.object(forkTool.inputSchema).parse(args));
  };
  const keys = ['AGENT_DB_REMOTE', 'AGENT_DB_LOCAL', 'AGENT_DB_STAGING'];
  afterEach(() => keys.forEach((key) => delete process.env[key]));

  test('a remote server', async () => {
    process.env.AGENT_DB_REMOTE = 'postgres://u:p@db.example.com:5432/app';
    await expect(call({ connection: 'remote' })).rejects.toThrow('Refusing to fork a remote database');
  });

  test('a fork or a drop that names a configured database', async () => {
    process.env.AGENT_DB_LOCAL = 'postgres://u:p@localhost:5432/app';
    process.env.AGENT_DB_STAGING = 'postgres://u:p@localhost:5432/app_staging';
    await expect(call({ connection: 'local', fork: 'app_staging' })).rejects.toThrow(
      'an AGENT_DB_* connection points at it'
    );
    await expect(call({ connection: 'local', fork: 'app_staging', drop: true })).rejects.toThrow(
      'an AGENT_DB_* connection points at it'
    );
  });
});
