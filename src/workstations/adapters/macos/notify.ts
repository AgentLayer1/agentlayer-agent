import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';

/**
 * A text as an AppleScript string literal: backslashes and quotes escaped, so nothing in it runs as script.
 */
export const appleScriptString = (text: string): string => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

const OSASCRIPT = 'osascript';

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

/** Notes as a plain macOS notification. A click can't open the note, so the notification says where it is. */
export const macNotesAdapterWith = (alert: AlertAdapter): NoteAdapter => ({
  name: 'macos',
  // TODO(windows): no desktop notification off macOS yet; the report still carries every note.
  available: alert.available,
  deliver: (note, { agentName }) => alert.deliver(`${agentName} · Note`, `${note.title} · in reports/notes`)
});

export const macNotesAdapter = macNotesAdapterWith(macAlert);
