import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import type { StartInput } from '@/sessions/launch';

/**
 * A place the operator works in: what the plugin can do there, each optional part absent where it can't. Core code
 * reaches workstations only through `src/workstations/registry.ts`.
 */
export interface Workstation {
  /** Never changes: it is how a test and a log line name it. */
  name: string;
  /** Whether this process runs under it, read from the environment it inherited. */
  isHere: (env: Readonly<Record<string, string | undefined>>) => boolean;
  /** Opens a session running the prompt, and says where it opened; throws with why when it couldn't. */
  start?: (input: StartInput) => string;
  /** Shows one of the home's files; throws with why when it couldn't. */
  openFile?: (home: string, path: string) => void;
  alert?: AlertAdapter;
  notes?: NoteAdapter;
  /** Tells the operator new proposals are waiting. */
  announce?: (titles: readonly string[], agentName: string) => void;
}
