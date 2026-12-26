import type { HostName } from '@/hosts/contract';

/**
 * The command each host resumes a session with, before its id.
 */
const RESUME_PREFIX: Record<HostName, string> = {
  claude: 'claude --resume',
  codex: 'codex resume',
  antigravity: 'agy --resume'
};

/** Codex keeps a session in the folder of the account it ran on, so only that account resumes it. */
const OWN_CODEX_RESUME = 'agent --codex resume';

export const resumeCommand = (host: HostName, id: string, ownCodexAccount = false): string =>
  `${ownCodexAccount ? OWN_CODEX_RESUME : RESUME_PREFIX[host]} ${id}`;

const PREFIXES = [OWN_CODEX_RESUME, ...Object.values(RESUME_PREFIX)].join('|');

/**
 * Any host's resume command for a session id; group 1 is the id.
 */
export const RESUME_COMMAND = new RegExp(`(?:${PREFIXES}) ([0-9A-Za-z-]+)`);

/**
 * A session card's resume line in a radar report; group 1 is the whole command.
 */
export const RESUME_LINE = new RegExp(`↳\\s*\`?((?:${PREFIXES}) [^\\n\`]+)\`?`);
