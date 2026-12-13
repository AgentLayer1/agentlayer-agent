import type { HostSection } from 'cmux-custom-manager/sections';
import { HEALTH } from '../../../mods/heartbeat/contract';
import { STANDING_OF } from '../../../mods/shared/lanes';
import { SCHEMA, type ActivityItem, type HomeEntry } from './data';
import { goToTab, heartbeatRoute, runnerWaiting, shownHealth } from './heartbeat';
import { buttonRow, choiceButton } from './messages';
import { HEALTH_LOOK, healthWords, liveLine, TONE_COLOR } from './responsibilities';
import { openSession } from './session';
import { ACCENT, nowMs, openCard, ORANGE, when } from './style';

// How long the home's newest action stays on its card.
const RECENT_MS = 10 * 60_000;

const MARK: Readonly<Record<ActivityItem['status'], string>> = {
  applied: '✓',
  requested: '↻',
  unchanged: '·',
  failed: '✗'
};

const newestAction = (entry: HomeEntry): ActivityItem | undefined =>
  (entry.activity ?? []).find((item) => nowMs() - Date.parse(item.at) < RECENT_MS);

const needsYou = (entry: HomeEntry): number =>
  (entry.responsibilities ?? []).filter((item) => STANDING_OF[item.group] === 'needs-you').length;

// The home's health in a word, and its tone: Live, or Waiting on you while the runner's tab waits on a prompt.
const lookOf = (entry: HomeEntry): { word: string; color: string } => {
  const health = shownHealth(entry);
  if (health === HEALTH.live && runnerWaiting(heartbeatRoute(entry.heartbeat))) {
    return { word: 'Waiting on you', color: ORANGE };
  }
  const look = HEALTH_LOOK[health];
  return { word: look.word, color: TONE_COLOR[look.tone] };
};

// What the heartbeat is doing, as the runner tab's band words it; or why it isn't running.
const statusLine = (entry: HomeEntry): string => {
  const health = shownHealth(entry);
  if (health !== HEALTH.live) {
    return healthWords(entry, health);
  }
  const waiting = needsYou(entry);
  return [liveLine(entry) || 'nothing running', ...(waiting > 0 ? [`${waiting} for you`] : [])].join(' · ');
};

const homeCard = (entry: () => HomeEntry) => {
  const route = () => heartbeatRoute(entry().heartbeat);
  const look = () => lookOf(entry());
  const action = () => newestAction(entry());
  return openCard(
    VStack({ spacing: 4, alignment: 'leading' }, [
      HStack({ spacing: 4 }, [
        Text(() =>
          shownHealth(entry()) === HEALTH.off ? `🏠 No home yet for ${entry().name}` : `🏠 ${entry().name} home`
        )
          .font(12)
          .weight('semibold'),
        Spacer(),
        Text(() => look().word)
          .font(10)
          .weight('semibold')
          .color(() => look().color),
        when(
          () => route() !== null,
          () =>
            Image('arrow.up.forward.square')
              .font(9)
              .color(() => look().color)
        )
      ]),
      Text(() => statusLine(entry()))
        .font(11)
        .color('secondary'),
      when(
        () => action() !== undefined,
        () =>
          Text(() => {
            const item = action();
            return item ? `${MARK[item.status]} ${item.line}` : '';
          })
            .font(10)
            .color(() => (action()?.status === 'failed' ? ORANGE : 'tertiary'))
      ),
      when(
        () => shownHealth(entry()) !== HEALTH.live,
        () =>
          buttonRow([
            choiceButton(
              shownHealth(entry()) === HEALTH.off ? 'Start heartbeat' : 'Restart',
              () => openSession(entry(), '/heartbeat', {}, 'selected'),
              ACCENT
            )
          ])
      )
    ]),
    ACCENT
  )
    .cursor('pointer')
    .help('Go to the home: the tab that runs the heartbeat')
    .onTap(() => {
      const place = route();
      if (place) {
        goToTab(place);
      }
    });
};

/**
 * The Manager's HOME, pinned above INBOX: one card per agent in scope (the selected workspace's, or every joined agent
 * when none can be told), with its heartbeat's health, what it's doing and the newest action taken from the sidebar.
 * Tapping it brings the home, the runner's tab, forward; with no heartbeat it offers to start one where you are.
 */
export const homeSection = (scope: () => string | undefined): HostSection => {
  const entries = Object.values(DATA.homes).filter((entry) => entry.schema === SCHEMA);
  const inScope = computed(() => {
    const home = scope();
    return home ? entries.filter((entry) => entry.home === home) : entries;
  });
  return {
    label: 'HOME',
    icon: 'house.fill',
    color: ACCENT,
    folded: () => false,
    count: () => inScope().length,
    content: () =>
      VStack({ spacing: 4 }, [ForEach({ items: inScope, key: (entry) => entry.home }, (one) => homeCard(one))])
  };
};
