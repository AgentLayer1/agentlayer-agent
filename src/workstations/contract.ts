import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import type { SessionLauncher } from '@/sessions/launch';
import type { HomeState } from '@/sidebar/entry';
import type { Work } from '@/work/model';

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
  /**
   * Opens a session beside this one.
   */
  launcher?: SessionLauncher;
  /**
   * Tells the operator something now.
   */
  alert?: AlertAdapter;
  /**
   * Delivers a note.
   */
  notes?: NoteAdapter;
  /**
   * Tells the operator new proposals are waiting.
   */
  announce?: (titles: readonly string[], agentName: string) => void;
  /**
   * Redraws the workstation's own view of the home and says how it went; never throws.
   */
  refresh?: (home: string, work: Work) => string;
  /**
   * Whether the home shows in the workstation's own view.
   */
  joined?: (home: string) => boolean;
  /**
   * The places the web sidebar links to when it is shown inside this workstation.
   */
  places?: (state: HomeState) => Places | null;
}
