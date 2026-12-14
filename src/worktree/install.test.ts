import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_MARKER_FILES, pluginName, RUNTIME_DIR } from '@/shared/naming';
import { installDependencies } from './install';
import { installProfile } from './sandbox-profile';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'install-test-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// A sandboxed shell can't nest a sandbox, so there the live test skips; the plugin's gate runs outside one.
const canSandbox =
  process.platform === 'darwin' &&
  Bun.spawnSync(['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/usr/bin/true']).exitCode === 0;

const project = (name: string, pkg: object): string => {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
};

describe('the install profile', () => {
  const profile = installProfile({
    checkout: '/repo',
    scratch: '/scratch',
    extraWritable: ['/store'],
    home: '/Users/ada'
  });

  test('writes only the checkout, the scratch folder and the stores, and never the checkout’s .git', () => {
    expect(profile).toContain('(allow file-write* (subpath "/repo") (subpath "/scratch") (subpath "/store")');
    expect(profile).toContain('(deny file-write* (subpath "/repo/.git")');
    expect(profile.match(/\(allow [^\n]*file-write\*/g)).toHaveLength(2);
    expect(profile, 'no write by file name alone, anywhere on disk').not.toMatch(/\(allow [^\n]*file-write\* \(regex/);
  });

  test("opens a package's own .env inside the checkout and the stores only, never the checkout's .git", () => {
    expect(profile).toContain(
      '(allow file-read* file-write* (require-all (require-any (subpath "/repo") (subpath "/store")) (require-not (subpath "/repo/.git")) (regex #"/node_modules/'
    );
  });

  test('reaches HTTPS and DNS, nothing else on the network, and reads no keys', () => {
    expect(profile.match(/network-outbound \(remote ip/g)).toHaveLength(1);
    expect(profile).toContain('(remote ip "*:443")');
    expect(profile).toContain('(subpath "/Users/ada/.ssh")');
    expect(profile, 'the cloud credentials a Bash call is denied too').toContain('(subpath "/Users/ada/.config/gcloud")');
    expect(profile).toContain('(literal "/Users/ada/.vault-token")');
  });
});

describe('installDependencies', () => {
  test.each(['outer', 'alias'])(
    'refuses a folder holding the agent home, whose scripts could write all of it, when the home is named through %s',
    async (named) => {
      const outer = project(`outer-${named}`, { name: 'outer' });
      const link = join(root, `alias-${named}`);
      symlinkSync(outer, link);
      const home = join(named === 'alias' ? link : outer, 'home');
      mkdirSync(join(home, RUNTIME_DIR), { recursive: true });
      writeFileSync(join(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), `${JSON.stringify({ plugin: pluginName() })}\n`);
      const previous = process.env.AGENT_HOME;
      process.env.AGENT_HOME = home;
      try {
        await expect(installDependencies({ checkout: outer })).rejects.toThrow('would let its scripts write all of');
      } finally {
        process.env.AGENT_HOME = previous;
      }
    }
  );

  test('refuses a folder with no package.json', async () => {
    await expect(installDependencies({ checkout: root })).rejects.toThrow('with a package.json');
  });

  test.skipIf(!canSandbox)(
    "runs the install's scripts in the sandbox: they write the checkout, nothing outside it, and see no token the server holds",
    async () => {
      const outside = realpathSync(mkdtempSync(join(tmpdir(), 'install-outside-')));
      const escaped = join(outside, 'escaped.txt');
      const dir = project('confined', {
        name: 'confined',
        scripts: {
          postinstall: `echo "[$ACME_API_TOKEN]" > inside.txt && (echo out > ${escaped} || true)`
        }
      });
      process.env.ACME_API_TOKEN = 'leaked';
      try {
        const result = await installDependencies({ checkout: dir });

        expect(result).toMatchObject({ packageManager: 'bun', confined: true, ok: true });
        expect(readFileSync(join(dir, 'inside.txt'), 'utf8')).toBe('[]\n');
        expect(existsSync(escaped)).toBe(false);
      } finally {
        delete process.env.ACME_API_TOKEN;
        rmSync(outside, { recursive: true, force: true });
      }
    },
    60_000
  );

  test.skipIf(!canSandbox)(
    "installs a .env a package ships, while the checkout's own .env stays unreadable, linked in or not",
    async () => {
      const dir = project('package-env', {
        name: 'package-env',
        scripts: {
          postinstall: [
            'mkdir -p node_modules/shipped',
            'echo fixture > node_modules/shipped/.env',
            'cat node_modules/shipped/.env > shipped.txt',
            'ln -s ../../app/.env node_modules/shipped/linked.env',
            '(cat node_modules/shipped/linked.env > linked.txt 2>/dev/null || true)',
            '(cat app/.env > own.txt 2>/dev/null || true)'
          ].join(' && ')
        }
      });
      // Not at the root, where Bun would load it before the install runs.
      mkdirSync(join(dir, 'app'));
      writeFileSync(join(dir, 'app', '.env'), 'ACME_SECRET=1\n');

      const result = await installDependencies({ checkout: dir });

      expect(result).toMatchObject({ confined: true, ok: true });
      expect(readFileSync(join(dir, 'shipped.txt'), 'utf8')).toBe('fixture\n');
      expect(readFileSync(join(dir, 'linked.txt'), 'utf8')).toBe('');
      expect(readFileSync(join(dir, 'own.txt'), 'utf8')).toBe('');
    },
    60_000
  );
});
