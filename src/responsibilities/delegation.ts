import { FILES } from '@/config';
import { splitFrontmatter } from '@/knowledge/utils';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const SHIPPED_RULES = resolve(import.meta.dir, 'delegation.md');

/**
 * What the agent may do without the operator: the home's `extensions/delegation.md`, else the plugin's own. An
 * unattended run can't write that file (`guardedWrite` in schema.ts), so nothing it reads can widen its own rules.
 */
export const delegationRules = (): string => {
  const own = existsSync(FILES.DELEGATION) ? splitFrontmatter(readFileSync(FILES.DELEGATION, 'utf-8')).body.trim() : '';
  return own || readFileSync(SHIPPED_RULES, 'utf-8').trim();
};
