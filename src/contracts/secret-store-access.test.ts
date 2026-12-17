import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isStorable } from '@/shared/env';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';

// The one module that reaches the OS credential store, and the preload that stands in for it in tests.
const ALLOWED = new Set(['src/shared/keystore/adapters/system.ts', 'src/test.ts']);

describe('the system secret store', () => {
  test("is reached only through the system store, which names only this plugin's items", () => {
    const files = ['src', 'skills', 'mods'].flatMap((root) =>
      [...new Bun.Glob('**/*.{ts,tsx}').scanSync(join(PLUGIN_SOURCE_ROOT, root))].map((file) => `${root}/${file}`)
    );
    expect(files.length).toBeGreaterThan(200);
    const callers = files.filter(
      (file) =>
        !file.endsWith('.test.ts') &&
        !ALLOWED.has(file) &&
        /Bun\s*\.\s*secrets|\bsecrets\s*\}\s*from\s*['"]bun['"]/.test(
          readFileSync(join(PLUGIN_SOURCE_ROOT, file), 'utf-8')
        )
    );
    expect(callers).toEqual([]);
  });

  test('every key read by name with secret() is one the keys CLI may store', () => {
    const named = ['src', 'skills'].flatMap((root) =>
      [...new Bun.Glob('**/*.{ts,tsx}').scanSync(join(PLUGIN_SOURCE_ROOT, root))]
        .filter((file) => !/\.test\.tsx?$/.test(file))
        .flatMap((file) => [
          ...readFileSync(join(PLUGIN_SOURCE_ROOT, root, file), 'utf-8').matchAll(/\bsecret\(\s*'([A-Z0-9_]+)'\s*\)/g)
        ])
        .map(([, key]) => key ?? '')
    );
    expect(named.length).toBeGreaterThan(2);
    expect(named.filter((key) => !isStorable(key))).toEqual([]);
  });
});
