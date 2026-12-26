import type { NoteAdapter } from '@/notes/adapter';
import { sendAlert, type AlertAdapter } from '@/responsibilities/alerts';

/** Notes as notifications, through the first way there is to show one. */
export const noticeAdapter = (alerts: readonly AlertAdapter[]): NoteAdapter => ({
  name: 'macos',
  // TODO(windows): no desktop notification off macOS yet; the report still carries every note.
  available: () => alerts.some((alert) => alert.available()),
  deliver: async (note, { agentName }) => {
    if ((await sendAlert(alerts, `${agentName} · Note`, note.title)) === null) {
      throw new Error('no notification could be shown.');
    }
  }
});
