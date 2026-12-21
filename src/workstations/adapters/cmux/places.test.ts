import { expect, test } from 'bun:test';
import { readHomeState } from '@/workstations/sidebar/entry';
import { parseLock, type RunnerLock } from '../../../../mods/heartbeat/contract';
import { cmuxPlaces, runnerTab } from './places';

const TAB = { workspaceId: '11111111-1111-1111-1111-111111111111', surfaceId: '22222222-2222-2222-2222-222222222222' };
const lock = (place?: RunnerLock['place']): RunnerLock => ({
  token: 't',
  session: 's',
  title: 'Home',
  since: '2026-12-20T10:00:00Z',
  beatAt: '2026-12-20T10:00:00Z',
  every: 55,
  ...(place ? { place } : {})
});

test('the runner’s cmux tab comes from its lock, and a lock taken outside cmux has none', () => {
  expect(runnerTab(lock({ adapter: 'cmux', ...TAB }))).toEqual({ adapter: 'cmux', ...TAB });
  expect(runnerTab(lock({ adapter: 'rex', ...TAB })), 'another workstation’s tab').toBeNull();
  expect(runnerTab(lock())).toBeNull();
  expect(runnerTab(null)).toBeNull();
});

test('a lock a 1.5.0 runner wrote still names its cmux tab', () => {
  const written = { token: 't', session: 's', title: 'Home', since: '2026-12-20T10:00:00Z', beatAt: '2026-12-20T10:00:00Z', every: 55 };
  expect(parseLock(JSON.stringify({ ...written, place: { cmux: TAB } }))?.place).toEqual({ adapter: 'cmux', ...TAB });
  expect(parseLock(JSON.stringify({ ...written, place: { adapter: 'cmux', ...TAB } }))?.place).toEqual({ adapter: 'cmux', ...TAB });
  expect(parseLock(JSON.stringify(written))?.place).toBeUndefined();
});

test('links only a tab cmux could have named, and nothing with no tab open', () => {
  const state = readHomeState();
  expect(cmuxPlaces({ ...state, heartbeat: lock({ adapter: 'cmux', ...TAB }) })).toEqual({
    label: 'Open in cmux',
    links: [{ label: 'Runner', href: `cmux://workspace/${TAB.workspaceId}/surface/${TAB.surfaceId}` }]
  });
  expect(cmuxPlaces({ ...state, heartbeat: lock({ adapter: 'cmux', ...TAB, surfaceId: '2/../../x' }) })).toBeNull();
  expect(cmuxPlaces({ ...state, heartbeat: null })).toBeNull();
});
