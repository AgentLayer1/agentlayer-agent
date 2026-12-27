#!/usr/bin/env bun
/**
 * Brings the `agent` command in the operator's shell profile up to the plugin's own: `bun agent-command.ts
 * --home=<agent home>`, run in the operator's own terminal, since the agent can write neither the profile nor the copy
 * kept of it. With `--check`, which the upgrade runs, it writes nothing and says what the profile holds, with the line
 * to hand over when that is an older one.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { shellQuoted } from '../../../src/shared/shell-quote';
import { AgentCommandState, agentCommandState, profileNow, setUpAgentCommand } from './claude-account';

const check = (home: string): object => {
  const profile = profileNow();
  const state = agentCommandState(profile);
  const command = `( bun ${shellQuoted(import.meta.path)} --home=${shellQuoted(home)} )`;
  return { state, profile, ...(state === AgentCommandState.Older ? { command } : {}) };
};

const { values } = parseArgs({ options: { home: { type: 'string' }, check: { type: 'boolean' } } });
const home = values.home ? resolve(values.home) : '';
if (!home || !existsSync(join(home, '.state'))) {
  console.error('Usage: bun agent-command.ts --home=<agent home> [--check]');
  process.exitCode = 1;
} else if (values.check) {
  console.log(JSON.stringify(check(home), null, 2));
} else {
  console.log(`${setUpAgentCommand(home)}\nOpen a new terminal to use it.`);
}
