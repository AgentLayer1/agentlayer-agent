import type { CardBadge, HostSection, SectionCard } from 'cmux-custom-manager/sections';
import { HEALTH, SIDEBAR_MARK } from '../../../mods/heartbeat/contract';
import { isShown } from '../../messages/choices';
import { SCHEMA, type HomeEntry, type NoteItem, type ProposalItem } from './data';
import { clock, dayTitle } from './days';
import { isoDay } from './due';
import { shownHealth, typingTarget } from './heartbeat';
import type { WorkHint } from './placement';
import { openSession, placeSession } from './session';
import { ACCENT, nowMs, ORANGE, PINK, PURPLE, when } from './style';
import { today } from './tasks';

type Message = { kind: 'proposal'; item: ProposalItem } | { kind: 'note'; item: NoteItem };

interface Placed {
  entry: HomeEntry;
  message: Message;
}

// A proposal is badged with the responsibility that made it; one a session made says what it is.
const proposalBadge = (responsibility: string | undefined): CardBadge => ({ text: responsibility || 'Proposal', color: PINK, icon: 'sparkles' });
const NOTE_BADGE: CardBadge = { text: 'Note', color: ACCENT, icon: 'note.text' };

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
const lookOf = (message: Message) => {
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
        badges: [proposalBadge(item.responsibility), ...(item.due ? [{ text: item.due, color: ORANGE, icon: 'calendar' }] : [])],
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

/** A card's button: the command it types into one of the agent's tabs, worked out at the tap, in the card's colour. */
export interface TypedButton {
  label: string;
  command: () => string;
  /** The same, as the CLI's verb and arguments, which the button copies when no tab can take it. */
  cli: () => string;
  /** The card's main action, its label in the colour; the rest stay quiet. */
  main?: boolean;
}

/** A card's button that acts on its own when tapped, without the heartbeat, as a main action. */
export interface TappedButton {
  label: string;
  onTap: () => void;
}

/**
 * A card's buttons, each typing its command where `typingTarget` finds a tab at the tap: the runner's, else an idle
 * Claude session in the home. The typed command ends with the sidebar's mark, so the mod runs it even after a draft
 * and never takes prose ending in one for it. With neither, the tap copies the CLI's equivalent and says so under the
 * row. `lead` heads the row. Every button wears `tint`, the colour of the card it sits on.
 */
export const heartbeatActions = (
  entry: HomeEntry,
  buttons: readonly TypedButton[],
  { tint, lead = [] }: { tint: string; lead?: readonly TappedButton[] }
) => {
  const [handed, setHanded] = signal('');
  const act = (button: TypedButton) => () => {
    const target = typingTarget(entry);
    if (target) {
      // Says what happened until the next redraw brings the change itself.
      setHanded(`${button.label}: sent to ${entry.name}; this card updates once the heartbeat takes it.`);
      cmux('surface.send_text', {
        surface_id: target.surfaceId,
        workspace_id: target.workspaceId,
        text: `${button.command()} ${SIDEBAR_MARK}\n`
      });
      return;
    }
    const command = `${entry.cli} ${button.cli()}`;
    setHanded(`No ${entry.name} session is free to take it; run it in a terminal${clipboard.write(command) ? ' (copied)' : ''}: ${command}`);
  };
  return [
    buttonRow([
      ...lead.map((button) => choiceButton(button.label, button.onTap, tint)),
      ...buttons.map((button) => choiceButton(button.label, act(button), tint, button.main === true))
    ]),
    when(
      () => handed() !== '',
      () =>
        Text(handed)
          .font(10)
          .color('tertiary')
          .paddingTop(3)
    )
  ];
};

const card = ({ entry, message }: Placed): SectionCard => {
  const { item } = message;
  const { hint, details, face } = lookOf(message);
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
          { label: 'Start', command: () => `/message ${start()}`, cli: () => `messages decide ${start()}`, main: true },
          { label: 'Later', command: () => `/message later ${item.id}`, cli: () => `messages decide later ${item.id}` },
          { label: 'Dismiss', command: () => `/message dismiss ${item.id}`, cli: () => `messages decide dismiss ${item.id}` }
        ], { tint: INBOX_COLOR })
      ])
  };
};

const heartbeatBody = (entry: HomeEntry) =>
  VStack({ spacing: 5, alignment: 'leading' }, [
    Text(
      `Opens a session in ${entry.name}’s home that keeps the home’s responsibilities running. It wakes now, then every ${entry.heartbeatState.every} minutes while the home’s other sessions are active: it refreshes the brain when changes build up (at least every 6 hours), proposes the tasks that are due, and scouts for up to three notes a day.`
    )
      .font(11)
      .color('secondary'),
    buttonRow([choiceButton('Start heartbeat', () => openSession(entry, '/heartbeat'), INBOX_COLOR)])
  ]);

const heartbeatCard = (entry: HomeEntry): SectionCard => ({
  key: `${entry.home}#heartbeat`,
  title: `Start ${entry.name}’s heartbeat`,
  body: () => heartbeatBody(entry)
});

const newestFirst = (a: Placed, b: Placed) => Date.parse(b.message.item.at) - Date.parse(a.message.item.at);

/**
 * The Manager's INBOX: the messages the agents surfaced on their own, proposals and notes alike, newest first, those
 * put off with Later hidden until their time. It shows the agent `scope` names, or every joined agent when it names
 * none. Each agent whose heartbeat isn't live leads with a card that starts it; its messages sort with the rest, since a
 * button acts without the heartbeat: it types `/message <choice> <id>` into one of that agent's tabs, or copies the CLI's
 * command (see `heartbeatActions`).
 */
export const messagesSection = (scope: () => string | undefined): HostSection => {
  const entries = Object.values(DATA.homes).filter((entry) => entry.schema === SCHEMA);
  // The list is rebuilt when the minute, the scope or the set of live heartbeats changes, never on a clock tick.
  const minute = computed(() => Math.floor(nowMs() / 60_000) * 60_000);
  const inScope = computed(() => {
    const home = scope();
    return home ? entries.filter((entry) => entry.home === home) : entries;
  });
  const live = computed(() =>
    entries
      .filter((entry) => shownHealth(entry) === HEALTH.live)
      .map((entry) => entry.home)
      .join('\n')
  );
  const waiting = (entry: HomeEntry, now: number): Placed[] =>
    [
      ...entry.proposals.map((item): Message => ({ kind: 'proposal', item })),
      ...(entry.notes ?? []).map((item): Message => ({ kind: 'note', item }))
    ]
      .filter(({ item }) => isShown(item.laterUntil, now))
      .map((message) => ({ entry, message }));
  const cards = computed(() => {
    const now = minute();
    const running = new Set(live().split('\n'));
    return [
      ...inScope()
        .filter((entry) => !running.has(entry.home))
        .map(heartbeatCard),
      ...inScope()
        .flatMap((entry) => waiting(entry, now))
        .toSorted(newestFirst)
        .map(card)
    ];
  });
  return {
    label: 'INBOX',
    icon: 'tray.full.fill',
    color: INBOX_COLOR,
    folded: true,
    expandFirst: false,
    cards
  };
};
