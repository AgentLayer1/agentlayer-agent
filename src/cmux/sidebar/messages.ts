import type { CardBadge, HostSection, SectionCard } from 'cmux-custom-manager/sections';
import { isShown } from '../../messages/choices';
import { shellQuoted } from '../../shared/shell-quote';
import { SCHEMA, type HomeEntry, type NoteItem, type ProposalItem } from './data';
import { clock, dayTitle } from './days';
import { isoDay } from './due';
import { consoleTab, focusedSurface, heartbeatRoute } from './heartbeat';
import type { WorkHint } from './placement';
import { placeSession } from './session';
import { ACCENT, categoryKind, GREEN, nowMs, ORANGE, PINK, PURPLE, TEAL, when } from './style';
import { today } from './tasks';

type Message = { kind: 'proposal'; item: ProposalItem } | { kind: 'note'; item: NoteItem };

interface Placed {
  entry: HomeEntry;
  message: Message;
}

// A card's first badge says who made it, and is its filter chip: a session's proposal, the tasks job, any other job, or
// a note, each in its own colour and symbol. Every badge reads in lowercase.
const proposalBadge = (responsibility: string | undefined): CardBadge => {
  if (!responsibility) {
    return { text: 'proposal', color: PINK, icon: 'sparkles' };
  }
  return responsibility === 'tasks'
    ? { text: 'tasks', color: GREEN, icon: 'checklist' }
    : { text: responsibility.toLowerCase(), color: TEAL, icon: 'arrow.triangle.2.circlepath' };
};
const NOTE_BADGE: CardBadge = { text: 'note', color: ACCENT, icon: 'note.text' };

// Its second, when a job made it: the category that job's own card wears.
const categoryBadges = (entry: HomeEntry, responsibility: string | undefined): CardBadge[] => {
  const category = (entry.responsibilities ?? []).find((job) => job.name === responsibility)?.category;
  return category ? [categoryKind(category)] : [];
};

// The INBOX's colour, which the Manager tints its cards with, and so their buttons.
const INBOX_COLOR = PURPLE;

// Every button rests on a faint wash of its tint, so a hover deepens what's already there instead of painting a grey box
// from nothing. The main action carries the tint as its text; the others stay quiet beside it.
export const choiceButton = (label: string, onTap: () => void, tint: string, main = true) =>
  Text(label)
    .font(11)
    .weight('semibold')
    .color(main ? tint : 'secondary')
    .paddingHorizontal(main ? 12 : 9)
    .paddingVertical(5)
    .background(`${tint}${main ? '1f' : '12'}`)
    .cornerRadius(8)
    .hoverBackground(`${tint}${main ? '38' : '26'}`)
    .cursor('pointer')
    .fixedSize('horizontal')
    .onTap(onTap);

/** A card's buttons in one row, held to its leading edge, a step below what's above them. */
export const buttonRow = (buttons: readonly View[]) => HStack({ spacing: 4 }, [...buttons, Spacer({ minLength: 0 })]).paddingTop(3);

// An instant read in this Mac's own zone: its time today, else its day.
export const sentAt = (at: string): string => {
  const sent = new Date(Date.parse(at));
  const day = isoDay(sent.getTime() / 1000);
  const time = `${String(sent.getHours()).padStart(2, '0')}:${String(sent.getMinutes()).padStart(2, '0')}`;
  return day === today() ? clock(time) : dayTitle(day, today());
};

type Tone = 'secondary' | 'tertiary';

// One line of a card's details under a small symbol saying what it is: why now, the next step, a limit, a source.
export const fact = (symbol: string, text: string, tone: Tone, look: { italic?: boolean; oneLine?: boolean } = {}) => {
  const plain = Text(text).font(11).color(tone);
  const styled = look.italic ? plain.italic() : plain;
  return HStack({ spacing: 5, alignment: 'top' }, [
    Image(symbol).font(9).color(tone).frame({ width: 12 }).paddingTop(2),
    look.oneLine ? styled.lineLimit(1).truncation('middle') : styled
  ]);
};

