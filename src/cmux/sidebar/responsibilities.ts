import type { CardBadge, HostSection, SectionCard } from 'cmux-custom-manager/sections';
import { LANE_LABEL } from '../../../mods/shared/lanes';
import { SCHEMA, type HomeEntry, type ResponsibilityItem } from './data';
import { fact, heartbeatActions, sentAt } from './messages';
import { GREEN, GREY, ORANGE, PURPLE, RED } from './style';

// Each lane's badge: what needs the operator in red, what waits in orange, what runs on its own in green.
const LANE_LOOK: Readonly<Record<string, { color: string; icon: string }>> = {
  'needs-you': { color: RED, icon: 'exclamationmark.circle.fill' },
  error: { color: RED, icon: 'xmark.octagon.fill' },
  waiting: { color: ORANGE, icon: 'hourglass' },
  running: { color: GREEN, icon: 'play.circle.fill' },
  active: { color: GREEN, icon: 'checkmark.circle.fill' },
  pilot: { color: GREEN, icon: 'checkmark.circle' },
  paused: { color: ORANGE, icon: 'pause.circle.fill' }
};

const badgeOf = (group: string): CardBadge => ({
  text: Object.entries(LANE_LABEL).find(([lane]) => lane === group)?.[1] ?? group,
  ...(LANE_LOOK[group] ?? { color: GREY, icon: 'circle' })
});

const card = (entry: HomeEntry, item: ResponsibilityItem): SectionCard => ({
  key: `${entry.home}#responsibility:${item.name}`,
  title: item.title,
  ...(item.nextDueAt ? { span: sentAt(item.nextDueAt) } : {}),
  badges: [badgeOf(item.group)],
  summary: `${item.line}${item.since ? ` since ${sentAt(item.since)}` : ''}`,
  searchText: `${item.name} ${item.owns} ${item.line}`,
  body: () =>
    VStack({ spacing: 5, alignment: 'leading' }, [
      ...(item.owns ? [fact('target', item.owns, 'secondary')] : []),
      ...(item.schedule ? [fact('calendar', item.schedule, 'tertiary')] : []),
      ...(item.lastRunAt ? [fact('clock.arrow.circlepath', `Last ran ${sentAt(item.lastRunAt)}`, 'tertiary')] : []),
      fact('tag', item.name, 'tertiary'),
      ...heartbeatActions(entry, [
        ...(item.isHeartbeatJob
          ? []
          : [{ label: 'Run now', command: () => `/responsibilities run ${item.name}`, tint: entry.colors?.primary ?? PURPLE }]),
        { label: item.isPaused ? 'Resume' : 'Pause', command: () => `/responsibilities ${item.isPaused ? 'resume' : 'pause'} ${item.name}` }
      ])
    ])
});

/**
 * The Manager's RESPONSIBILITIES: the ongoing jobs each agent's heartbeat runs, what needs the operator first, for the
 * agent `scope` names or every joined one. A button types `/responsibilities <verb> <name>` into that agent's heartbeat.
 */
export const responsibilitiesSection = (scope: () => string | undefined): HostSection => {
  const entries = Object.values(DATA.homes).filter((entry) => entry.schema === SCHEMA);
  const cards = computed(() => {
    const home = scope();
    return (home ? entries.filter((entry) => entry.home === home) : entries).flatMap((entry) =>
      (entry.responsibilities ?? []).map((item) => card(entry, item))
    );
  });
  return {
    label: 'RESPONSIBILITIES',
    icon: 'heart.text.square.fill',
    color: GREEN,
    folded: true,
    expandFirst: false,
    cards
  };
};
