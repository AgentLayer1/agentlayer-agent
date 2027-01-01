import { FOLDERS } from '@/config';
import { effectiveSettings, readUserSettings } from '@/home/settings-scope';
import { shellGuard } from '@/hooks/guard';
import { policyDecision } from '@/hooks/policy';
import type { HostAdapter, PolicyDecision, ToolCall } from '@/hosts/contract';
import { log as baseLog } from '@/shared/log';

const log = baseLog.session.with('policy');

interface HomeCall {
  readonly call: ToolCall;
  /** The folder a relative path or a shell command is read against; the home when absent. */
  readonly cwd?: string;
  /** Folders the host keeps for the session itself. */
  readonly hostFolders?: string[];
}

/**
 * What the home decides about a tool call for a host that can't hold its rules itself: the shell guard first, then the
 * rules in its settings. Null means nothing in the home speaks to the call. A check that fails refuses the call and says
 * why, since a policy that can't be read can't let anything through.
 */
export const decideForHome = (
  { guard, launchDir }: Pick<HostAdapter, 'guard' | 'launchDir'>,
  { call, cwd = FOLDERS.HOME, hostFolders = [] }: HomeCall
): PolicyDecision => {
  try {
    const refusal =
      call.kind === 'shell' ? shellGuard(call.command, cwd, FOLDERS.HOME, guard, { launch: launchDir() }) : undefined;
    if (refusal) {
      return { decision: 'deny', reason: refusal };
    }
    const { settings: userSettings, problem } = readUserSettings();
    if (problem) {
      log.warn(`the operator's own Claude rules are left out: ${problem}`);
    }
    return policyDecision(call, {
      home: FOLDERS.HOME,
      cwd,
      settings: effectiveSettings(FOLDERS.HOME, userSettings),
      hostFolders,
      shell: guard.powershellOn(process.platform) ? 'powershell' : 'posix'
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      decision: 'deny',
      reason: `The agent's policy check failed, so every call is refused until it is fixed: ${reason}`
    };
  }
};
