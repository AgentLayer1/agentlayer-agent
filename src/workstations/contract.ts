import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import type { SessionLauncher } from '@/sessions/launch';
import type { HomeState } from '@/sidebar/entry';

export interface PlaceLink {
  label: string;
  href: string;
}

/**
 * Where the web sidebar, shown inside a workstation, can take the operator: the workstation's word for going there,
 * and a link per place, each one the workstation opens itself.
 */
export interface Places {
  label: string;
  links: PlaceLink[];
}

/**
 * A workstation the operator works in (cmux today): what the plugin can do there, each part absent where it can't.
 * Core code reaches one only through `WORKSTATIONS` in src/adapters.ts.
 */
export interface Workstation {
  name: string;
  launcher?: SessionLauncher;
  alert?: AlertAdapter;
  notes?: NoteAdapter;
  /** Tells the operator new proposals are waiting. */
  announce?: (titles: readonly string[], agentName: string) => void;
  /** The places the web sidebar links to when it is shown inside this workstation (`?host=<name>`). */
  places?: (state: HomeState) => Places | null;
}
