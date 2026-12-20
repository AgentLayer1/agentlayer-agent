import type { FootprintItem, Machine } from '@/footprint/items';
import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import type { SessionPlace, StartInput } from '@/sessions/launch';
import type { HomeState } from '@/workstations/sidebar/entry';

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

/** How a workstation shows the web sidebar page. */
export interface WorkstationSidebar {
  /** Puts the agent's page in the workstation, said in one line; `ok` is false when it couldn't. */
  install: (page: string, agentName: string) => { ok: boolean; line: string };
  /** Has the workstation open the agent's page in new windows; a config it can't read is left as it is. */
  remember: (page: string, agentName: string) => 'written' | 'present' | 'unreadable';
  /** Whether the workstation opens this page in new windows, which is what being set up means. */
  shown: (page: string) => boolean;
  /** Whether it opens any agent's page in new windows: the machine uses the sidebar there. */
  inUse: () => boolean;
  /** The workspace the operator is in now, where a click that opens a session opens it. */
  activeWorkspace: () => string | null;
}

/** What a workstation's own CLI verbs (`workstations <name> <verb>`) read from the command line. */
export interface CommandArgs {
  verb: string | undefined;
  flag: (name: string) => string | undefined;
  bool: (name: string) => boolean;
}

/**
 * A place the operator works in: what the plugin can do there, each optional part absent where it can't. Which one is
 * in use is read from where a session runs (`locate`) and what the machine has (`installed`), never assumed. Core code
 * reaches workstations only through `src/workstations/registry.ts`.
 */
export interface Workstation {
  /** Stored in session places, the runner lock, alert lists and the sidebar's `?host=`, so it never changes. */
  name: string;
  installed: () => boolean;
  /** Where this process runs inside the workstation, from the environment it inherited; null outside it. */
  locate: (env: Readonly<Record<string, string | undefined>>) => SessionPlace | null;
  /** Opens a session running the prompt beside `place`, one `locate` returned, and says where it opened. */
  start?: (input: StartInput, place: SessionPlace) => string;
  alert?: AlertAdapter;
  notes?: NoteAdapter;
  /** Tells the operator new proposals are waiting. */
  announce?: (titles: readonly string[], agentName: string) => void;
  /** The places the web sidebar links to when it is shown inside this workstation (`?host=<name>`). */
  places?: (state: HomeState) => Places | null;
  sidebar?: WorkstationSidebar;
  /** What it leaves on the machine, for the uninstall footprint. */
  footprint?: (machine: Machine) => FootprintItem[];
  /** Gitignored folders of its own a repo keeps, which a new worktree copies. */
  localDirs?: readonly string[];
  /** Its own CLI verbs, which need no home. Returns the exit code. */
  command?: (args: CommandArgs) => number;
}
