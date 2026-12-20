import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';

// A core takes its adapters through its tool and command files, never by import: not a family's registry, its command
// layer or an adapter, nor the report notes the workstations registry lists.
const ADAPTER = /(?:from|import)\s*\(?\s*['"]@\/((workstations|hosts|helpdesk|keystore)\/(registry|command|adapters\/)|reports\/notes)/;
const WIRING = ['tool.ts', 'command.ts', 'registry.ts'];

test.each(['proposals', 'notes', 'heartbeat', 'messages', 'sessions', 'workstations', 'workstations/sidebar'])(
  'the %s core never imports an adapter',
  (domain) => {
    const dir = resolve(PLUGIN_SOURCE_ROOT, 'src', domain);
    const core = readdirSync(dir).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !WIRING.includes(name));
    expect(core.length).toBeGreaterThan(0);
    expect(core.filter((name) => ADAPTER.test(readFileSync(resolve(dir, name), 'utf-8')))).toEqual([]);
  }
);
