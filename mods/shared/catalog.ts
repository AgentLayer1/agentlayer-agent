// Pure data, no 'claude-code' import: the features register their commands from here, and the
// dashboard's Capabilities page reads the same list, so the two can't drift.

export interface ModCommand {
  name: string;
  description: string;
  argumentHint?: string;
  immediate?: boolean;
}

export interface ModFeature {
  /** The feature's folder under mods/, which register.ts imports. */
  id: string;
  title: string;
  summary: string;
  where: string;
  /** What a Codex session has in its place, if anything. */
  onCodex: string;
  commands: readonly ModCommand[];
  tools: readonly string[];
}

export const COMMANDS_FEATURE = {
  id: 'commands',
  title: 'Instant commands',
  summary:
    "Capture a thought, log a lesson, see today or copy this conversation's session id, answered at once without a model turn.",
  where: 'slash commands · the Today and Session rows above the prompt',
  onCodex: 'Say it to the agent ("capture this", "what\'s today?"), which takes a turn; /status shows the session id.',
  commands: [
    {
      name: 'capture',
      description: 'Drop a thought into the knowledge inbox (no Claude turn)',
      argumentHint: '<text>',
      immediate: true
    },
    {
      name: 'lesson',
      description: 'Log a correction to the feedback log (no Claude turn)',
      argumentHint: '<text>',
      immediate: true
    },
    { name: 'today', description: "Overdue work, what's due today and the last sync (no Claude turn)" },
    { name: 'session', description: "This conversation's session id, with a Copy button (no Claude turn)" }
  ],
  tools: []
} as const satisfies ModFeature;

export const TASKS_FEATURE = {
  id: 'tasks',
  title: 'Tasks',
  summary:
    'Look up a task by id as a card, close or cancel it, and see every task id in a reply as a link that opens its file.',
  where: 'slash command · a task card above the prompt · links in replies',
  onCodex: "Ask the agent to show, close or cancel a task; ids in a reply aren't links.",
  commands: [
    {
      name: 'task',
      description: 'Show a task, or close or cancel it (no Claude turn)',
      argumentHint: '<id> [done|cancel]',
      immediate: true
    }
  ],
  tools: []
} as const satisfies ModFeature;

export const MANUALS_FEATURE = {
  id: 'manuals',
  title: 'Repo manuals',
  summary:
    "The first file read or written in a granted code repo, or named by absolute path in a shell command, attaches that repo's CLAUDE.md or AGENTS.md, once, and again after a compaction or /clear.",
  where: 'tool results · a 📎 line above the prompt',
  onCodex: "The agent's own manual tells it to read a repo's AGENTS.md before working there; nothing attaches it.",
  commands: [{ name: 'manuals', description: 'Repo instructions attached to this conversation (no Claude turn)' }],
  tools: []
} as const satisfies ModFeature;

export const REPORTS_FEATURE = {
  id: 'reports',
  title: 'Session reports',
  summary:
    "The reports this conversation wrote or edited, its own and its subagents', its project documents and anything attached by hand, until dismissed; a report with an HTML page shows the page.",
  where: 'slash command · a 📎 row above the prompt',
  onCodex: "The dashboard's Reports page lists every report, not one session's.",
  commands: [
    {
      name: 'reports',
      description: 'Reports this conversation wrote or attached (no Claude turn)',
      argumentHint: '[attach <path>…]'
    }
  ],
  tools: []
} as const satisfies ModFeature;

export const SYNC_FEATURE = {
  id: 'sync',
  title: 'Sync progress',
  summary:
    "Sync's step, elapsed time and what it is clearing, live while it runs; its report quotes counted numbers instead of a tally.",
  where: 'above the prompt',
  onCodex: 'Sync says each step in the chat as it goes.',
  commands: [],
  tools: ['sync_stats']
} as const satisfies ModFeature;

export const NOTICES_FEATURE = {
  id: 'notices',
  title: 'Notices',
  summary:
    'The top upgrade or sync nudge, with a button that runs it and one that snoozes it until tomorrow; also the Tab suggestion.',
  where: 'above the prompt · toast for an alert',
  onCodex: 'The session-start banner carries the same nudges, with no button.',
  commands: [],
  tools: []
} as const satisfies ModFeature;

