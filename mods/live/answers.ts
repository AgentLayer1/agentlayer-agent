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

// The file goes only once its words are in the conversation: a session stopped with Esc refuses them, and the sender, which
// watches for the file to go, then says they weren't taken. Its version keeps one still being said from being said twice.
let saying: number | undefined;
async function take($: EngineInterface): Promise<void> {
  const file = await fileOf($);
  const found = await $.fs.stat(file).catch(() => undefined);
  const version = found?.version ?? 0;
  if (!found || version === saying) {
    return;
  }
  saying = version;
  const text = textIn(await $.fs.read(file).catch(() => ''));
  const said = text ? await $.prompt.submit({ text, asUser: true }) : undefined;
  if (said && said.drop === undefined) {
    await $.fs.remove(file).catch(() => undefined);
  }
}

let looking: { cancel: () => void } | undefined;

/**
 * Listens, while this session rests, for the operator's answer to a question it left (src/sessions/deliver.ts), and says
 * it as their own message. Outside a home the file is never there. It stops at the first turn, and a session at a dialog
 * never listens: a message can't answer one.
 */
export function listen($: EngineInterface, isResting: boolean): void {
  looking?.cancel();
  looking = isResting ? repeat($, LOOK_MS, () => take($)) : undefined;
}
