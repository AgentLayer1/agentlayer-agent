import { relative } from 'node:path';
import { promptLaunch, type SessionLauncher, type StartInput } from '@/sessions/launch';
import { callCmux, CMUX_NAME, type CmuxCall } from './app';

/**
 * The `cmux new-surface` call that opens a session as a focused tab in the workspace its click picked, else the
 * workspace of the session that started it.
 * `new-surface` takes no environment, so the shell reads the prompt from its quoted path relative to the home: neither
 * the prompt's text nor the home's path is parsed as shell.
 */
const surfaceArgs = ({ home, promptFile, launcher }: StartInput, workspaceId: string): string[] => {
  const promptPath = relative(home, promptFile);
  if (promptPath.startsWith('..')) {
    throw new Error(`The prompt file isn’t a plain path inside the home: ${promptFile}`);
  }
  return [
    'new-surface',
    '--workspace',
    workspaceId,
    '--working-directory',
    home,
    '--focus',
    'true',
    '--command',
    promptLaunch(launcher, promptPath)
  ];
};

/**
 * The cmux launcher over a given cmux runner, so a test can watch the calls without cmux.
 */
export const cmuxLauncherWith = (run: (args: string[]) => CmuxCall): SessionLauncher => ({
  name: CMUX_NAME,
  locate: (env) => {
    const surfaceId = env.CMUX_SURFACE_ID;
    const workspaceId = env.CMUX_WORKSPACE_ID;
    return surfaceId && workspaceId ? { adapter: CMUX_NAME, surfaceId, workspaceId } : null;
  },
  start: (input, place) => {
    const { workspaceId } = place;
    if (!workspaceId) {
      throw new Error('cmux has no workspace to open it in.');
    }
    const args = surfaceArgs(input, workspaceId);
    // Selecting first brings the new tab into view; a failed select still opens it.
    run(['select-workspace', '--workspace', workspaceId]);
    const result = run(args);
    if (!result.ok) {
      throw new Error(result.output || 'cmux didn’t open a tab.');
    }
    return 'Opened it in a new tab.';
  }
});

export const cmuxLauncher = cmuxLauncherWith(callCmux);