export const QUEUE_FEATURE = {
  id: 'queue',
  title: 'Queue a prompt',
  summary:
    'Line up prompts while a task runs; each goes out as its own turn once the one before it ends, never mid-task.',
  where: 'slash command · a ⏳ count above the prompt',
  onCodex: 'Codex queues a message of its own while it works.',
  commands: [
    {
      name: 'queue',
      description: 'Send a prompt after the current task ends, one per turn',
      argumentHint: '<prompt> | clear',
      immediate: true
    }
  ],
  tools: []
} as const satisfies ModFeature;

export const SETUP_FEATURE = {
  id: 'setup',
  title: 'Setup prompt',
  summary: "In a folder that isn't an agent home yet, a row with a button that runs init; also the Tab suggestion.",
  where: 'above the prompt',
  onCodex: 'The session-start banner names the command to run.',
  commands: [],
  tools: []
} as const satisfies ModFeature;

export const HEARTBEAT_FEATURE = {
  id: 'heartbeat',
  title: 'Proposals and the heartbeat',
  summary:
    "Start, put off or dismiss what the agent surfaced (its proposals and notes), and make one tab the heartbeat's runner, which spawns its model work as background agents and guards them, with no model turn for either.",
  where: 'slash commands · one line above the prompt in the runner tab',
  onCodex:
    'The inbox in the sidebar starts, puts off and dismisses; Oppi for Mac or a terminal runs the heartbeat on Codex.',
  commands: [
    {
      name: 'message',
      description:
        "Start a message's session, put it off until morning, or dismiss it: a proposal or a note (no Claude turn)",
      argumentHint: '<start|later|dismiss> <id>',
      immediate: true
    },
    {
      name: 'heartbeat',
      description:
        "Make this tab the heartbeat's runner (in the runner, its status), at an interval when one is given (55m unless set); off releases it; list shows every job and where it stands; now wakes the heartbeat, scout asks for one scouting run, and run, pause or resume <job> acts on one job, from any tab",
      argumentHint: '[list | 15m | 2h | off | now | scout | run <job> | pause <job> | resume <job>]',
      immediate: true
    }
  ],
  tools: []
} as const satisfies ModFeature;

export const LIVE_FEATURE = {
  id: 'live',
  title: 'Live sessions',
  summary:
    "Each session in the home says what it's doing (working, waiting on you, asking permission, idle) for the dashboard's Live now.",
  where: 'the dashboard · Sessions',
  onCodex: "Codex's hooks say working and idle, never that it waits on you.",
  commands: [],
  tools: []
} as const satisfies ModFeature;

export const AGENTS_FEATURE = {
  id: 'agents',
  title: 'Agent rows',
  summary: "Each subagent's row shows its name, what it's doing, and a bar for how much of its context it has used.",
  where: 'the agent rows under the prompt, in the terminal',
  onCodex: 'Codex draws its own agent rows.',
  commands: [],
  tools: []
} as const satisfies ModFeature;

export const SIDEBAR_FEATURE = {
  id: 'sidebar',
  title: 'Sidebar refresh',
  summary:
    "A file this conversation writes or edits in the home shows in the sidebar's Recent within seconds, with no model turn.",
  where: 'the sidebar page',
  onCodex: "The sidebar catches up at the heartbeat's next tick, or when the dashboard is refreshed.",
  commands: [],
  tools: []
} as const satisfies ModFeature;

export const MOD_FEATURES: readonly ModFeature[] = [
  COMMANDS_FEATURE,
  TASKS_FEATURE,
  MANUALS_FEATURE,
  REPORTS_FEATURE,
  SYNC_FEATURE,
  NOTICES_FEATURE,
  QUEUE_FEATURE,
  HEARTBEAT_FEATURE,
  LIVE_FEATURE,
  SETUP_FEATURE,
  AGENTS_FEATURE,
  SIDEBAR_FEATURE
];
