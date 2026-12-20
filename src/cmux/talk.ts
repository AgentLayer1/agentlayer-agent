import { LAUNCHERS } from '@/adapters';
import { FOLDERS } from '@/config';
import { cachedRootsSync } from '@/responsibilities/load';
import { gatherCards } from '@/responsibilities/status';
import { locateLauncher, startPrompt, type SessionLauncher, type StartContext } from '@/sessions/launch';
import { ACTION_STATUS, type ActionResult } from '@/shared/activity';
import { pluginName } from '@/shared/naming';

/** What a session button talks through: a job (`look`, `turn-on`) or a task or goal (`discuss`). */
export const TALK_TOPICS = ['look', 'turn-on', 'discuss'] as const;
export type TalkTopic = (typeof TALK_TOPICS)[number];

/** `task:<id>` or `goal:<horizon>:<number>`, the refs the discuss skill reads. */
export const DISCUSS_REF = /^(?:task:[A-Za-z0-9-]{1,40}|goal:[a-z]{1,10}:\d{1,3})$/;

/** What Take a look asks, for the lanes whose line is something the operator may have to act on; the page asks the same. */
export const LOOK: Readonly<Record<string, string>> = {
  'needs-you': ' what does it need from me?',
  error: ' why did its last run fail?',
  waiting: ' what is it waiting on, and is it me?'
};

// The slash command the session opens on, built here from the job's lane, never from the page's text.
const promptFor = (topic: TalkTopic, ref: string): string | null => {
  if (topic === 'discuss') {
    return DISCUSS_REF.test(ref) ? `/${pluginName()}:discuss ${ref}` : null;
  }
  const card = gatherCards(cachedRootsSync()).find((job) => job.name === ref);
  const ask = card ? (topic === 'turn-on' ? ' turn it on.' : LOOK[card.group]) : undefined;
  return ask === undefined ? null : `/${pluginName()}:responsibilities About the ${ref} responsibility:${ask}`;
};

/**
 * Opens a session to talk `ref` through, in `workspace` when given, as the sidebar's session buttons do; with
 * no launcher that reaches this place, the line to run by hand.
 */
export const startTalk = (
  topic: TalkTopic,
  ref: string,
  workspace?: string,
  launchers: readonly SessionLauncher[] = LAUNCHERS
): ActionResult => {
  const prompt = promptFor(topic, ref);
  if (!prompt) {
    return { status: ACTION_STATUS.failed, line: `Nothing to talk through for ${ref}.` };
  }
  const context: StartContext = {
    home: FOLDERS.HOME,
    adapters: launchers,
    env: process.env,
    now: new Date(),
    ...(workspace ? { workspace } : {})
  };
  const opened = startPrompt({ id: `talk-${topic}-${ref.replace(/[^\w.-]/g, '-')}`, prompt }, context, locateLauncher(context));
  if ('error' in opened) {
    return { status: ACTION_STATUS.failed, line: `Couldn't open the session: ${opened.error}` };
  }
  return 'manual' in opened
    ? { status: ACTION_STATUS.requested, line: `Run this to open it: ${opened.manual}` }
    : { status: ACTION_STATUS.applied, line: `Opened a session on ${ref}. ${opened.where}` };
};
