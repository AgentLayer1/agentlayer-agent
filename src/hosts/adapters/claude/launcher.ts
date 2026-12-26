import { claudeSubscriptionOf } from '@/config';
import { mkdirSync } from '@/shared/home-files';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { readTextIfExists } from '@/shared/text';
import { writeFileAtomic } from '@/shared/utils';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The `agent` shell command (`templates/shell/agent.sh`) starts Claude Code with what a home's launcher prints; its
 * `--codex` needs none. The launcher sits beside the subscription file in `.state/secrets/`, the one folder the agent
 * can neither read nor write, because the operator's shell runs it outside the sandbox: a launcher the agent could edit
 * would be a way out.
 */
export const launcherOf = (home: string): string => join(dirname(claudeSubscriptionOf(home)), 'launch.js');

const LAUNCHER_TEMPLATE = join(PLUGIN_SOURCE_ROOT, 'templates', 'shell', 'launch.js');

/** The `agent()` the operator pastes into their shell profile once. */
export const AGENT_FUNCTION_TEMPLATE = join(PLUGIN_SOURCE_ROOT, 'templates', 'shell', 'agent.sh');

/** Writes the home's launcher from the template when it's missing or differs. True when it wrote. */
export const refreshLauncher = (home: string): boolean => {
  const target = launcherOf(home);
  const template = readFileSync(LAUNCHER_TEMPLATE, 'utf-8');
  if (readTextIfExists(target) === template) {
    return false;
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  writeFileAtomic(target, template, 0o600);
  return true;
};

const RC_FILES = ['.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.profile'];

interface AgentFunction {
  path: string;
  /** The function's lines, with the comment line above it when it's ours. */
  lines: string[];
}

const COMMENT = '# AgentLayer:';

/** Every `agent()` in the shell profiles that starts Claude Code with an agent's own account, in file order. */
export const agentFunctions = (userDir: string): AgentFunction[] =>
  RC_FILES.map((name) => join(userDir, name)).flatMap((path) => {
    const lines = readTextIfExists(path).split('\n');
    return lines.flatMap((line, start): AgentFunction[] => {
      const end =
        line.trim() === 'agent() {' ? lines.findIndex((each, index) => index > start && each.trim() === '}') : -1;
      const body = lines.slice(start, end + 1);
      if (end === -1 || !body.some((each) => each.includes('.env.claude.json'))) {
        return [];
      }
      const commented = lines[start - 1]?.startsWith(COMMENT) ?? false;
      return [
        {
          path,
          lines: commented ? [lines[start - 1] ?? '', ...body] : body
        }
      ];
    });
  });

export interface AgentCommand {
  current: boolean;
  /** The profiles still ending on an older `agent()`. */
  older: string[];
}

/** What an `agent()` holds once it can start each host on an agent's own account. */
export const AGENT_STARTS = { claude: 'launch.js', codex: '= "--codex" ]' } as const;

/** Whether a shell profile defines an `agent()` that `starts` the host, judged by each file's last one, the one a shell keeps. */
export const agentCommand = (userDir: string, starts: string = AGENT_STARTS.claude): AgentCommand => {
  const last = [...new Map(agentFunctions(userDir).map((found) => [found.path, found])).values()];
  const older = last
    .filter(({ lines }) => !lines.some((line) => !line.trim().startsWith('#') && line.includes(starts)))
    .map(({ path }) => path);
  return { current: older.length < last.length, older };
};
