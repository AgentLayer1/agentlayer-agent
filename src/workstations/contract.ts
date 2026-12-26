import type { FootprintItem, Machine } from '@/footprint/items';
import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import type { SessionPlace, StartInput } from '@/sessions/launch';
import type { HomeState } from '@/workstations/sidebar/entry';

interface PlaceLink {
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
  /** Puts the page of the agent at `home` in the workstation, said in one line; `ok` is false when it couldn't. */
  install: (home: string, agentName: string) => { ok: boolean; line: string };
  /** Has new windows open the page of the agent at `home`, without opening it now; a config it can't read is left as it is. */
  remember: (home: string, agentName: string) => 'written' | 'present' | 'unreadable';
  /** Whether the workstation opens the page of the agent at `home` in new windows, which is what being set up means. */
  shown: (home: string) => boolean;
  /**
   * The workspace at `home` where its clicks open a session or a file, made and titled `agentName` when none is; null
   * when the workstation can't say.
   */
  workspaceFor: (home: string, agentName: string) => string | null;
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
  /** Shows one of the home's files, in `workspace` when given; throws with why when it couldn't. */
  openFile?: (home: string, path: string, workspace: string | null) => void;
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
