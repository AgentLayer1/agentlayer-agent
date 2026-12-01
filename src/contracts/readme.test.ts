import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { TOOLS } from '@/tools';

const README = readFileSync(join(PLUGIN_SOURCE_ROOT, 'README.md'), 'utf-8');
const SKILLS = join(PLUGIN_SOURCE_ROOT, 'skills');

const skills = readdirSync(SKILLS).filter((name) => existsSync(join(SKILLS, name, 'SKILL.md')));
const playbooks = skills.flatMap((name) => {
  const dir = join(SKILLS, name, 'references', 'playbooks');
  return existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf-8' }).filter((file) => file.endsWith('.md')) : [];
});

const floor = (pattern: RegExp): number => Number(README.match(pattern)?.[1]);

describe("the README's counts", () => {
  test('are floors the skills, playbooks and tools the plugin ships still clear', () => {
    const floors = {
      skills: floor(/\*\*(\d+)\+ \[skills\]/),
      playbooks: floor(/(\d+)\+ playbooks/),
      tools: floor(/\*\*(\d+)\+ \[MCP tools\]/)
    };
    expect(Object.values(floors).every((value) => value > 0)).toBe(true);
    expect(floors.skills).toBeLessThanOrEqual(skills.length);
    expect(floors.playbooks).toBeLessThanOrEqual(playbooks.length);
    expect(floors.tools).toBeLessThanOrEqual(TOOLS.length);
  });
});
