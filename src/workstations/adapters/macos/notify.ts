import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import { log } from '@/shared/log';

/**
 * A text as an AppleScript string literal: backslashes and quotes escaped, so nothing in it runs as script.
 */
export const appleScriptString = (text: string): string => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

const OSASCRIPT = 'osascript';

/**
 * Notes as a plain macOS notification. A click can't open the note, so the notification says where it is.
 */
export const macNotesAdapterWith = (run: (argv: string[]) => Promise<boolean>, platform: string): NoteAdapter => ({
  name: 'macos',
  group: 'notify',
  // TODO(windows): no desktop notification off macOS yet; the report still carries every note.
  available: () => platform === 'darwin',
  deliver: async (note, { agentName }) => {
    const script = `display notification ${appleScriptString(`${note.title} · in reports/notes`)} with title ${appleScriptString(`${agentName} · Note`)}`;
    if (!(await run([OSASCRIPT, '-e', script]))) {
      throw new Error('osascript didn’t show the notification.');
    }
  }
});

/** A responsibility's alert as a plain macOS notification. */
export const macAlertWith = (run: (argv: string[]) => Promise<boolean>, platform: string): AlertAdapter => ({
  name: 'mac',
  available: () => platform === 'darwin',
  deliver: async (title, body) => {
    const script = `display notification ${appleScriptString(body)} with title ${appleScriptString(title)}`;
    if (!(await run([OSASCRIPT, '-e', script]))) {
      throw new Error('osascript didn’t show the notification.');
    }
  }
});

export const macAlert = macAlertWith(
  async (argv) => (await Bun.spawn(argv, { stdout: 'ignore', stderr: 'ignore', timeout: 10_000 }).exited) === 0,
  process.platform
);

export const macNotesAdapter = macNotesAdapterWith(
  async (argv) => (await Bun.spawn(argv, { stdout: 'ignore', stderr: 'ignore', timeout: 10_000 }).exited) === 0,
  process.platform
);

/** What a notification says of proposals that were just added. */
export const announcementOf = (titles: readonly string[], agentName: string): { title: string; body: string } => ({
  title: `${agentName} · ${titles.length === 1 ? 'Proposal' : `${titles.length} proposals`}`,
  body: titles.join('; ')
});

/** Tells the operator that proposals were added, as a plain macOS notification. */
export const macProposalsAnnouncer = (titles: readonly string[], agentName: string): void => {
  if (process.platform !== 'darwin' || titles.length === 0) {
    return;
  }
  const { title, body } = announcementOf(titles, agentName);
  Promise.resolve(macAlert.deliver(title, body)).catch((error: unknown) => log.with('proposals').warn(`no notification: ${String(error)}`));
};
