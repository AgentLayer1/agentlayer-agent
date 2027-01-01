import type { EngineInterface } from 'claude-code';

import { repeat } from '../shared/repeat';
import { isInHome } from './in-home';

// How often a resting session looks for an answer given in the inbox; the sender waits a little longer than this.
const LOOK_MS = 3_000;

const messageIn = (raw: string): { press: string; text: string } => {
  const field = (data: object, name: string): string => {
    const value: unknown = Reflect.get(data, name);
    return typeof value === 'string' ? value : '';
  };
  try {
    const data: unknown = JSON.parse(raw);
    return typeof data === 'object' && data !== null ? { press: field(data, 'press'), text: field(data, 'text') } : { press: '', text: '' };
  } catch {
    return { press: '', text: '' };
  }
};

// Removing the file is what takes the message: of two sessions on one conversation, or a sender giving up just then, only
// one can. The receipt then says whether it went in, since a session stopped with Esc refuses it.
async function take($: EngineInterface): Promise<void> {
  const [root, id] = await Promise.all([$.session.root(), $.session.id()]);
  const folder = `${root}/.state/secrets/answers`;
  const file = `${folder}/${id}.json`;
  const found = await $.fs.stat(file).catch(() => undefined);
  // With no version there is no telling who removed it, so it is left for the sender to take back.
  if (found?.version === undefined) {
    return;
  }
  const { press, text } = messageIn(await $.fs.read(file).catch(() => ''));
  const removed = await $.fs.remove(file, { ifVersion: found.version }).catch(() => undefined);
  if (!removed?.isDeleted) {
    return;
  }
  const said = text ? await $.prompt.submit({ text, asUser: true }).catch(() => undefined) : undefined;
  const taken = said !== undefined && said.drop === undefined;
  await $.fs.write(`${folder}/${id}.said.json`, JSON.stringify({ press, taken })).catch(() => undefined);
}

// Only a home keeps that folder closed to its agents, and Windows has no sandbox to hold a shell to it: anywhere else, an
// agent could leave itself a message that reads as the operator's.
async function isProtected($: EngineInterface): Promise<boolean> {
  return (await $.env.get('OS')) !== 'Windows_NT' && (await isInHome($));
}

let looking: { cancel: () => void } | undefined;
// A yes holds for as long as the session runs; a no is asked again at its next rest, by when the folder may be a home.
let isOpen = false;

/**
 * Listens, while this session rests, for the operator's answer to a question it left (src/sessions/deliver.ts), and says
 * it as their own message. It stops at the first turn, and a session at a dialog never listens: a message can't answer
 * one.
 */
export function listen($: EngineInterface, isResting: boolean): void {
  looking?.cancel();
  looking = isResting
    ? repeat($, LOOK_MS, async () => {
        isOpen ||= await isProtected($);
        if (isOpen) {
          await take($);
        } else {
          looking?.cancel();
        }
      })
    : undefined;
}