// What tells one kind from the other: where Start places its session, the details, and the face of the closed card.
// The details read the same way for both: what it is in full colour, why and what next a step dimmer, then the limits.
const lookOf = (entry: HomeEntry, message: Message) => {
  if (message.kind === 'proposal') {
    const { item } = message;
    return {
      hint: {
        workspace: item.workspace ?? '',
        folders: item.folder ? [item.folder] : [],
        words: `${item.title} ${item.trigger}`
      } satisfies WorkHint,
      details: () => [
        Text(item.detail).font(11),
        fact('bolt.fill', item.trigger, 'secondary'),
        ...(item.quote ? [fact('quote.opening', item.quote, 'secondary', { italic: true })] : []),
        fact('lock.fill', item.reach, 'tertiary')
      ],
      face: {
        ...(item.estimate ? { span: `~${item.estimate}` } : {}),
        badges: [
          proposalBadge(item.responsibility),
          ...categoryBadges(entry, item.responsibility),
          ...(item.due ? [{ text: item.due.toLowerCase(), color: ORANGE, icon: 'calendar' }] : [])
        ],
        ...(item.trigger ? { summary: item.trigger } : {}),
        searchText: `${item.trigger} ${item.detail}`
      }
    };
  }
  const { item } = message;
  return {
    hint: {
      workspace: item.workspace,
      folders: item.folder ? [item.folder] : [],
      words: `${item.title} ${item.next}`
    } satisfies WorkHint,
    details: () => [
      Text(item.body).font(11),
      fact('arrow.turn.down.right', item.next, 'secondary'),
      VStack(
        { spacing: 1, alignment: 'leading' },
        item.sources.map((source) => fact('paperclip', source, 'tertiary', { oneLine: true }))
      )
    ],
    face: { span: sentAt(item.at), badges: [NOTE_BADGE], summary: item.next, searchText: `${item.body} ${item.next}` }
  };
};

/** A card's button: the CLI verb and arguments it runs in the home's console, worked out at the tap, in the card's colour. */
export interface TypedButton {
  label: string;
  cli: () => string;
  /** The card's main action, its label in the colour; the rest stay quiet. */
  main?: boolean;
  /** Whether it shows now, read as the sidebar redraws; always when absent. */
  shown?: () => boolean;
}

/** A card's button that acts on its own when tapped, without the heartbeat, as a main action. */
export interface TappedButton {
  label: string;
  onTap: () => void;
}

// A console a tap just asked cmux to open isn't registered yet: a second tap meanwhile would open another.
const opening = new Map<string, number>();
const OPENING_MS = 3_000;
// How long a card keeps showing what its last action came to.
export const RESULT_MS = 10 * 60_000;


/**
 * Opens the home's console, the tap's line its first: a pane split below the runner's tab while it's live, else a tab in
 * the workspace this home's sessions would open in. cmux runs the command itself, so nothing is typed into a shell, and
 * the operator's focus stays put. False when there's nowhere to open it.
 */
const openConsole = (entry: HomeEntry, line: string): boolean => {
  const command = entry.consoleCommand;
  if (!command) {
    return false;
  }
  const initial = `${command} --run=${shellQuoted(line)}`;
  const runner = heartbeatRoute(entry.heartbeat);
  if (runner) {
    cmux('surface.split', { surface_id: runner.surfaceId, direction: 'down', initial_command: initial, focus: false });
    return true;
  }
  const placed = placeSession(entry, {}, 'selected');
  if (placed.kind !== 'workspace') {
    return false;
  }
  cmux('surface.create', { workspace_id: placed.id, working_directory: entry.home, initial_command: initial, focus: false });
  return true;
};

/**
 * A card's buttons. Each runs its CLI line in the home's console, which runs only the sidebar's actions, so a tap
 * never lands in a chat's prompt: typed into it when it's open, else it opens below the home without taking focus, the
 * tap as its first line. With no workspace to open it in, the tap copies the command for a terminal. Under the row, what the
 * card's last action came to, from the activity the plugin records, else what the tap just did. `lead` heads the row,
 * and every button wears `tint`, the colour of the card it sits on. A folding card shows the row only while `open`
 * holds, and what its last action came to either way.
 */
