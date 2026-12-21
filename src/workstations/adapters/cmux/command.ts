import { CLI_COMMAND } from '@/shared/naming';
import type { CommandArgs } from '@/workstations/contract';
import { runSettingsCommand } from './settings';

/** `workstations cmux <verb>`: cmux's own verbs, which need no home. Returns the exit code. */
export const runCmuxCommand = ({ verb, flag, bool }: CommandArgs): number => {
  if (verb === 'settings') {
    return runSettingsCommand(flag('file'), bool('json'), flag('launcher'), flag('host'));
  }
  console.error(`Usage: ${CLI_COMMAND} workstations cmux settings --file=<ghostty|cmux> [--launcher=<claude|agent>] [--host=<codex,antigravity>] [--json]`);
  return 1;
};
