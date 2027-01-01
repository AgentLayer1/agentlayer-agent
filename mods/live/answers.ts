import type { EngineInterface } from 'claude-code';

import { repeat } from '../shared/repeat';

// How often a resting session looks for an answer given in the inbox; the sender waits a little longer than this.
const LOOK_MS = 3_000;

async function fileOf($: EngineInterface): Promise<string> {
  const [root, id] = await Promise.all([$.session.root(), $.session.id()]);
  return `${root}/.state/secrets/answers/${id}.json`;
}

const textIn = (raw: string): string => {
  try {
    const data: unknown = JSON.parse(raw);
    return typeof data === 'object' && data !== null && 'text' in data && typeof data.text === 'string' ? data.text.trim() : '';
  } catch {
    return '';
  }
};

// The sender takes the file back when nobody came for it, so only the one that removed it may act on it.
async function take($: EngineInterface): Promise<void> {
  const file = await fileOf($);
  const found = await $.fs.stat(file).catch(() => undefined);
  if (!found) {
    return;
  }
  const text = textIn(await $.fs.read(file).catch(() => ''));
  const removed = await $.fs.remove(file, { ifVersion: found.version ?? 0 }).catch(() => undefined);
  const isOurs = removed?.isDeleted === true;
  if (text && isOurs) {
    await $.prompt.submit({ text, asUser: true });
  }
}

let looking: { cancel: () => void } | undefined;

/**
 * Listens, while this session rests, for the operator's answer to a question it left (src/sessions/deliver.ts), and says
 * it as their own message. It stops at the first turn, and a session at a dialog never listens: a message can't answer one.
 */
export function listen($: EngineInterface, isResting: boolean): void {
  looking?.cancel();
  looking = isResting ? repeat($, LOOK_MS, () => take($)) : undefined;
}