export const heartbeatActions = (
  entry: HomeEntry,
  buttons: readonly TypedButton[],
  {
    tint,
    lead = [],
    target,
    open = () => true
  }: { tint: string; lead?: readonly TappedButton[]; target: string; open?: () => boolean }
) => {
  const [handed, setHanded] = signal('');
  const act = (button: TypedButton) => () => {
    const line = button.cli();
    const tab = consoleTab(entry);
    if (tab) {
      setHanded(`${button.label}: sent to the console`);
      cmux('surface.send_text', { surface_id: tab.surfaceId, workspace_id: tab.workspaceId, text: `${line}\n` });
      return;
    }
    if (nowMs() - (opening.get(entry.home) ?? 0) < OPENING_MS) {
      setHanded('Opening the console… tap again once it’s open');
      return;
    }
    const looking = focusedSurface();
    if (openConsole(entry, line)) {
      opening.set(entry.home, nowMs());
      // In case cmux moved focus anyway; the same tap only, so a later switch of the operator's own is never undone.
      if (looking) {
        cmux('surface.focus', { surface_id: looking });
      }
      setHanded(`${button.label}: opening the console…`);
      return;
    }
    const command = `${entry.cli} ${line}`;
    setHanded(`No console here; run it in a terminal${clipboard.write(command) ? ' (copied)' : ''}: ${command}`);
  };
  const result = () =>
    (entry.activity ?? []).find((item) => item.target === target && nowMs() - Date.parse(item.at) < RESULT_MS);
  const shown = () => handed() || result()?.line || '';
  const showing = () => buttons.filter((button) => button.shown?.() ?? true);
  // Keyed by the buttons showing, so the row is rebuilt only when one comes or goes.
  const row = () => (open() ? [showing().map((button) => button.label).join('\n')] : []);
  return [
    ForEach({ items: row, key: (labels) => labels }, () =>
      buttonRow([
        ...lead.map((button) => choiceButton(button.label, button.onTap, tint)),
        ...showing().map((button) => choiceButton(button.label, act(button), tint, button.main === true))
      ])
    ),
    when(
      () => shown() !== '',
      () =>
        Text(shown)
          .font(10)
          .color(() => (!handed() && result()?.status === 'failed' ? ORANGE : 'tertiary'))
          .paddingTop(3)
    )
  ];
};

const card = ({ entry, message }: Placed): SectionCard => {
  const { item } = message;
  const { hint, details, face } = lookOf(entry, message);
  // Start names the workspace the session belongs in, picked at the tap, where cmux's workspaces are known: the one that
  // fits the work, else the focused one, never another agent's.
  const start = () => {
    const target = placeSession(entry, hint, 'selected');
    return `start ${item.id}${target.kind === 'workspace' ? ` --workspace=${target.id}` : ''}`;
  };
  return {
    key: `${entry.home}#${item.id}`,
    title: item.title,
    ...face,
    body: () =>
      VStack({ spacing: 5, alignment: 'leading' }, [
        ...details(),
        ...heartbeatActions(entry, [
          { label: 'Start', cli: () => `messages decide ${start()}`, main: true },
          { label: 'Later', cli: () => `messages decide later ${item.id}` },
          { label: 'Dismiss', cli: () => `messages decide dismiss ${item.id}` }
        ], { tint: INBOX_COLOR, target: item.id })
      ])
  };
};

const newestFirst = (a: Placed, b: Placed) => Date.parse(b.message.item.at) - Date.parse(a.message.item.at);

/**
 * The Manager's INBOX: the messages the agents surfaced on their own, proposals and notes alike, newest first, those
 * put off with Later hidden until their time. It shows the agent `scope` names, or every joined agent when it names
 * none. `lead` draws what's pinned above the messages for those agents, shown even while INBOX is folded: their homes
 * (see `homeCards`). A button acts without the heartbeat, through the home's console (see `heartbeatActions`).
 */
export const messagesSection = (
  scope: () => string | undefined,
  lead: (entries: () => HomeEntry[]) => View
): HostSection => {
  const entries = Object.values(DATA.homes).filter((entry) => entry.schema === SCHEMA);
  // The list is rebuilt when the minute or the scope changes, never on a clock tick.
  const minute = computed(() => Math.floor(nowMs() / 60_000) * 60_000);
  const inScope = computed(() => {
    const home = scope();
    return home ? entries.filter((entry) => entry.home === home) : entries;
  });
  const waiting = (entry: HomeEntry, now: number): Placed[] =>
    [
      ...entry.proposals.map((item): Message => ({ kind: 'proposal', item })),
      ...(entry.notes ?? []).map((item): Message => ({ kind: 'note', item }))
    ]
      .filter(({ item }) => isShown(item.laterUntil, now))
      .map((message) => ({ entry, message }));
  const cards = computed(() => {
    const now = minute();
    return inScope()
      .flatMap((entry) => waiting(entry, now))
      .toSorted(newestFirst)
      .map(card);
  });
  return {
    label: 'INBOX',
    icon: 'tray.full.fill',
    color: INBOX_COLOR,
    folded: true,
    expandFirst: false,
    filters: true,
    // An entry from an older plugin has no home card, so INBOX doesn't show for one.
    ...(entries.length > 0 ? { lead: () => lead(inScope) } : {}),
    cards
  };
};
