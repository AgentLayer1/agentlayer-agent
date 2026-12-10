import { LANE_LABEL } from '../../../mods/shared/lanes';
import { SCHEMA, type HomeEntry, type ResponsibilityItem } from './data';
import { fact, heartbeatActions, sentAt } from './messages';
import { openSession } from './session';
import { ACCENT, GREEN, GREY, openCard, ORANGE, pill, PURPLE, RED } from './style';

// Each lane's colour, on its pill and its card: needs the operator red, waits orange, runs now blue, on duty green,
// paused grey.
const LANE_COLOR: Readonly<Record<string, string>> = {
  'needs-you': RED,
  error: RED,
  waiting: ORANGE,
  running: ACCENT,
  active: GREEN,
  pilot: GREEN,
  paused: GREY
};

const laneLabel = (group: string): string => Object.entries(LANE_LABEL).find(([lane]) => lane === group)?.[1] ?? group;

interface Placed {
  entry: HomeEntry;
  item: ResponsibilityItem;
}

// What's next first: what needs the operator, then what the heartbeat runs on its next wake, then by its next run, and
// what's paused last.
const rank = ({ item }: Placed): number =>
  item.group === 'needs-you' || item.group === 'error' ? 0 : item.isPaused ? 3 : item.isHeartbeatJob && !item.nextDueAt ? 1 : 2;
const byNext = (first: Placed, second: Placed): number =>
  rank(first) - rank(second) || (first.item.nextDueAt ?? '').localeCompare(second.item.nextDueAt ?? '') || first.item.title.localeCompare(second.item.title);

// A small icon at a card's top right, quiet until it's wanted.
const cardIcon = (symbol: string, help: string, onTap: () => void) =>
  Image(symbol).font(10).color('tertiary').padding(2).cornerRadius(5).hoverBackground('#7f7f7f3d').cursor('pointer').help(help).onTap(onTap);

const nextWords = (item: ResponsibilityItem): string =>
  item.isPaused ? 'paused' : item.nextDueAt ? `next ${sentAt(item.nextDueAt)}` : item.isHeartbeatJob ? 'each wake' : '';

const card = ({ entry, item }: Placed, showAgent: boolean) => {
  const color = LANE_COLOR[item.group] ?? GREY;
  return openCard(
    VStack({ spacing: 5, alignment: 'leading' }, [
      HStack({ spacing: 6 }, [
        pill(laneLabel(item.group), color),
        ...(showAgent ? [pill(entry.name, entry.colors?.primary ?? PURPLE)] : []),
        Spacer({ minLength: 0 }),
        Text(nextWords(item)).font(10).color('tertiary').fixedSize('horizontal'),
        HStack({ spacing: 0 }, [
          ...(item.file ? [cardIcon('doc.text', 'Open its file', () => cmux('file.open', { path: item.file ?? '' }))] : []),
          cardIcon('gearshape', `Change it with ${entry.name}`, () =>
            openSession(entry, `/${entry.plugin}:responsibilities About the ${item.name} responsibility:`)
          )
        ]).fixedSize()
      ]),
      Text(item.title).font(12).weight('semibold'),
      Text(`${item.line}${item.since ? ` since ${sentAt(item.since)}` : ''}`).font(11).color('secondary'),
      ...(item.owns ? [fact('target', item.owns, 'tertiary')] : []),
      ...(item.schedule ? [fact('calendar', item.schedule, 'tertiary')] : []),
      ...(item.lastRunAt ? [fact('clock.arrow.circlepath', `Last ran ${sentAt(item.lastRunAt)}`, 'tertiary')] : []),
      ...heartbeatActions(entry, [
        ...(item.isHeartbeatJob || item.isPaused
          ? []
          : [{ label: 'Run now', command: () => `/heartbeat responsibilities run ${item.name}`, tint: entry.colors?.primary ?? PURPLE, soft: true }]),
        { label: item.isPaused ? 'Resume' : 'Pause', command: () => `/heartbeat responsibilities ${item.isPaused ? 'resume' : 'pause'} ${item.name}` }
      ])
    ]),
    color
  );
};

/** The agents in `scope` (one, or every joined one) that have a responsibility on duty or paused. */
export const hasHeartbeats = (scope: () => string | undefined): boolean => {
  const home = scope();
  return Object.values(DATA.homes).some(
    (entry) => entry.schema === SCHEMA && (!home || entry.home === home) && (entry.responsibilities ?? []).length > 0
  );
};

/**
 * The Manager's heartbeats shelf: every responsibility on duty or paused for the agent `scope` names (or every joined
 * one), each card open, what's next first, narrowed by what's typed in the search row. A button types
 * `/heartbeat responsibilities <verb> <name>` into that agent's heartbeat.
 */
export const heartbeatsShelf = (scope: () => string | undefined) => (query: () => string) => {
  const entries = Object.values(DATA.homes).filter((entry) => entry.schema === SCHEMA);
  const placed = computed(() => {
    const home = scope();
    const words = query().trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (home ? entries.filter((entry) => entry.home === home) : entries)
      .flatMap((entry) => (entry.responsibilities ?? []).map((item): Placed => ({ entry, item })))
      .filter(({ item }) => words.every((word) => `${item.name} ${item.title} ${item.owns} ${item.line}`.toLowerCase().includes(word)))
      .toSorted(byNext);
  });
  const showAgent = computed(() => new Set(placed().map(({ entry }) => entry.home)).size > 1);
  // The same gaps as the sessions under the same search row: ten above the first card, four between cards.
  return VStack({ spacing: 4 }, [
    ForEach({ items: placed, key: ({ entry, item }) => `${entry.home}#${item.name}` }, (one) => card(one(), showAgent())),
    Text(() => (placed().length ? '' : query().trim() ? 'No matching heartbeats.' : 'No heartbeats on duty.'))
      .font(11)
      .color('tertiary')
      .paddingHorizontal(10)
  ]).paddingTop(10);
};

