import { hostChoiceOf } from '@/config';
import type { HostAdapter, SessionStart } from '@/hosts/contract';
import { DEFAULT_HOST, HOSTS } from '@/hosts/registry';
import { valueAt } from '@/shared/json-block';
import { writeJsonAtomic } from '@/shared/utils';
import { readFileSync } from 'node:fs';

/** A host the operator can choose to open an agent's sessions in. */
export interface SessionHost extends HostAdapter {
  readonly session: SessionStart;
}

const isSessionHost = (host: HostAdapter): host is SessionHost => host.session !== undefined;

export const SESSION_HOSTS: readonly SessionHost[] = HOSTS.filter(isSessionHost);

const savedName = (home: string): unknown => {
  try {
    return valueAt(JSON.parse(readFileSync(hostChoiceOf(home), 'utf-8')), 'sessions');
  } catch {
    return undefined;
  }
};

/**
 * The host this home's sessions open in: the one the operator chose, else Claude Code, where they always opened. Read at
 * each use, so a change reaches the cards already waiting.
 */
export const chosenHost = (home: string): SessionHost => {
  const name = savedName(home);
  const host = SESSION_HOSTS.find((each) => each.name === name) ?? SESSION_HOSTS.find((each) => each === DEFAULT_HOST);
  if (!host) {
    throw new Error('no host can open a session');
  }
  return host;
};

/** Saves which host opens this home's sessions, once it can open one. The one writer of that record. */
export const chooseHost = (home: string, name: string): SessionHost => {
  const host = SESSION_HOSTS.find((each) => each.name === name);
  if (!host) {
    throw new Error(
      `Sessions open in ${SESSION_HOSTS.map((each) => each.name).join(' or ')}, not ${name || 'nothing'}.`
    );
  }
  const problem = host.session.notReady(home);
  if (problem) {
    throw new Error(problem);
  }
  writeJsonAtomic(hostChoiceOf(home), { sessions: host.name });
  return host;
};
