import { log } from '@/shared/log';
import type { Note } from './ledger';

/**
 * What an adapter may need to deliver a note: the agent's name, for the notification's title.
 */
export interface NoteContext {
  agentName: string;
}

/**
 * A place a note can reach the operator: a report file, a notification, a workspace app, a chat. The core works
 * with any of them and imports none.
 */
export interface NoteAdapter {
  name: string;
  /**
   * Runs even when `AGENT_NOTES_DELIVER` leaves it out, so a home with nothing else set up still keeps every note.
   */
  always?: boolean;
  /**
   * Whether this adapter can reach the operator from here (an app is installed, the session it notifies is open).
   */
  available: () => boolean;
  /**
   * Hands one new note over; throws when it couldn't.
   */
  deliver?: (note: Note, context: NoteContext) => void | Promise<void>;
}

/** An adapter a home's setting may still name, and the one that took its place. */
const RETIRED: Readonly<Record<string, string>> = { cmux: 'macos' };

/**
 * The adapters to use: every available one, or only those `AGENT_NOTES_DELIVER` names (comma-separated) and the
 * always-on ones.
 */
export const chosenAdapters = (
  adapters: readonly NoteAdapter[],
  env: Readonly<Record<string, string | undefined>>
): NoteAdapter[] => {
  const named = (env.AGENT_NOTES_DELIVER ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => RETIRED[name] ?? name);
  return adapters.filter(
    (adapter) => (adapter.always || named.length === 0 || named.includes(adapter.name)) && adapter.available()
  );
};

/**
 * Delivers one note through each adapter and says which took it; one that fails is logged and the rest still run.
 */
export const deliverNote = async (
  note: Note,
  adapters: readonly NoteAdapter[],
  context: NoteContext
): Promise<string[]> => {
  const results = await Promise.all(
    adapters.map(async (adapter) => {
      if (!adapter.deliver) {
        return null;
      }
      try {
        await adapter.deliver(note, context);
        return adapter.name;
      } catch (error) {
        log
          .with('notes')
          .warn(`${adapter.name} didn't deliver ${note.id}: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    })
  );
  return results.filter((name): name is string => name !== null);
};
