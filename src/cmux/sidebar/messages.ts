import type { CardBadge, HostSection, SectionCard } from 'cmux-custom-manager/sections';
import { isShown } from '../../messages/choices';
import { SCHEMA, type HomeEntry, type NoteItem, type ProposalItem } from './data';
import { clock, dayTitle } from './days';
import { isoDay } from './due';
import { heartbeatRoute, heartbeatWaiting } from './heartbeat';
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

/** A card's button: the command it types into the agent's heartbeat, worked out at the tap, in the agent's colour. */
export interface TypedButton {
  label: string;
  command: () => string;
  /** The card's main action, its label in the colour; the rest stay quiet. */
  main?: boolean;
}

/** A card's button that acts on its own when tapped, without the heartbeat, as a main action in `tint`. */
export interface TappedButton {
  label: string;
  onTap: () => void;
  tint: string;
}

/**
 * A card's buttons, each typing its command into the agent's heartbeat; with no heartbeat to reach, the hint, or nothing
 * when `hint` is off. `lead` heads the row whether a heartbeat can be reached or not.
 */
export const heartbeatActions = (
  entry: HomeEntry,
  buttons: readonly TypedButton[],
  { hint = true, lead = [] }: { hint?: boolean; lead?: readonly TappedButton[] } = {}
) => {
  const route = computed(() => heartbeatRoute(entry.heartbeat));
  const waiting = computed(() => heartbeatWaiting(route()));
  const type = (command: string) => {
    const target = route();
    if (target && !waiting()) {
      cmux('surface.send_text', {
        surface_id: target.surfaceId,
        workspace_id: target.workspaceId,
        text: `${command}\n`
      });
    }
  };
  return [
    when(
      () => waiting(),
      () =>
        Text(`${entry.name}’s heartbeat is waiting on you in its tab; answer it there first.`)
          .font(10)
          .color('tertiary')
          .paddingTop(3)
    ),
    // Keyed by what the row holds, so it rebuilds when the heartbeat comes or goes.
    ForEach(
      { items: () => (route() !== null && !waiting() ? ['typed'] : lead.length > 0 ? ['lead'] : []), key: (row) => row },
      (row) =>
        HStack({ spacing: 4 }, [
          ...lead.map((button) => choiceButton(button.label, button.onTap, button.tint)),
          ...(row() === 'typed'
            ? buttons.map((button) => choiceButton(button.label, () => type(button.command()), entry.colors?.primary ?? PURPLE, button.main === true))
            : []),
          Spacer({ minLength: 0 })
        ]).paddingTop(3)
    ),
    when(
      () => hint && route() === null,
      () =>
        Text(`Run /heartbeat in one of ${entry.name}’s sessions to act on these here.`)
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
    return `/message start ${item.id}${target.kind === 'workspace' ? ` --workspace=${target.id}` : ''}`;
  };
  return {
    key: `${entry.home}#${item.id}`,
    title: item.title,
    ...face,
    body: () =>
      VStack({ spacing: 5, alignment: 'leading' }, [
        ...details(),
        ...heartbeatActions(entry, [
          { label: 'Start', command: start, main: true },
          { label: 'Later', command: () => `/message later ${item.id}` },
          { label: 'Dismiss', command: () => `/message dismiss ${item.id}` }
        ])
      ])
  };
};

const heartbeatBody = (entry: HomeEntry) =>
  VStack({ spacing: 5, alignment: 'leading' }, [
    Text(
      `Opens a session in ${entry.name}’s home that keeps the home’s responsibilities running. It wakes now, then every 55 minutes while the home’s other sessions are active: it refreshes the brain when changes build up (at least every 6 hours), proposes the tasks that are due, and scouts for up to three notes a day.`
    )
      .font(11)
      .color('secondary'),
    HStack({ spacing: 4 }, [
      choiceButton('Start heartbeat', () => openSession(entry, '/heartbeat'), entry.colors?.primary ?? PURPLE),
      Spacer({ minLength: 0 })
    ]).paddingTop(3)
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
 * none. Messages a reachable heartbeat can decide come first; each agent without one follows as a card that starts its
 * heartbeat, then its messages. A button types `/message <choice> <id>` into that agent's heartbeat.
 */
export const messagesSection = (scope: () => string | undefined): HostSection => {
  const entries = Object.values(DATA.homes).filter((entry) => entry.schema === SCHEMA);
  // The list is rebuilt when the minute, the scope or the set of reachable heartbeats changes, never on a clock tick.
  const minute = computed(() => Math.floor(nowMs() / 60_000) * 60_000);
  const inScope = computed(() => {
    const home = scope();
    return home ? entries.filter((entry) => entry.home === home) : entries;
  });
  const reachable = computed(() =>
    entries
      .filter((entry) => heartbeatRoute(entry.heartbeat) !== null)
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
    const live = new Set(reachable().split('\n'));
    return [
      ...inScope()
        .filter((entry) => live.has(entry.home))
        .flatMap((entry) => waiting(entry, now))
        .toSorted(newestFirst)
        .map(card),
      ...inScope()
        .filter((entry) => !live.has(entry.home))
        .flatMap((entry) => [heartbeatCard(entry), ...waiting(entry, now).toSorted(newestFirst).map(card)])
    ];
  });
  return {
    label: 'INBOX',
    icon: 'tray.full.fill',
    color: PURPLE,
    folded: true,
    expandFirst: false,
    cards
  };
};
